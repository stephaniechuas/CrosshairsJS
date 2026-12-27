/**
 * CrosshairsJS browser collector (window.__CROSSHAIRS__).
 *
 * Invariants enforced here:
 *  - Pre-mount boot: installed once (Symbol.for('crosshairs.installed')) before any remote mounts or Zone.js loads.
 *  - Zone-safe hook chaining: hooks are verified only at event-driven checkpoints (mount, unmount, remote init/get,
 *    error, snapshot). A downstream patch that keeps us as its delegate (Zone.js) is left alone; one that does not
 *    is wrapped once. Nothing re-patches globals on a timer.
 *  - Transparency: original descriptors, names, lengths and return values are preserved; every collector step runs
 *    inside try/catch and failures go to instrumentationErrors, never to app code; reentrancy guards stop
 *    double-recording through chained wrappers.
 *  - Redaction before storage: every preview passes the token-aware matcher and the bounded serializer before it
 *    enters the ring buffer; snapshots, incidents and bridge envelopes are re-redacted on the way out.
 */
import { FN_META, HOST_KEY, INSTALLED, id, manifestRequests, matchResource, scrubKey } from './ids.js';
import { RingBuffer, percentile } from './ring.js';
import {
  previewValue, shapePreview, isSensitiveKey, redactArtifact, sanitize, boundedStringify, truncate, scrubString, REDACTED,
  configureRedaction, redactionCounters, redactionPolicySummary, withBoundary,
} from './redact.js';
import { HookRecord, installMethodHook, installAccessorHook, verifyHook, restoreHook, isCrosshairsHook } from './hooks.js';
import { fetchAndNormalize, normalizeRemote } from './normalizer.js';
import { serializeArtifact } from './serialize.js';
import { PolicyRegistry, fingerprint, incidentFingerprint } from './policy.js';
import { Transport, type SinkConfig } from './transport.js';
import { Detector } from './detect.js';
import { DEFAULT_THRESHOLDS, evaluateDegradation, logHealth, type HealthReport, type HealthThresholds, type SeamState, type UnknownCause } from './health.js';
import { cleanCorrelation, instanceInfo, randomId, restoreSession, validJourneyId, writeSession, type Envelope } from './envelope.js';
import { HostPolicyRegistry, buildArtifact, canonicalJson, exportArtifacts, normalizeUrl, stripSelectorValues, MANIFEST_SCHEMA_MAJOR, type ExportFilter, type ExportResult, type HostPolicy, type RootKind } from './artifact.js';
import { sha1Hex } from './sha1.js';
import { parseRepository } from './repository.js';
import { ACCEPTED_BRIDGE_WIRE_VERSIONS, ACCEPTED_STAMP_VERSIONS, ARTIFACT_SCHEMA_VERSION, BRIDGE_PROTOCOL, HEALTH_SCHEMA_VERSION, REGISTRY_VERSION, RUNTIME_VERSION, STAMP_FORMAT_VERSION, compareVersions } from './version.js';
import type {
  Attribution, AttributionConfidence, AttributionEntry, AttributionSource, BootOptions, CardTier, CausalRecord, CausalityStatus, ComplianceRow, Coverage,
  CrosshairsAdapter, CrosshairsManifest, Env, FnMeta, Incident, MfeRegistration, MfeState, NormalizedRemoteDescriptor, Snapshot,
  StampInfo, TrailEvent, Violation, WriterEntry,
} from './types.js';

/**
 * In-browser ring buffer size: N = 512, FIFO (tech design §0; 0.2.0: 150, 0.5.0 draft: 200). Older events are only
 * kept by a sink, which a watermark flush feeds before eviction.
 */
export const TRAIL_CAPACITY = 512;
/** Default teardown grace (T_grace) after an unmount before late callbacks or live handles count. */
/** Cardinality caps for the per-resource ledgers: a noisy page with unbounded keys can't grow them forever. */
export const MAX_LEDGER_RESOURCES = 2048;
export const MAX_VIOLATION_RESOURCES = 1024;
export const MAX_SUBKEYS_PER_RESOURCE = 64;
export const MAX_REGISTERED_MFES = 256;
/** Hooks per lifecycle point (onBeforeLogout, onMfeRegistered): enough for a few plugins, bounded for a page. */
export const MAX_PLUGIN_HOOKS = 8;
const registration = (m: CrosshairsManifest, canary: boolean): MfeRegistration =>
  Object.freeze({ mfe: m.mfe, ownerTeam: m.ownerTeam, buildId: m.buildId ?? null, role: m.role === 'host' ? 'host' : 'remote', canary });
/** A thrown value as text, for anything thrown (a null-prototype object or a throwing toString included). */
const errorText = (e: unknown): string => { try { return String((e as Error)?.message ?? e); } catch { return 'unprintable error'; } };
/** Key for per-build maps. MFE names may contain `@` (scoped names), so `@` can't separate them: NUL never appears in either. */
const buildKey = (mfe: string, buildId: string) => `${mfe}\u0000${buildId}`;
const registrationKey = (r: MfeRegistration) => `${buildKey(r.mfe, r.buildId ?? '')}\u0000${r.canary ? 1 : 0}`;
export const MAX_TRACKED_EPOCHS = 64;
export const MAX_SINGLETONS = 128;
/** Insert as most-recent; evict the least recently written entry past `max`. Returns how many were evicted. */
/** String form of an argument without running page code (no toString/Symbol.toPrimitive on objects). */
function safeKey(v: unknown): string {
  const t = typeof v;
  if (v === null || t === 'string' || t === 'number' || t === 'boolean' || t === 'undefined' || t === 'bigint') return String(v);
  return UNOBSERVABLE_KEY;
}
const UNOBSERVABLE_KEY = '\u0000crosshairs:unobservable-key';
function lruSet<K, V>(m: Map<K, V>, k: K, v: V, max: number): number {
  m.delete(k); m.set(k, v);
  let evicted = 0;
  while (m.size > max) { m.delete(m.keys().next().value as K); evicted++; }
  return evicted;
}
export const DEFAULT_TEARDOWN_GRACE_MS = 250;
/** How long an unmounted epoch's tombstone is kept: late work inside it is 'recovered', after it 'unknown'. */
export const TOMBSTONE_RETENTION_MS = 60_000;
export const DEFAULT_PREBOOT_QUEUE_LIMIT = 256;
const MAX_TRACKED_HANDLES = 500;
const WRITERS_PER_RESOURCE = 5;
const VIOLATIONS_PER_RESOURCE = 10;

interface Frame {
  meta: FnMeta; fnId: string; epoch: number | null; args: unknown[]; argsPreview?: string[]; events: TrailEvent[];
  /** A listener registered in an epoch that has ended, firing after a remount: owner known, confidence 'recovered'. */
  stale?: boolean;
}
interface AsyncCtx {
  mfe: string | null; epoch: number | null; component: string | null; symbol: string | null; chainId: number | null; via: string;
  /** Route epoch at scheduling time (Stage 1 invalidation). */
  routeEpoch?: number;
  /** Set when the continuation runs after its route or mount ended: 'recovered' inside a tombstone, 'unknown' after. */
  expired?: 'recovered' | 'unknown';
  file?: string | null; line?: number | null;
}
/** A retention-tracked handle (class 1). Holds no strong reference to DOM nodes or closures. */
interface TrackedHandle {
  kind: 'listener' | 'interval' | 'timeout' | 'observer' | 'subscription';
  mfe: string; epoch: number; label: string; sinkKind: string;
  target?: WeakRefLike<object>; listener?: WeakRefLike<object>; type?: string; capture?: boolean;
  timerId?: unknown; observer?: WeakRefLike<object>;
  attribution: Pick<Attribution, 'offendingSymbol' | 'enclosingComponent' | 'callingComponent' | 'attributionSource' | 'attributionConfidence' | 'offendingFile' | 'offendingLine'>;
  disposed: boolean;
}
interface WeakRefLike<T extends object> { deref(): T | undefined }
interface SingletonRecord {
  mfe: string; name: string; read: (() => unknown) | null; defaultHash: string; defaultKeys: Record<string, string>;
  routeStartHash: string; routeStartKeys: Record<string, string>; resetOnUnmount: boolean; allowedCrossRouteKeys: string[]; readerId: number;
}
const WR: { new <T extends object>(t: T): WeakRefLike<T> } | undefined = (globalThis as any).WeakRef;

/** Stage 1 sinkKind: the browser API the recorded effect went through (part of the fingerprint). */
function sinkKindOf(ev: TrailEvent, rule: string): string {
  const res = ev.resource ?? '';
  if (rule === 'causal-chain') return res.startsWith('win::') ? 'window.set' : res.startsWith('cache::') ? 'Cache.put' : res.startsWith('storage::session') ? 'sessionStorage.setItem' : 'localStorage.setItem';
  switch (ev.kind) {
    case 'storage': {
      const area = res.startsWith('storage::session') ? 'sessionStorage' : 'localStorage';
      return `${area}.${ev.op === 'read' ? 'getItem' : ev.op === 'remove' ? 'removeItem' : ev.op === 'clear' ? 'clear' : 'setItem'}`;
    }
    case 'cache': return ev.op === 'read' ? 'Cache.match' : ev.op === 'remove' ? 'Cache.delete' : 'Cache.put';
    case 'win': return ev.op === 'read' ? 'window.get' : ev.op === 'define' ? 'window.define' : ev.op === 'delete' ? 'window.delete' : 'window.set';
    case 'css': return ev.op === 'portal' ? 'body.appendChild' : ev.op === 'z-index' ? 'style.zIndex' : ev.op === 'read' ? 'css.getPropertyValue' : res.startsWith('css-var::') ? 'css.customProperty' : 'css.rule';
    case 'event': return 'EventTarget.dispatchEvent';
    case 'remote': return 'remote.load';
    case 'lifecycle': return ev.op;
    default: return `${ev.kind}.${ev.op}`;
  }
}
let readerIds = 0;
const readerIdOf = new WeakMap<Function, number>();
interface ErrorTag { chainId: number | null; attribution: Attribution }

type Natives = {
  queueMicrotask: (cb: () => void) => void;
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  setItem?: (this: Storage, k: string, v: string) => void;
  sendBeacon?: (url: string, data: Blob | string) => boolean;
  console: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; table?: (d: unknown) => void; groupCollapsed?: (...a: unknown[]) => void; groupEnd?: () => void };
  now: () => number;
  fetch?: typeof fetch;
  addEventListener: (this: any, type: string, listener: any, opts?: any) => void;
  winAddEventListener: (this: any, type: string, listener: any, opts?: any) => void;
  getItem?: (this: Storage, k: string) => string | null;
  then: typeof Promise.prototype.then;
  local?: Storage;
  session?: Storage;
  NativePromise: PromiseConstructor;
  getPropertyValue?: (this: CSSStyleDeclaration, prop: string) => string;
};

const g: any = typeof window !== 'undefined' ? window : globalThis;

/** Seam families: a family whose hooks keep failing is tripped (restored) so a broken seam can't keep costing the app. */
const SEAM_FAMILIES: Record<string, RegExp> = {
  storage: /^Storage\./, cache: /^(CacheStorage|Cache)\./, event: /^EventTarget\.dispatchEvent$/,
  async: /^(setTimeout|setInterval|clearTimeout|clearInterval|queueMicrotask|requestAnimationFrame|Promise\.then)$/, message: /\.postMessage$/,
  retention: /^(EventTarget\.(add|remove)EventListener|(Resize|Mutation|Intersection)Observer\.)/,
  css: /^(Node\.|CSSStyleSheet\.|Document\.adopted|ShadowRoot\.adopted|Element\.attachShadow|CSSStyleDeclaration\.)/, route: /^History\./,
};
const TRIP_AFTER_FAULTS = 25;
/** Globals that frameworks and bundlers define (not app state): skipped by the checkpoint diff. */
const FRAMEWORK_GLOBALS = /^(ng|ngDevMode|ngI18nClosureMode|ngJitMode|ngServerMode|__FEDERATION__|__GLOBAL_LOADING_REMOTE_ENTRY__|__REACT_DEVTOOLS_GLOBAL_HOOK__|__VUE__|__VUE_HMR_RUNTIME__|__svelte|chunk_[A-Za-z0-9_]+|__rspack_.*|__vite.*|regeneratorRuntime)$/;
const GOVERNANCE_KINDS = new Set<TrailEvent['kind']>(['storage', 'cache', 'win', 'css', 'event', 'error']);
const MAINTENANCE = /^(checkpoint|error\.report|lifecycle|logout|plugin|css\.scan|css\.mutation|css\.linkload|autodetect|stamp|flush)/;
const UNKNOWN_CLASSIFY_LIMIT = 300;

