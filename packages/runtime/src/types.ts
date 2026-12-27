/** CrosshairsJS shared types. Schema contracts mirror schemas/*.schema.json (schemaVersion 2). */
import type { Envelope } from './envelope.js';
import type { HealthReport, HealthThresholds, UnknownCause } from './health.js';
import type { PolicyConfig, PolicyMode } from './policy.js';
import type { RedactionPolicy } from './redact.js';
import type { SinkConfig } from './transport.js';
import type { Detected } from './detect.js';
import type { ApprovalState, HostPolicy, MapOrigin, RootKind, SeamReason, SourceMapStatus } from './artifact.js';
export type { ApprovalState, HostPolicy, MapOrigin, RootKind, SeamReason, SourceMapStatus };
export type { Envelope, HealthReport, HealthThresholds, UnknownCause, PolicyConfig, PolicyMode, RedactionPolicy, SinkConfig, Detected };

/** 'uat' covers UAT and pre-prod: opt-in activation, and every sink needs an egress approval. */
export type Env = 'dev' | 'sit' | 'uat';
export type CardTier = 'info' | 'yellow' | 'red';
export type AttributionConfidence = 'exact' | 'inherited' | 'recovered' | 'unknown';
export type AttributionSource =
  | 'fn-meta-stack'
  | 'fn-meta-enclosing'
  | 'async-parent'
  | 'react-owner'
  | 'dom-fiber'
  | 'adapter-dom'
  | 'none';
export type CausalityStatus = 'confirmed' | 'correlated' | 'unknown';
export type CoverageLevel = 'active' | 'partial' | 'unavailable';
export type Surface = 'storage' | 'cacheStorage' | 'windowGlobals' | 'css' | 'asyncContext' | 'crossOriginFrames';

export interface FnMeta {
  mfe: string;
  ownerTeam?: string;
  buildId?: string;
  file: string;
  line: number;
  symbol: string;
  enclosingComponent?: string | null;
  /** 'component' when the function itself is a React/Angular component. */
  kind?: 'component' | 'function' | 'method';
  bodyHash?: string;
  /** Stamp format version (absent on stamps from build plugins before 0.5.0 = format 0). */
  sv?: number;
  /** Build-plugin version that wrote the stamp. */
  pv?: string;
}

/** Per-module registration emitted by the 0.5.0 build plugin (the attribution registry's build-time seed). */
export interface StampInfo { mfe: string; ownerTeam?: string; buildId?: string; sv?: number; pv?: string; /** Module Federation name of the build (from the build plugin's manifest registration). */ federationName?: string }

export interface AttributionEntry {
  mfe: string;
  ownerTeam: string | null;
  buildId: string | null;
  pluginVersion: string | null;
  stampVersion: number;
  status: 'ok' | 'legacy' | 'stale' | 'unsupported';
  modules: number;
  firstSeenSeq: number;
}

/** Where an MFE's source lives (package.json style). `directory` is the MFE's folder inside a monorepo. */
export interface ManifestRepository { url: string; directory?: string }

/**
 * A window global the MFE no longer needs, kept for the retention window so a revert can restore it exactly
 * (`crosshairs permissions archive`). The runtime ignores it: an archived global is not declared.
 */
export interface ArchivedGlobal {
  key: string;
  access: 'read' | 'write' | 'readwrite';
  /** Where the entry came from, so restore puts it back as it was. */
  from: 'reads' | 'writes' | 'requestedPermissions';
  /** UTC date it was archived, YYYY-MM-DD. */
  archivedAt: string;
  /** The host grant's commit reference, when the request carried one; else null. */
  grantRef: string | null;
  reason?: string;
}