export class Crosshairs {
  readonly version = RUNTIME_VERSION;
  readonly env: Env;
  active = true;
  bootPhase: 'pre-mount' | 'late' = 'pre-mount';
  private seq = 0;
  private trail = new RingBuffer<TrailEvent>(TRAIL_CAPACITY);
  // identity envelope
  private sessionId = '';
  private sessionPersisted = false;
  private journeyId = '';
  private correlation: Record<string, string> = {};
  private instance!: Envelope['instance'];
  // registries
  readonly policy: PolicyRegistry;
  readonly transport: Transport;
  private detector = new Detector();
  private stamps = new Map<string, AttributionEntry>();
  private manifestErrors: string[] = [];
  /** Remotes whose manifest in force was passed to boot() by the host; the remote's own bundle replaces it once. */
  private bootRemoteManifests = new Set<string>();
  /** Module Federation name -> MFE id, from build stamps that carry it (first one wins). */
  private remoteNames = new Map<string, string>();
  /** buildIds seen per MFE from stamps, fn metadata, mounts and remote descriptors (canary registrations must match one). */
  private seenBuilds = new Map<string, Set<string>>();
  private noteBuild(mfe: string, buildId: unknown): void {
    if (typeof buildId !== 'string' || !buildId) return;
    let s = this.seenBuilds.get(mfe);
    if (!s) { if (this.seenBuilds.size >= MAX_REGISTERED_MFES * 2) return; s = new Set(); this.seenBuilds.set(mfe, s); }
    if (s.size < 16) s.add(buildId.slice(0, 80));
  }
  private manifestError(e: string): void { if (this.manifestErrors.length < 30) this.manifestErrors.push(e); }
  private seams = new Map<string, SeamState>();
  private seamTransitions: Array<{ seam: string; to: SeamState; seq: number }> = [];
  private familyFaults: Record<string, number> = {};
  private trippedFamilies = new Set<string>();
  private remoteActivity = new Map<string, { gets: number; loadErrors: number; isolatedFrame: boolean }>();
  private warnedFingerprints = new Set<string>();
  // health and flush lifecycle
  private thresholds: HealthThresholds;
  private consoleOn: boolean;
  private healthStart: HealthReport | null = null;
  private healthEnd: HealthReport | null = null;
  private loggedBoundaries = new Set<string>();
  private baselineBytes = 0;
  private lastExportedSeq = 0;
  private ringOverflow = 0;
  private redactionFailures = 0;
  private stackOverflowSkips = 0;
  private eventsTotal = 0;
  private unknownTotal = 0;
  private unknownByCause: Partial<Record<UnknownCause, number>> = {};
  private unknownClassified = 0;
  private flushCount = 0;
  private flushReasons: Record<string, number> = {};
  private flushScheduled = false;
  private watermark: number;
  private maxStackDepth: number;
  private ignoredGlobals: string[];
  private bootStatus: 'installed' | 'already-installed' | 'failed' | 'killed' = 'installed';
  private killedReason: string | null = null;
  private bridgeDrops: Record<string, number> = {};
  private bridgeMixedVersions = 0;
  private mfes = new Map<string, MfeState>();
  private manifests = new Map<string, CrosshairsManifest>();
  private lastWriters = new Map<string, WriterEntry[]>();
  private subKeyWriters = new Map<string, Map<string, WriterEntry>>();
  private lastWrite = new Map<string, { seq: number; value?: string | null }>();
  private violations = new Map<string, Violation[]>();
  private cards = { info: 0, yellow: 0, red: 0 };
  private redCards: Violation[] = [];
  private flaggedWrites = new Map<number, Violation>();
  private chainReads = new Map<number, Array<{ seq: number; resource: string; mfe: string | null; observedWriteSeq: number | null; symbol: string | null; component: string | null }>>();
  private incident: Incident | null = null;
  private frozen = false;
  // Stage 1 (tech design): epochs, tombstones, retention, singletons, host policy, coalescing
  private routeEpoch = 0;
  private teardownGraceMs: number;
  private tombstones = new Map<number, { mfe: string; ts: number }>();
  private ledgerDrops = { ledger: 0, violations: 0, mfes: 0, singletons: 0 };
  private epochRaces = 0;
  private unobservedKeys = 0;
  private runtimeCopies: string[] = [];
  private bootManifestsDone = false;
  private epochRaceUntil = new Map<string, number>();
  private dualInstanceMfes = new Set<string>();
  /** Major schema skew, keyed by `mfe@buildId` (or `mfe` for a manifest with no buildId). */
  private skewMfes = new Map<string, string>();
  private manifestContested = 0;
  /** Identical re-registrations per MFE: harmless, shown by `crosshairs doctor` as an info line. */
  private manifestRepeats = new Map<string, number>();
  /** Stage 1 version skew: a major other than 1 degrades that build's ruleset to noop (logged, never thrown). */
  private noteSkew(m: CrosshairsManifest): void {
    const key = m.buildId ? buildKey(m.mfe, m.buildId) : m.mfe;
    const major = Number(String(m.schemaVersion ?? '1.0.0').split('.')[0]);
    if (major !== MANIFEST_SCHEMA_MAJOR) {
      this.skewMfes.set(key, String(m.schemaVersion));
      this.lifecycle('manifest_schema_skew', m.mfe, { note: `${key} manifest schemaVersion ${m.schemaVersion}; this runtime reads ${MANIFEST_SCHEMA_MAJOR}.x; rules for ${key} run as noop` });
      this.manifestError(`manifest_schema_skew: ${key} schemaVersion ${m.schemaVersion} (reads ${MANIFEST_SCHEMA_MAJOR}.x); ruleset noop`);
    } else this.skewMfes.delete(key);
  }
  /** The build an MFE's current code runs from: the innermost wrapped frame's buildId, else the MFE's primary build. */
  private buildOf(mfe: string): string | null {
    const top = this.fnStack[this.fnStack.length - 1];
    return (top && top.meta.mfe === mfe && top.meta.buildId) || this.mfes.get(mfe)?.buildId || null;
  }
  private skewed(mfe: string): boolean {
    const b = this.buildOf(mfe);
    return (b != null && this.skewMfes.has(buildKey(mfe, b))) || this.skewMfes.has(mfe);
  }
  private skewSuppressed = 0;
  private hostPolicy = new HostPolicyRegistry();
  private handles = new Map<number, Array<TrackedHandle>>();
  private handleDrops = 0;
  private retentionChecks = 0;
  private timerHandles = new Map<unknown, TrackedHandle>();
  private singletons = new Map<string, SingletonRecord>();
  private coalesceWindow = new Map<string, { start: number; count: number; last: TrailEvent }>();
  private coalescePerSecond: number;
  private coalescedTotal = 0;
  private payloadPolicy: 'previews' | 'keys-and-types-only';
  private payloadPolicySource: 'boot-option' | 'tab-opt-in' | 'default' = 'default';
  private sheetRootKind: RootKind = 'document';
  private detectedGlobals = new Set<string>();
  preBoot = { drained: 0, dropped: 0, rejected: 0 };
  private killPoll: unknown = null;
  private instrumentationErrors: Array<{ hook: string; message: string; seq: number }> = [];
  private hooks: HookRecord[] = [];
  private latencies: number[] = [];
  private hookCalls = 0;
  private profiler: Record<string, { commits: number; actualMs: number; maxMs: number }> = Object.create(null);
  private remotes = new Map<string, NormalizedRemoteDescriptor>();
  /** buildId stamped by the build plugin (fnMeta) per MFE: highest precedence for remote descriptors. */
  private fnBuildIds = new Map<string, string>();
  private adapters: CrosshairsAdapter[] = [];
  private cssVars = new Map<string, { mfe: string | null; value: string; seq: number }>();
  private classRules = new Map<string, Map<string, { mfe: string; value: string; seq: number }>>();
  private styleOwners = new WeakMap<object, Attribution>();
  private processedSheets = new WeakSet<object>();
  private closedShadowRoots = 0;
  private openShadowRoots = 0;
  private crossOriginSheets = 0;
  private limitations = new Set<string>();
  private epochCounter = 0;
  private chainCounter = 0;
  private fnStack: Frame[] = [];
  private asyncParent: AsyncCtx | null = null;
  private autoChain: number | null = null;
  private dispatchStack: string[] = [];
  private errorTags = new WeakMap<object, ErrorTag>();
  private reportedErrors = new WeakSet<object>();
  private inside: Record<string, number> = {};
  private faults = new Set<string>();
  private baselineGlobals = new Set<string>();
  private watchedGlobals = new Map<string, PropertyDescriptor | undefined>();
  private globalValues = new Map<string, unknown>();
  private zoneDetected = false;
  private zoneDetectedAtSeq: number | null = null;
  private bridge: { origins: Set<string>; lastSeq: Map<string, number>; accepted: number; dropped: number } | null = null;
  private mo: MutationObserver | null = null;
  private opts: BootOptions;
  private n: Natives;
  private budgets: { p50Ms: number; p95Ms: number; memoryBytes: number };
  private maxEventDepth: number;
  /** Debug/test-only surface (fault injection for the containment test). */
  readonly __debug = {
    injectHookFault: (hook: string) => this.faults.add(hook),
    clearFaults: () => this.faults.clear(),
    contextDepth: () => this.fnStack.length,
    /** Sizes of every Map, Set and array the collector holds: the bounded-memory proof reads these. */
    storeSizes: (): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(this)) {
        if (v instanceof Map || v instanceof Set) out[k] = v.size;
        else if (Array.isArray(v)) out[k] = v.length;
        else if (v && typeof (v as { size?: unknown }).size === 'number' && typeof (v as { toArray?: unknown }).toArray === 'function') out[k] = (v as { size: number }).size;
      }
      return out;
    },
  };

  constructor(opts: BootOptions, env: Env) {
    this.opts = opts;
    this.env = env;
    this.budgets = { p50Ms: 0.5, p95Ms: 3, memoryBytes: 1_000_000, ...(opts.budgets ?? {}) };
    this.maxEventDepth = opts.maxEventDepth ?? 5;
    this.maxStackDepth = Math.max(16, Math.min(4096, opts.maxStackDepth ?? 256));
    this.ignoredGlobals = (opts.ignoreGlobals ?? []).filter((x) => typeof x === 'string').slice(0, 100);
    this.watermark = Math.max(10, Math.min(TRAIL_CAPACITY, opts.flush?.watermark ?? Math.floor(TRAIL_CAPACITY * 0.75)));
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds ?? {}) };
    this.teardownGraceMs = Math.max(0, Math.min(10_000, Number.isFinite(opts.teardownGraceMs) ? Number(opts.teardownGraceMs) : DEFAULT_TEARDOWN_GRACE_MS));
    this.coalescePerSecond = Math.max(0, Math.min(10_000, Number.isFinite(opts.coalesce?.perSecond) ? Number(opts.coalesce!.perSecond) : 32));
    // Values can leave the page with a flush, so only local dev keeps value previews by default. SIT and UAT store
    // keys and types only; the host's boot option, or SIT's per-tab opt-in, turns previews back on (ADR-0001 D3).
    if (opts.payloadPolicy === 'keys-and-types-only' || opts.payloadPolicy === 'previews') { this.payloadPolicy = opts.payloadPolicy; this.payloadPolicySource = 'boot-option'; }
    else if (env === 'sit' && previewsOptIn()) { this.payloadPolicy = 'previews'; this.payloadPolicySource = 'tab-opt-in'; }
    else this.payloadPolicy = env === 'dev' ? 'previews' : 'keys-and-types-only';
    this.hostPolicy.set(opts.hostPolicy);
    let consoleParam = false;
    try { consoleParam = new URLSearchParams(g.location?.search ?? '').get('crosshairs-console') === '1'; } catch { /* ignore */ }
    this.consoleOn = opts.console ?? (env === 'dev' || consoleParam);
    if (opts.redaction) configureRedaction(opts.redaction);
    this.policy = new PolicyRegistry(opts.policy);
    let local: Storage | undefined; let session: Storage | undefined;
    try { local = g.localStorage; } catch { /* sandboxed */ }
    try { session = g.sessionStorage; } catch { /* sandboxed */ }
    const NativePromise: PromiseConstructor = g.Promise;
    this.n = {
      queueMicrotask: typeof g.queueMicrotask === 'function' ? g.queueMicrotask.bind(g) : (cb) => NativePromise.resolve().then(cb),
      now: g.performance && typeof g.performance.now === 'function' ? g.performance.now.bind(g.performance) : Date.now,
      fetch: typeof g.fetch === 'function' ? g.fetch.bind(g) : undefined,
      addEventListener: g.EventTarget?.prototype.addEventListener,
      winAddEventListener: typeof g.addEventListener === 'function' ? g.addEventListener : g.EventTarget?.prototype.addEventListener,
      getItem: g.Storage?.prototype.getItem,
      then: NativePromise.prototype.then,
      local, session, NativePromise,
      getPropertyValue: g.CSSStyleDeclaration?.prototype.getPropertyValue,
      setTimeout: typeof g.setTimeout === 'function' ? g.setTimeout.bind(g) : (cb: () => void) => { NativePromise.resolve().then(cb); return 0; },
      clearTimeout: typeof g.clearTimeout === 'function' ? g.clearTimeout.bind(g) : () => undefined,
      setItem: g.Storage?.prototype.setItem,
      sendBeacon: typeof g.navigator?.sendBeacon === 'function' ? g.navigator.sendBeacon.bind(g.navigator) : undefined,
      console: {
        info: typeof g.console?.info === 'function' ? g.console.info.bind(g.console) : () => undefined,
        warn: typeof g.console?.warn === 'function' ? g.console.warn.bind(g.console) : () => undefined,
        table: typeof g.console?.table === 'function' ? g.console.table.bind(g.console) : undefined,
        groupCollapsed: typeof g.console?.groupCollapsed === 'function' ? g.console.groupCollapsed.bind(g.console) : undefined,
        groupEnd: typeof g.console?.groupEnd === 'function' ? g.console.groupEnd.bind(g.console) : undefined,
      },
    };
    // Identity: per-tab session (sessionStorage, pristine methods so we never record our own bookkeeping).
    const store = session && this.n.getItem && this.n.setItem
      ? { getItem: (k: string) => this.n.getItem!.call(session!, k), setItem: (k: string, v: string) => this.n.setItem!.call(session!, k, v) }
      : null;
    const sess = restoreSession(store);
    this.sessionId = sess.sessionId; this.sessionPersisted = sess.persisted;
    this.instance = instanceInfo(env, sess.loadIndex);
    let journeyParam: string | null = null;
    try { journeyParam = new URLSearchParams(g.location?.search ?? '').get('crosshairs-journey'); } catch { /* ignore */ }
    this.journeyId = validJourneyId(opts.journeyId) ?? validJourneyId(g.__CROSSHAIRS_JOURNEY__) ?? validJourneyId(journeyParam) ?? `auto-${this.sessionId.slice(2)}`;
    this.correlation = cleanCorrelation(opts.correlation);
    this.transport = new Transport({
      fetch: this.n.fetch, setTimeout: this.n.setTimeout, clearTimeout: this.n.clearTimeout, sendBeacon: this.n.sendBeacon,
      origin: this.instance.origin, env,
    });
    // Dev and SIT default to the same-origin dev middleware; UAT never gets a default sink.
    const devSink = opts.sinkUrl ?? (env === 'dev' ? '/__crosshairs' : undefined);
    if (devSink) this.transport.register({ name: 'dev', url: devSink, optIn: true, approvedBy: env === 'uat' ? undefined : 'default-dev-sit-profile' });
    for (const sc of opts.sinks ?? []) this.transport.register(sc as SinkConfig);
    for (const m of opts.manifests ?? []) {
      if (!this.registerManifest(m)) continue;
      // A remote's manifest passed by the host (the 0.5.0 setup): accepted, but the remote's own bundle replaces it.
      const id = typeof (m as any)?.mfe === 'string' ? (m as any).mfe : typeof (m as any)?.mfeId === 'string' ? (m as any).mfeId : null;
      if (id && id !== 'host' && this.manifests.get(id)?.role !== 'host' && this.bootRemoteManifests.size < MAX_REGISTERED_MFES) this.bootRemoteManifests.add(id);
    }
    if (this.bootRemoteManifests.size && this.consoleOn) {
      try { this.n.console.warn(`[crosshairs] boot() got remote manifests (${[...this.bootRemoteManifests].slice(0, 5).join(', ')}): each remote now registers its own manifest when it runs, and that copy replaces these. Pass only the host's own manifest.`); } catch { /* ignore */ }
    }
    this.bootManifestsDone = true;
  }

  // ------------------------------------------------------------------ boot / teardown

  private installed = false;

  /** Installs one method hook and records the seam's state (installed, skipped or unavailable) for hookCoverage. */
  private hook(owner: object | undefined | null, prop: string, name: string, make: (inner: Function) => Function): HookRecord | null {
    let rec: HookRecord | null = null;
    try { rec = installMethodHook(this.hooks, owner, prop, name, make); } catch (e) { this.safeCall('hook.install', () => { throw e; }); }
    this.seams.set(name, rec ? 'installed' : owner ? 'skipped' : 'unavailable');
    return rec;
  }

  private hookAccessor(owner: object | undefined | null, prop: string, name: string, onSet: (self: unknown, v: unknown) => void): HookRecord | null {
    let rec: HookRecord | null = null;
    try { rec = installAccessorHook(this.hooks, owner, prop, name, onSet); } catch (e) { this.safeCall('hook.install', () => { throw e; }); }
    this.seams.set(name, rec ? 'installed' : owner ? 'skipped' : 'unavailable');
    return rec;
  }

  private setSeam(name: string, to: SeamState): void {
    if (this.seams.get(name) === to) return;
    this.seams.set(name, to);
    if (this.seamTransitions.length < 50) this.seamTransitions.push({ seam: name, to, seq: this.seq });
  }

  install(): void {
    this.installed = true;
    if (this.zonePresent()) {
      this.bootPhase = 'late';
      this.limitations.add('Zone.js was already loaded at boot; Crosshairs booted after the pre-mount phase.');
    }
    if ([...this.mfes.values()].some((m) => m.mountCount > 0)) this.bootPhase = 'late';
    try { for (const k of Object.keys(g)) this.baselineGlobals.add(k); } catch { /* ignore */ }
    this.installStorageHooks();
    this.installCacheHooks();
    this.installEventHooks();
    this.installAsyncHooks();
    this.installMessagingHooks();
    this.installCssHooks();
    this.installRetentionHooks();
    for (const m of this.manifests.values()) for (const w of m.watchGlobals ?? []) this.watchGlobal(w);
    this.installErrorListeners();
    this.installLifecycleTriggers();
    if (this.opts.bridgeOrigins?.length) this.enableBridge(this.opts.bridgeOrigins);
    this.drainPendingStamps();
    if (!this.sessionPersisted) this.limitations.add('sessionStorage unavailable (partitioned, blocked or sandboxed): sessionId is per page load, not per tab.');
    if (!this.n.sendBeacon) this.limitations.add('navigator.sendBeacon unavailable: the end-of-session drain uses fetch keepalive and may be lost on unload.');
    this.lifecycle('boot', null, { note: `env=${this.env} phase=${this.bootPhase} runtime=${RUNTIME_VERSION}` });
    if (this.opts.autodetect !== false) this.detect();
    this.baselineBytes = estimateBytes(this.trail.toArray());
    this.healthStart = this.health('start');
    this.logHealthOnce('start', this.healthStart);
    if (this.opts.killSwitch?.url) {
      const url = this.opts.killSwitch.url; const t = this.opts.killSwitch.timeoutMs ?? 3000;
      void this.checkRemoteKillSwitch(url, t);
      // Mid-session kill without a redeploy: optional re-poll (never more often than every 30 s).
      const every = Number(this.opts.killSwitch.pollMs);
      if (Number.isFinite(every) && every > 0) {
        const tick = () => { if (this.bootStatus === 'killed') return; void this.checkRemoteKillSwitch(url, t); this.killPoll = this.n.setTimeout(tick, Math.max(30_000, every)); };
        this.killPoll = this.n.setTimeout(tick, Math.max(30_000, every));
      }
    }
  }

  // ------------------------------------------------------------------ Stage 1 safe rollout switch

  /**
   * Runtime enable switch (tech design §0 "Safe rollout mode"). While disabled every hook short-circuits on one
   * boolean check before allocating anything, nothing enters the ring buffer and no sink is called. Unlike kill(),
   * hooks stay installed so it can be turned back on. A killed collector can't be re-enabled.
   */
  setEnabled(on: boolean): boolean {
    if (this.bootStatus === 'killed') return false;
    this.active = on === true;
    return this.active;
  }
  get enabled(): boolean { return this.active; }

  // ------------------------------------------------------------------ kill switch

  /**
   * Platform kill switch: restores every hook, stops all sinks and marks the session `killed`. The collector
   * object stays reachable so `status()` can say why. Nothing is redeployed; MFE code keeps running unwrapped
   * because every wrapper passes straight through when the collector is inactive.
   */
  kill(reason = 'kill switch'): void {
    if (this.bootStatus === 'killed') return;
    this.killedReason = truncate(scrubString(String(reason)), 120);
    for (const rec of [...this.hooks].reverse()) { try { restoreHook(rec); this.setSeam(rec.name, 'restored'); } catch { /* ignore */ } }
    this.restoreWatchedGlobals();
    try { this.mo?.disconnect(); } catch { /* ignore */ }
    this.transport.disableAll('kill switch');
    this.bootStatus = 'killed';
    this.active = false;
    // Build-plugin output falls back to plain functions once these are gone: nothing is wrapped or stamped after a kill.
    for (const k of ['__CROSSHAIRS_WRAP__', '__CROSSHAIRS_WRAP_METHODS__', '__CROSSHAIRS_BIND__']) { try { delete g[k]; } catch { /* ignore */ } }
    try { this.n.console.warn(`[crosshairs] disabled by kill switch: ${this.killedReason}`); } catch { /* ignore */ }
  }

  private async checkRemoteKillSwitch(url: string, timeoutMs: number): Promise<void> {
    const f = this.n.fetch; if (!f) return;
    try {
      const res = await Promise.race([f(url, { cache: 'no-store' } as RequestInit), new Promise<null>((r) => this.n.setTimeout(() => r(null), timeoutMs))]);
      if (!res || !(res as Response).ok) return;
      const body = await (res as Response).json();
      // Untrusted input: only a literal boolean true disables; anything else is ignored.
      if (body && typeof body === 'object' && body.disabled === true) this.kill(typeof body.reason === 'string' ? `remote flag: ${body.reason}` : 'remote flag');
    } catch { /* unreachable flag never disables or blocks */ }
  }

  // ------------------------------------------------------------------ flush lifecycle triggers

  private hiddenEnded = false;

  private installLifecycleTriggers(): void {
    const add = this.n.winAddEventListener;
    if (!add) return;
    const f = this.opts.flush ?? {};
    if (f.onRouteChange !== false) {
      const onRoute = (how: string) => this.safe('route.change', () => this.routeChanged(how));
      add.call(g, 'popstate', () => onRoute('popstate'));
      add.call(g, 'hashchange', () => onRoute('hashchange'));
      const H = g.History?.prototype;
      for (const m of ['pushState', 'replaceState'] as const) {
        this.hook(H, m, `History.${m}`, (inner) => {
          const cx = this;
          return function (this: any, ...args: unknown[]) { const r = inner.apply(this, args); if (cx.active) onRoute(m); return r; };
        });
      }
    }
    if (f.onHidden !== false) {
      const doc = g.document;
      if (doc && this.n.addEventListener) {
        this.n.addEventListener.call(doc, 'visibilitychange', () => this.safe('lifecycle.visibility', () => {
          if (doc.visibilityState === 'hidden') this.endSession('visibilitychange');
          else if (doc.visibilityState === 'visible') this.hiddenEnded = false;
        }));
      }
      add.call(g, 'pagehide', () => this.safe('lifecycle.pagehide', () => this.endSession('pagehide')));
    }
  }

  private lastRoute: string | null = null;
  private routeChanged(how: string): void {
    let path = '';
    // urlPolicy parameterized-path-only: no query strings, and dynamic segments become :id (hash routes included).
    try { path = truncate(normalizeUrl(String(g.location?.pathname ?? '')) + (g.location?.hash ? '#' + normalizeUrl(String(g.location.hash).slice(1)) : ''), 120); } catch { /* ignore */ }
    if (path === this.lastRoute) return;
    this.lastRoute = path;
    this.routeEpoch++;
    this.safe('lifecycle.singletons', () => this.checkSingletons('route'));
    this.record({ kind: 'lifecycle', op: 'route', resource: null, mfe: null, epoch: null, offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'unknown', chainId: null, note: `${how} ${path}` });
    this.scheduleFlush('route');
  }

  private exporting = false;
  /**
   * Watermark export: runs synchronously inside the recording path (a burst of writes can't evict events
   * before they are exported) but only queues the payload; delivery stays async. Uses a light snapshot
   * (no checkpoint, no stylesheet sweep) so it costs one trail copy per `watermark` events.
   */
  private flushSync(reason: string): void {
    this.exporting = true;
    try {
      const snap = this.snapshot('snapshot', true);
      this.flushCount++; this.flushReasons[reason] = (this.flushReasons[reason] ?? 0) + 1;
      this.transport.enqueue('flush', snap, { id: `${snap.envelope.sessionId}:${snap.envelope.instance.instanceId}:${snap.seq}`, seq: snap.seq, eventCount: snap.trail.length });
    } finally { this.exporting = false; }
  }

  private scheduleFlush(reason: string): void {
    if (this.flushScheduled || !this.active || !this.transport.enabled().length) return;
    this.flushScheduled = true;
    this.n.setTimeout(() => { this.flushScheduled = false; void this.flush(reason); }, 0);
  }

  /**
   * End of session (pagehide, visibilitychange=hidden or an explicit call): emits the end health report and
   * makes a best-effort final drain. Never awaits the network, so it can't block unload or logout cleanup.
   */
  endSession(reason = 'explicit'): HealthReport | null {
    if (!this.installed) return null;
    if (reason === 'visibilitychange' && this.hiddenEnded) return this.healthEnd;
    this.hiddenEnded = true;
    let h: HealthReport | null = null;
    this.safe('lifecycle.end', () => {
      if (this.active) this.lifecycle('session-end', null, { note: reason });
      this.flushCount++; this.flushReasons[reason] = (this.flushReasons[reason] ?? 0) + 1;
      const snap = this.snapshot('end');
      if (this.active) this.transport.finalDrain('flush', snap);
      // The beaconed artifact can't know how its own delivery went; the in-memory end report does.
      h = this.health('end');
      this.healthEnd = h;
      this.logHealthOnce('end', h);
    });
    return h;
  }

  /**
   * Pre-auth-clear logout drain. Call before clearing auth state: flushes everything (bounded wait), then
   * rotates sessionId and clears user/session context (journey, correlation keys, trail, ledger, cards).
   * Never throws and never waits longer than `maxWaitMs`, so logout always proceeds.
   */
  async logout(opts: { maxWaitMs?: number } = {}): Promise<{ drained: boolean; previousSessionId: string; sessionId: string }> {
    const previousSessionId = this.sessionId;
    const fromHook = this.inBeforeLogout; // a logout started by a before-logout hook doesn't run the hooks again
    let drained = false;
    try {
      this.lifecycle('logout', null, { note: 'pre-auth-clear drain' });
      const wait = Number.isFinite(opts.maxWaitMs) ? Math.max(0, Math.min(5000, opts.maxWaitMs as number)) : 1500;
      // drained: every batch reached every enabled sink in time. A refused or dropped batch, a kill, no sink, or a timeout is false.
      let timer: unknown = null;
      try {
        drained = await Promise.race([this.flush('logout'), new Promise<boolean>((r) => { timer = this.n.setTimeout(() => r(false), wait); })]);
      } finally { if (timer != null) try { this.n.clearTimeout(timer as any); } catch { /* ignore */ } }
      this.healthEnd = this.health('end');
      this.logHealthOnce('end', this.healthEnd);
    } catch { drained = false; }
    // Plugins see the session one last time, after the drain and before it ends (onBeforeLogout).
    if (!fromHook && this.bootStatus !== 'killed') { this.inBeforeLogout = true; try { for (const fn of [...this.beforeLogoutHooks]) this.safe('plugin.beforeLogout', () => { fn(); }); } finally { this.inBeforeLogout = false; } }
    this.safe('logout.rotate', () => this.rotateSession());
    return { drained, previousSessionId, sessionId: this.sessionId };
  }

  private rotateSession(): void {
    this.sessionId = randomId('s');
    const store = this.n.session && this.n.setItem ? { getItem: () => null, setItem: (k: string, v: string) => this.n.setItem!.call(this.n.session!, k, v) } : null;
    this.sessionPersisted = writeSession(store, this.sessionId);
    this.instance = { ...this.instance, instanceId: randomId('i'), loadIndex: 1, startedAt: new Date().toISOString() };
    this.journeyId = `auto-${this.sessionId.slice(2)}`;
    this.correlation = {};
    this.trail.clear(); this.lastWriters.clear(); this.subKeyWriters.clear(); this.lastWrite.clear(); this.violations.clear();
    this.cards = { info: 0, yellow: 0, red: 0 }; this.redCards = []; this.flaggedWrites.clear(); this.chainReads.clear();
    this.incident = null; this.frozen = false; this.warnedFingerprints.clear();
    this.lastExportedSeq = this.seq; this.ringOverflow = 0; this.redactionFailures = 0; this.eventsTotal = 0; this.unknownTotal = 0; this.unknownByCause = {}; this.pendingCauses = []; this.unknownClassified = 0;
    this.flushCount = 0; this.flushReasons = {}; this.loggedBoundaries.clear(); this.healthEnd = null; this.hiddenEnded = false;
    this.lifecycle('session-start', null, { note: 'rotated after logout' });
    this.healthStart = this.health('start');
    this.logHealthOnce('start', this.healthStart);
  }

  // ------------------------------------------------------------------ identity

  envelope(): Envelope {
    return {
      sessionId: this.sessionId, journeyId: this.journeyId, seq: this.seq, instance: { ...this.instance },
      ...(Object.keys(this.correlation).length ? { correlation: { ...this.correlation } } : {}),
    };
  }

  /** Sets the journey id shared by the events and incidents that follow (e.g. a business flow or test name). */
  setJourney(journeyId: string): boolean {
    const j = validJourneyId(journeyId);
    if (!j) return false;
    this.journeyId = j;
    this.lifecycle('journey', null, { note: j });
    return true;
  }

  // ------------------------------------------------------------------ lifecycle hooks for plugins
  // A small, named set of points a plugin can hang off, so core never knows about any one plugin. Each hook only
  // signals: core does what it did before, whatever the hook does. A hook that throws is ignored (and noted in
  // instrumentationErrors); at most MAX_PLUGIN_HOOKS per point; plugin time isn't counted in the overhead budget.

  private beforeLogoutHooks: Array<() => void> = [];
  private inBeforeLogout = false;
  /**
   * Runs `fn` inside `logout()`, after the drain and right before the session ends, so a plugin can read the
   * session one last time (for example `snapshot()`). Core still ends the session after. At most 8 hooks; a hook
   * that throws is ignored. Returns false for a non-function or a full list.
   */
  onBeforeLogout(fn: () => void): boolean {
    if (typeof fn !== 'function' || this.beforeLogoutHooks.length >= MAX_PLUGIN_HOOKS) return false;
    this.beforeLogoutHooks.push(fn);
    return true;
  }

  private mfeRegisteredHooks: Array<(r: MfeRegistration) => void> = [];
  private registrationQueue: Array<{ r: MfeRegistration; key: string }> = [];
  private firingRegistrations = false;
  /**
   * Calls `fn({ mfe, ownerTeam, buildId, role, canary })` each time a manifest takes effect: an MFE's first
   * manifest, the remote's own copy replacing the one the host passed to boot(), a dev replacement, or a canary
   * build. A repeat or a rejected manifest calls nothing. Registrations already in force when `fn` is added are
   * replayed to it at once, so a plugin added late sees the same list as one added first. At most 8 hooks; a hook
   * that throws is ignored. Returns false for a non-function or a full list.
   */
  onMfeRegistered(fn: (r: MfeRegistration) => void): boolean {
    if (typeof fn !== 'function' || this.mfeRegisteredHooks.length >= MAX_PLUGIN_HOOKS) return false;
    this.mfeRegisteredHooks.push(fn);
    // Replay what is in force now, except what is still queued (that reaches every hook, this one included).
    const queued = new Set(this.registrationQueue.map((q) => q.key));
    const replay: MfeRegistration[] = [];
    for (const m of this.manifests.values()) replay.push(registration(m, false));
    for (const [k, m] of this.manifestsByBuild) if (this.manifests.get(m.mfe)?.buildId !== m.buildId && !!m.buildId && k === buildKey(m.mfe, m.buildId)) replay.push(registration(m, true));
    for (const r of replay) if (!queued.has(registrationKey(r))) this.safe('plugin.mfeRegistered', () => { fn(r); });
    return true;
  }

  /** Queues the registration for every hook; a hook that registers another manifest is told after this one. */
  private noteRegistered(m: CrosshairsManifest, canary: boolean): void {
    if (!this.mfeRegisteredHooks.length || this.bootStatus === 'killed') return;
    const r = registration(m, canary);
    this.registrationQueue.push({ r, key: registrationKey(r) });
    if (this.firingRegistrations) return;
    this.firingRegistrations = true;
    let fired = 0;
    try {
      while (this.registrationQueue.length) {
        const { r: next } = this.registrationQueue.shift()!;
        // A hook that keeps registering new manifests can't loop the page: the rest of the chain is dropped.
        if (++fired > MAX_REGISTERED_MFES) { this.registrationQueue.length = 0; this.manifestError('onMfeRegistered: a hook kept registering manifests; the rest of the chain was not signalled'); break; }
        for (const fn of [...this.mfeRegisteredHooks]) this.safe('plugin.mfeRegistered', () => { fn(next); });
      }
    } finally { this.firingRegistrations = false; }
  }

  setCorrelation(keys: Record<string, string>): void { this.correlation = { ...this.correlation, ...cleanCorrelation(keys) }; }

  // ------------------------------------------------------------------ attribution registry (build-time stamps)

  private drainPendingStamps(): void {
    const pending = g.__CROSSHAIRS_STAMPS__;
    const cx = this;
    try {
      Object.defineProperty(g, '__CROSSHAIRS_STAMPS__', { value: { push: (...xs: unknown[]) => { for (const x of xs) cx.registerStamp(x as StampInfo); return 0; } }, configurable: true, writable: true, enumerable: false });
    } catch { /* ignore */ }
    if (Array.isArray(pending)) for (const st of pending.slice(0, 500)) this.registerStamp(st);
  }

  /** Untrusted input from bundles: validated before use, never throws. */
  registerStamp(st: StampInfo, fromFnMeta = false): void {
    this.safe('stamp.register', () => {
      if (!st || typeof st !== 'object' || typeof st.mfe !== 'string' || !/^[A-Za-z0-9@/._-]{1,80}$/.test(st.mfe)) return;
      const sv = typeof st.sv === 'number' && Number.isInteger(st.sv) ? st.sv : 0;
      const pv = typeof st.pv === 'string' && /^\d+\.\d+\.\d+/.test(st.pv) ? st.pv.slice(0, 30) : null;
      const status: AttributionEntry['status'] = !ACCEPTED_STAMP_VERSIONS.includes(sv) ? 'unsupported' : sv === 0 ? 'legacy'
        : pv && compareVersions(pv, RUNTIME_VERSION.replace(/\.\d+$/, '.0')) < 0 ? 'stale' : 'ok';
      this.noteBuild(st.mfe, st.buildId);
      // The bundle's federation name (sent by the build plugin with its manifest): one MFE per name, first one wins.
      // One name per MFE and one MFE per name; never the host's id.
      const fn = (st as { federationName?: unknown }).federationName;
      if (typeof fn === 'string' && /^[A-Za-z0-9@/._-]{1,80}$/.test(fn) && fn !== st.mfe && !this.remoteNames.has(fn) && this.remoteNames.size < MAX_REGISTERED_MFES
        && ![...this.remoteNames.values()].includes(st.mfe) && st.mfe !== 'host' && this.manifests.get(st.mfe)?.role !== 'host') {
        this.remoteNames.set(fn, st.mfe);
        this.aliasRemote(fn, st.mfe);
      }
      const e = this.stamps.get(st.mfe);
      // Two different builds of one MFE in the same page (split or aliased singleton chunks): dualInstance.
      if (e && typeof st.buildId === 'string' && e.buildId && st.buildId.slice(0, 80) !== e.buildId && !this.dualInstanceMfes.has(st.mfe)) {
        this.dualInstanceMfes.add(st.mfe);
        this.lifecycle('dual-instance', st.mfe, { note: `${st.mfe} loaded from builds ${e.buildId} and ${st.buildId.slice(0, 80)}` });
      }
      if (e) { if (!fromFnMeta) e.modules++; return; }
      if (this.stamps.size >= MAX_REGISTERED_MFES) { this.ledgerDrops.mfes++; return; }
      this.stamps.set(st.mfe, {
        mfe: st.mfe, ownerTeam: typeof st.ownerTeam === 'string' ? st.ownerTeam.slice(0, 60) : null, buildId: typeof st.buildId === 'string' ? st.buildId.slice(0, 80) : null,
        pluginVersion: pv, stampVersion: sv, status, modules: fromFnMeta ? 0 : 1, firstSeenSeq: this.seq,
      });
      const ms = this.mfeState(st.mfe);
      if (!ms.ownerTeam && typeof st.ownerTeam === 'string') ms.ownerTeam = st.ownerTeam.slice(0, 60);
      if (!ms.buildId && typeof st.buildId === 'string') ms.buildId = st.buildId.slice(0, 80);
    });
  }

  private detect(): void {
    this.safe('autodetect', () => {
      for (const d of this.detector.scan(g, this.seq)) this.lifecycle('detected', null, { note: `${d.kind} ${d.name}${d.version ? '@' + d.version : ''}` });
    });
  }

  /** Deterministic teardown: restores pristine prototypes where we are still on top. */
  reset(): void {
    for (const rec of [...this.hooks].reverse()) { try { restoreHook(rec); } catch { /* ignore */ } }
    this.restoreWatchedGlobals();
    try { this.mo?.disconnect(); } catch { /* ignore */ }
    this.active = false;
    delete g.__CROSSHAIRS_WRAP__; delete g.__CROSSHAIRS_WRAP_METHODS__; delete g.__CROSSHAIRS_BIND__; delete g.__CROSSHAIRS_BOOT__;
    try { delete g.__CROSSHAIRS_STAMPS__; } catch { /* ignore */ }
    const mine = (v: unknown) => v === this || (v != null && v === (this as any).__facade);
    try { if (mine(g.__CROSSHAIRS__)) delete g.__CROSSHAIRS__; } catch { /* ignore */ }
    try { if (mine(g[HOST_KEY])) delete g[HOST_KEY]; } catch { /* ignore */ }
    try { delete g[INSTALLED]; } catch { g[INSTALLED] = undefined; }
    if (this.killPoll) { try { this.n.clearTimeout(this.killPoll); } catch { /* ignore */ } this.killPoll = null; }
  }

  private restoreWatchedGlobals(): void {
    for (const [name, desc] of this.watchedGlobals) {
      try {
        const value = this.globalValues.get(name);
        if (desc) Object.defineProperty(g, name, { ...desc, ...('value' in desc ? { value } : {}) });
        else { delete g[name]; if (value !== undefined) g[name] = value; }
      } catch { /* ignore */ }
    }
    this.watchedGlobals.clear();
  }

  // ------------------------------------------------------------------ manifests, adapters, lifecycle

  /**
   * Resource contract registry. Manifests are fetched JSON (untrusted): invalid ones are rejected with a reason
   * in `registries.contracts.errors`, malformed entries inside a valid one are dropped. Returns false on reject.
   */
  registerManifest(input: CrosshairsManifest): boolean {
    // Manifests are parsed from MFE-supplied objects: a throwing getter must never reach the caller.
    return this.safeCall('manifest.register', () => this.registerManifestUnsafe(input)) ?? false;
  }

  private registerManifestUnsafe(input: CrosshairsManifest): boolean {
    // Validation warnings are held until we know this isn't a repeat, so a repeat logs nothing.
    const warnings: string[] = [];
    const m = validateManifest(input, (e) => warnings.push(e));
    const flushWarnings = () => { for (const e of warnings) if (this.manifestErrors.length < 30) this.manifestErrors.push(e); };
    if (!m) { flushWarnings(); return false; }
    // The same manifest again (a build plugin and a runtime plugin both registering, a remote loaded twice) is a
    // silent success with no second effect: no error, no skew event, no new state. It is compared with what is in
    // force now: the MFE's current manifest for the same build, or after boot a canary entry for a build seen on this
    // page. An identical host manifest passes too (doctor reports it). A team that the build stamp
    // disagrees with is never a silent repeat: that check still runs and logs.
    const now = this.manifests.get(m.mfe);
    const same = now && (now.buildId ?? null) === (m.buildId ?? null) ? now
      : now && m.buildId && this.bootManifestsDone && this.seenBuilds.get(m.mfe)?.has(m.buildId) ? this.manifestsByBuild.get(buildKey(m.mfe, m.buildId)) : undefined;
    const stampTeam = this.stamps.get(m.mfe)?.ownerTeam;
    const trusted = !this.bootManifestsDone || !stampTeam || stampTeam === m.ownerTeam;
    if (same && trusted && canonicalJson(same) === canonicalJson(m)) {
      if (this.manifestRepeats.has(m.mfe) || this.manifestRepeats.size < MAX_REGISTERED_MFES) this.manifestRepeats.set(m.mfe, (this.manifestRepeats.get(m.mfe) ?? 0) + 1);
      // Watching is idempotent: this only picks up globals missed while the collector was off.
      if (this.installed && this.active) for (const w of same.watchGlobals ?? []) this.watchGlobal(w);
      return true;
    }
    flushWarnings();
    // Anything registered after boot may come from MFE code: it can't claim the host role or replace the host's manifest.
    if (this.bootManifestsDone) {
      const cur = this.manifests.get(m.mfe);
      if (cur?.role === 'host' || (m.mfe === 'host' && cur)) {
        if (this.manifestErrors.length < 30) this.manifestErrors.push(`${m.mfe}: the host's manifest is set at boot and can't be replaced at runtime`);
        return false;
      }
      if (m.role === 'host') {
        delete (m as { role?: string }).role;
        if (this.manifestErrors.length < 30) this.manifestErrors.push(`${m.mfe}: role "host" is accepted only from the host's boot options; registered as a remote`);
      }
      // A build stamp names the team that built the code; a runtime manifest can't claim another team for it.
      if (stampTeam && m.ownerTeam !== stampTeam) {
        this.manifestError(`${m.mfe}: ownerTeam "${m.ownerTeam}" does not match the build stamp ("${stampTeam}"); runtime registration ignored`);
        return false;
      }
      // A host-passed copy of a remote's manifest gives way once to the remote's own: same team as the build stamp
      // the remote's bundle noted, which is what the build plugin's registration sends first.
      // If the pinned build itself is on the page (its stamp was seen), another build is a canary, not a replacement.
      const pinnedRuns = !!cur?.buildId && cur.buildId !== m.buildId && !!this.seenBuilds.get(m.mfe)?.has(cur.buildId);
      // A build already registered as a canary keeps its first manifest: it goes to the canary rule below instead.
      const canaryHeld = !!m.buildId && m.buildId !== cur?.buildId && this.manifestsByBuild.has(buildKey(m.mfe, m.buildId));
      if (cur && this.bootRemoteManifests.has(m.mfe) && this.stamps.get(m.mfe)?.ownerTeam === m.ownerTeam && !pinnedRuns && !canaryHeld) {
        this.bootRemoteManifests.delete(m.mfe);
        const widened = JSON.stringify(cur.approved ?? null) !== JSON.stringify(m.approved ?? null);
        this.manifestError(`${m.mfe}: the remote's own manifest (build ${m.buildId ?? '(none)'}) replaced the copy the host passed to boot() (build ${cur.buildId ?? '(none)'})${widened ? ', with different approvals' : ''}`);
        this.manifests.delete(m.mfe);
        // The host's copy is no longer in force: drop its by-build entry too, so it isn't taken for a canary later.
        if (cur.buildId && cur.buildId !== m.buildId) this.manifestsByBuild.delete(buildKey(m.mfe, cur.buildId));
        return this.registerManifestUnsafe(m);
      }
      // Outside dev, a registered (mfe, buildId) is fixed for the page: a later registration can't swap another
      // MFE's contract or team, or opt itself into skew noop.
      const sameBuild = cur && (m.buildId ?? null) === (cur.buildId ?? null);
      if (cur && sameBuild && this.env !== 'dev') return this.refuseFixedBuild(m, cur);
      // A new buildId for an MFE that already has a manifest is a canary: accepted only for a build seen on this page,
      // and stored by (mfe, buildId) only. It never replaces the MFE's current manifest, team or buildId.
      if (cur && !sameBuild) {
        if (!m.buildId || !this.seenBuilds.get(m.mfe)?.has(m.buildId)) {
          this.manifestError(`${m.mfe}: buildId ${m.buildId ?? '(none)'} has not been seen on this page; runtime registration ignored`);
          return false;
        }
        // The same rule as the primary build: outside dev, the first manifest for a canary build stays for the page.
        const prior = this.manifestsByBuild.get(buildKey(m.mfe, m.buildId));
        if (prior && this.env !== 'dev') return this.refuseFixedBuild(m, prior);
        if (!prior && this.manifestsByBuild.size >= MAX_REGISTERED_MFES * 2) { this.ledgerDrops.mfes++; return false; }
        this.noteSkew(m);
        this.manifestsByBuild.set(buildKey(m.mfe, m.buildId), m);
        if (this.installed && this.active) for (const w of m.watchGlobals ?? []) this.watchGlobal(w);
        this.noteRegistered(m, true);
        return true;
      }
    }
    if (!this.manifests.has(m.mfe) && this.manifests.size >= MAX_REGISTERED_MFES) { this.ledgerDrops.mfes++; return false; }
    this.noteSkew(m);
    // Never evict another build's manifest to make room: a canary would then be judged by its MFE's main manifest.
    // At the cap the main build keeps no by-build entry, which is safe: lookups fall back to the main manifest.
    if (m.buildId) {
      const k = buildKey(m.mfe, m.buildId);
      if (this.manifestsByBuild.has(k) || this.manifestsByBuild.size < MAX_REGISTERED_MFES * 2) this.manifestsByBuild.set(k, m);
      else this.ledgerDrops.mfes++;
    }
    this.manifests.set(m.mfe, m);
    // A remote registers its manifest when its code first runs, after the runtime plugin described the remote at
    // container init: give that descriptor the team it couldn't know then (policy still comes from the manifest).
    const desc = this.remotes.get(m.mfe);
    if (desc && !desc.ownerTeam) desc.ownerTeam = m.ownerTeam;
    const st = this.mfeState(m.mfe);
    st.ownerTeam = m.ownerTeam;
    if (m.buildId) st.buildId = m.buildId;
    // A remote's manifest usually arrives after boot: start watching its declared globals then.
    if (this.installed && this.active) for (const w of m.watchGlobals ?? []) this.watchGlobal(w);
    this.noteRegistered(m, false);
    return true;
  }

  /** Outside dev a registered (mfe, buildId) is fixed for the page: logs why a later, different manifest is refused. */
  private refuseFixedBuild(m: CrosshairsManifest, prior: CrosshairsManifest): false {
    const contested = prior.ownerTeam !== m.ownerTeam || JSON.stringify(prior.approved ?? null) !== JSON.stringify(m.approved ?? null);
    this.manifestError(contested
      ? `${m.mfe}: manifest contested: a different manifest for build ${m.buildId ?? '(none)'} was already registered (team ${prior.ownerTeam}); the first one stays, check who registered it`
      : `${m.mfe}: manifest for build ${m.buildId ?? '(none)'} is already registered; runtime replacement ignored outside dev`);
    if (contested) this.manifestContested++;
    return false;
  }

  /** Adapter/resolver registry: same name + higher (or equal-but-new object) version swaps the adapter in. */
  registerAdapter(a: CrosshairsAdapter): boolean {
    if (!a || typeof a.name !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(a.name)) return false;
    for (const k of ['resolveOwner', 'resolveFromDom', 'summarizeFirstError'] as const) if (a[k] !== undefined && typeof a[k] !== 'function') return false;
    const i = this.adapters.findIndex((x) => x.name === a.name);
    if (i < 0) { this.adapters.push(a); return true; }
    const cur = this.adapters[i];
    if (a.version && (!cur.version || compareVersions(a.version, cur.version) > 0)) { this.adapters[i] = a; return true; }
    return false;
  }

  private mfeState(mfe: string): MfeState {
    let s = this.mfes.get(mfe);
    if (!s) {
      s = { mfe, ownerTeam: null, buildId: null, activeEpoch: null, mountCount: 0, lastEpoch: null };
      if (this.mfes.size < MAX_REGISTERED_MFES) this.mfes.set(mfe, s); else this.ledgerDrops.mfes++;
    }
    return s;
  }

  activeEpoch(mfe: string | null): number | null {
    return mfe ? this.mfes.get(mfe)?.activeEpoch ?? null : null;
  }

  /** Adapter lifecycle: starts a new mount epoch. Checkpoint. */
  mount(mfe: string, info?: { buildId?: string }): number {
    if (!this.active) return 0;
    const s = this.mfeState(mfe);
    // Overlapping mount of an already-mounted MFE (StrictMode double mount, concurrent teardown): ambiguous epochs.
    // The replaced epoch is tombstoned and checked like an unmount, so its handles are never orphaned.
    if (s.activeEpoch != null) {
      this.epochRaceUntil.set(mfe, this.n.now() + Math.max(this.graceFor(mfe), 1000));
      this.epochRaces++;
      this.endEpoch(mfe, s.activeEpoch);
    }
    const epoch = ++this.epochCounter;
    s.activeEpoch = epoch; s.lastEpoch = epoch; s.mountCount++;
    this.noteBuild(mfe, info?.buildId);
    if (info?.buildId && !s.buildId) s.buildId = info.buildId;
    this.lifecycle('mount', mfe, { epoch });
    this.checkpoint('mount');
    return epoch;
  }

  unmount(mfe: string, epoch?: number): void {
    if (!this.active) return;
    const s = this.mfeState(mfe);
    const ended = epoch ?? s.activeEpoch;
    if (epoch !== undefined && s.activeEpoch != null && s.activeEpoch !== epoch) { this.epochRaceUntil.set(mfe, this.n.now() + Math.max(this.graceFor(mfe), 1000)); this.epochRaces++; }
    if (epoch === undefined || s.activeEpoch === epoch) s.activeEpoch = null;
    if (ended != null && !this.tombstones.has(ended)) this.endEpoch(mfe, ended);
    this.lifecycle('unmount', mfe, { epoch: epoch ?? null });
    this.checkpoint('unmount');
  }

  /** Tombstones an epoch and schedules its class 1/3 teardown checks once T_grace has passed. */
  private endEpoch(mfe: string, ended: number): void {
    this.tombstones.set(ended, { mfe, ts: this.n.now() });
    if (this.tombstones.size > 200) this.tombstones.delete(this.tombstones.keys().next().value as number);
    // Pristine timer: never recorded, never attributed.
    this.n.setTimeout(() => this.safe('lifecycle.retention', () => this.afterTeardown(mfe, ended)), this.graceFor(mfe) + 1);
  }

  private lifecycle(op: string, mfe: string | null, extra: { epoch?: number | null; note?: string }): void {
    if (!this.active) return;
    this.safe('lifecycle', () => {
      this.record({
        kind: 'lifecycle', op, resource: mfe ? `mfe::${mfe}` : null, mfe, epoch: extra.epoch ?? null,
        offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none',
        attributionConfidence: mfe ? 'exact' : 'unknown', chainId: null, ...(extra.note ? { note: extra.note } : {}),
      });
    });
  }

  recordProfile(mfe: string, actualMs: number): void {
    if (typeof mfe !== 'string' || !Number.isFinite(actualMs)) return;
    // Page code can call this with any name: cap the number of profiled MFEs.
    if (!(mfe in this.profiler) && Object.keys(this.profiler).length >= MAX_REGISTERED_MFES) { this.ledgerDrops.mfes++; return; }
    const p = (this.profiler[mfe] ??= { commits: 0, actualMs: 0, maxMs: 0 });
    p.commits++; p.actualMs = Math.round((p.actualMs + actualMs) * 100) / 100; p.maxMs = Math.max(p.maxMs, Math.round(actualMs * 100) / 100);
  }

  // ------------------------------------------------------------------ context & attribution

  private newChain(): number { return ++this.chainCounter; }

  /** Chain id for the current task. Unwrapped entry points get one per task (cleared at the microtask checkpoint). */
  currentChain(): number {
    if (this.asyncParent?.chainId != null) return this.asyncParent.chainId;
    if (this.autoChain == null) {
      this.autoChain = this.newChain();
      const c = this.autoChain;
      this.n.queueMicrotask(() => { if (this.autoChain === c) this.autoChain = null; });
    }
    return this.autoChain;
  }

  private captureContext(via: string): AsyncCtx {
    const top = this.fnStack[this.fnStack.length - 1];
    if (top) {
      return { mfe: top.meta.mfe, epoch: top.epoch, component: this.stackComponent() ?? this.stackEnclosing() ?? null, symbol: top.fnId, chainId: this.currentChain(), via, routeEpoch: this.routeEpoch, file: top.meta.file, line: top.meta.line };
    }
    if (this.asyncParent) return { ...this.asyncParent, via };
    return { mfe: null, epoch: null, component: null, symbol: null, chainId: this.currentChain(), via, routeEpoch: this.routeEpoch };
  }

  private stackComponent(): string | null {
    for (let i = this.fnStack.length - 1; i >= 0; i--) {
      const m = this.fnStack[i].meta;
      if (m.kind === 'component') return m.symbol;
    }
    return null;
  }

  /**
   * Nearest enclosingComponent on the wrapped-call stack. A module-level helper (no enclosing component)
   * called from a component's handler still belongs to that handler's component: the handler's frame is
   * build-time metadata, so this stays exact.
   */
  private stackEnclosing(): string | null {
    for (let i = this.fnStack.length - 1; i >= 0; i--) {
      const c = this.fnStack[i].meta.enclosingComponent;
      if (c) return c;
    }
    return null;
  }

  /** The 5-step callingComponent fallback chain. Never guesses: no match -> null / 'unknown'. */
  resolve(): Attribution {
    const top = this.fnStack[this.fnStack.length - 1];
    let callingComponent: string | null = null;
    let source: AttributionSource = 'none';
    let conf: AttributionConfidence = 'unknown';
    let mfe: string | null = top?.meta.mfe ?? this.asyncParent?.mfe ?? null;
    let epoch: number | null = top ? top.epoch : this.asyncParent?.epoch ?? null;
    const comp = this.stackComponent();
    if (comp) { callingComponent = comp; source = 'fn-meta-stack'; conf = 'exact'; }
    else if (top && this.stackEnclosing()) { callingComponent = this.stackEnclosing(); source = 'fn-meta-enclosing'; conf = 'exact'; }
    else if (this.asyncParent?.component) { callingComponent = this.asyncParent.component; source = 'async-parent'; conf = this.asyncParent.expired ?? 'inherited'; }
    else {
      for (const a of this.adapters) {
        const r = this.safeCall('adapter.resolveOwner', () => a.resolveOwner?.() ?? null);
        if (r) { callingComponent = r.component; source = 'react-owner'; conf = 'recovered'; if (!mfe && r.mfe) mfe = r.mfe; break; }
      }
      if (!callingComponent) {
        const target = this.safeCall('event.target', () => (g.event && g.event.target) || null);
        if (target) {
          for (const a of this.adapters) {
            const r = this.safeCall('adapter.resolveFromDom', () => a.resolveFromDom?.(target) ?? null);
            if (r) { callingComponent = r.component; source = a.name === 'react' ? 'dom-fiber' : 'adapter-dom'; conf = 'recovered'; if (!mfe && r.mfe) mfe = r.mfe; break; }
          }
        }
      }
    }
    if (mfe && epoch == null && !top && !this.asyncParent) epoch = this.activeEpoch(mfe);
    // Ownership tiers (Stage 1): a build-stamped frame on the stack names its MFE exactly, even with no component;
    // a live continuation of that MFE inherits it. Only expiry (route or mount) downgrades to recovered.
    if (conf === 'unknown' && mfe) {
      if (top) { conf = 'exact'; source = 'fn-meta-stack'; }
      else if (this.asyncParent && !this.asyncParent.expired) { conf = 'inherited'; source = 'async-parent'; }
    }
    // A continuation that outlived its route or mount keeps its owner but no longer claims inherited/exact.
    if (!top && this.asyncParent?.expired && mfe && (conf === 'unknown' || conf === 'inherited')) conf = this.asyncParent.expired;
    // Stage 1 sync rule: exact needs the MFE's current mount epoch. Once it has mounted and unmounted, a frame that runs
    // past T_grace (a leaked listener or callback) is recovered. Before the first mount (module init, bootstrap) it stays exact.
    if (top?.stale && conf === 'exact') conf = 'recovered';
    if (top && mfe && conf === 'exact') {
      const st = this.mfes.get(mfe);
      if (st && st.mountCount > 0 && st.activeEpoch == null) {
        const tomb = st.lastEpoch != null ? this.tombstones.get(st.lastEpoch) : undefined;
        if (!tomb || this.n.now() - tomb.ts > this.graceFor(mfe)) conf = 'recovered';
      }
    }
    return {
      mfe, epoch, offendingSymbol: top?.fnId ?? null, enclosingComponent: top?.meta.enclosingComponent ?? null,
      callingComponent, attributionSource: source, attributionConfidence: conf, chainId: this.currentChain(),
      ...(top ? { offendingFile: top.meta.file, offendingLine: top.meta.line } : {}),
    };
  }

  /** Runs `fn` with an inherited context (used by adapters around async framework bootstraps). */
  runWith<T>(ctx: { mfe: string; component?: string | null; epoch?: number | null }, fn: () => T): T {
    const prev = this.asyncParent; const prevStack = this.fnStack;
    this.asyncParent = { mfe: ctx.mfe, component: ctx.component ?? null, epoch: ctx.epoch ?? this.activeEpoch(ctx.mfe), symbol: null, chainId: this.currentChain(), via: 'adapter-scope' };
    this.fnStack = [];
    try { return fn(); } finally { this.asyncParent = prev; this.fnStack = prevStack; }
  }

  /**
   * Stage 1 invalidation (tech design §1): a continuation scheduled in route epoch R or mount epoch E runs as
   * 'inherited' only while both are current, or within T_grace after its MFE unmounted. Past that it is
   * 'recovered' while the unmounted epoch's tombstone is retained (leak evidence) and 'unknown' after.
   * A manifest with crossRouteRetention keeps route-spanning work inherited (persistent shell MFEs).
   */
  private continuationContext(parent: AsyncCtx): AsyncCtx {
    if (!parent.mfe || parent.expired) return parent;
    let expired: AsyncCtx['expired'];
    const now = this.n.now();
    if (parent.epoch != null && this.activeEpoch(parent.mfe) !== parent.epoch && (this.mfes.get(parent.mfe)?.mountCount ?? 0) > 0) {
      const tomb = this.tombstones.get(parent.epoch);
      if (!tomb) expired = 'unknown';
      else if (now - tomb.ts > this.graceFor(parent.mfe)) expired = now - tomb.ts <= TOMBSTONE_RETENTION_MS ? 'recovered' : 'unknown';
    }
    if (!expired && parent.routeEpoch != null && parent.routeEpoch < this.routeEpoch && !this.manifestFor(parent.mfe)?.crossRouteRetention) expired = 'recovered';
    return expired ? { ...parent, expired } : parent;
  }

  private graceFor(mfe: string | null): number {
    const g2 = mfe ? this.manifestFor(mfe)?.lifecycle?.teardownGraceMs : undefined;
    return typeof g2 === 'number' && g2 >= 0 ? Math.min(g2, 10_000) : this.teardownGraceMs;
  }

  /** Wraps a callback so it runs with the scheduling context (async-parent). */
  bindContext<F extends Function>(cb: F, via = 'bind'): F {
    if (typeof cb !== 'function' || !this.active) return cb;
    const parent = this.captureContext(via);
    const self = this;
    const wrapped = function (this: unknown) {
      const prev = self.asyncParent; const prevStack = self.fnStack; const prevAuto = self.autoChain;
      self.asyncParent = self.active ? self.continuationContext(parent) : parent; self.fnStack = []; self.autoChain = null;
      try { return cb.apply(this, arguments as any); }
      catch (e) { self.tagError(e); throw e; }
      finally { self.asyncParent = prev; self.fnStack = prevStack; self.autoChain = prevAuto; }
    };
    return wrapped as unknown as F;
  }

  private tagError(e: unknown): void {
    if (!e || typeof e !== 'object' || this.errorTags.has(e)) return;
    this.safe('error.tag', () => { this.errorTags.set(e as object, { chainId: this.currentChain(), attribution: this.resolve() }); });
  }

  // ------------------------------------------------------------------ fnMeta wrappers (called by build-plugin output)

  wrapFn<F extends Function>(fn: F, meta: FnMeta): F {
    if (typeof fn !== 'function' || this.bootStatus === 'killed') return fn;
    if ((fn as any)[FN_META] && (fn as any).__crosshairsWrapped) return fn;
    const self = this;
    const fnId = id.fn(meta.mfe, meta.file, meta.symbol);
    if (!this.stamps.has(meta.mfe)) this.registerStamp({ mfe: meta.mfe, ownerTeam: meta.ownerTeam, buildId: meta.buildId, sv: meta.sv, pv: meta.pv }, true);
    if (meta.buildId) {
      this.noteBuild(meta.mfe, meta.buildId);
      if (!this.fnBuildIds.has(meta.mfe)) this.fnBuildIds.set(meta.mfe, meta.buildId);
      const st = this.mfeState(meta.mfe); if (!st.buildId) st.buildId = meta.buildId; if (meta.ownerTeam && !st.ownerTeam) st.ownerTeam = meta.ownerTeam;
    }
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (!self.active) return new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args);
      const top = self.fnStack[self.fnStack.length - 1];
      let stale = false;
      let epoch = top && top.meta.mfe === meta.mfe ? top.epoch
        : self.asyncParent && self.asyncParent.mfe === meta.mfe ? self.asyncParent.epoch
        : self.activeEpoch(meta.mfe);
      // Called from the platform (no parent frame): if this function is a listener that was registered only in
      // epochs that have since ended, it leaked across a remount. It belongs to that epoch, not the live one.
      if (!top && !self.asyncParent && epoch != null) {
        const hs = self.listenerHandles.get(wrapped);
        if (hs) {
          const own = hs.filter((h) => h.mfe === meta.mfe && !h.disposed);
          if (own.length && !own.some((h) => h.epoch === epoch)) { epoch = own[own.length - 1].epoch; stale = true; }
        }
      }
      // Recursion budget: past maxStackDepth the call runs untracked (counted, never blocked).
      if (self.fnStack.length >= self.maxStackDepth) { self.stackOverflowSkips++; return new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args); }
      const frame: Frame = { meta, fnId, epoch, args, events: [] };
      if (stale) frame.stale = true;
      self.fnStack.push(frame);
      let ok = false; let ret: unknown;
      try {
        ret = new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args);
        ok = true;
        return ret;
      } catch (e) {
        self.tagError(e);
        throw e;
      } finally {
        const i = self.fnStack.lastIndexOf(frame);
        if (i >= 0) self.fnStack.length = i;
        if (ok && frame.events.length) {
          self.safe('fn.return', () => { const r = previewValue(null, ret); for (const ev of frame.events) ev.ret = r; });
        }
      }
    };
    try { Object.defineProperty(wrapped, 'name', { value: fn.name, configurable: true }); } catch { /* ignore */ }
    try { Object.defineProperty(wrapped, 'length', { value: fn.length, configurable: true }); } catch { /* ignore */ }
    for (const k of Object.keys(fn)) { try { (wrapped as any)[k] = (fn as any)[k]; } catch { /* ignore */ } }
    try { if (fn.prototype) wrapped.prototype = fn.prototype; } catch { /* ignore */ }
    Object.defineProperty(wrapped, FN_META, { value: meta, configurable: true });
    Object.defineProperty(wrapped, '__crosshairsWrapped', { value: true });
    try { Object.defineProperty(fn, FN_META, { value: meta, configurable: true }); } catch { /* frozen */ }
    return wrapped as unknown as F;
  }

  wrapMethods(Cls: any, metas: Record<string, FnMeta>): void {
    try { if (!Cls || !Cls.prototype) return; } catch { return; }
    for (const [name, meta] of Object.entries(metas)) {
      // A frozen or non-configurable prototype keeps its own method: never throw into the MFE's module evaluation.
      try {
        const d = Object.getOwnPropertyDescriptor(Cls.prototype, name);
        if (!d || typeof d.value !== 'function') continue;
        Object.defineProperty(Cls.prototype, name, { ...d, value: this.wrapFn(d.value, meta) });
      } catch (e) { this.safe('wrapMethods', () => { throw e; }); }
    }
  }

  // ------------------------------------------------------------------ recording core

  private safe(hook: string, fn: () => void): void {
    const t0 = this.n.now();
    try {
      if (this.faults.has(hook) || this.faults.has(hook.split('.')[0])) throw new Error(`injected collector fault in ${hook}`);
      fn();
    } catch (e) {
      if (this.instrumentationErrors.length < 50) {
        this.instrumentationErrors.push({ hook, message: truncate(scrubString(errorText(e))), seq: this.seq });
      }
      this.noteFault(hook);
    } finally {
      if (!hook.startsWith('plugin.')) this.hookCalls++;
      // Budgets measure what hooks add to the app's own calls; collector maintenance (checkpoints, error
      // freeze, snapshots, session end) runs off the hot path and is not a hook sample.
      if (!MAINTENANCE.test(hook)) {
        this.latencies.push(this.n.now() - t0);
        if (this.latencies.length > 512) this.latencies.splice(0, this.latencies.length - 512);
      }
    }
  }

  /** Per-family circuit breaker: a seam family that keeps faulting is restored (state 'tripped') for the rest of the session. */
  private noteFault(hook: string): void {
    const fam = hook.split('.')[0];
    if (!SEAM_FAMILIES[fam] || this.trippedFamilies.has(fam)) return;
    this.familyFaults[fam] = (this.familyFaults[fam] ?? 0) + 1;
    if (this.familyFaults[fam] < TRIP_AFTER_FAULTS) return;
    this.trippedFamilies.add(fam);
    for (const rec of this.hooks) {
      if (!SEAM_FAMILIES[fam].test(rec.name)) continue;
      try { restoreHook(rec); (rec as { state: string }).state = 'tripped'; this.setSeam(rec.name, 'tripped'); } catch { /* ignore */ }
    }
    this.limitations.add(`Seam family "${fam}" tripped after ${TRIP_AFTER_FAULTS} collector faults and was restored for the rest of the session.`);
  }

  /** Drops expired coalescing windows (never resets live counters); oldest first if still over the cap. */
  private pruneCoalesce(now: number): void {
    for (const [k, w] of this.coalesceWindow) if (now - w.start >= 1000) this.coalesceWindow.delete(k);
    while (this.coalesceWindow.size > 2000) this.coalesceWindow.delete(this.coalesceWindow.keys().next().value as string);
  }

  private safeCall<T>(hook: string, fn: () => T): T | null {
    try { return fn(); } catch (e) {
      if (this.instrumentationErrors.length < 50) this.instrumentationErrors.push({ hook, message: truncate(errorText(e)), seq: this.seq });
      return null;
    }
  }

  private record(ev: Omit<TrailEvent, 'seq' | 't'>): TrailEvent {
    const now = this.n.now();
    // Storm coalescing: identical events (kind, op, resource, MFE) beyond coalescePerSecond in one second fold into
    // the last one kept, so a resize/rAF loop can't evict rare events from the 512 slots.
    if (this.coalescePerSecond > 0 && ev.kind !== 'lifecycle' && ev.kind !== 'error') {
      // Two budgets: per resource, and per (kind, op, MFE) family so a storm over distinct keys is folded too.
      for (const key of [`${ev.kind}|${ev.op}|${ev.resource ?? ''}|${ev.mfe ?? ''}`, `F|${ev.kind}|${ev.op}|${ev.mfe ?? ''}`]) {
        const budget = key.startsWith('F|') ? this.coalescePerSecond * 4 : this.coalescePerSecond;
        const w = this.coalesceWindow.get(key);
        if (w && now - w.start < 1000) {
          if (w.count >= budget) {
            // Fold only into an event from the same source (resource, MFE, function). Anything else keeps its own
            // attribution: violations, ledger and fingerprints are built from the returned event.
            if (w.last && w.last.resource === ev.resource && w.last.mfe === ev.mfe && (w.last.offendingSymbol ?? null) === (ev.offendingSymbol ?? null) && (w.last.offendingLine ?? null) === (ev.offendingLine ?? null)) {
              w.last.coalesced = (w.last.coalesced ?? 0) + 1; this.coalescedTotal++; return w.last;
            }
            if (key.startsWith('F|')) {
              // Family budget spent by a storm over other keys: return this event unrecorded (no ring slot) so the
              // caller still attributes it correctly, and count it as coalesced.
              const ghost = { seq: ++this.seq, t: Math.round(now * 1000) / 1000, ...ev, coalesced: 1 } as TrailEvent;
              if (this.routeEpoch) ghost.routeEpoch = this.routeEpoch;
              this.coalescedTotal++;
              return ghost;
            }
          }
          w.count++;
        } else {
          if (this.coalesceWindow.size > 2000) this.pruneCoalesce(now);
          this.coalesceWindow.set(key, { start: now, count: 1, last: null as unknown as TrailEvent });
        }
      }
    }
    const full = { seq: ++this.seq, t: Math.round(now * 1000) / 1000, ...ev } as TrailEvent;
    if (this.routeEpoch) full.routeEpoch = this.routeEpoch;
    if (full.kind === 'css' && this.sheetRootKind !== 'document' && !full.rootKind) full.rootKind = this.sheetRootKind;
    if (this.coalescePerSecond > 0 && ev.kind !== 'lifecycle' && ev.kind !== 'error') {
      const w = this.coalesceWindow.get(`${ev.kind}|${ev.op}|${ev.resource ?? ''}|${ev.mfe ?? ''}`);
      if (w) w.last = full;
      const f = this.coalesceWindow.get(`F|${ev.kind}|${ev.op}|${ev.mfe ?? ''}`);
      if (f) f.last = full;
    }
    // attributionUnknown is measured over the surfaces governance depends on (state writes/reads, CSS,
    // CustomEvents, errors). Remote handshakes and message sends are bookkeeping, not attribution evidence.
    if (full.kind !== 'lifecycle' && full.kind !== 'instrumentation') {
      const counted = GOVERNANCE_KINDS.has(full.kind);
      if (counted) this.eventsTotal++;
      if (full.attributionConfidence === 'unknown') {
        const quick = this.quickCause(full, counted);
        if (counted) this.unknownTotal++;
        if (quick) { full.unknownCause = quick; if (counted) this.unknownByCause[quick] = (this.unknownByCause[quick] ?? 0) + 1; }
        // Capturing an Error is cheap; formatting its stack is not. Classification reads the stack later,
        // off the hot path (at snapshot or health time).
        else if (counted) this.pendingCauses.push({ ev: full, err: new Error() });
      }
    }
    const evicted = this.trail.push(full);
    // An evicted event is only lost if no export (flush, snapshot, download) included it.
    if (evicted && evicted.seq > this.lastExportedSeq) this.ringOverflow++;
    if (this.seq - this.lastExportedSeq >= this.watermark && !this.exporting && this.transport.enabled().length) this.flushSync('watermark');
    const top = this.fnStack[this.fnStack.length - 1];
    if (top && ev.kind !== 'lifecycle') {
      top.events.push(full);
      if (!top.argsPreview) top.argsPreview = top.args.slice(0, 4).map((a) => previewValue(null, a));
      full.args = top.argsPreview;
    }
    return full;
  }

  /**
   * Why an event is attributed 'unknown'. Only runs on the unknown path and at most UNKNOWN_CLASSIFY_LIMIT times
   * (an Error stack costs tens of microseconds); later unknowns are 'unclassified'.
   */
  private pendingCauses: Array<{ ev: TrailEvent; err: Error }> = [];

  /** Causes known without a stack (synchronous, cheap). null = needs the stack. */
  private quickCause(ev: TrailEvent, counted = true): UnknownCause | null {
    if (ev.isolatedFrame) return 'bridge-frame';
    if (ev.kind === 'css') return 'unattributed-stylesheet';
    if (ev.note?.startsWith('detected at checkpoint')) return 'checkpoint-diff';
    try { const Z = g.Zone; if (Z && Z.currentTask && Z.current && Z.current.name !== '<root>') return 'zone'; } catch { /* ignore */ }
    if (!counted) return null;
    if (this.unknownClassified >= UNKNOWN_CLASSIFY_LIMIT) return 'unclassified';
    this.unknownClassified++;
    return null;
  }

  private resolvePendingCauses(): void {
    const pending = this.pendingCauses; this.pendingCauses = [];
    for (const { ev, err } of pending) {
      const cause = this.classifyUnknown(err);
      ev.unknownCause = cause;
      this.unknownByCause[cause] = (this.unknownByCause[cause] ?? 0) + 1;
    }
  }

  private classifyUnknown(err: Error): UnknownCause {
    try {
      const stack = String(err.stack ?? '');
      const urls = [...stack.matchAll(/(https?:\/\/[^\s)'"]+?)(?::\d+){1,2}\)?$/gm)].map((m) => m[1]).slice(0, 30);
      const here = String(g.location?.origin ?? '');
      for (const u of urls) {
        for (const [mfe, d] of this.remotes) {
          let base = ''; try { base = new URL('.', d.entryUrl).href; } catch { continue; }
          if (u.startsWith(base) && base !== here + '/') return this.stamps.has(mfe) ? 'async-boundary' : 'untagged-mfe';
        }
      }
      if (urls.some((u) => { try { return new URL(u).origin !== here; } catch { return false; } })) return 'third-party-script';
      return 'async-boundary';
    } catch { return 'unclassified'; }
  }

  /**
   * Manifest lookup scoped by (mfeId, buildId): during a canary or blue/green deploy two builds of one MFE can be
   * live, each with its own manifest. Falls back to the newest manifest registered for the MFE.
   */
  private manifestFor(mfe: string | null, buildId?: string | null): CrosshairsManifest | undefined {
    if (!mfe) return undefined;
    const b = buildId ?? this.buildOf(mfe);
    return (b ? this.manifestsByBuild.get(buildKey(mfe, b)) : undefined) ?? this.manifests.get(mfe);
  }
  private manifestsByBuild = new Map<string, CrosshairsManifest>();

  private declared(mfe: string, resource: string, mode: 'read' | 'write'): boolean {
    const m = this.manifestFor(mfe);
    if (!m) return false;
    // Window globals (incident class 2): an MFE's own manifest is a request, never an approval. Only the host's
    // default allowlist, the host's own manifest, or a CI-approved host grant clears the access (no self-authorization).
    if (resource.startsWith('win::') && m.role !== 'host' && !this.isHostMfe(mfe)) {
      if (this.hostPolicy.hostAllows(resource)) return true;
      if (!this.granted(mfe, resource, mode)) return false;
      // A grant counts only while the manifest declares the global; in shadow mode (the default) it still counts.
      return this.requested(m, resource, mode) || !this.hostPolicy.requireDeclaration;
    }
    return this.requested(m, resource, mode);
  }

  private granted(mfe: string, resource: string, mode: 'read' | 'write'): boolean {
    return this.hostPolicy.decision(mfe, resource, mode) === 'approved'
      || (mode === 'read' && this.hostPolicy.decision(mfe, resource, 'write') === 'approved');
  }

  /** Shadow mode: a remote uses a host grant for a window global its manifest doesn't declare (or archived). */
  private dormant(mfe: string, resource: string, mode: 'read' | 'write'): boolean {
    if (!resource.startsWith('win::') || this.hostPolicy.requireDeclaration) return false;
    const m = this.manifestFor(mfe);
    if (!m || m.role === 'host' || this.isHostMfe(mfe) || this.hostPolicy.hostAllows(resource)) return false;
    // Declared first: a declared global (the common case) skips the second scan of the host's grants.
    return !this.requested(m, resource, mode) && this.granted(mfe, resource, mode);
  }

  /** What the MFE's manifest asks for (approved.* for storage/cache/CSS/events; globals.* and requestedPermissions for window globals). */
  private requested(m: CrosshairsManifest, resource: string, mode: 'read' | 'write'): boolean {
    return manifestRequests(m, resource, mode);
  }

  private isHostMfe(mfe: string | null): boolean {
    if (!mfe) return false;
    const m = this.manifests.get(mfe);
    if (m?.role === 'host') return true;
    return mfe === 'host' && ![...this.manifests.values()].some((x) => x.role === 'host');
  }

  /** Stage 1 governance.approvalState for an access by `mfe` (never part of ruleId or the fingerprint). */
  private approvalOf(mfe: string | null, resource: string, mode: 'read' | 'write'): { state: Violation['approvalState']; decision: Violation['hostDecision'] } {
    const m = mfe ? this.manifestFor(mfe) : undefined;
    if (!m) return { state: 'unmanifested', decision: null };
    const d = this.hostPolicy.decision(mfe!, resource, mode);
    if (d === 'denied' || d === 'revoked') return { state: 'host-default', decision: d };
    if (this.hostPolicy.anyApproved(mfe!, resource)) return { state: 'approved-partial', decision: null };
    if (this.requested(m, resource, mode)) return { state: 'pending-review', decision: null };
    return { state: 'host-default', decision: null };
  }

  private multiWriter(resource: string): boolean {
    for (const m of this.manifests.values()) if ((m.multiWriter ?? []).some((p) => matchResource(p, resource))) return true;
    return false;
  }

  private addViolation(ev: TrailEvent, v0: Omit<Violation, 'seq' | 't' | 'mfe' | 'ownerTeam' | 'buildId' | 'offendingSymbol' | 'enclosingComponent' | 'callingComponent' | 'attributionConfidence'>): Violation {
    let v = v0;
    const st = ev.mfe ? this.mfes.get(ev.mfe) : undefined;
    const full: Violation = {
      seq: ev.seq, t: ev.t, mfe: ev.mfe, ownerTeam: st?.ownerTeam ?? this.manifestFor(ev.mfe)?.ownerTeam ?? null,
      buildId: st?.buildId ?? null, offendingSymbol: ev.offendingSymbol, enclosingComponent: ev.enclosingComponent,
      callingComponent: ev.callingComponent, attributionConfidence: ev.attributionConfidence,
      ...(ev.offendingFile != null ? { offendingFile: ev.offendingFile, offendingLine: ev.offendingLine ?? null } : {}),
      ...v,
    };
    // A window global that is only awaiting host review (or written by nobody we can name) stays Info:
    // the rule's configured tier applies to accesses nobody asked for.
    full.card = v.rule === 'undeclared-write' && v.card === 'info' ? 'info' : this.policy.card(v.rule, v.card);
    // A causal-chain record sits on the victim's error, but the finding belongs to the writer that caused it.
    const writer = v.rule === 'causal-chain' && v.previousWriter ? v.previousWriter : ev.mfe;
    // Major schema skew: this MFE's ruleset is noop (never blocks, never throws). Secret redaction findings stay on.
    if (writer && this.skewed(writer) && v.rule !== 'secret-write') { this.skewSuppressed++; return full; }
    this.safe('stage1.annotate', () => this.annotateStage1(full, ev, writer, v0.rule === 'undeclared-read' || (v0.rule === 'dormant-grant' && ev.op === 'read') ? 'read' : 'write'));
    full.fingerprint = fingerprint({ rule: v.rule, resource: v.resource, writer, subKey: v.subKey ?? null });
    full.policyMode = this.policy.mode(v.rule, this.env);
    const writerTeam = writer === ev.mfe ? full.ownerTeam : this.mfes.get(writer ?? '')?.ownerTeam ?? this.manifestFor(writer)?.ownerTeam ?? null;
    const esc = this.manifestFor(writer)?.escalation?.owner;
    full.escalationOwner = this.policy.escalationOwner(v.rule, esc ?? writerTeam);
    v = { ...v, card: full.card };
    if (full.policyMode !== 'observe' && !this.warnedFingerprints.has(full.fingerprint) && this.consoleOn && this.warnedFingerprints.size < 100) {
      this.warnedFingerprints.add(full.fingerprint);
      const by = writer !== ev.mfe ? `${writer} (${full.escalationOwner ?? '?'}), crashing ${ev.mfe ?? 'unattributed'}` : `${ev.mfe ?? 'unattributed'}${full.ownerTeam ? ` (${full.ownerTeam})` : ''}`;
      try { this.n.console.warn(`[crosshairs] ${full.card.toUpperCase()} ${v.rule} on ${truncate(v.resource, 80)} by ${by} · ${full.fingerprint}`); } catch { /* ignore */ }
    }
    const list = this.violations.get(v.resource);
    if (list) { if (list.length < VIOLATIONS_PER_RESOURCE) list.push(full); } // sticky: first N kept for the session
    else if (this.violations.size < MAX_VIOLATION_RESOURCES) this.violations.set(v.resource, [full]);
    else this.ledgerDrops.violations++; // findings are sticky: new resources past the cap are counted, not stored
    if (v.card === 'red') {
      if (full.enforceable !== false) this.cards.red++;
      if (this.redCards.length < 20) this.redCards.push(full);
    } else this.cards[v.card]++;
    const rank = { info: 1, yellow: 2, red: 3 } as const;
    if (!ev.card || rank[v.card] > rank[ev.card]) { ev.card = v.card; ev.rule = v.rule; }
    if (v.card !== 'info') {
      this.flaggedWrites.set(ev.seq, full);
      if (this.flaggedWrites.size > 300) this.flaggedWrites.delete(this.flaggedWrites.keys().next().value as number);
    }
    return full;
  }

  /** Stage 1 artifact inputs (tech design §1–2), recorded once per violation; no values. */
  private annotateStage1(full: Violation, ev: TrailEvent, writer: string | null, mode: 'read' | 'write'): void {
    full.sinkKind = full.sinkKind ?? sinkKindOf(ev, full.rule);
    full.routeEpoch = ev.routeEpoch ?? this.routeEpoch;
    if (full.epoch === undefined) full.epoch = ev.epoch ?? null;
    full.rootKind = ev.rootKind ?? 'document';
    const now = this.n.now();
    const race = writer ? (this.epochRaceUntil.get(writer) ?? 0) >= now : false;
    if (race || ev.epochRace) full.epochRace = true;
    if (writer && this.dualInstanceMfes.has(writer)) full.dualInstance = true;
    full.hookTiming = this.bootPhase === 'pre-mount' ? 'pre-host' : 'post-host';
    const m = this.manifestFor(writer);
    full.manifestVersion = m ? m.schemaVersion ?? '1.0.0' : null;
    const seam = ev.seamReason ?? (ev.unknownCause === 'third-party-script' ? 'third-party-vendor' : ev.unknownCause === 'untagged-mfe' ? 'uninstrumented-esm'
      : (full.attributionConfidence === 'recovered' || full.attributionConfidence === 'unknown') && ev.attributionSource === 'async-parent' ? 'epoch-expired'
      : writer && !m ? 'missing-manifest' : undefined);
    if (seam) full.seamReason = seam;
    // Fix location: build-time stamps replace runtime source maps (ADR-0001 D14).
    const stamped = writer ? this.stamps.get(writer) : undefined;
    const ownFile = full.fixFile ?? (writer === ev.mfe ? ev.offendingFile : null);
    full.sourceMapStatus = ownFile ? 'resolved' : stamped ? 'partial-fleet' : 'unavailable';
    full.mapOrigin = ownFile ? (this.isHostMfe(writer) ? 'local' : 'remote-artifact') : 'none';
    const ap = this.approvalOf(writer, full.resource, mode);
    full.approvalState = ap.state;
    if (ap.decision) full.hostDecision = ap.decision;
    full.policyVersion = this.hostPolicy.version;
    // The sha256 artifact fingerprint is computed off the hot path (snapshot/export), not here.
  }

  /** Shared classification for every mutation on a shared-space resource. */
  private onWrite(kind: TrailEvent['kind'], op: string, resource: string, beforeRaw: unknown, afterRaw: unknown, keyForSecrets: string): TrailEvent {
    const a = this.resolve();
    let before: string; let after: string;
    const pv = this.payloadPolicy === 'keys-and-types-only' ? shapePreview : previewValue;
    try { before = pv(keyForSecrets, beforeRaw); after = pv(keyForSecrets, afterRaw); }
    catch (e) { this.redactionFailures++; throw e; }
    const ev = this.record({ kind, op, resource, ...a, before, after });
    const subKeys = changedSubKeys(beforeRaw, afterRaw);
    const mfe = a.mfe;
    // Red: sensitive key written into shared window / Web Storage (value never logged).
    if ((kind === 'storage' || kind === 'win') && op !== 'remove' && op !== 'clear' && isSensitiveKey(keyForSecrets)) {
      this.addViolation(ev, { card: 'red', rule: 'secret-write', resource, enforceable: true, causalityStatus: 'confirmed', before: REDACTED, after: REDACTED });
    }
    if (mfe) {
      const active = this.activeEpoch(mfe);
      const everMounted = (this.mfes.get(mfe)?.mountCount ?? 0) > 0;
      const tomb = a.epoch != null ? this.tombstones.get(a.epoch) : undefined;
      const inGrace = !!tomb && this.n.now() - tomb.ts <= this.graceFor(mfe);
      if (everMounted && a.epoch != null && a.epoch !== active && !inGrace) {
        ev.zombie = true;
        this.addViolation(ev, { card: 'yellow', rule: 'zombie-write', resource, epoch: a.epoch, activeEpoch: active, before: ev.before, after: ev.after });
      }
      if (this.dormant(mfe, resource, 'write')) this.addViolation(ev, { card: 'info', rule: 'dormant-grant', resource, before: ev.before, after: ev.after });
      if (!this.declared(mfe, resource, 'write')) {
        // A window global the MFE requested but the host hasn't approved yet is pending review: Info, not Yellow.
        const m = this.manifestFor(mfe);
        const pending = resource.startsWith('win::') && !!m && this.requested(m, resource, 'write');
        this.addViolation(ev, { card: pending ? 'info' : 'yellow', rule: 'undeclared-write', resource, before: ev.before, after: ev.after });
      } else if (!this.multiWriter(resource)) {
        const writers = this.subKeyWriters.get(resource);
        for (const sk of subKeys) {
          const prev = writers?.get(sk);
          if (prev && prev.mfe && prev.mfe !== mfe) {
            this.addViolation(ev, { card: 'yellow', rule: 'cross-mfe-clobber', resource, previousWriter: prev.mfe, subKey: sk, before: ev.before, after: ev.after });
            ev.subKey = sk;
            break;
          }
        }
      }
    }
    // Ownership ledger.
    const entry: WriterEntry = { mfe, seq: ev.seq, subKey: subKeys.join(',') || '$', epoch: a.epoch };
    const lw = this.lastWriters.get(resource) ?? [];
    lw.push(entry); if (lw.length > WRITERS_PER_RESOURCE) lw.splice(0, lw.length - WRITERS_PER_RESOURCE);
    this.ledgerDrops.ledger += lruSet(this.lastWriters, resource, lw, MAX_LEDGER_RESOURCES);
    if (op === 'clear' || op === 'remove') this.subKeyWriters.delete(resource);
    else {
      const m = this.subKeyWriters.get(resource) ?? new Map<string, WriterEntry>();
      for (const sk of subKeys) lruSet(m, sk, entry, MAX_SUBKEYS_PER_RESOURCE);
      lruSet(this.subKeyWriters, resource, m, MAX_LEDGER_RESOURCES);
    }
    lruSet(this.lastWrite, resource, { seq: ev.seq }, MAX_LEDGER_RESOURCES);
    return ev;
  }

  private onRead(kind: TrailEvent['kind'], resource: string, valueRaw: unknown, keyForSecrets: string, op = 'read'): TrailEvent {
    const a = this.resolve();
    const observedWriteSeq = this.lastWrite.get(resource)?.seq ?? null;
    let after: string;
    try { after = (this.payloadPolicy === 'keys-and-types-only' ? shapePreview : previewValue)(keyForSecrets, valueRaw); } catch (e) { this.redactionFailures++; throw e; }
    const ev = this.record({ kind, op, resource, ...a, after, observedWriteSeq });
    if (a.chainId != null) {
      const list = this.chainReads.get(a.chainId) ?? [];
      if (list.length < 50) list.push({ seq: ev.seq, resource, mfe: a.mfe, observedWriteSeq, symbol: a.offendingSymbol, component: a.callingComponent });
      this.chainReads.set(a.chainId, list);
      if (this.chainReads.size > 300) this.chainReads.delete(this.chainReads.keys().next().value as number);
    }
    if (a.mfe && !this.declared(a.mfe, resource, 'read')) this.addViolation(ev, { card: 'info', rule: 'undeclared-read', resource });
    else if (a.mfe && this.dormant(a.mfe, resource, 'read')) this.addViolation(ev, { card: 'info', rule: 'dormant-grant', resource });
    return ev;
  }

  // ------------------------------------------------------------------ hooks: Web Storage

  private storageArea(s: unknown): 'local' | 'session' | null {
    if (s === this.n.local) return 'local';
    if (s === this.n.session) return 'session';
    return null;
  }

  private guarded(name: string, inner: Function, body: (self: any, args: any[], call: () => any) => any): Function {
    const cx = this;
    return function (this: any, ...args: any[]) {
      if (!cx.active || cx.inside[name] > 0) return inner.apply(this, args);
      cx.inside[name] = (cx.inside[name] ?? 0) + 1;
      let called = false; let result: any; let innerThrew = false; let innerError: unknown;
      const call = () => {
        called = true;
        try { result = inner.apply(this, args); } catch (e) { innerThrew = true; innerError = e; throw e; }
        return result;
      };
      try {
        const r = body(this, args, call);
        return called ? result : r;
      } catch (e) {
        // The page's own call threw: rethrow exactly that error. Our code threw: count it and behave natively.
        if (innerThrew) throw innerError;
        cx.safe(`${name}.guard`, () => { throw e; });
        return called ? result : inner.apply(this, args);
      } finally { cx.inside[name]--; }
    };
  }

  private installStorageHooks(): void {
    const proto = g.Storage?.prototype;
    if (!proto) { this.limitations.add('Web Storage is unavailable in this context.'); return; }
    const getRaw = (s: Storage, k: string) => { try { return this.n.getItem!.call(s, k); } catch { return null; } };
    this.hook(proto, 'setItem', 'Storage.setItem', (inner) => this.guarded('storage.set', inner, (self, args, call) => {
      const area = this.storageArea(self);
      if (!area) return call();
      const key = safeKey(args[0]);
      // An object key is coerced by the page's own code; we can't name it without running that code: unobserved.
      if (key === UNOBSERVABLE_KEY) { this.unobservedKeys++; return call(); }
      const before = getRaw(self, key);
      const r = call();
      this.safe('storage.setItem', () => { this.onWrite('storage', 'write', id.storage(area, key), before, safeKey(args[1]), key); });
      return r;
    }));
    this.hook(proto, 'getItem', 'Storage.getItem', (inner) => this.guarded('storage.get', inner, (self, args, call) => {
      const r = call();
      const area = this.storageArea(self);
      const key = safeKey(args[0]);
      if (area && key !== 'crosshairs' && key !== UNOBSERVABLE_KEY) this.safe('storage.getItem', () => { this.onRead('storage', id.storage(area, key), r, key); });
      return r;
    }));
    this.hook(proto, 'removeItem', 'Storage.removeItem', (inner) => this.guarded('storage.remove', inner, (self, args, call) => {
      const area = this.storageArea(self);
      if (!area) return call();
      const key = safeKey(args[0]);
      if (key === UNOBSERVABLE_KEY) { this.unobservedKeys++; return call(); }
      const before = getRaw(self, key);
      const r = call();
      this.safe('storage.removeItem', () => { this.onWrite('storage', 'remove', id.storage(area, key), before, null, key); });
      return r;
    }));
    this.hook(proto, 'clear', 'Storage.clear', (inner) => this.guarded('storage.clear', inner, (self, _args, call) => {
      const area = this.storageArea(self);
      const r = call();
      if (area) this.safe('storage.clear', () => { this.onWrite('storage', 'clear', id.storage(area, '*'), null, null, '*'); });
      return r;
    }));
    this.limitations.add('Property-style Storage access (localStorage.key = value) bypasses Storage.prototype and is not observed.');
  }

  // ------------------------------------------------------------------ hooks: Cache Storage

  private cacheNames = new WeakMap<object, string>();
  private cacheOpeners = new WeakMap<object, AsyncCtx>();

  /**
   * Cache work usually runs after `await caches.open(...)`, where native await bypasses every hook.
   * Each open() resolves a fresh Cache object, so its later reads and writes inherit the opener's context.
   */
  private withCacheOpener<T>(cache: object, fn: () => T): T {
    const ctx = this.cacheOpeners.get(cache);
    if (!ctx || ctx.mfe == null || this.fnStack.length || this.asyncParent) return fn();
    const prev = this.asyncParent;
    this.asyncParent = { ...ctx, via: 'cache-opener' };
    try { return fn(); } finally { this.asyncParent = prev; }
  }

  private reqUrl(req: unknown): string {
    try {
      const raw = typeof req === 'string' ? req : (req as Request)?.url ?? String(req);
      const u = new URL(raw, g.location?.href);
      // urlPolicy parameterized-path-only: query strings and dynamic ids never enter the buffer.
      return u.origin === g.location?.origin ? normalizeUrl(u.pathname) : u.origin + normalizeUrl(u.pathname);
    } catch { return normalizeUrl(String(req)); }
  }

  private installCacheHooks(): void {
    const CS = g.CacheStorage?.prototype; const C = g.Cache?.prototype;
    if (!CS || !C || !g.caches) { this.limitations.add('CacheStorage is unavailable (non-secure context or unsupported).'); return; }
    const then = this.n.then;
    this.hook(CS, 'open', 'CacheStorage.open', (inner) => this.guarded('cache.open', inner, (_self, args, call) => {
      const name = String(args[0]);
      const opener = this.safeCall('cache.opener', () => this.captureContext('cache.open'));
      const p = call();
      try { then.call(p, (cache: object) => { if (cache) { this.cacheNames.set(cache, name); if (opener?.mfe) this.cacheOpeners.set(cache, opener); } }, () => undefined); } catch { /* ignore */ }
      return p;
    }));
    this.hook(CS, 'delete', 'CacheStorage.delete', (inner) => this.guarded('cache.sdelete', inner, (_s, args, call) => {
      const r = call();
      this.safe('cache.delete', () => { this.onWrite('cache', 'remove', id.cache(String(args[0]), '*'), null, null, String(args[0])); });
      return r;
    }));
    this.hook(CS, 'match', 'CacheStorage.match', (inner) => this.guarded('cache.smatch', inner, (_s, args, call) => {
      const r = call();
      this.safe('cache.match', () => { this.onRead('cache', id.cache('*', this.reqUrl(args[0])), '[Response]', this.reqUrl(args[0])); });
      return r;
    }));
    const write = (op: string) => (inner: Function) => this.guarded('cache.' + op, inner, (self, args, call) => {
      const r = call();
      this.safe('cache.' + op, () => this.withCacheOpener(self, () => {
        const name = this.cacheNames.get(self) ?? '?';
        const reqs = op === 'addAll' ? (Array.isArray(args[0]) ? args[0] : []) : [args[0]];
        for (const rq of reqs.slice(0, 10)) {
          const url = this.reqUrl(rq);
          this.onWrite('cache', op === 'delete' ? 'remove' : 'write', id.cache(name, url), null, op === 'delete' ? null : '[Response]', url);
        }
      }));
      return r;
    });
    this.hook(C, 'put', 'Cache.put', write('put'));
    this.hook(C, 'add', 'Cache.add', write('add'));
    this.hook(C, 'addAll', 'Cache.addAll', write('addAll'));
    this.hook(C, 'delete', 'Cache.delete', write('delete'));
    this.hook(C, 'match', 'Cache.match', (inner) => this.guarded('cache.match', inner, (self, args, call) => {
      const r = call();
      this.safe('cache.cmatch', () => this.withCacheOpener(self, () => { const url = this.reqUrl(args[0]); this.onRead('cache', id.cache(this.cacheNames.get(self) ?? '?', url), '[Response]', url); }));
      return r;
    }));
  }

  // ------------------------------------------------------------------ hooks: CustomEvent dispatch

  private installEventHooks(): void {
    const proto = g.EventTarget?.prototype;
    this.hook(proto, 'dispatchEvent', 'EventTarget.dispatchEvent', (inner) => {
      const cx = this;
      return function (this: any, event: Event) {
        if (!cx.active || !(g.CustomEvent && event instanceof g.CustomEvent)) return inner.call(this, event);
        const type = event.type;
        cx.safe('event.dispatch', () => {
          const a = cx.resolve();
          const depth = cx.dispatchStack.length + 1;
          const resource = id.event(type);
          const ev = cx.record({ kind: 'event', op: 'dispatch', resource, ...a, causalDepth: depth, causalSource: cx.dispatchStack.slice(-cx.maxEventDepth), after: previewValue(type, (event as CustomEvent).detail) });
          if (cx.dispatchStack.includes(type)) cx.addViolation(ev, { card: 'yellow', rule: 'event-cycle', resource });
          else if (depth > cx.maxEventDepth) cx.addViolation(ev, { card: 'yellow', rule: 'event-depth-exceeded', resource });
        });
        cx.dispatchStack.push(type);
        try { return inner.call(this, event); } finally { cx.dispatchStack.pop(); }
      };
    });
  }

  // ------------------------------------------------------------------ hooks: async context

  private installAsyncHooks(): void {
    const timer = (name: 'setTimeout' | 'setInterval') => (inner: Function) => {
      const cx = this;
      return function (this: any, cb: unknown, ...rest: unknown[]) {
        if (!cx.active || typeof cb !== 'function' || cx.inside[name] > 0) return inner.call(this, cb, ...rest);
        let wrapped: unknown = cb;
        let handle: TrackedHandle | null = null;
        cx.safe('async.' + name, () => {
          wrapped = cx.bindContext(cb as Function, name);
          // Class 1: timers scheduled inside a live mount must be cleared by teardown (a fired timeout disposes itself).
          const c = WR ? cx.retentionContext() : null;
          if (c) {
            const h: TrackedHandle = { kind: name === 'setInterval' ? 'interval' : 'timeout', mfe: c.mfe, epoch: c.epoch, label: name, sinkKind: name, attribution: c.attribution, disposed: false };
            handle = h; cx.trackHandle(h);
            if (name === 'setTimeout') { const w = wrapped as Function; wrapped = function (this: unknown) { h.disposed = true; cx.timerHandles.delete(h.timerId); return w.apply(this, arguments as any); }; }
          }
        });
        cx.inside[name] = (cx.inside[name] ?? 0) + 1;
        try { const id = inner.call(this, wrapped, ...rest); if (handle) cx.safe('async.track', () => cx.trackTimer(name === 'setInterval' ? 'interval' : 'timeout', id, handle)); return id; } finally { cx.inside[name]--; }
      };
    };
    this.hook(g, 'setTimeout', 'setTimeout', timer('setTimeout'));
    this.hook(g, 'setInterval', 'setInterval', timer('setInterval'));
    const single = (name: string) => (inner: Function) => {
      const cx = this;
      return function (this: any, cb: unknown) {
        if (!cx.active || typeof cb !== 'function' || cx.inside[name] > 0) return inner.call(this, cb);
        let wrapped: unknown = cb;
        cx.safe('async.' + name, () => { wrapped = cx.bindContext(cb as Function, name); });
        cx.inside[name] = (cx.inside[name] ?? 0) + 1;
        try { return inner.call(this, wrapped); } finally { cx.inside[name]--; }
      };
    };
    this.hook(g, 'queueMicrotask', 'queueMicrotask', single('queueMicrotask'));
    this.hook(g, 'requestAnimationFrame', 'requestAnimationFrame', single('requestAnimationFrame'));
    this.hook(this.n.NativePromise.prototype, 'then', 'Promise.then', (inner) => {
      const cx = this;
      return function (this: any, onF?: unknown, onR?: unknown) {
        if (!cx.active || cx.inside.then > 0) return inner.call(this, onF, onR);
        let f = onF; let r = onR;
        // Only propagate when there is real context to inherit; an empty context is never guessed.
        if (cx.fnStack.length || cx.asyncParent) {
          cx.safe('async.then', () => {
            if (typeof onF === 'function') f = cx.bindContext(onF as Function, 'then');
            if (typeof onR === 'function') r = cx.bindContext(onR as Function, 'then');
          });
        }
        cx.inside.then = (cx.inside.then ?? 0) + 1;
        try { return inner.call(this, f, r); } finally { cx.inside.then--; }
      };
    });
    this.limitations.add('Native async/await continuations are not instrumented; writes after an await report attributionConfidence "unknown".');
  }

  private installMessagingHooks(): void {
    const send = (name: string) => (inner: Function) => {
      const cx = this;
      return function (this: any, message: unknown, ...rest: unknown[]) {
        if (cx.active) cx.safe('message.' + name, () => {
          const a = cx.resolve();
          cx.record({ kind: 'message', op: 'send', resource: `message::${name}`, ...a, after: previewValue(null, message) });
        });
        return inner.call(this, message, ...rest);
      };
    };
    this.hook(g.MessagePort?.prototype, 'postMessage', 'MessagePort.postMessage', send('MessagePort'));
    this.hook(g.BroadcastChannel?.prototype, 'postMessage', 'BroadcastChannel.postMessage', send('BroadcastChannel'));
    this.hook(g.Worker?.prototype, 'postMessage', 'Worker.postMessage', send('Worker'));
    this.limitations.add('MessageChannel, BroadcastChannel and Worker sends are recorded with attribution; receive-side handlers do not inherit the sender context.');
  }

  // ------------------------------------------------------------------ hooks: CSS (dynamic stylesheets, adoptedStyleSheets, CSS-in-JS, shadow DOM)

  private installCssHooks(): void {
    const doc: Document | undefined = g.document;
    if (!doc) { this.limitations.add('No document: CSS governance unavailable.'); return; }
    const tagStyle = (node: any) => {
      if (node && (node.nodeName === 'STYLE' || (node.nodeName === 'LINK' && /stylesheet/i.test(node.rel ?? '')))) {
        this.styleOwners.set(node, this.resolve());
      }
    };
    const insert = (name: 'appendChild' | 'insertBefore') => (inner: Function) => {
      const cx = this;
      return function (this: any, node: any, ...rest: unknown[]) {
        if (!cx.active || !node) return inner.call(this, node, ...rest);
        if (node.nodeName === 'STYLE' || node.nodeName === 'LINK') cx.safe('css.' + name, () => tagStyle(node));
        const r = inner.call(this, node, ...rest);
        // Class 4: an element an MFE puts straight on document.body (portal escape, z-index budget).
        if (node.nodeType === 1 && this === g.document?.body && node.nodeName !== 'STYLE' && node.nodeName !== 'LINK' && node.nodeName !== 'SCRIPT' && (cx.fnStack.length || cx.asyncParent)) {
          cx.safe('layout.' + name, () => cx.layoutCheck(node));
        }
        return r;
      };
    };
    this.hook(g.Node?.prototype, 'appendChild', 'Node.appendChild', insert('appendChild'));
    this.hook(g.Node?.prototype, 'insertBefore', 'Node.insertBefore', insert('insertBefore'));
    this.hook(g.CSSStyleSheet?.prototype, 'insertRule', 'CSSStyleSheet.insertRule', (inner) => this.guarded('css.insertRule', inner, (self, args, call) => {
      const r = call();
      this.safe('css.insertRule', () => { this.processRuleText(String(args[0]), this.resolve(), self); });
      return r;
    }));
    this.hook(g.CSSStyleSheet?.prototype, 'replaceSync', 'CSSStyleSheet.replaceSync', (inner) => this.guarded('css.replaceSync', inner, (self, _args, call) => {
      const r = call();
      this.safe('css.replaceSync', () => { this.processedSheets.delete(self); this.processSheet(self, this.resolve()); });
      return r;
    }));
    const adopt = (self: unknown, sheets: unknown) => this.safe('css.adoptedStyleSheets', () => {
      const a = this.resolve();
      for (const sh of (sheets as CSSStyleSheet[]) ?? []) this.processSheet(sh, a);
    });
    this.hookAccessor(g.Document?.prototype, 'adoptedStyleSheets', 'Document.adoptedStyleSheets', adopt);
    this.hookAccessor(g.ShadowRoot?.prototype, 'adoptedStyleSheets', 'ShadowRoot.adoptedStyleSheets', adopt);
    this.hook(g.Element?.prototype, 'attachShadow', 'Element.attachShadow', (inner) => this.guarded('css.attachShadow', inner, (_self, args, call) => {
      const root = call();
      this.safe('css.attachShadow', () => {
        if (args[0]?.mode === 'open') { this.openShadowRoots++; this.observe(root); }
        else this.closedShadowRoots++;
      });
      return root;
    }));
    this.hook(g.CSSStyleDeclaration?.prototype, 'getPropertyValue', 'CSSStyleDeclaration.getPropertyValue', (inner) => this.guarded('css.getPropertyValue', inner, (_self, args, call) => {
      const r = call();
      const prop = String(args[0]);
      if (prop.startsWith('--')) this.safe('css.read', () => { this.onRead('css', id.cssVar(prop), r, prop); });
      return r;
    }));
    if (typeof g.MutationObserver === 'function') {
      this.mo = new g.MutationObserver((records: MutationRecord[]) => this.safe('css.mutation', () => {
        for (const rec of records) {
          for (const node of Array.from(rec.addedNodes)) this.scanNode(node);
          if (rec.type === 'characterData' && rec.target.parentNode?.nodeName === 'STYLE') this.scanNode(rec.target.parentNode, true);
        }
      }));
      this.observe(doc);
    }
    this.limitations.add('Closed Shadow DOM roots are not inspected (counted only).');
  }

  private observe(root: Node): void {
    try { this.mo?.observe(root, { childList: true, subtree: true, characterData: true }); } catch { /* ignore */ }
    try { (root as ParentNode).querySelectorAll?.('style,link[rel~=stylesheet]').forEach((n) => this.scanNode(n)); } catch { /* ignore */ }
  }

  /** Sweep all stylesheets now (MutationObserver delivery is async). */
  scanStyles(): void {
    this.safe('css.scan', () => { g.document?.querySelectorAll?.('style,link[rel~=stylesheet]').forEach((n: Node) => this.scanNode(n)); });
  }

  private scanNode(node: any, force = false): void {
    if (!node || (node.nodeName !== 'STYLE' && node.nodeName !== 'LINK')) {
      if (node?.querySelectorAll) node.querySelectorAll('style,link[rel~=stylesheet]').forEach((n: Node) => this.scanNode(n));
      return;
    }
    const sheet = node.sheet as CSSStyleSheet | null;
    if (!sheet) {
      if (node.nodeName === 'LINK') this.n.addEventListener.call(node, 'load', () => this.safe('css.linkload', () => this.scanNode(node)), { once: true } as any);
      return;
    }
    if (force) this.processedSheets.delete(sheet);
    let a = this.styleOwners.get(node);
    const declaredMfe = node.getAttribute?.('data-crosshairs-mfe');
    if (declaredMfe && (!a || !a.mfe)) {
      a = { mfe: declaredMfe, epoch: this.activeEpoch(declaredMfe), offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'unknown', chainId: null };
    }
    this.processSheet(sheet, a ?? this.unknownAttribution());
  }

  private unknownAttribution(): Attribution {
    return { mfe: null, epoch: null, offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'unknown', chainId: null };
  }

  private processSheet(sheet: CSSStyleSheet, a: Attribution): void {
    if (!sheet || this.processedSheets.has(sheet)) return;
    this.processedSheets.add(sheet);
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { this.crossOriginSheets++; return; }
    for (const rule of Array.from(rules).slice(0, 500)) this.processRule(rule as CSSStyleRule, a);
  }

  private processRuleText(text: string, a: Attribution, sheet: CSSStyleSheet): void {
    const rules = sheet.cssRules;
    for (const r of Array.from(rules)) if ((r as CSSStyleRule).cssText === text || (r as CSSStyleRule).selectorText && text.startsWith((r as CSSStyleRule).selectorText)) { this.processRule(r as CSSStyleRule, a); return; }
  }

  /** Reads a declaration with the pristine getter so Crosshairs never records its own reads. */
  private cssValue(style: CSSStyleDeclaration, prop: string): string {
    // Some environments (jsdom) give CSSOM rules their own declaration class: use the global getter only on real instances.
    const native = this.n.getPropertyValue && g.CSSStyleDeclaration && style instanceof g.CSSStyleDeclaration;
    const get = native ? this.n.getPropertyValue! : style.getPropertyValue;
    return String(get.call(style, prop)).trim();
  }

  /** Two MFEs styling the same class selector with different values for the same property. */
  private processClassCollision(rule: CSSStyleRule, sel: string, a: Attribution): void {
    const mfe = a.mfe;
    if (!mfe) return;
    for (const part of sel.split(',').map((x) => x.trim()).filter((x) => x.includes('.'))) {
      const owners = this.classRules.get(part) ?? new Map<string, { mfe: string; value: string; seq: number }>();
      for (let i = 0; i < rule.style.length; i++) {
        const prop = rule.style[i];
        if (prop.startsWith('--')) continue;
        const value = this.cssValue(rule.style, prop);
        const prev = owners.get(prop);
        if (prev && prev.mfe !== mfe && prev.value !== value) {
          const resource = id.cssClass(part, prop);
          const ev = this.record({ kind: 'css', op: 'define', resource, ...a, before: previewValue(prop, prev.value), after: previewValue(prop, value), note: truncate(part, 60) });
          this.addViolation(ev, { card: 'yellow', rule: 'css-class-collision', resource, previousWriter: prev.mfe, selector: truncate(part, 120), before: ev.before, after: ev.after });
        }
        if (!prev) owners.set(prop, { mfe, value, seq: this.seq });
      }
      if (!this.classRules.has(part) && this.classRules.size < 2000) this.classRules.set(part, owners);
    }
  }

  private processRule(rule: CSSStyleRule, a: Attribution): void {
    const sel = rule.selectorText;
    if (!sel || !rule.style) return;
    const isRootSel = /^(:root|html|:host)$/i.test(sel.trim());
    const mfe = a.mfe;
    for (let i = 0; i < rule.style.length; i++) {
      const prop = rule.style[i];
      if (!prop.startsWith('--')) continue;
      const value = this.cssValue(rule.style, prop);
      const resource = id.cssVar(prop);
      const prev = this.cssVars.get(prop);
      const ev = this.record({ kind: 'css', op: 'define', resource, ...a, chainId: a.chainId, before: prev ? previewValue(prop, prev.value) : undefined, after: previewValue(prop, value), note: truncate(sel, 60) });
      if (prev && prev.mfe !== mfe && prev.value !== value && isRootSel) {
        this.addViolation(ev, { card: 'yellow', rule: 'css-var-collision', resource, previousWriter: prev.mfe, selector: truncate(sel, 120), before: ev.before, after: ev.after });
      } else if (mfe && !this.declared(mfe, resource, 'write') && isRootSel) {
        this.addViolation(ev, { card: 'yellow', rule: 'undeclared-write', resource, selector: truncate(sel, 120) });
      }
      if (!prev || isRootSel) lruSet(this.cssVars, prop, { mfe, value, seq: ev.seq }, 2000);
    }
    if (!isRootSel) this.processClassCollision(rule, sel, a);
    // Cross-MFE selector bleed.
    const m = this.manifestFor(mfe);
    const scope = m?.css?.scopePrefix;
    if (!mfe || !m || !scope || isRootSel) return;
    const others = [...this.manifests.values()].filter((x) => x.mfe !== mfe && x.css?.scopePrefix).map((x) => x.css!.scopePrefix!);
    for (const part of sel.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (part.includes(scope) || /^(:root|html|:host)/.test(part)) continue;
      const bare = /^[a-z*][a-z0-9-]*(\s*[>+~ ]\s*[a-z*][a-z0-9-]*)*(:[a-z-]+(\([^)]*\))?)*$/i.test(part) || /^\[/.test(part);
      const foreign = others.some((o) => part.includes(o));
      if (bare || foreign) {
        const resource = id.cssRule(mfe, part);
        const ev = this.record({ kind: 'css', op: 'rule', resource, ...a, after: truncate(part, 120) });
        this.addViolation(ev, { card: 'yellow', rule: 'css-selector-bleed', resource, selector: truncate(part, 120) });
      }
    }
  }

  // ------------------------------------------------------------------ Stage 1 incident class 1: unbounded retention

  /** Context of the current call for retention tracking: only MFE code running inside a live mount epoch. */
  private retentionContext(): { mfe: string; epoch: number; attribution: TrackedHandle['attribution'] } | null {
    const top = this.fnStack[this.fnStack.length - 1];
    const mfe = top?.meta.mfe ?? this.asyncParent?.mfe ?? null;
    if (!mfe || this.isHostMfe(mfe)) return null;
    const epoch = top ? top.epoch : this.asyncParent?.epoch ?? null;
    const active = this.activeEpoch(mfe);
    if (active == null || (epoch != null && epoch !== active)) return null;
    return {
      mfe, epoch: active,
      attribution: {
        offendingSymbol: top?.fnId ?? this.asyncParent?.symbol ?? null, enclosingComponent: top?.meta.enclosingComponent ?? null,
        callingComponent: this.asyncParent?.component ?? null, attributionSource: top ? 'fn-meta-stack' : 'async-parent',
        attributionConfidence: top ? 'exact' : 'inherited', offendingFile: top?.meta.file ?? this.asyncParent?.file ?? null, offendingLine: top?.meta.line ?? this.asyncParent?.line ?? null,
      },
    };
  }

  private trackHandle(h: TrackedHandle): void {
    if (!this.handles.has(h.epoch) && this.handles.size >= MAX_TRACKED_EPOCHS) { this.handleDrops++; return; }
    const list = this.handles.get(h.epoch) ?? [];
    if (list.length >= MAX_TRACKED_HANDLES) { this.handleDrops++; return; }
    list.push(h);
    this.handles.set(h.epoch, list);
  }
  private listenerHandles = new WeakMap<object, TrackedHandle[]>();

  private installRetentionHooks(): void {
    if (!WR) { this.limitations.add('WeakRef unavailable: retained-handle tracking (incident class 1) is off.'); return; }
    const ET = g.EventTarget?.prototype;
    const cx = this;
    const addHook = (inner: Function) => function (this: any, type: string, listener: any, options?: any) {
      if (cx.active && listener && (cx.fnStack.length || cx.asyncParent)) cx.safe('retention.listen', () => {
        // once-listeners and AbortSignal-managed listeners are disposed by the platform, not by teardown code.
        if (options && typeof options === 'object' && (options.once || options.signal)) return;
        const c = cx.retentionContext(); if (!c) return;
        const capture = typeof options === 'boolean' ? options : !!options?.capture;
        const h: TrackedHandle = { kind: 'listener', mfe: c.mfe, epoch: c.epoch, label: String(type).slice(0, 40), sinkKind: 'EventTarget.addEventListener', target: new WR!(this), listener: new WR!(listener), type: String(type), capture, attribution: c.attribution, disposed: false };
        cx.trackHandle(h);
        const arr = cx.listenerHandles.get(listener) ?? []; arr.push(h); cx.listenerHandles.set(listener, arr);
      });
      return inner.call(this, type, listener, options);
    };
    const removeHook = (inner: Function) => function (this: any, type: string, listener: any, options?: any) {
      if (cx.active && listener) cx.safe('retention.unlisten', () => {
        const arr = cx.listenerHandles.get(listener); if (!arr) return;
        const capture = typeof options === 'boolean' ? options : !!options?.capture;
        for (const h of arr) if (!h.disposed && h.type === String(type) && h.capture === capture && h.target?.deref() === this) h.disposed = true;
      });
      return inner.call(this, type, listener, options);
    };
    this.hook(ET, 'addEventListener', 'EventTarget.addEventListener', addHook);
    this.hook(ET, 'removeEventListener', 'EventTarget.removeEventListener', removeHook);
    // Some environments (jsdom) give window its own copies instead of inheriting EventTarget.prototype's.
    if (Object.prototype.hasOwnProperty.call(g, 'addEventListener')) {
      this.hook(g, 'addEventListener', 'window.addEventListener', addHook);
      this.hook(g, 'removeEventListener', 'window.removeEventListener', removeHook);
    }
    const clear = (name: 'clearTimeout' | 'clearInterval') => (inner: Function) => function (this: any, id: unknown) {
      if (cx.active && id != null) cx.safe('async.' + name, () => { const h = cx.timerHandles.get(id); if (h) { h.disposed = true; cx.timerHandles.delete(id); } });
      return inner.call(this, id);
    };
    this.hook(g, 'clearTimeout', 'clearTimeout', clear('clearTimeout'));
    this.hook(g, 'clearInterval', 'clearInterval', clear('clearInterval'));
    for (const Ctor of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
      const P = g[Ctor]?.prototype;
      this.hook(P, 'observe', `${Ctor}.observe`, (inner) => function (this: any, ...args: unknown[]) {
        if (cx.active && (cx.fnStack.length || cx.asyncParent)) cx.safe('retention.observe', () => {
          if (cx.observerHandles.has(this)) return;
          const c = cx.retentionContext(); if (!c) return;
          const h: TrackedHandle = { kind: 'observer', mfe: c.mfe, epoch: c.epoch, label: Ctor, sinkKind: `${Ctor}.observe`, observer: new WR!(this), attribution: c.attribution, disposed: false };
          cx.trackHandle(h); cx.observerHandles.set(this, h);
        });
        return inner.apply(this, args);
      });
      this.hook(P, 'disconnect', `${Ctor}.disconnect`, (inner) => function (this: any) {
        if (cx.active) cx.safe('retention.disconnect', () => { const h = cx.observerHandles.get(this); if (h) { h.disposed = true; cx.observerHandles.delete(this); } });
        return inner.call(this);
      });
    }
  }
  private observerHandles = new WeakMap<object, TrackedHandle>();

  /** Called from the setTimeout/setInterval hook: tracks timers scheduled inside a live mount. */
  private trackTimer(kind: 'interval' | 'timeout', id: unknown, h: TrackedHandle | null): void {
    if (!h || id == null) return;
    h.timerId = id;
    this.timerHandles.set(id, h);
    if (this.timerHandles.size > 5000) { const k = this.timerHandles.keys().next().value; this.timerHandles.delete(k); }
    void kind;
  }

  /**
   * Store subscription handle for incident class 1 (`subscribe()` handles that must be disposed on unmount).
   * Returns a disposer; call it from the subscription's own unsubscribe. Fail-open: always returns a function.
   */
  trackSubscription(mfe: string, name: string): () => void {
    let h: TrackedHandle | null = null;
    this.safe('retention.subscribe', () => {
      if (!this.active || typeof mfe !== 'string') return;
      const epoch = this.activeEpoch(mfe); if (epoch == null) return;
      h = { kind: 'subscription', mfe, epoch, label: String(name).slice(0, 80), sinkKind: 'store.subscribe', attribution: { offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'exact', offendingFile: null, offendingLine: null }, disposed: false };
      this.trackHandle(h);
    });
    return () => { if (h) (h as TrackedHandle).disposed = true; };
  }

  /** After unmount + T_grace: handles still alive are retention evidence; singletons declared resetOnUnmount must be back to default. */
  private afterTeardown(mfe: string, epoch: number): void {
    this.retentionChecks++;
    const list = this.handles.get(epoch) ?? [];
    this.handles.delete(epoch);
    if (!this.active) return;
    const m = this.manifestFor(mfe);
    const allowedSubs = m?.lifecycle?.allowedPersistentSubscriptions ?? [];
    const doc = g.document;
    const live = list.filter((h) => {
      if (h.disposed) return false;
      if (h.kind === 'listener') {
        const t = h.target?.deref() as any; const l = h.listener?.deref();
        if (!t || !l) return false;
        // A listener on a detached node dies with the node; only page-lifetime targets keep it (and its closure) alive.
        return t === g || t === doc || t === doc?.body || t === doc?.documentElement || t.isConnected === true;
      }
      if (h.kind === 'observer') return !!h.observer?.deref();
      if (h.kind === 'subscription') return !allowedSubs.some((p) => matchResource(p, h.label));
      return true; // interval or pending timeout
    });
    const max = m?.lifecycle?.maxRetainedHandles ?? 0;
    if (live.length > max) {
      for (const h of live.slice(0, 10)) {
        const tgt = h.kind === 'listener' ? (h.target?.deref() === g ? 'window' : h.target?.deref() === doc ? 'document' : h.target?.deref() === doc?.body ? 'body' : 'element') : mfe;
        const resource = `${h.kind}::${tgt}::${h.label}`;
        const ev = this.record({
          kind: 'lifecycle', op: 'retained', resource, mfe, epoch, chainId: null, ...h.attribution,
          // Tombstone evidence: the owner is known from registration, the handle outlived the mount.
          attributionConfidence: 'recovered', note: `${h.kind} alive ${this.graceFor(mfe)}ms after unmount of epoch ${epoch}`,
        });
        this.addViolation(ev, { card: 'yellow', rule: 'retained-handle', resource, epoch, sinkKind: h.sinkKind });
      }
    }
    this.checkSingletons('unmount', mfe);
  }

  // ------------------------------------------------------------------ Stage 1 incident class 3: ES-module singleton bleed

  /**
   * Registers a module-level store for bleed detection. `read` must return the store's current state and must not
   * mutate it; it is called only at route changes and teardown checks. Only hashes are kept, never values.
   */
  /** A second copy of the runtime (another bundle or a split shared chunk) found this collector already bound. */
  noteRuntimeCopy(version: unknown, ignoredOptions?: unknown): void {
    this.safe('runtime.copy', () => {
      const v = typeof version === 'string' ? version.slice(0, 20) : 'unknown';
      if (this.runtimeCopies.length < 20) this.runtimeCopies.push(v);
      const ign = Array.isArray(ignoredOptions) ? ignoredOptions.filter((x) => typeof x === 'string').slice(0, 12).map((x) => String(x).slice(0, 30)) : [];
      if (ign.length && this.limitations.size < 50) this.limitations.add(`Boot options ignored: second runtime copy (${v}) found the collector already bound: ${ign.join(', ')}.`);
      this.lifecycle('runtime-copy', null, { note: `another Crosshairs runtime ${v} found the collector already bound (this collector is ${RUNTIME_VERSION})${ign.length ? `; its boot options were ignored: ${ign.join(', ')}` : ''}` });
    });
  }

  registerSingleton(spec: { mfe: string; name: string; read: () => unknown; resetOnUnmount?: boolean; allowedCrossRouteKeys?: string[] }): boolean {
    let ok = false;
    this.safe('singleton.register', () => {
      if (!spec || typeof spec.mfe !== 'string' || typeof spec.name !== 'string' || typeof spec.read !== 'function') return;
      const key = `${spec.mfe}::${spec.name}`;
      let rid = readerIdOf.get(spec.read); if (rid === undefined) { rid = ++readerIds; readerIdOf.set(spec.read, rid); }
      const prev = this.singletons.get(key);
      // Same canonical identity registered from two module instances (split or aliased chunks): dualInstance.
      if (prev && prev.readerId !== rid) { this.dualInstanceMfes.add(spec.mfe); this.lifecycle('dual-instance', spec.mfe, { note: `singleton ${spec.name} registered by two module instances` }); return; }
      if (prev) { ok = true; return; }
      if (this.singletons.size >= MAX_SINGLETONS) { this.ledgerDrops.singletons++; return; }
      const decl = this.manifestFor(spec.mfe)?.state?.esmSingletons?.find((x) => x.name === spec.name);
      const snap = this.hashState(spec.read);
      if (!snap) return;
      this.singletons.set(key, {
        mfe: spec.mfe, name: spec.name.slice(0, 80), read: spec.read, defaultHash: snap.hash, defaultKeys: snap.keys, routeStartHash: snap.hash, routeStartKeys: snap.keys,
        resetOnUnmount: decl?.resetOnUnmount ?? spec.resetOnUnmount === true, allowedCrossRouteKeys: [...(decl?.allowedCrossRouteKeys ?? []), ...(spec.allowedCrossRouteKeys ?? [])].slice(0, 50), readerId: rid,
      });
      ok = true;
    });
    return ok;
  }

  private hashState(read: () => unknown): { hash: string; keys: Record<string, string> } | null {
    let v: unknown;
    const prevActive = this.inside.singleton ?? 0;
    this.inside.singleton = prevActive + 1;
    try { v = read(); } catch { return null; } finally { this.inside.singleton = prevActive; }
    const enc = (x: unknown) => { try { const t = JSON.stringify(x); return t === undefined ? 'undefined' : t.length > 200_000 ? `len:${t.length}` : t; } catch { return 'unserializable'; } };
    const keys: Record<string, string> = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const k of Object.keys(v as object).slice(0, 100)) keys[k] = sha1Hex(enc((v as Record<string, unknown>)[k])).slice(0, 16);
    return { hash: sha1Hex(enc(v)).slice(0, 16), keys };
  }

  private checkSingletons(reason: 'route' | 'unmount', onlyMfe?: string): void {
    for (const rec of this.singletons.values()) {
      if (onlyMfe && rec.mfe !== onlyMfe) continue;
      if (!rec.read) continue;
      const cur = this.hashState(rec.read);
      if (!cur) continue;
      const resource = `esm::${rec.mfe}::${rec.name}`;
      const changedSinceRouteStart = Object.keys({ ...cur.keys, ...rec.routeStartKeys }).filter((k) => cur.keys[k] !== rec.routeStartKeys[k]);
      const nonDefault = Object.keys({ ...cur.keys, ...rec.defaultKeys }).filter((k) => cur.keys[k] !== rec.defaultKeys[k]);
      const attribution = { mfe: rec.mfe, epoch: this.activeEpoch(rec.mfe), offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none' as const, attributionConfidence: 'recovered' as const, chainId: null };
      if (reason === 'route') {
        const mutatedWhole = cur.hash !== rec.routeStartHash && cur.hash !== rec.defaultHash;
        const bleed = (Object.keys(cur.keys).length || Object.keys(rec.defaultKeys).length
          ? changedSinceRouteStart.filter((k) => nonDefault.includes(k) && !rec.allowedCrossRouteKeys.includes(k))
          : mutatedWhole ? ['$'] : []);
        if (bleed.length) {
          const ev = this.record({ kind: 'lifecycle', op: 'singleton-bleed', resource, ...attribution, note: `keys ${bleed.slice(0, 10).join(', ')} kept state across route epoch ${this.routeEpoch - 1} -> ${this.routeEpoch}` });
          this.addViolation(ev, { card: 'yellow', rule: 'esm-singleton-bleed', resource, subKey: bleed.slice(0, 10).join(','), sinkKind: 'esm.singleton' });
        }
        rec.routeStartHash = cur.hash; rec.routeStartKeys = cur.keys;
      } else if (rec.resetOnUnmount && cur.hash !== rec.defaultHash) {
        const ev = this.record({ kind: 'lifecycle', op: 'singleton-not-reset', resource, ...attribution, note: `keys ${nonDefault.slice(0, 10).join(', ')} not reset after unmount` });
        this.addViolation(ev, { card: 'yellow', rule: 'esm-singleton-not-reset', resource, subKey: nonDefault.slice(0, 10).join(','), sinkKind: 'esm.singleton' });
      }
    }
  }

  // ------------------------------------------------------------------ Stage 1 incident class 4: layout interference

  /** A node an MFE appended straight to document.body: portal escape unless declared; z-index over budget. */
  private layoutCheck(node: any): void {
    const a = this.resolve();
    const mfe = a.mfe;
    if (!mfe || this.isHostMfe(mfe) || node.nodeName === 'DIALOG') return;
    const m = this.manifestFor(mfe);
    const hostM = [...this.manifests.values()].find((x) => x.role === 'host' || (x.mfe === 'host' && x.role !== 'remote'));
    const allowed = [...(m?.layout?.allowedPortalSelectors ?? []), ...(hostM?.layout?.allowedPortalSelectors ?? [])];
    const cls = typeof node.className === 'string' ? node.className.trim().split(/\s+/)[0] : '';
    const desc = `${String(node.nodeName).toLowerCase()}${cls ? '.' + cls.replace(/\d{3,}/g, ':n') : ''}`;
    const matches = (sel: string) => { try { return node.matches(sel); } catch { return false; } };
    if (!allowed.some(matches)) {
      const resource = `layout::body::${desc}`;
      const ev = this.record({ kind: 'css', op: 'portal', resource, ...a, rootKind: 'document', after: desc });
      this.addViolation(ev, { card: 'yellow', rule: 'layout-portal-escape', resource, selector: desc });
    }
    const max = m?.layout?.maxZIndex;
    if (typeof max === 'number') {
      let z = NaN;
      try { z = parseInt(g.getComputedStyle(node).zIndex, 10); } catch { /* ignore */ }
      if (Number.isFinite(z) && z > max) {
        const resource = `layout::z-index::${desc}`;
        const ev = this.record({ kind: 'css', op: 'z-index', resource, ...a, rootKind: 'document', after: `z-index ${z} > budget ${max}` });
        this.addViolation(ev, { card: 'yellow', rule: 'layout-zindex-budget', resource, selector: desc, after: `${z}` });
      }
    }
  }

  // ------------------------------------------------------------------ Stage 1 export, host policy

  /** Deterministic, redacted Stage 1 artifacts for agents and the Jira bot (ExportFilter, Journey 5). Fail-open: empty on error. */
  exportArtifacts(filter: ExportFilter = {}): ExportResult {
    try {
      const vs: Record<string, Violation[]> = {};
      for (const [k, v] of this.violations) vs[k] = v;
      return withBoundary('export', () => redactArtifact(exportArtifacts({ governanceViolationsByResource: vs, envelope: this.envelope() }, filter)));
    } catch { return { schemaVersion: '1.0.0', artifacts: [], matched: 0, truncated: false }; }
  }

  /** Publishes the host's effective policy (allowlist and CI-approved grants). Applies to later accesses. */
  setHostPolicy(p: HostPolicy): void { this.safe('policy.host', () => this.hostPolicy.set(p)); }

  // ------------------------------------------------------------------ window globals

  watchGlobal(name: string): void {
    if (this.watchedGlobals.has(name)) return;
    const desc = Object.getOwnPropertyDescriptor(g, name);
    // Never replace a global the page defined as an accessor or read-only: its getter/setter or strict-mode
    // semantics would change. Those stay covered by the checkpoint diff.
    if (desc && (!desc.configurable || desc.get || desc.set || desc.writable === false)) {
      if (this.limitations.size < 50) this.limitations.add(`window.${String(name).slice(0, 40)} is an accessor or read-only global: not intercepted; checkpoint diff only.`);
      return;
    }
    this.watchedGlobals.set(name, desc);
    this.globalValues.set(name, desc && 'value' in desc ? desc.value : desc?.get ? desc.get.call(g) : undefined);
    const cx = this;
    Object.defineProperty(g, name, {
      configurable: true,
      enumerable: desc ? desc.enumerable : true,
      get() {
        const v = cx.globalValues.get(name);
        if (cx.active) cx.safe('win.get', () => { cx.onRead('win', id.win(name), v, name); });
        return v;
      },
      set(v: unknown) {
        const before = cx.globalValues.get(name);
        cx.globalValues.set(name, v);
        if (cx.active) cx.safe('win.set', () => { cx.onWrite('win', 'write', id.win(name), before, v, name); });
      },
    });
  }

  private scanGlobals(): void {
    let keys: string[] = [];
    try { keys = Object.keys(g); } catch { return; }
    // Class 2 deletes: a global that appeared after boot (or a watched one) and is gone now.
    const present = new Set(keys);
    for (const k of [...this.detectedGlobals, ...this.watchedGlobals.keys()]) {
      if (present.has(k) || k in g) continue;
      this.detectedGlobals.delete(k);
      if (this.watchedGlobals.has(k)) this.watchedGlobals.delete(k);
      const resource = id.win(k);
      if (this.hostPolicy.hostAllows(resource)) continue;
      const ev = this.record({ kind: 'win', op: 'delete', resource, ...this.unknownAttribution(), note: 'detected at checkpoint (delete site unobserved)' });
      this.addViolation(ev, { card: 'info', rule: 'global-delete', resource });
    }
    for (const k of keys) {
      if (this.baselineGlobals.has(k) || this.watchedGlobals.has(k) || k.startsWith('__CROSSHAIRS') || k.startsWith('__zone_symbol__') || k === 'Zone' || /^webpackChunk|^__webpack/.test(k)) continue;
      if (this.baselineGlobals.size < 20_000) this.baselineGlobals.add(k);
      if (FRAMEWORK_GLOBALS.test(k) || this.ignoredGlobals.some((p) => matchResource(p, k))) continue;
      let v: unknown; try { v = g[k]; } catch { v = undefined; }
      if (typeof v === 'function') continue;
      // Module Federation containers (remoteEntry globals) are loader plumbing, not shared app state.
      try { if (v && typeof (v as any).get === 'function' && typeof (v as any).init === 'function') continue; } catch { /* ignore */ }
      this.detectedGlobals.add(k);
      if (this.detectedGlobals.size > 500) this.detectedGlobals.delete(this.detectedGlobals.values().next().value as string);
      const ev = this.record({ kind: 'win', op: 'define', resource: id.win(k), ...this.unknownAttribution(), after: (this.payloadPolicy === 'keys-and-types-only' ? shapePreview : previewValue)(k, v), note: 'detected at checkpoint (write site unobserved)' });
      if (isSensitiveKey(k)) this.addViolation(ev, { card: 'red', rule: 'secret-write', resource: id.win(k), enforceable: true, causalityStatus: 'confirmed', before: REDACTED, after: REDACTED });
      // Class 2: an undeclared global with an unobserved write site. Owner unknown, so Info (fleet noise is counted, not ticketed).
      else if (!this.hostPolicy.hostAllows(id.win(k))) this.addViolation(ev, { card: 'info', rule: 'undeclared-write', resource: id.win(k) });
    }
  }

  // ------------------------------------------------------------------ checkpoints (event-driven only)

  private zonePresent(): boolean { return typeof g.Zone === 'function' || !!g.Zone?.current; }

  checkpoint(reason: string): void {
    if (!this.active) return;
    this.safe('checkpoint', () => {
      for (const rec of this.hooks) {
        if ((rec.state as string) === 'tripped') continue;
        const was = this.seams.get(rec.name);
        const r = verifyHook(rec);
        if (r === 'rechained') { this.lifecycle('hook-rechained', null, { note: rec.name }); this.setSeam(rec.name, 'rechained'); }
        else if (r === 'zone-chained') this.setSeam(rec.name, 'zone-chained');
        else if (r === 'gone' && was !== 'lost') { this.lifecycle('hook-lost', null, { note: rec.name }); this.setSeam(rec.name, 'lost'); }
        else if (r === 'ok' && was === 'lost') this.setSeam(rec.name, 'restored');
      }
      if (!this.zoneDetected && this.zonePresent()) {
        this.zoneDetected = true;
        this.zoneDetectedAtSeq = this.seq;
        this.lifecycle('zone-detected', null, { note: `Zone.js detected at checkpoint ${reason}` });
        this.limitations.add('Zone.js present: ZoneAwarePromise reactions run in Zone\'s own microtask drain and do not inherit context (reported "unknown").');
        // Keep Zone's private drain scheduling off our then-hook so unrelated reactions never inherit a context.
        const P = this.n.NativePromise.prototype as any;
        const thenRec = this.hooks.find((h) => h.name === 'Promise.then');
        if (thenRec && P.__zone_symbol__then === thenRec.wrapper) P.__zone_symbol__then = thenRec.original;
      }
      this.scanGlobals();
      if (this.opts.autodetect !== false && /^(remote|mount|snapshot|error)/.test(reason)) this.detect();
      // Size watermark: flush when the retained trail approaches the memory budget.
      if (/^(mount|unmount|remote)/.test(reason) && estimateBytes(this.trail.toArray()) > this.budgets.memoryBytes * 0.5) this.scheduleFlush('size');
    });
  }

  /** Test helper: true when a hook is in the live call path for `name`. */
  hookState(name: string): string | null { return this.hooks.find((h) => h.name === name)?.state ?? null; }

  // ------------------------------------------------------------------ remotes (container handshake) and manifests

  attachRemote(opts: { mfe: string; entryUrl: string; container: any; manifestUrl?: string; targetWindow?: Window; initialized?: unknown }): any {
    const { mfe, entryUrl, container } = opts;
    const isolatedFrame = opts.targetWindow ? opts.targetWindow !== g : undefined;
    this.activity(mfe).isolatedFrame = !!isolatedFrame;
    const rec = (op: string, note?: string, card?: CardTier) => this.safe('remote.' + op, () => {
      const id = this.canon(mfe);
      const ev = this.record({ kind: 'remote', op, resource: `remote::${id}`, ...this.resolve(), mfe: id, entryUrl, ...(opts.manifestUrl ? { manifestUrl: opts.manifestUrl } : {}), ...(isolatedFrame !== undefined ? { isolatedFrame } : {}), ...(note ? { note: truncate(scrubString(note)) } : {}) });
      if (card) ev.card = card;
    });
    rec('loaded');
    // The MF2 runtime has already called init() when its initContainer hook fires: record it here.
    if (opts.initialized !== undefined) { this.checkpoint('remote.init'); rec('init', shareScopeSummary(opts.initialized)); }
    if (!container || typeof container !== 'object') return container;
    const origInit = container.init; const origGet = container.get;
    if (typeof origInit === 'function' && !isCrosshairsHook(origInit)) {
      const init = (shareScope: any) => {
        this.checkpoint('remote.init');
        rec('init', shareScopeSummary(shareScope));
        try { return origInit.call(container, shareScope); } catch (e) { rec('init-error', String((e as Error)?.message), 'yellow'); throw e; }
      };
      (init as any)[Symbol.for('crosshairs.hook')] = 'container.init';
      try { container.init = init; } catch { /* frozen container */ }
    }
    if (typeof origGet === 'function' && !isCrosshairsHook(origGet)) {
      const get = (key: string) => {
        this.activity(mfe).gets++;
        rec('get', `exposed ${key}`);
        let p: any;
        try { p = origGet.call(container, key); } catch (e) { rec('load-error', String((e as Error)?.message), 'yellow'); throw e; }
        if (p && typeof p.then === 'function') {
          return this.n.then.call(p, (f: any) => { this.checkpoint('remote.get'); return f; }, (e: any) => { rec('load-error', String(e?.message ?? e), 'yellow'); throw e; });
        }
        this.checkpoint('remote.get');
        return p;
      };
      (get as any)[Symbol.for('crosshairs.hook')] = 'container.get';
      try { container.get = get; } catch { /* frozen container */ }
    }
    return container;
  }

  /** Records a container handshake step reported by a loader (e.g. the MF2 runtime's onLoad). */
  /** The MFE id for a remote name the runtime plugin used before the remote's bundle named itself. */
  private canon(mfe: string): string { return this.remoteNames.get(mfe) ?? mfe; }

  /**
   * The runtime plugin describes a remote at container init, before any of its modules ran, so under its federation
   * name. Once the bundle names its MFE, its activity and descriptor move to the MFE id: one compliance row, not two.
   */
  private aliasRemote(name: string, mfe: string): void {
    const a = this.remoteActivity.get(name);
    if (a) {
      const b = this.remoteActivity.get(mfe);
      if (b) { b.gets += a.gets; b.loadErrors += a.loadErrors; b.isolatedFrame ||= a.isolatedFrame; } else this.remoteActivity.set(mfe, a);
      this.remoteActivity.delete(name);
    }
    const d = this.remotes.get(name);
    if (d) {
      this.remotes.delete(name);
      if (!this.remotes.has(mfe)) {
        d.mfe = mfe;
        const m = this.manifests.get(mfe);
        if (m && !d.ownerTeam) d.ownerTeam = m.ownerTeam;
        this.remotes.set(mfe, d);
      }
    }
  }

  private activity(mfe: string) {
    mfe = this.canon(mfe);
    let a = this.remoteActivity.get(mfe);
    if (!a) { a = { gets: 0, loadErrors: 0, isolatedFrame: false }; this.remoteActivity.set(mfe, a); }
    return a;
  }

  recordRemote(mfe: string, entryUrl: string, op: string, note?: string): void {
    mfe = this.canon(mfe);
    if (op === 'get') this.activity(mfe).gets++;
    this.safe('remote.' + op, () => {
      this.record({ kind: 'remote', op, resource: `remote::${mfe}`, ...this.resolve(), mfe, entryUrl, ...(note ? { note: truncate(scrubString(note)) } : {}) });
    });
  }

  remoteLoadFailed(mfe: string, entryUrl: string, message: string): void {
    mfe = this.canon(mfe);
    this.activity(mfe).loadErrors++;
    this.safe('remote.fail', () => {
      const ev = this.record({ kind: 'remote', op: 'load-error', resource: `remote::${mfe}`, ...this.resolve(), mfe, entryUrl, note: truncate(scrubString(message)) });
      ev.card = 'yellow';
    });
  }

  /**
   * The MFE id a remote's own bundle declared for its Module Federation name (sent with the bundle's build stamp),
   * or null. The federation runtime plugin uses it to name a remote without an mfeNames map.
   */
  remoteMfe(federationName: string): string | null {
    return typeof federationName === 'string' ? this.remoteNames.get(federationName) ?? null : null;
  }

  async loadManifest(opts: { mfe: string; entryUrl: string; manifestPath?: string; manifestUrl?: string; isolatedFrame?: boolean }): Promise<NormalizedRemoteDescriptor> {
    opts = { ...opts, mfe: this.canon(opts.mfe) };
    const cm = this.manifests.get(opts.mfe);
    const fetchImpl = this.n.fetch ?? g.fetch;
    let d: NormalizedRemoteDescriptor;
    try {
      d = await fetchAndNormalize({ entryUrl: opts.entryUrl, manifestPath: opts.manifestPath, manifestUrl: opts.manifestUrl, crosshairsManifest: cm, remoteKey: opts.mfe, isolatedFrame: opts.isolatedFrame, fnMetaBuildId: this.mfes.get(opts.mfe)?.buildId ?? undefined }, fetchImpl);
    } catch {
      d = normalizeRemote({ entryUrl: opts.entryUrl, crosshairsManifest: cm, remoteKey: opts.mfe });
    }
    if (this.remoteNames.has(d.mfe)) { d.mfe = this.canon(d.mfe); const m = this.manifests.get(d.mfe); if (m && !d.ownerTeam) d.ownerTeam = m.ownerTeam; }
    if (!this.remotes.has(d.mfe) && this.remotes.size >= MAX_REGISTERED_MFES) { this.ledgerDrops.mfes++; return d; }
    this.remotes.set(d.mfe, d);
    const st = this.mfeState(d.mfe);
    this.noteBuild(d.mfe, d.buildId);
    if (!st.buildId) st.buildId = d.buildId;
    return d;
  }

  registerRemote(d: NormalizedRemoteDescriptor): void {
    if (!this.remotes.has(d.mfe) && this.remotes.size >= MAX_REGISTERED_MFES) { this.ledgerDrops.mfes++; return; }
    this.remotes.set(d.mfe, d); this.activity(d.mfe);
  }

  /**
   * Compliance board rows: every remote seen, with its stamp status, plugin version, manifest presence and
   * load errors. "Present but unstamped" (a compliance finding) is distinct from a surface Crosshairs can't
   * instrument (a coverage limitation). A remote counts as unstamped only once its code was requested.
   */
  compliance(): ComplianceRow[] {
    const rows: ComplianceRow[] = [];
    const names = new Set<string>([...this.remoteActivity.keys(), ...this.remotes.keys()]);
    for (const mfe of [...names].sort()) {
      const act = this.remoteActivity.get(mfe) ?? { gets: 0, loadErrors: 0, isolatedFrame: false };
      const d = this.remotes.get(mfe);
      const st = this.stamps.get(mfe);
      const stamp: ComplianceRow['stamp'] = st ? (st.status === 'legacy' ? 'legacy-stamp' : st.status === 'unsupported' ? 'unsupported-stamp' : 'stamped')
        : act.gets > 0 ? 'unstamped' : 'not-loaded-yet';
      rows.push({
        mfe, loaded: act.gets > 0 || !!d, isolatedFrame: act.isolatedFrame, stamp,
        pluginVersion: st?.pluginVersion ?? null, stalePlugin: !!st && (st.status === 'stale' || st.status === 'legacy'),
        manifest: this.manifests.has(mfe) ? 'present' : 'missing', manifestKind: d?.manifestKind ?? null,
        buildId: this.fnBuildIds.get(mfe) ?? d?.buildId ?? st?.buildId ?? null,
        ownerTeam: this.mfes.get(mfe)?.ownerTeam ?? this.manifests.get(mfe)?.ownerTeam ?? st?.ownerTeam ?? null,
        loadErrors: act.loadErrors,
      });
    }
    return rows;
  }

  private unstampedCarded = new Set<string>();
  /** Raises one 'unstamped-remote' finding per remote whose code ran without build-plugin stamps. */
  private cardUnstamped(): void {
    for (const r of this.compliance()) {
      if (r.stamp !== 'unstamped' || r.isolatedFrame || this.unstampedCarded.has(r.mfe)) continue;
      this.unstampedCarded.add(r.mfe);
      const ev = this.record({ kind: 'remote', op: 'unstamped', resource: `remote::${r.mfe}`, mfe: r.mfe, epoch: null, offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'exact', chainId: null, note: 'remote code ran without build-plugin stamps' });
      this.addViolation(ev, { card: 'yellow', rule: 'unstamped-remote', resource: `remote::${r.mfe}` });
    }
  }

  // ------------------------------------------------------------------ cross-origin bridge (crosshairs:v1)

  enableBridge(origins: string[]): void {
    this.bridge = { origins: new Set(origins), lastSeq: new Map(), accepted: 0, dropped: 0 };
    this.n.winAddEventListener.call(g, 'message', (e: MessageEvent) => this.safe('bridge.receive', () => this.onBridgeMessage(e)));
  }

  private onBridgeMessage(e: MessageEvent): void {
    const b = this.bridge; if (!b) return;
    const data: any = e.data;
    if (!data || typeof data !== 'object' || data.protocol !== BRIDGE_PROTOCOL) return;
    const drop = (cause: string, why: string) => { b.dropped++; this.bridgeDrops[cause] = (this.bridgeDrops[cause] ?? 0) + 1; this.lifecycle('bridge-drop', null, { note: why }); };
    // Non-allowlisted frames are counted and ignored (no trail entry per message, so a noisy frame can't flood the ring).
    if (!b.origins.has(e.origin)) { b.dropped++; this.bridgeDrops.origin = (this.bridgeDrops.origin ?? 0) + 1; if (this.bridgeDrops.origin <= 3) this.lifecycle('bridge-drop', null, { note: `origin not allowlisted: ${truncate(e.origin, 60)}` }); return; }
    // Wire version: absent = 1 (0.2.0 frames). Known versions are read fully; a newer one is read for the fields
    // this version knows and counted as mixed-version; anything that isn't a positive integer is rejected.
    const v = data.v === undefined ? 1 : data.v;
    if (!Number.isInteger(v) || v < 1) return drop('schema', 'bad wire version');
    if (!ACCEPTED_BRIDGE_WIRE_VERSIONS.includes(v)) { this.bridgeMixedVersions++; if (this.bridgeMixedVersions === 1) this.lifecycle('bridge-mixed-version', null, { note: `peer wire v${v}, reading known fields only` }); }
    if (typeof data.mfe !== 'string' || !/^[A-Za-z0-9@/._-]{1,80}$/.test(data.mfe)) return drop('schema', 'missing or invalid mfe');
    if (data.payload !== undefined && (typeof data.payload !== 'object' || data.payload === null || Array.isArray(data.payload)) && typeof data.payload !== 'string') return drop('schema', 'payload is not an object');
    // event.source must be one of our frames (a child window), never ourselves or an unrelated window.
    const frames = Array.from(g.document?.querySelectorAll?.('iframe') ?? []) as HTMLIFrameElement[];
    if (!e.source || e.source === g || !frames.some((f) => f.contentWindow === e.source)) return drop('source', 'event.source is not a registered frame');
    if (rawSize(data.payload) >= 64 * 1024) return drop('size', 'payload >= 64KB');
    const key = `${e.origin}|${data.mfe}`;
    const last = b.lastSeq.get(key) ?? 0;
    if (typeof data.seq !== 'number' || data.seq <= last) return drop('seq', 'replayed or non-monotonic seq');
    let payload: any = data.payload;
    if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { payload = {}; } }
    if (payload && payload.resource !== undefined && (typeof payload.resource !== 'string' || payload.resource.length > 300)) return drop('schema', 'invalid resource');
    if (payload && payload.kind !== undefined && !['seam', 'violation', 'error'].includes(payload.kind)) return drop('schema', 'invalid kind');
    b.lastSeq.set(key, data.seq);
    b.accepted++;
    const mfe = typeof data.mfe === 'string' ? data.mfe : null;
    const resource = typeof payload?.resource === 'string' ? payload.resource : `frame::${mfe}`;
    const key2 = resource.split('::').pop() ?? '';
    const ev = this.record({
      kind: payload?.kind === 'error' ? 'error' : 'message', op: `bridge:${String(payload?.op ?? 'event').slice(0, 20)}`, resource,
      mfe, epoch: null, offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'unknown', chainId: null,
      isolatedFrame: true, frameSeq: data.seq, after: withBoundary('bridge', () => previewValue(key2, payload?.value)), entryUrl: typeof data.entryUrl === 'string' ? truncate(data.entryUrl, 200) : undefined,
    });
    if (ev.entryUrl === undefined) delete ev.entryUrl;
    if (isSensitiveKey(key2) && /^(storage|win)::/.test(resource)) this.addViolation(ev, { card: 'red', rule: 'secret-write', resource, enforceable: true, causalityStatus: 'confirmed', before: REDACTED, after: REDACTED });
  }

  // ------------------------------------------------------------------ errors, causality, incident freeze

  private installErrorListeners(): void {
    const add = this.n.winAddEventListener;
    if (!add) return;
    const win = g;
    add.call(win, 'error', (e: ErrorEvent) => this.reportError(e.error ?? new Error(String(e.message ?? 'Script error')), { source: 'window.error' }));
    add.call(win, 'unhandledrejection', (e: PromiseRejectionEvent) => this.reportError(e.reason, { source: 'unhandledrejection' }));
  }

  reportError(err: unknown, info: { source: string; mfe?: string | null; componentStack?: string; fiber?: Record<string, unknown> | null } = { source: 'manual' }): Incident | null {
    if (!this.active) return null;
    if (err && typeof err === 'object') {
      if (this.reportedErrors.has(err)) return this.incident;
      this.reportedErrors.add(err);
    }
    let result: Incident | null = this.incident;
    this.safe('error.report', () => {
      this.checkpoint('error');
      const tag = err && typeof err === 'object' ? this.errorTags.get(err) : undefined;
      const a = tag?.attribution ?? this.resolve();
      const chainId = tag?.chainId ?? a.chainId;
      const mfe = info.mfe ?? a.mfe;
      const e = err as Error;
      const ev = this.record({ kind: 'error', op: info.source, resource: mfe ? `mfe::${mfe}` : null, ...a, mfe, chainId, after: truncate(scrubString(`${e?.name ?? 'Error'}: ${e?.message ?? String(err)}`)) });
      const { status, record } = this.evaluateCausality(chainId, ev.seq, mfe, a);
      if (status !== 'unknown' && record) {
        const v = this.addViolation(ev, {
          card: 'red', rule: 'causal-chain', resource: record.resource, causalityStatus: status, enforceable: status === 'confirmed',
          previousWriter: record.writer.mfe,
          // The fix is at the writer: carry its stamped location for the Stage 1 artifact's fixLocation.
          fixFile: record.writer.offendingFile ?? null, fixLine: record.writer.offendingLine ?? null, fixSymbol: record.writer.offendingSymbol ?? null,
        });
        void v;
      }
      if (!this.incident) {
        this.frozen = true;
        const inc: Incident = {
          schemaVersion: ARTIFACT_SCHEMA_VERSION,
          envelope: this.envelope(),
          // Session-qualified so incidents from different sessions never collide in a shared store.
          incidentId: `inc-${String(ev.seq).padStart(4, '0')}-${this.sessionId.slice(2, 10)}`,
          fingerprint: '',
          frozenAtSeq: ev.seq,
          error: {
            name: truncate(String(e?.name ?? 'Error'), 60), message: truncate(scrubString(String(e?.message ?? err))), mfe, source: info.source,
            ...(info.componentStack ? { componentStack: truncate(scrubString(info.componentStack), 600) } : {}),
            offendingSymbol: a.offendingSymbol, callingComponent: a.callingComponent, attributionConfidence: a.attributionConfidence,
            t: ev.t, ownerTeam: mfe ? this.mfes.get(mfe)?.ownerTeam ?? this.manifestFor(mfe)?.ownerTeam ?? null : null,
            ...(a.offendingFile != null ? { offendingFile: a.offendingFile, offendingLine: a.offendingLine ?? null } : {}),
          },
          causalityStatus: status,
          card: status === 'unknown' ? null : 'red',
          enforceable: status === 'confirmed',
          causalRecord: record,
          firstErrorFiber: info.fiber ? (sanitize(info.fiber) as Record<string, unknown>) : null,
          trail: this.trail.toArray().map((t) => ({ ...t })),
          coverage: this.coverage(),
        };
        inc.fingerprint = incidentFingerprint(inc);
        this.incident = withBoundary('export', () => redactArtifact(inc));
        // Immediate crash capture: the first error posts itself (and a snapshot) to every enabled sink.
        if (this.opts.autoFlush ?? true) {
          this.transport.enqueue('incident', this.incident, { id: this.incident.incidentId, seq: ev.seq, eventCount: this.incident.trail.length });
          this.scheduleFlush('crash');
        }
      }
      result = this.incident;
    });
    return result;
  }

  /**
   * confirmed: in the error's causal chain the victim read a resource whose observed value came from a
   *            Yellow-carded write by a different MFE (proven cross-consumption).
   * correlated: a Yellow card preceded the error but no consumption is proven.
   * unknown: nothing to relate.
   */
  private evaluateCausality(chainId: number | null, errorSeq: number, victimMfe: string | null, a: Attribution): { status: CausalityStatus; record: CausalRecord | null } {
    const writerOf = (v: Violation, _resource: string): CausalRecord['writer'] => ({
      mfe: v.mfe, ownerTeam: v.ownerTeam, buildId: v.buildId, offendingSymbol: v.offendingSymbol, enclosingComponent: v.enclosingComponent, seq: v.seq, rule: v.rule,
      t: v.t, attributionConfidence: v.attributionConfidence,
      ...(v.offendingFile != null ? { offendingFile: v.offendingFile, offendingLine: v.offendingLine ?? null } : {}),
      ...(v.before !== undefined ? { before: v.before } : {}),
      ...(v.after !== undefined ? { after: v.after } : {}),
      ...(v.subKey !== undefined ? { subKey: v.subKey } : {}),
    });
    const teamOf = (mfe: string | null) => (mfe ? this.mfes.get(mfe)?.ownerTeam ?? this.manifestFor(mfe)?.ownerTeam ?? null : null);
    if (chainId != null) {
      for (const r of this.chainReads.get(chainId) ?? []) {
        if (r.observedWriteSeq == null || r.seq > errorSeq) continue;
        const w = this.flaggedWrites.get(r.observedWriteSeq);
        if (w && w.card === 'yellow' && r.mfe && w.mfe !== r.mfe) {
          return {
            status: 'confirmed',
            record: {
              resource: r.resource, writer: writerOf(w, r.resource),
              victim: { mfe: r.mfe, journey: r.component ?? r.symbol, readSeq: r.seq, buildId: this.mfes.get(r.mfe)?.buildId ?? null, ownerTeam: teamOf(r.mfe) },
              relation: 'consumed',
            },
          };
        }
      }
    }
    let latest: Violation | undefined;
    for (const v of this.flaggedWrites.values()) if (v.card === 'yellow' && v.seq < errorSeq && (!latest || v.seq > latest.seq)) latest = v;
    if (latest) {
      return {
        status: 'correlated',
        record: {
          resource: latest.resource, writer: writerOf(latest, latest.resource),
          victim: { mfe: victimMfe, journey: a.callingComponent ?? a.offendingSymbol, readSeq: null, buildId: victimMfe ? this.mfes.get(victimMfe)?.buildId ?? null : null, ownerTeam: teamOf(victimMfe) },
          relation: 'temporal',
        },
      };
    }
    return { status: 'unknown', record: null };
  }

  // ------------------------------------------------------------------ output

  coverage(): Coverage {
    const has = (n: string) => this.hooks.some((h) => h.name === n);
    const lim = new Set(this.limitations);
    if (this.closedShadowRoots) lim.add(`${this.closedShadowRoots} closed Shadow DOM root(s) seen and not inspected.`);
    if (this.crossOriginSheets) lim.add(`${this.crossOriginSheets} cross-origin stylesheet(s) could not be read.`);
    if (!this.bridge) lim.add('Cross-origin frames: no crosshairs:v1 bridge enabled; frames are unobserved.');
    lim.add('Undeclared window globals are detected by checkpoint diff, not at write time; only declared watchGlobals are intercepted.');
    lim.add('Cache reads and writes after an await inherit the context of the code that opened that cache (attributionConfidence "inherited").');
    lim.add('CSS reads are seen only through getPropertyValue on custom properties; class collisions compare plain property values per exact selector.');
    return {
      storage: has('Storage.setItem') ? 'active' : 'unavailable',
      cacheStorage: has('Cache.put') ? 'active' : 'unavailable',
      windowGlobals: 'partial',
      css: has('Node.appendChild') && this.mo ? 'active' : has('Node.appendChild') ? 'partial' : 'unavailable',
      asyncContext: has('setTimeout') ? 'partial' : 'unavailable',
      crossOriginFrames: this.bridge ? 'partial' : 'unavailable',
      limitations: [...lim].sort(),
    };
  }

  private telemetry(memoryBytes: number) {
    const sorted = [...this.latencies].sort((x, y) => x - y);
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return {
      hookLatencyMs: { p50: r(percentile(sorted, 50)), p95: r(percentile(sorted, 95)), samples: sorted.length },
      memoryBytes, budgets: { ...this.budgets }, hookCalls: this.hookCalls,
    };
  }

  /** Hook coverage per seam, as the health report shows it. */
  private hookCoverage(): Record<string, SeamState> {
    const out: Record<string, SeamState> = {};
    for (const [k, v] of [...this.seams.entries()].sort(([a], [b]) => a.localeCompare(b))) out[k] = v;
    return out;
  }

  /** Builds a health report (start, snapshot or end). Pure read of collector state; never throws. */
  health(phase: 'start' | 'snapshot' | 'end' = 'snapshot', memoryBytes?: number): HealthReport {
    this.resolvePendingCauses();
    const sorted = [...this.latencies].sort((x, y) => x - y);
    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    const p50 = r3(percentile(sorted, 50)); const p95 = r3(percentile(sorted, 95));
    const bytes = memoryBytes ?? estimateBytes(this.trail.toArray());
    const ts = this.transport.summary();
    const lostOrTripped = (st: SeamState) => Object.entries(this.hookCoverage()).filter(([, v]) => v === st).map(([k]) => k);
    const base = {
      healthSchemaVersion: HEALTH_SCHEMA_VERSION,
      phase: phase === 'snapshot' ? 'snapshot' : phase,
      envelope: this.envelope(),
      bootStatus: {
        status: this.bootStatus, bootPhase: this.bootPhase, zoneDetectedAtSeq: this.zoneDetectedAtSeq,
        hookTiming: this.bootPhase === 'pre-mount' ? 'pre-host' : 'post-host', enabled: this.active,
        instrumentationErrors: this.instrumentationErrors.length, transitions: this.seamTransitions.map((t) => ({ ...t })),
        ...(this.killedReason ? { killedReason: this.killedReason } : {}),
      },
      hookCoverage: this.hookCoverage(),
      hookCoverageChanges: { lost: lostOrTripped('lost'), restored: this.seamTransitions.filter((t) => t.to === 'restored' && this.bootStatus !== 'killed').map((t) => t.seam), tripped: lostOrTripped('tripped') },
      droppedEvents: {
        total: this.ringOverflow + this.transport.queueOverflowEvents + this.redactionFailures,
        ringOverflow: this.ringOverflow, queueOverflow: this.transport.queueOverflowEvents, redactionFailure: this.redactionFailures,
        truncated: this.trail.evicted > 0,
      },
      queueDepth: {
        depth: ts.queueDepth, capacity: ts.queueCapacity,
        emptied: phase === 'end' ? (this.transport.lastDrain?.emptied ?? ts.queueDepth === 0) : null,
        drainMethod: phase === 'end' ? this.transport.lastDrain?.method ?? null : null,
        drainConfirmed: phase === 'end' ? this.transport.lastDrain?.confirmed ?? null : null,
      },
      sinkFailures: ts.sinks.map((x) => ({ sink: x.name, state: x.state, failures: x.failures, undelivered: x.undelivered, lastErrorClass: x.lastErrorClass })),
      redactionRemovals: redactionCounters(),
      attributionUnknown: {
        count: this.unknownTotal, total: this.eventsTotal,
        pct: this.eventsTotal ? Math.round((this.unknownTotal / this.eventsTotal) * 1000) / 10 : 0,
        byCause: { ...this.unknownByCause },
      },
      memory: { bytes, baselineBytes: this.baselineBytes, budgetBytes: this.budgets.memoryBytes, budgetExceeded: bytes > this.budgets.memoryBytes },
      hookLatency: { p50, p95, samples: sorted.length, budgetP50: this.budgets.p50Ms, budgetP95: this.budgets.p95Ms, budgetExceeded: p50 > this.budgets.p50Ms || p95 > this.budgets.p95Ms },
      thresholds: { ...this.thresholds },
      stage1: {
        ringCapacity: TRAIL_CAPACITY, coalescedEvents: this.coalescedTotal, coalescePerSecond: this.coalescePerSecond,
        preBootQueue: { ...this.preBoot }, routeEpoch: this.routeEpoch, teardownGraceMs: this.teardownGraceMs,
        manifestSchemaSkew: [...this.skewMfes.entries()].map(([k, version]) => { const i = k.indexOf('\u0000'); return i < 0 ? { mfe: k, version } : { mfe: k.slice(0, i), buildId: k.slice(i + 1), version }; }).sort((a, b) => a.mfe.localeCompare(b.mfe)), skewSuppressed: this.skewSuppressed, manifestContested: this.manifestContested,
        retention: { tracked: [...this.handles.values()].reduce((n, l) => n + l.length, 0), checks: this.retentionChecks, dropped: this.handleDrops },
        ledger: { resources: this.lastWriters.size, evicted: this.ledgerDrops.ledger, violationResourcesDropped: this.ledgerDrops.violations, mfesDropped: this.ledgerDrops.mfes, singletonsDropped: this.ledgerDrops.singletons },
        epochRaces: this.epochRaces,
        unobservedStorageKeys: this.unobservedKeys,
        runtimeCopies: this.runtimeCopies.slice(),
        singletons: this.singletons.size, dualInstance: [...this.dualInstanceMfes].sort(),
        hostPolicy: { configured: this.hostPolicy.configured, policyVersion: this.hostPolicy.version },
        payloadPolicy: this.payloadPolicy, payloadPolicySource: this.payloadPolicySource,
      },
    } as Omit<HealthReport, 'degraded' | 'degradedReasons'>;
    const d = evaluateDegradation(base);
    return { ...base, degraded: d.degraded, degradedReasons: d.reasons } as HealthReport;
  }

  private logHealthOnce(boundary: 'start' | 'end', h: HealthReport): void {
    if (!this.consoleOn || this.loggedBoundaries.has(boundary)) return;
    this.loggedBoundaries.add(boundary);
    logHealth(this.n.console, h);
  }

  /** All registries, versioned, for `status` and the snapshot. */
  registries(): Record<string, unknown> {
    return {
      version: REGISTRY_VERSION,
      attribution: { stampFormatVersion: STAMP_FORMAT_VERSION, acceptedStampVersions: [...ACCEPTED_STAMP_VERSIONS], entries: [...this.stamps.values()].map((x) => ({ ...x })).sort((a, b) => a.mfe.localeCompare(b.mfe)) },
      contracts: {
        manifests: [...this.manifests.values()].map((m) => ({ mfe: m.mfe, ownerTeam: m.ownerTeam, repository: m.repository ?? null, manifestVersion: m.manifestVersion ?? 1, read: m.approved?.read?.length ?? 0, write: m.approved?.write?.length ?? 0, watchGlobals: m.watchGlobals?.length ?? 0, scopePrefix: m.css?.scopePrefix ?? null, multiWriter: m.multiWriter?.length ?? 0 })).sort((a, b) => a.mfe.localeCompare(b.mfe)),
        errors: [...this.manifestErrors],
        repeated: [...this.manifestRepeats.entries()].map(([mfe, count]) => ({ mfe, count })).sort((a, b) => a.mfe.localeCompare(b.mfe)),
      },
      eventSources: this.hookCoverage(),
      sinks: this.transport.summary(),
      policy: this.policy.summary(),
      adapters: this.adapters.map((a) => ({ name: a.name, version: a.version ?? null, resolveOwner: typeof a.resolveOwner === 'function', resolveFromDom: typeof a.resolveFromDom === 'function', summarizeFirstError: typeof a.summarizeFirstError === 'function' })),
      redaction: redactionPolicySummary(),
      bridge: this.bridge ? { protocol: BRIDGE_PROTOCOL, acceptedWireVersions: [...ACCEPTED_BRIDGE_WIRE_VERSIONS], origins: [...this.bridge.origins].sort(), accepted: this.bridge.accepted, dropped: this.bridge.dropped, droppedBy: { ...this.bridgeDrops }, mixedVersion: this.bridgeMixedVersions } : null,
      budgets: { ...this.budgets, maxEventDepth: this.maxEventDepth, maxStackDepth: this.maxStackDepth, stackOverflowSkips: this.stackOverflowSkips, watermark: this.watermark },
      hostPolicy: { configured: this.hostPolicy.configured, policyVersion: this.hostPolicy.version },
    };
  }

  snapshot(phase: 'snapshot' | 'end' = 'snapshot', light = false): Snapshot {
    if (!light) {
      const was = this.exporting; this.exporting = true;
      try { this.checkpoint('snapshot'); this.scanStyles(); this.cardUnstamped(); } finally { this.exporting = was; }
    }
    this.resolvePendingCauses();
    const trail = this.trail.toArray().map((t) => ({ ...t }));
    const lastWriterByResource: Record<string, WriterEntry[]> = {};
    for (const [k, v] of this.lastWriters) lastWriterByResource[k] = v.map((x) => ({ ...x }));
    const governanceViolationsByResource: Record<string, Violation[]> = {};
    for (const [k, v] of this.violations) {
      for (const x of v) if (!x.artifactFingerprint && !light) { try { const art = buildArtifact(x, null); if (art) x.artifactFingerprint = art.fingerprint; } catch { /* fail-open */ } }
      governanceViolationsByResource[k] = v.map((x) => ({ ...x }));
    }
    const mfes: Record<string, MfeState> = {};
    for (const [k, v] of this.mfes) mfes[k] = { ...v };
    const body = {
      schemaVersion: ARTIFACT_SCHEMA_VERSION, envelope: this.envelope(), env: this.env, bootPhase: this.bootPhase, zoneDetectedAtSeq: this.zoneDetectedAtSeq, frozen: this.frozen, seq: this.seq,
      trailCapacity: TRAIL_CAPACITY, trailDropped: this.trail.evicted, trailTruncated: this.trail.evicted > 0,
      mfes, remotes: [...this.remotes.values()].map((d) => (this.fnBuildIds.has(d.mfe) ? { ...d, buildId: this.fnBuildIds.get(d.mfe)!, buildIdSource: 'fn-meta' as const } : { ...d })), trail, lastWriterByResource, governanceViolationsByResource,
      cards: { ...this.cards }, redCards: this.redCards.map((x) => ({ ...x })),
      incident: this.incident ? { incidentId: this.incident.incidentId, causalityStatus: this.incident.causalityStatus, card: this.incident.card } : null,
      instrumentationErrors: this.instrumentationErrors.map((x) => ({ ...x })),
      hooks: this.hooks.map((h) => ({ target: h.name, state: h.state })),
      coverage: this.coverage(),
      profiler: JSON.parse(boundedProfiler(this.profiler)),
      registries: this.registries(),
      compliance: this.compliance(),
      detected: this.detector.list(),
      flushes: { count: this.flushCount, byReason: { ...this.flushReasons }, lastExportedSeq: this.lastExportedSeq },
    };
    const memoryBytes = estimateBytes(body);
    // Everything in this snapshot is now exported: evicting it later is not a loss.
    this.lastExportedSeq = this.seq;
    const latest = this.health(phase, memoryBytes);
    return withBoundary('export', () => redactArtifact({ ...body, telemetry: this.telemetry(memoryBytes), health: { start: this.healthStart ?? latest, latest } })) as Snapshot;
  }

  incidentArtifact(): Incident | null { return this.incident ? withBoundary('export', () => redactArtifact(this.incident!)) : null; }

  /** Compact status for `window.__CROSSHAIRS__.status()` (developer in-browser inspection). */
  status() {
    const h = this.health('snapshot');
    return withBoundary('console', () => redactArtifact({
      envelope: this.envelope(), active: this.active, bootStatus: h.bootStatus.status, degraded: h.degraded, degradedReasons: h.degradedReasons,
      cards: { ...this.cards }, incident: this.incident?.incidentId ?? null, hookCoverage: h.hookCoverage, droppedEvents: h.droppedEvents,
      sinks: this.transport.summary().sinks.map((x) => ({ name: x.name, state: x.state, sent: x.sent, failures: x.failures })),
      compliance: this.compliance(),
    }));
  }

  /**
   * Flush to every enabled sink (route change, watermark, size, crash, hidden, logout or manual).
   * Resolves true when the snapshot was delivered to every sink (bounded wait), false otherwise. Never rejects.
   */
  async flush(reason = 'manual'): Promise<boolean> {
    // Disabled or killed: zero sink exports (proof gate 5).
    if (!this.active) return false;
    try {
      const snap = this.snapshot();
      this.flushCount++; this.flushReasons[reason] = (this.flushReasons[reason] ?? 0) + 1;
      const queued = this.transport.enqueue('flush', snap, { id: `${snap.envelope.sessionId}:${snap.envelope.instance.instanceId}:${snap.seq}`, seq: snap.seq, eventCount: snap.trail.length });
      if (this.incident && reason === 'manual') this.transport.enqueue('incident', this.incident, { id: this.incident.incidentId, seq: this.seq, eventCount: this.incident.trail.length });
      if (!queued) return false;
      // Delivered means: nothing new undelivered, nothing pushed out of the queue, and no kill while it settled.
      const lost = () => this.transport.sinks.reduce((n, x) => n + x.undelivered, 0) + this.transport.queueOverflow;
      const before = lost();
      const settled = await this.transport.settle(5000);
      return settled && this.active && lost() === before;
    } catch { return false; }
  }

  /** SIT sink: browser download of the snapshot. */
  export(filename = 'crosshairs-latest.json'): string {
    const text = serializeArtifact(this.snapshot());
    try {
      const blob = new g.Blob([text], { type: 'application/json' });
      const a = g.document.createElement('a');
      a.href = g.URL.createObjectURL(blob); a.download = filename; a.click();
    } catch { /* non-DOM */ }
    return text;
  }
}

/** Validates an untrusted crosshairs.manifest.json. Returns a cleaned copy, or null with a reason. */
export function validateManifest(input: unknown, err: (e: string) => void): CrosshairsManifest | null {
  let m = input as Record<string, any>;
  if (!m || typeof m !== 'object' || Array.isArray(m)) { err('manifest is not an object'); return null; }
  // Stage 1 naming (mfeId, team) is accepted as an alias for mfe and ownerTeam.
  if (m.mfe === undefined && typeof m.mfeId === 'string') m = { ...m, mfe: m.mfeId };
  if (m.ownerTeam === undefined && typeof m.team === 'string') m = { ...m, ownerTeam: m.team };
  if (typeof m.mfe !== 'string' || !/^[A-Za-z0-9@/._-]{1,80}$/.test(m.mfe)) { err('manifest has no valid mfe'); return null; }
  if (typeof m.ownerTeam !== 'string' || !m.ownerTeam.trim()) { err(`${m.mfe}: manifest has no ownerTeam`); return null; }
  const mv = m.manifestVersion === undefined ? 1 : m.manifestVersion;
  if (!Number.isInteger(mv) || mv < 1) { err(`${m.mfe}: invalid manifestVersion`); return null; }
  if (mv > 1) err(`${m.mfe}: manifestVersion ${mv} is newer than this runtime reads (1); unknown fields ignored`);
  const strs = (xs: unknown, what: string) => {
    if (xs === undefined) return undefined;
    if (!Array.isArray(xs)) { err(`${m.mfe}: ${what} is not an array`); return []; }
    const ok = xs.filter((x) => typeof x === 'string' && x.length <= 300).slice(0, 500);
    if (ok.length !== xs.length) err(`${m.mfe}: ${xs.length - ok.length} invalid ${what} entr${xs.length - ok.length === 1 ? 'y' : 'ies'} dropped`);
    return ok as string[];
  };
  const out: CrosshairsManifest = { mfe: m.mfe, ownerTeam: m.ownerTeam.slice(0, 60) };
  if (typeof m.buildId === 'string') out.buildId = m.buildId.slice(0, 80);
  const repo = parseRepository(m.repository, (e) => err(`${m.mfe}: ${e}`)); if (repo) out.repository = repo;
  if (m.approved && typeof m.approved === 'object') out.approved = { read: strs(m.approved.read, 'approved.read'), write: strs(m.approved.write, 'approved.write') };
  const wg = strs(m.watchGlobals, 'watchGlobals'); if (wg) out.watchGlobals = wg.filter((x) => /^[A-Za-z_$][A-Za-z0-9_$]{0,80}$/.test(x));
  if (m.css && typeof m.css === 'object') out.css = { ...(typeof m.css.scopePrefix === 'string' ? { scopePrefix: m.css.scopePrefix.slice(0, 40) } : {}), ...(Array.isArray(m.css.tokens) ? { tokens: strs(m.css.tokens, 'css.tokens') } : {}) };
  const mw = strs(m.multiWriter, 'multiWriter'); if (mw) out.multiWriter = mw;
  if (mv !== 1) out.manifestVersion = mv;
  if (m.escalation && typeof m.escalation === 'object') out.escalation = { ...(typeof m.escalation.owner === 'string' ? { owner: m.escalation.owner.slice(0, 60) } : {}), ...(typeof m.escalation.channel === 'string' ? { channel: m.escalation.channel.slice(0, 80) } : {}) };
  if (m.fixTemplates && typeof m.fixTemplates === 'object') {
    out.fixTemplates = {};
    for (const [k, v] of Object.entries(m.fixTemplates).slice(0, 20)) if (typeof v === 'string') out.fixTemplates[k] = v.slice(0, 300);
  }
  // Stage 1 fields (schemaVersion 1.x, additive only).
  if (m.schemaVersion !== undefined) {
    if (typeof m.schemaVersion === 'string' && /^\d+\.\d+\.\d+$/.test(m.schemaVersion)) out.schemaVersion = m.schemaVersion;
    else err(`${m.mfe}: schemaVersion must be semver like "1.0.0"; treated as 1.0.0`);
  }
  if (m.role === 'host' || m.role === 'remote') out.role = m.role;
  const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : undefined);
  if (m.globals && typeof m.globals === 'object') {
    const gk = (xs: unknown, what: string) => strs(xs, what)?.filter((x) => /^[A-Za-z_$*][A-Za-z0-9_$*]{0,80}$/.test(x));
    out.globals = {
      ...(m.globals.reads !== undefined ? { reads: gk(m.globals.reads, 'globals.reads') } : {}),
      ...(m.globals.writes !== undefined ? { writes: gk(m.globals.writes, 'globals.writes') } : {}),
      ...(Array.isArray(m.globals.requestedPermissions) ? {
        requestedPermissions: m.globals.requestedPermissions.filter((r: any) => r && typeof r.key === 'string' && ['read', 'write', 'readwrite'].includes(r.access)).slice(0, 100)
          .map((r: any) => ({ key: r.key.slice(0, 80), access: r.access, ...(typeof r.reason === 'string' ? { reason: r.reason.slice(0, 200) } : {}), ...(typeof r.repoRef === 'string' ? { repoRef: r.repoRef.slice(0, 120) } : {}) })),
      } : {}),
    };
  }
  const va = strs(m.vendorAllowlist, 'vendorAllowlist'); if (va) out.vendorAllowlist = va;
  if (m.lifecycle && typeof m.lifecycle === 'object') {
    out.lifecycle = {
      ...(num(m.lifecycle.maxRetainedHandles, 0, 10_000) !== undefined ? { maxRetainedHandles: num(m.lifecycle.maxRetainedHandles, 0, 10_000) } : {}),
      ...(num(m.lifecycle.teardownGraceMs, 0, 10_000) !== undefined ? { teardownGraceMs: num(m.lifecycle.teardownGraceMs, 0, 10_000) } : {}),
      ...(m.lifecycle.allowedPersistentSubscriptions !== undefined ? { allowedPersistentSubscriptions: strs(m.lifecycle.allowedPersistentSubscriptions, 'lifecycle.allowedPersistentSubscriptions') } : {}),
    };
  }
  if (m.state && typeof m.state === 'object' && Array.isArray(m.state.esmSingletons)) {
    out.state = { esmSingletons: m.state.esmSingletons.filter((x: any) => x && typeof x.name === 'string').slice(0, 50).map((x: any) => ({
      name: x.name.slice(0, 80), resetOnUnmount: x.resetOnUnmount === true, allowedCrossRouteKeys: (strs(x.allowedCrossRouteKeys, 'state.esmSingletons.allowedCrossRouteKeys') ?? []),
    })) };
  }
  if (m.layout && typeof m.layout === 'object') {
    out.layout = {
      ...(num(m.layout.maxZIndex, -1e9, 1e9) !== undefined ? { maxZIndex: num(m.layout.maxZIndex, -1e9, 1e9) } : {}),
      ...(m.layout.allowedPortalSelectors !== undefined ? { allowedPortalSelectors: strs(m.layout.allowedPortalSelectors, 'layout.allowedPortalSelectors') } : {}),
      ...(typeof m.layout.styleScopeMode === 'string' ? { styleScopeMode: m.layout.styleScopeMode.slice(0, 40) } : {}),
    };
  }
  if (m.crossRouteRetention === true) out.crossRouteRetention = true;
  return out;
}

// ------------------------------------------------------------------ helpers

/** Top-level JSON object keys whose values changed; '$' for non-object values. */
export function changedSubKeys(before: unknown, after: unknown): string[] {
  const parse = (v: unknown): Record<string, unknown> | null => {
    if (typeof v !== 'string') return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    const t = v.trim();
    if (!t.startsWith('{')) return null;
    try { const o = JSON.parse(t); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
  };
  const b = parse(before); const a = parse(after);
  if (!a) return ['$'];
  const keys = new Set([...Object.keys(a), ...(b ? Object.keys(b) : [])]);
  const out: string[] = [];
  for (const k of keys) {
    const x = b ? b[k] : undefined; const y = a[k];
    // Object keys are page data too (a phone number or user id used as a key): scrubbed like resource keys.
    if (!b || boundedStringify(x, 400) !== boundedStringify(y, 400)) { const sk = scrubKey(k); if (!out.includes(sk)) out.push(sk); }
    if (out.length >= 10) break;
  }
  return out.length ? out : [];
}

/** Approximate serialized size of an untrusted payload without serializing it (stops early past 64KB). */
export function rawSize(v: unknown, depth = 0, acc = { n: 0 }): number {
  if (acc.n >= 65_536 || depth > 6) return acc.n;
  if (typeof v === 'string') acc.n += v.length + 2;
  else if (v === null || typeof v !== 'object') acc.n += 8;
  else for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 1000)) { acc.n += k.length + 4; rawSize(x, depth + 1, acc); if (acc.n >= 65_536) break; }
  return acc.n;
}