export interface CrosshairsManifest {
  mfe: string;
  ownerTeam: string;
  buildId?: string;
  /** Source repository of this MFE, so every finding can be traced back to the code that owns it. */
  repository?: ManifestRepository;
  approved?: { read?: string[]; write?: string[] };
  /** Global window properties to intercept with accessors (host manifest usually lists shared ones). */
  watchGlobals?: string[];
  css?: { scopePrefix?: string; tokens?: string[] };
  /** Resources this MFE may share writes with other MFEs without a clobber card. */
  multiWriter?: string[];
  /** Manifest format version (absent = 1). */
  manifestVersion?: number;
  /** Who tickets for this MFE go to (defaults to ownerTeam). */
  escalation?: { owner?: string; channel?: string };
  /** Team-owned fix-pattern templates per rule, used by explain/--ticket ahead of the built-in wording. */
  fixTemplates?: Record<string, string>;
  /** Stage 1 manifest schema, semver "1.x" (absent = "1.0.0"). A different major degrades this MFE's rules to noop. */
  schemaVersion?: string;
  /** 'host' marks the platform host's own manifest (its declarations are the host's own, not requests). */
  role?: 'host' | 'remote';
  /** Window globals this MFE reads and writes, and permissions it requests from the host (never self-approving). */
  globals?: { reads?: string[]; writes?: string[]; requestedPermissions?: Array<{ key: string; access: 'read' | 'write' | 'readwrite'; reason?: string; repoRef?: string }>; archived?: ArchivedGlobal[] };
  /** Script origins whose global writes are vendor seams (reported as seam metadata, not this MFE's fault). */
  vendorAllowlist?: string[];
  /** Incident class 1: handles that may outlive an unmount, and the teardown grace period. */
  lifecycle?: { maxRetainedHandles?: number; teardownGraceMs?: number; allowedPersistentSubscriptions?: string[] };
  /** Incident class 3: module singletons and whether they reset on unmount or may carry keys across routes. */
  state?: { esmSingletons?: Array<{ name: string; resetOnUnmount?: boolean; allowedCrossRouteKeys?: string[] }> };
  /** Incident class 4: z-index budget, allowed portal roots and how styles are scoped. */
  layout?: { maxZIndex?: number; allowedPortalSelectors?: string[]; styleScopeMode?: string };
  /** A persistent shell MFE whose async work may legitimately span routes. */
  crossRouteRetention?: boolean;
}

/** What `onMfeRegistered` hands a plugin: which manifest took effect. Read-only; `registries()` has the rest. */
export interface MfeRegistration {
  mfe: string;
  ownerTeam: string;
  buildId: string | null;
  role: 'host' | 'remote';
  /** A second build of an MFE that already has a manifest: stored by build, never replacing the current one. */
  canary: boolean;
}

export interface Attribution {
  mfe: string | null;
  epoch: number | null;
  offendingSymbol: string | null;
  enclosingComponent: string | null;
  callingComponent: string | null;
  attributionSource: AttributionSource;
  attributionConfidence: AttributionConfidence;
  chainId: number | null;
  fnId?: string | null;
  /** Source file and start line of the innermost wrapped function (build-time metadata). */
  offendingFile?: string | null;
  offendingLine?: number | null;
}

export interface TrailEvent extends Attribution {
  seq: number;
  t: number;
  kind: 'storage' | 'cache' | 'win' | 'css' | 'event' | 'remote' | 'error' | 'lifecycle' | 'message' | 'instrumentation';
  op: string;
  resource: string | null;
  before?: string;
  after?: string;
  args?: string[];
  ret?: string;
  card?: CardTier;
  rule?: string;
  subKey?: string;
  observedWriteSeq?: number | null;
  causalDepth?: number;
  causalSource?: string[];
  entryUrl?: string;
  manifestUrl?: string;
  isolatedFrame?: boolean;
  note?: string;
  zombie?: boolean;
  /** Why attribution is 'unknown', when the collector could tell. */
  unknownCause?: UnknownCause;
  /** The frame's own sequence number for bridge events (host `seq` stays monotonic). */
  frameSeq?: number;
  /** SPA route epoch when recorded (incremented per route transition). */
  routeEpoch?: number;
  /** How many identical events in the same second were folded into this one (storm coalescing). */
  coalesced?: number;
  rootKind?: RootKind;
  seamReason?: SeamReason;
  epochRace?: boolean;
  dualInstance?: boolean;
}

export interface Violation {
  card: CardTier;
  rule:
    | 'undeclared-read'
    | 'undeclared-write'
    | 'cross-mfe-clobber'
    | 'zombie-write'
    | 'css-var-collision'
    | 'css-class-collision'
    | 'css-selector-bleed'
    | 'event-cycle'
    | 'event-depth-exceeded'
    | 'secret-write'
    | 'causal-chain'
    | 'unstamped-remote'
    | 'dormant-grant'
    | 'retained-handle'
    | 'global-delete'
    | 'esm-singleton-bleed'
    | 'esm-singleton-not-reset'
    | 'layout-portal-escape'
    | 'layout-zindex-budget';
  resource: string;
  seq: number;
  t: number;
  mfe: string | null;
  ownerTeam: string | null;
  buildId: string | null;
  offendingSymbol: string | null;
  enclosingComponent: string | null;
  callingComponent: string | null;
  attributionConfidence: AttributionConfidence;
  offendingFile?: string | null;
  offendingLine?: number | null;
  before?: string;
  after?: string;
  previousWriter?: string | null;
  selector?: string;
  subKey?: string;
  epoch?: number | null;
  activeEpoch?: number | null;
  causalityStatus?: CausalityStatus;
  enforceable?: boolean;
  /** rule + resource + writer MFE + sub-key: stable across sessions, so one finding is one ticket. */
  fingerprint?: string;
  policyMode?: PolicyMode;
  /** Team a ticket goes to (writer's team, or the platform team for compliance rules). */
  escalationOwner?: string | null;
  // Stage 1 artifact inputs, recorded at violation time (no values).
  sinkKind?: string;
  routeEpoch?: number | null;
  rootKind?: RootKind;
  seamReason?: SeamReason;
  vendorScript?: string | null;
  epochRace?: boolean;
  dualInstance?: boolean;
  hookTiming?: 'pre-host' | 'post-host';
  sourceMapStatus?: SourceMapStatus;
  mapOrigin?: MapOrigin;
  manifestVersion?: string | null;
  approvalState?: ApprovalState;
  hostDecision?: 'denied' | 'revoked' | null;
  policyVersion?: string | null;
  /** Writer's stamped location for a causal-chain record (the fix is there, not where the victim crashed). */
  fixFile?: string | null;
  fixLine?: number | null;
  fixSymbol?: string | null;
  /** Stage 1 sha256 fingerprint (the 0.5.0 `fingerprint` above stays the report's dedupe key). */
  artifactFingerprint?: string;
}

export interface WriterEntry { mfe: string | null; seq: number; subKey: string; epoch: number | null }

export interface NormalizedRemoteDescriptor {
  mfe: string;
  entryUrl: string;
  manifestUrl?: string;
  manifestKind: 'federation-stats' | 'federation-json' | 'asset-manifest' | 'none';
  isolatedFrame?: boolean;
  buildId: string;
  buildIdSource: 'fn-meta' | 'federation-stats' | 'asset-manifest' | 'crosshairs-manifest' | 'entry-url-low-confidence';
  ownerTeam?: string;
  exposes: Array<{ key: string; file?: string }>;
  shared: Array<{ packageName: string; version?: string; requiredVersion?: string; singleton?: boolean; strictVersion?: boolean }>;
  remotes: string[];
  entrypoints: string[];
  manifestAmbiguous?: boolean;
  diagnostics?: string[];
}

export interface Coverage {
  storage: CoverageLevel;
  cacheStorage: CoverageLevel;
  windowGlobals: CoverageLevel;
  css: CoverageLevel;
  asyncContext: CoverageLevel;
  crossOriginFrames: CoverageLevel;
  limitations: string[];
}

export interface Telemetry {
  hookLatencyMs: { p50: number; p95: number; samples: number };
  memoryBytes: number;
  budgets: { p50Ms: number; p95Ms: number; memoryBytes: number };
  hookCalls: number;
}

export interface CausalRecord {
  resource: string;
  writer: {
    mfe: string | null; ownerTeam: string | null; buildId: string | null; offendingSymbol: string | null; enclosingComponent: string | null; seq: number; rule: string;
    t?: number; offendingFile?: string | null; offendingLine?: number | null; attributionConfidence?: AttributionConfidence;
    before?: string; after?: string; subKey?: string;
  };
  victim: { mfe: string | null; journey: string | null; readSeq: number | null; buildId: string | null; ownerTeam?: string | null };
  relation: 'consumed' | 'temporal';
}

export interface Incident {
  schemaVersion: 2;
  envelope: Envelope;
  incidentId: string;
  fingerprint: string;
  frozenAtSeq: number;
  error: {
    name: string; message: string; mfe: string | null; source: string; componentStack?: string; offendingSymbol: string | null; callingComponent: string | null; attributionConfidence: AttributionConfidence;
    t?: number; ownerTeam?: string | null; offendingFile?: string | null; offendingLine?: number | null;
  };
  causalityStatus: CausalityStatus;
  card: CardTier | null;
  enforceable: boolean;
  causalRecord: CausalRecord | null;
  firstErrorFiber?: Record<string, unknown> | null;
  trail: TrailEvent[];
  coverage: Coverage;
}

export interface MfeState {
  mfe: string;
  ownerTeam: string | null;
  buildId: string | null;
  activeEpoch: number | null;
  mountCount: number;
  lastEpoch: number | null;
}

export interface ComplianceRow {
  mfe: string;
  loaded: boolean;
  isolatedFrame: boolean;
  stamp: 'stamped' | 'legacy-stamp' | 'unsupported-stamp' | 'unstamped' | 'not-loaded-yet';
  pluginVersion: string | null;
  stalePlugin: boolean;
  manifest: 'present' | 'missing';
  manifestKind: NormalizedRemoteDescriptor['manifestKind'] | null;
  buildId: string | null;
  ownerTeam: string | null;
  loadErrors: number;
}