function shareScopeSummary(scope: any): string {
  try {
    const pkgs = Object.keys(scope ?? {}).slice(0, 8);
    return `share scope: ${pkgs.map((p) => `${p}@${Object.keys(scope[p] ?? {}).join('|')}`).join(', ')}`;
  } catch { return 'share scope: unreadable'; }
}

function boundedProfiler(p: Record<string, { commits: number; actualMs: number; maxMs: number }>): string {
  const o: Record<string, { commits: number; actualMs: number; maxMs: number }> = {};
  for (const [k, v] of Object.entries(p).slice(0, 20)) o[k] = { commits: v.commits, actualMs: v.actualMs, maxMs: v.maxMs };
  return JSON.stringify(o);
}

/** Rough retained-size estimate over already-sanitized collector state (no app data reaches here unbounded). */
function estimateBytes(v: unknown, depth = 0): number {
  if (v == null) return 4;
  if (typeof v === 'string') return v.length * 2;
  if (typeof v !== 'object') return 8;
  if (depth > 8) return 0;
  let n = 0;
  if (Array.isArray(v)) for (const x of v) n += estimateBytes(x, depth + 1) + 8;
  else for (const [k, x] of Object.entries(v as Record<string, unknown>)) n += k.length * 2 + estimateBytes(x, depth + 1) + 8;
  return n;
}

export { serializeArtifact, sortKeys } from './serialize.js';

/** SIT per-tab opt-in to value previews: `?crosshairs-previews=1` (remembered for the tab) or sessionStorage 'crosshairs:previews' = '1'. */
export function previewsOptIn(): boolean {
  const gg = globalThis as any;
  try {
    if (new URLSearchParams(gg.location?.search ?? '').get('crosshairs-previews') === '1') {
      try { gg.sessionStorage?.setItem('crosshairs:previews', '1'); } catch { /* ignore */ }
      return true;
    }
  } catch { /* ignore */ }
  try { return gg.sessionStorage?.getItem('crosshairs:previews') === '1'; } catch { return false; }
}