export interface Snapshot {
  schemaVersion: 2;
  envelope: Envelope;
  env: Env;
  trailCapacity: number;
  /** Events evicted from the ring since boot (or the last logout rotation). */
  trailDropped: number;
  trailTruncated: boolean;
  health: { start: HealthReport; latest: HealthReport };
  registries: Record<string, unknown>;
  compliance: ComplianceRow[];
  detected: Detected[];
  flushes: { count: number; byReason: Record<string, number>; lastExportedSeq: number };
  bootPhase: 'pre-mount' | 'late';
  /** Collector sequence at which Zone.js was first seen (null: never loaded). Pre-mount boot means this is > the boot event. */
  zoneDetectedAtSeq: number | null;
  frozen: boolean;
  seq: number;
  mfes: Record<string, MfeState>;
  remotes: NormalizedRemoteDescriptor[];
  trail: TrailEvent[];
  lastWriterByResource: Record<string, WriterEntry[]>;
  governanceViolationsByResource: Record<string, Violation[]>;
  cards: { info: number; yellow: number; red: number };
  redCards: Violation[];
  incident: { incidentId: string; causalityStatus: CausalityStatus; card: CardTier | null } | null;
  instrumentationErrors: Array<{ hook: string; message: string; seq: number }>;
  hooks: Array<{ target: string; state: 'installed' | 'rechained' | 'zone-chained' | 'restored' | 'passthrough' | 'tripped' }>;
  telemetry: Telemetry;
  coverage: Coverage;
  profiler: Record<string, { commits: number; actualMs: number; maxMs: number }>;
}

export interface CrosshairsAdapter {
  name: string;
  /** Adapter version; registering the same name with a higher version swaps the adapter in. */
  version?: string;
  /** Step 4: active render owner (React) or current component context. */
  resolveOwner?(): { component: string; mfe?: string | null } | null;
  /** Step 5: DOM node to component resolver. */
  resolveFromDom?(node: unknown): { component: string; mfe?: string | null } | null;
  summarizeFirstError?(error: unknown, info?: unknown): Record<string, unknown> | null;
}

export interface BootOptions {
  env?: Env;
  manifests?: CrosshairsManifest[];
  /** Force activation regardless of the env default (used by tests). */
  activate?: boolean;
  sinkUrl?: string;
  autoFlush?: boolean;
  bridgeOrigins?: string[];
  budgets?: Partial<Telemetry['budgets']>;
  maxEventDepth?: number;
  /** Max wrapped-call depth tracked for attribution (deeper calls run untracked). Default 256. */
  maxStackDepth?: number;
  /** Extra sinks (the dev sink from `sinkUrl` is registered as 'dev'). */
  sinks?: SinkConfig[];
  policy?: PolicyConfig;
  redaction?: RedactionPolicy;
  thresholds?: Partial<HealthThresholds>;
  /** Browser console health summary. Default: on in dev, off in sit/uat (opt in with true or ?crosshairs-console=1). */
  console?: boolean;
  /** Runtime kill switch. `disabled: true` (or window.__CROSSHAIRS_KILL__ / localStorage 'crosshairs:kill' = '1') skips boot; `url` is polled after boot, and again every `pollMs` (min 30 s) when set. */
  killSwitch?: { disabled?: boolean; url?: string; timeoutMs?: number; pollMs?: number };
  /**
   * Stage 1 safe-rollout switch. false = the collector never starts. When absent: on in dev, and in sit/uat only
   * when the tab opted in (?crosshairs=1, localStorage.crosshairs = '1' or the Playwright flag). Toggle later with setEnabled().
   */
  enabled?: boolean;
  /** Host-owned effective policy: default global allowlist and CI-approved, SHA-pinned grants. */
  hostPolicy?: HostPolicy;
  /** How values enter the ring buffer. Default 'previews' (redacted, 120 chars) in dev; 'keys-and-types-only' in sit and uat. In sit a tab can opt back in to previews with `?crosshairs-previews=1` or sessionStorage 'crosshairs:previews' = '1'. Setting this option overrides both. */
  payloadPolicy?: 'previews' | 'keys-and-types-only';
  /** Teardown grace after an unmount before late callbacks and live handles count (default 250 ms; a manifest's lifecycle.teardownGraceMs wins). */
  teardownGraceMs?: number;
  /** Max queued calls drained from window.__CROSSHAIRS__ at boot (default 256). The earliest calls are kept (manifests register first); the overflow is counted in health. crosshairsCall() always enqueues at most 256. */
  preBootQueueLimit?: number;
  /** Storm coalescing: identical events (kind, op, resource, MFE) beyond `perSecond` in one second are folded (default 32; 0 = off). */
  coalesce?: { perSecond?: number };
  journeyId?: string;
  correlation?: Record<string, string>;
  flush?: {
    /** Flush when this many events are recorded since the last export (default 75% of the ring). */
    watermark?: number;
    onRouteChange?: boolean;
    onHidden?: boolean;
  };
  /** Extra window globals (patterns with *) the checkpoint diff ignores, e.g. a vendor SDK's handles. */
  ignoreGlobals?: string[];
  /** Passive auto-detection of host libraries and scripts (default true). */
  autodetect?: boolean;
}
