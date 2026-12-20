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
import { FN_META, INSTALLED, id, matchResource } from './ids.js';
import { RingBuffer, percentile } from './ring.js';
import { previewValue, isSensitiveKey, redactArtifact, sanitize, boundedStringify, truncate, scrubString, REDACTED } from './redact.js';
import { HookRecord, installMethodHook, installAccessorHook, verifyHook, restoreHook, isCrosshairsHook } from './hooks.js';
import { fetchAndNormalize, normalizeRemote } from './normalizer.js';
import type {
  Attribution, AttributionConfidence, AttributionSource, BootOptions, CardTier, CausalRecord, CausalityStatus, Coverage,
  CrosshairsAdapter, CrosshairsManifest, Env, FnMeta, Incident, MfeState, NormalizedRemoteDescriptor, Snapshot,
  TrailEvent, Violation, WriterEntry,
} from './types.js';

export const TRAIL_CAPACITY = 150;
const WRITERS_PER_RESOURCE = 5;
const VIOLATIONS_PER_RESOURCE = 10;

interface Frame { meta: FnMeta; fnId: string; epoch: number | null; args: unknown[]; argsPreview?: string[]; events: TrailEvent[] }
interface AsyncCtx { mfe: string | null; epoch: number | null; component: string | null; symbol: string | null; chainId: number | null; via: string }
interface ErrorTag { chainId: number | null; attribution: Attribution }

type Natives = {
  queueMicrotask: (cb: () => void) => void;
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

export class Crosshairs {
  readonly version = '0.1.0';
  readonly env: Env;
  active = true;
  bootPhase: 'pre-mount' | 'late' = 'pre-mount';
  private seq = 0;
  private trail = new RingBuffer<TrailEvent>(TRAIL_CAPACITY);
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
  private instrumentationErrors: Array<{ hook: string; message: string; seq: number }> = [];
  private hooks: HookRecord[] = [];
  private latencies: number[] = [];
  private hookCalls = 0;
  private profiler: Record<string, { commits: number; actualMs: number; maxMs: number }> = {};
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
  };

  constructor(opts: BootOptions, env: Env) {
    this.opts = opts;
    this.env = env;
    this.budgets = { p50Ms: 0.5, p95Ms: 3, memoryBytes: 1_000_000, ...(opts.budgets ?? {}) };
    this.maxEventDepth = opts.maxEventDepth ?? 5;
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
    };
    for (const m of opts.manifests ?? []) this.registerManifest(m);
  }

  // ------------------------------------------------------------------ boot / teardown

  private installed = false;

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
    for (const m of this.manifests.values()) for (const w of m.watchGlobals ?? []) this.watchGlobal(w);
    this.installErrorListeners();
    if (this.opts.bridgeOrigins?.length) this.enableBridge(this.opts.bridgeOrigins);
    this.lifecycle('boot', null, { note: `env=${this.env} phase=${this.bootPhase}` });
  }

  /** Deterministic teardown: restores pristine prototypes where we are still on top. */
  reset(): void {
    for (const rec of [...this.hooks].reverse()) { try { restoreHook(rec); } catch { /* ignore */ } }
    for (const [name, desc] of this.watchedGlobals) {
      try {
        const value = this.globalValues.get(name);
        if (desc) Object.defineProperty(g, name, { ...desc, ...('value' in desc ? { value } : {}) });
        else { delete g[name]; if (value !== undefined) g[name] = value; }
      } catch { /* ignore */ }
    }
    this.watchedGlobals.clear();
    try { this.mo?.disconnect(); } catch { /* ignore */ }
    this.active = false;
    delete g.__CROSSHAIRS_WRAP__; delete g.__CROSSHAIRS_WRAP_METHODS__; delete g.__CROSSHAIRS_BIND__; delete g.__CROSSHAIRS_BOOT__;
    if (g.__CROSSHAIRS__ === this) delete g.__CROSSHAIRS__;
    try { delete g[INSTALLED]; } catch { g[INSTALLED] = undefined; }
  }

  // ------------------------------------------------------------------ manifests, adapters, lifecycle

  registerManifest(m: CrosshairsManifest): void {
    this.manifests.set(m.mfe, m);
    const st = this.mfeState(m.mfe);
    st.ownerTeam = m.ownerTeam;
    if (m.buildId) st.buildId = m.buildId;
    // A remote's manifest usually arrives after boot: start watching its declared globals then.
    if (this.installed && this.active) for (const w of m.watchGlobals ?? []) this.watchGlobal(w);
  }

  registerAdapter(a: CrosshairsAdapter): void {
    if (!this.adapters.some((x) => x.name === a.name)) this.adapters.push(a);
  }

  private mfeState(mfe: string): MfeState {
    let s = this.mfes.get(mfe);
    if (!s) { s = { mfe, ownerTeam: null, buildId: null, activeEpoch: null, mountCount: 0, lastEpoch: null }; this.mfes.set(mfe, s); }
    return s;
  }

  activeEpoch(mfe: string | null): number | null {
    return mfe ? this.mfes.get(mfe)?.activeEpoch ?? null : null;
  }

  /** Adapter lifecycle: starts a new mount epoch. Checkpoint. */
  mount(mfe: string, info?: { buildId?: string }): number {
    const s = this.mfeState(mfe);
    const epoch = ++this.epochCounter;
    s.activeEpoch = epoch; s.lastEpoch = epoch; s.mountCount++;
    if (info?.buildId && !s.buildId) s.buildId = info.buildId;
    this.lifecycle('mount', mfe, { epoch });
    this.checkpoint('mount');
    return epoch;
  }

  unmount(mfe: string, epoch?: number): void {
    const s = this.mfeState(mfe);
    if (epoch === undefined || s.activeEpoch === epoch) s.activeEpoch = null;
    this.lifecycle('unmount', mfe, { epoch: epoch ?? null });
    this.checkpoint('unmount');
  }

  private lifecycle(op: string, mfe: string | null, extra: { epoch?: number | null; note?: string }): void {
    this.safe('lifecycle', () => {
      this.push({
        kind: 'lifecycle', op, resource: mfe ? `mfe::${mfe}` : null, mfe, epoch: extra.epoch ?? null,
        offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none',
        attributionConfidence: mfe ? 'exact' : 'unknown', chainId: null, ...(extra.note ? { note: extra.note } : {}),
      });
    });
  }

  recordProfile(mfe: string, actualMs: number): void {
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
      return { mfe: top.meta.mfe, epoch: top.epoch, component: this.stackComponent() ?? this.stackEnclosing() ?? null, symbol: top.fnId, chainId: this.currentChain(), via };
    }
    if (this.asyncParent) return { ...this.asyncParent, via };
    return { mfe: null, epoch: null, component: null, symbol: null, chainId: this.currentChain(), via };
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
    else if (this.asyncParent?.component) { callingComponent = this.asyncParent.component; source = 'async-parent'; conf = 'inherited'; }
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

  /** Wraps a callback so it runs with the scheduling context (async-parent). */
  bindContext<F extends Function>(cb: F, via = 'bind'): F {
    if (typeof cb !== 'function' || !this.active) return cb;
    const parent = this.captureContext(via);
    const self = this;
    const wrapped = function (this: unknown) {
      const prev = self.asyncParent; const prevStack = self.fnStack; const prevAuto = self.autoChain;
      self.asyncParent = parent; self.fnStack = []; self.autoChain = null;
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
    if (typeof fn !== 'function') return fn;
    if ((fn as any)[FN_META] && (fn as any).__crosshairsWrapped) return fn;
    const self = this;
    const fnId = id.fn(meta.mfe, meta.file, meta.symbol);
    if (meta.buildId) {
      if (!this.fnBuildIds.has(meta.mfe)) this.fnBuildIds.set(meta.mfe, meta.buildId);
      const st = this.mfeState(meta.mfe); if (!st.buildId) st.buildId = meta.buildId; if (meta.ownerTeam && !st.ownerTeam) st.ownerTeam = meta.ownerTeam;
    }
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (!self.active) return new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args);
      const top = self.fnStack[self.fnStack.length - 1];
      const epoch = top && top.meta.mfe === meta.mfe ? top.epoch
        : self.asyncParent && self.asyncParent.mfe === meta.mfe ? self.asyncParent.epoch
        : self.activeEpoch(meta.mfe);
      const frame: Frame = { meta, fnId, epoch, args, events: [] };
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
    if (!Cls || !Cls.prototype) return;
    for (const [name, meta] of Object.entries(metas)) {
      const d = Object.getOwnPropertyDescriptor(Cls.prototype, name);
      if (!d || typeof d.value !== 'function') continue;
      Object.defineProperty(Cls.prototype, name, { ...d, value: this.wrapFn(d.value, meta) });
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
        this.instrumentationErrors.push({ hook, message: truncate(scrubString(String((e as Error)?.message ?? e))), seq: this.seq });
      }
    } finally {
      this.hookCalls++;
      this.latencies.push(this.n.now() - t0);
      if (this.latencies.length > 512) this.latencies.splice(0, this.latencies.length - 512);
    }
  }

  private safeCall<T>(hook: string, fn: () => T): T | null {
    try { return fn(); } catch (e) {
      if (this.instrumentationErrors.length < 50) this.instrumentationErrors.push({ hook, message: truncate(String((e as Error)?.message ?? e)), seq: this.seq });
      return null;
    }
  }

  private push(ev: Omit<TrailEvent, 'seq' | 't'>): TrailEvent {
    const full = { seq: ++this.seq, t: Math.round(this.n.now() * 1000) / 1000, ...ev } as TrailEvent;
    this.trail.push(full);
    const top = this.fnStack[this.fnStack.length - 1];
    if (top && ev.kind !== 'lifecycle') {
      top.events.push(full);
      if (!top.argsPreview) top.argsPreview = top.args.slice(0, 4).map((a) => previewValue(null, a));
      full.args = top.argsPreview;
    }
    return full;
  }

  private manifestFor(mfe: string | null): CrosshairsManifest | undefined { return mfe ? this.manifests.get(mfe) : undefined; }

  private declared(mfe: string, resource: string, mode: 'read' | 'write'): boolean {
    const m = this.manifests.get(mfe);
    if (!m) return false;
    const pats = mode === 'read' ? [...(m.approved?.read ?? []), ...(m.approved?.write ?? [])] : m.approved?.write ?? [];
    return pats.some((p) => matchResource(p, resource));
  }

  private multiWriter(resource: string): boolean {
    for (const m of this.manifests.values()) if ((m.multiWriter ?? []).some((p) => matchResource(p, resource))) return true;
    return false;
  }

  private addViolation(ev: TrailEvent, v: Omit<Violation, 'seq' | 't' | 'mfe' | 'ownerTeam' | 'buildId' | 'offendingSymbol' | 'enclosingComponent' | 'callingComponent' | 'attributionConfidence'>): Violation {
    const st = ev.mfe ? this.mfes.get(ev.mfe) : undefined;
    const full: Violation = {
      seq: ev.seq, t: ev.t, mfe: ev.mfe, ownerTeam: st?.ownerTeam ?? this.manifestFor(ev.mfe)?.ownerTeam ?? null,
      buildId: st?.buildId ?? null, offendingSymbol: ev.offendingSymbol, enclosingComponent: ev.enclosingComponent,
      callingComponent: ev.callingComponent, attributionConfidence: ev.attributionConfidence,
      ...(ev.offendingFile != null ? { offendingFile: ev.offendingFile, offendingLine: ev.offendingLine ?? null } : {}),
      ...v,
    };
    const list = this.violations.get(v.resource) ?? [];
    if (list.length < VIOLATIONS_PER_RESOURCE) list.push(full); // sticky: first N kept for the session
    this.violations.set(v.resource, list);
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

  /** Shared classification for every mutation on a shared-space resource. */
  private onWrite(kind: TrailEvent['kind'], op: string, resource: string, beforeRaw: unknown, afterRaw: unknown, keyForSecrets: string): TrailEvent {
    const a = this.resolve();
    const ev = this.push({
      kind, op, resource, ...a,
      before: previewValue(keyForSecrets, beforeRaw),
      after: previewValue(keyForSecrets, afterRaw),
    });
    const subKeys = changedSubKeys(beforeRaw, afterRaw);
    const mfe = a.mfe;
    // Red: sensitive key written into shared window / Web Storage (value never logged).
    if ((kind === 'storage' || kind === 'win') && op !== 'remove' && op !== 'clear' && isSensitiveKey(keyForSecrets)) {
      this.addViolation(ev, { card: 'red', rule: 'secret-write', resource, enforceable: true, causalityStatus: 'confirmed', before: REDACTED, after: REDACTED });
    }
    if (mfe) {
      const active = this.activeEpoch(mfe);
      const everMounted = (this.mfes.get(mfe)?.mountCount ?? 0) > 0;
      if (everMounted && a.epoch != null && a.epoch !== active) {
        ev.zombie = true;
        this.addViolation(ev, { card: 'yellow', rule: 'zombie-write', resource, epoch: a.epoch, activeEpoch: active, before: ev.before, after: ev.after });
      }
      if (!this.declared(mfe, resource, 'write')) {
        this.addViolation(ev, { card: 'yellow', rule: 'undeclared-write', resource, before: ev.before, after: ev.after });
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
    this.lastWriters.set(resource, lw);
    if (op === 'clear' || op === 'remove') this.subKeyWriters.delete(resource);
    else {
      const m = this.subKeyWriters.get(resource) ?? new Map<string, WriterEntry>();
      for (const sk of subKeys) m.set(sk, entry);
      this.subKeyWriters.set(resource, m);
    }
    this.lastWrite.set(resource, { seq: ev.seq });
    return ev;
  }

  private onRead(kind: TrailEvent['kind'], resource: string, valueRaw: unknown, keyForSecrets: string, op = 'read'): TrailEvent {
    const a = this.resolve();
    const observedWriteSeq = this.lastWrite.get(resource)?.seq ?? null;
    const ev = this.push({ kind, op, resource, ...a, after: previewValue(keyForSecrets, valueRaw), observedWriteSeq });
    if (a.chainId != null) {
      const list = this.chainReads.get(a.chainId) ?? [];
      if (list.length < 50) list.push({ seq: ev.seq, resource, mfe: a.mfe, observedWriteSeq, symbol: a.offendingSymbol, component: a.callingComponent });
      this.chainReads.set(a.chainId, list);
      if (this.chainReads.size > 300) this.chainReads.delete(this.chainReads.keys().next().value as number);
    }
    if (a.mfe && !this.declared(a.mfe, resource, 'read')) this.addViolation(ev, { card: 'info', rule: 'undeclared-read', resource });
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
      try {
        let called = false; let result: any;
        const call = () => { called = true; result = inner.apply(this, args); return result; };
        const r = body(this, args, call);
        return called ? result : r;
      } finally { cx.inside[name]--; }
    };
  }

  private installStorageHooks(): void {
    const proto = g.Storage?.prototype;
    if (!proto) { this.limitations.add('Web Storage is unavailable in this context.'); return; }
    const getRaw = (s: Storage, k: string) => { try { return this.n.getItem!.call(s, k); } catch { return null; } };
    installMethodHook(this.hooks, proto, 'setItem', 'Storage.setItem', (inner) => this.guarded('storage.set', inner, (self, args, call) => {
      const area = this.storageArea(self);
      if (!area) return call();
      const key = String(args[0]);
      const before = getRaw(self, key);
      const r = call();
      this.safe('storage.setItem', () => { this.onWrite('storage', 'write', id.storage(area, key), before, String(args[1]), key); });
      return r;
    }));
    installMethodHook(this.hooks, proto, 'getItem', 'Storage.getItem', (inner) => this.guarded('storage.get', inner, (self, args, call) => {
      const r = call();
      const area = this.storageArea(self);
      if (area && String(args[0]) !== 'crosshairs') this.safe('storage.getItem', () => { this.onRead('storage', id.storage(area, String(args[0])), r, String(args[0])); });
      return r;
    }));
    installMethodHook(this.hooks, proto, 'removeItem', 'Storage.removeItem', (inner) => this.guarded('storage.remove', inner, (self, args, call) => {
      const area = this.storageArea(self);
      if (!area) return call();
      const key = String(args[0]);
      const before = getRaw(self, key);
      const r = call();
      this.safe('storage.removeItem', () => { this.onWrite('storage', 'remove', id.storage(area, key), before, null, key); });
      return r;
    }));
    installMethodHook(this.hooks, proto, 'clear', 'Storage.clear', (inner) => this.guarded('storage.clear', inner, (self, _args, call) => {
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
      return u.origin === g.location?.origin ? u.pathname + u.search : u.href;
    } catch { return String(req); }
  }

  private installCacheHooks(): void {
    const CS = g.CacheStorage?.prototype; const C = g.Cache?.prototype;
    if (!CS || !C || !g.caches) { this.limitations.add('CacheStorage is unavailable (non-secure context or unsupported).'); return; }
    const then = this.n.then;
    installMethodHook(this.hooks, CS, 'open', 'CacheStorage.open', (inner) => this.guarded('cache.open', inner, (_self, args, call) => {
      const name = String(args[0]);
      const opener = this.safeCall('cache.opener', () => this.captureContext('cache.open'));
      const p = call();
      try { then.call(p, (cache: object) => { if (cache) { this.cacheNames.set(cache, name); if (opener?.mfe) this.cacheOpeners.set(cache, opener); } }, () => undefined); } catch { /* ignore */ }
      return p;
    }));
    installMethodHook(this.hooks, CS, 'delete', 'CacheStorage.delete', (inner) => this.guarded('cache.sdelete', inner, (_s, args, call) => {
      const r = call();
      this.safe('cache.delete', () => { this.onWrite('cache', 'remove', id.cache(String(args[0]), '*'), null, null, String(args[0])); });
      return r;
    }));
    installMethodHook(this.hooks, CS, 'match', 'CacheStorage.match', (inner) => this.guarded('cache.smatch', inner, (_s, args, call) => {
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
    installMethodHook(this.hooks, C, 'put', 'Cache.put', write('put'));
    installMethodHook(this.hooks, C, 'add', 'Cache.add', write('add'));
    installMethodHook(this.hooks, C, 'addAll', 'Cache.addAll', write('addAll'));
    installMethodHook(this.hooks, C, 'delete', 'Cache.delete', write('delete'));
    installMethodHook(this.hooks, C, 'match', 'Cache.match', (inner) => this.guarded('cache.match', inner, (self, args, call) => {
      const r = call();
      this.safe('cache.cmatch', () => this.withCacheOpener(self, () => { const url = this.reqUrl(args[0]); this.onRead('cache', id.cache(this.cacheNames.get(self) ?? '?', url), '[Response]', url); }));
      return r;
    }));
  }

  // ------------------------------------------------------------------ hooks: CustomEvent dispatch

  private installEventHooks(): void {
    const proto = g.EventTarget?.prototype;
    installMethodHook(this.hooks, proto, 'dispatchEvent', 'EventTarget.dispatchEvent', (inner) => {
      const cx = this;
      return function (this: any, event: Event) {
        if (!cx.active || !(g.CustomEvent && event instanceof g.CustomEvent)) return inner.call(this, event);
        const type = event.type;
        cx.safe('event.dispatch', () => {
          const a = cx.resolve();
          const depth = cx.dispatchStack.length + 1;
          const resource = id.event(type);
          const ev = cx.push({ kind: 'event', op: 'dispatch', resource, ...a, causalDepth: depth, causalSource: cx.dispatchStack.slice(-cx.maxEventDepth), after: previewValue(type, (event as CustomEvent).detail) });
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
        cx.safe('async.' + name, () => { wrapped = cx.bindContext(cb as Function, name); });
        cx.inside[name] = (cx.inside[name] ?? 0) + 1;
        try { return inner.call(this, wrapped, ...rest); } finally { cx.inside[name]--; }
      };
    };
    installMethodHook(this.hooks, g, 'setTimeout', 'setTimeout', timer('setTimeout'));
    installMethodHook(this.hooks, g, 'setInterval', 'setInterval', timer('setInterval'));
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
    installMethodHook(this.hooks, g, 'queueMicrotask', 'queueMicrotask', single('queueMicrotask'));
    installMethodHook(this.hooks, g, 'requestAnimationFrame', 'requestAnimationFrame', single('requestAnimationFrame'));
    installMethodHook(this.hooks, this.n.NativePromise.prototype, 'then', 'Promise.then', (inner) => {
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
          cx.push({ kind: 'message', op: 'send', resource: `message::${name}`, ...a, after: previewValue(null, message) });
        });
        return inner.call(this, message, ...rest);
      };
    };
    installMethodHook(this.hooks, g.MessagePort?.prototype, 'postMessage', 'MessagePort.postMessage', send('MessagePort'));
    installMethodHook(this.hooks, g.BroadcastChannel?.prototype, 'postMessage', 'BroadcastChannel.postMessage', send('BroadcastChannel'));
    installMethodHook(this.hooks, g.Worker?.prototype, 'postMessage', 'Worker.postMessage', send('Worker'));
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
        if (cx.active && node && (node.nodeName === 'STYLE' || node.nodeName === 'LINK')) cx.safe('css.' + name, () => tagStyle(node));
        return inner.call(this, node, ...rest);
      };
    };
    installMethodHook(this.hooks, g.Node?.prototype, 'appendChild', 'Node.appendChild', insert('appendChild'));
    installMethodHook(this.hooks, g.Node?.prototype, 'insertBefore', 'Node.insertBefore', insert('insertBefore'));
    installMethodHook(this.hooks, g.CSSStyleSheet?.prototype, 'insertRule', 'CSSStyleSheet.insertRule', (inner) => this.guarded('css.insertRule', inner, (self, args, call) => {
      const r = call();
      this.safe('css.insertRule', () => { this.processRuleText(String(args[0]), this.resolve(), self); });
      return r;
    }));
    installMethodHook(this.hooks, g.CSSStyleSheet?.prototype, 'replaceSync', 'CSSStyleSheet.replaceSync', (inner) => this.guarded('css.replaceSync', inner, (self, _args, call) => {
      const r = call();
      this.safe('css.replaceSync', () => { this.processedSheets.delete(self); this.processSheet(self, this.resolve()); });
      return r;
    }));
    const adopt = (self: unknown, sheets: unknown) => this.safe('css.adoptedStyleSheets', () => {
      const a = this.resolve();
      for (const sh of (sheets as CSSStyleSheet[]) ?? []) this.processSheet(sh, a);
    });
    installAccessorHook(this.hooks, g.Document?.prototype, 'adoptedStyleSheets', 'Document.adoptedStyleSheets', adopt);
    installAccessorHook(this.hooks, g.ShadowRoot?.prototype, 'adoptedStyleSheets', 'ShadowRoot.adoptedStyleSheets', adopt);
    installMethodHook(this.hooks, g.Element?.prototype, 'attachShadow', 'Element.attachShadow', (inner) => this.guarded('css.attachShadow', inner, (_self, args, call) => {
      const root = call();
      this.safe('css.attachShadow', () => {
        if (args[0]?.mode === 'open') { this.openShadowRoots++; this.observe(root); }
        else this.closedShadowRoots++;
      });
      return root;
    }));
    installMethodHook(this.hooks, g.CSSStyleDeclaration?.prototype, 'getPropertyValue', 'CSSStyleDeclaration.getPropertyValue', (inner) => this.guarded('css.getPropertyValue', inner, (_self, args, call) => {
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
          const ev = this.push({ kind: 'css', op: 'define', resource, ...a, before: previewValue(prop, prev.value), after: previewValue(prop, value), note: truncate(part, 60) });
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
      const ev = this.push({ kind: 'css', op: 'define', resource, ...a, chainId: a.chainId, before: prev ? previewValue(prop, prev.value) : undefined, after: previewValue(prop, value), note: truncate(sel, 60) });
      if (prev && prev.mfe !== mfe && prev.value !== value && isRootSel) {
        this.addViolation(ev, { card: 'yellow', rule: 'css-var-collision', resource, previousWriter: prev.mfe, selector: truncate(sel, 120), before: ev.before, after: ev.after });
      } else if (mfe && !this.declared(mfe, resource, 'write') && isRootSel) {
        this.addViolation(ev, { card: 'yellow', rule: 'undeclared-write', resource, selector: truncate(sel, 120) });
      }
      if (!prev || isRootSel) this.cssVars.set(prop, { mfe, value, seq: ev.seq });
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
        const ev = this.push({ kind: 'css', op: 'rule', resource, ...a, after: truncate(part, 120) });
        this.addViolation(ev, { card: 'yellow', rule: 'css-selector-bleed', resource, selector: truncate(part, 120) });
      }
    }
  }

  // ------------------------------------------------------------------ window globals

  watchGlobal(name: string): void {
    if (this.watchedGlobals.has(name)) return;
    const desc = Object.getOwnPropertyDescriptor(g, name);
    if (desc && !desc.configurable) return;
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
    for (const k of keys) {
      if (this.baselineGlobals.has(k) || this.watchedGlobals.has(k) || k.startsWith('__CROSSHAIRS') || k.startsWith('__zone_symbol__') || k === 'Zone' || /^webpackChunk|^__webpack/.test(k)) continue;
      this.baselineGlobals.add(k);
      let v: unknown; try { v = g[k]; } catch { v = undefined; }
      if (typeof v === 'function') continue;
      const ev = this.push({ kind: 'win', op: 'define', resource: id.win(k), ...this.unknownAttribution(), after: previewValue(k, v), note: 'detected at checkpoint (write site unobserved)' });
      if (isSensitiveKey(k)) this.addViolation(ev, { card: 'red', rule: 'secret-write', resource: id.win(k), enforceable: true, causalityStatus: 'confirmed', before: REDACTED, after: REDACTED });
    }
  }

  // ------------------------------------------------------------------ checkpoints (event-driven only)

  private zonePresent(): boolean { return typeof g.Zone === 'function' || !!g.Zone?.current; }

  checkpoint(reason: string): void {
    if (!this.active) return;
    this.safe('checkpoint', () => {
      for (const rec of this.hooks) {
        const r = verifyHook(rec);
        if (r === 'rechained') this.lifecycle('hook-rechained', null, { note: rec.name });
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
    });
  }

  /** Test helper: true when a hook is in the live call path for `name`. */
  hookState(name: string): string | null { return this.hooks.find((h) => h.name === name)?.state ?? null; }

  // ------------------------------------------------------------------ remotes (container handshake) and manifests

  attachRemote(opts: { mfe: string; entryUrl: string; container: any; manifestUrl?: string; targetWindow?: Window; initialized?: unknown }): any {
    const { mfe, entryUrl, container } = opts;
    const isolatedFrame = opts.targetWindow ? opts.targetWindow !== g : undefined;
    const rec = (op: string, note?: string, card?: CardTier) => this.safe('remote.' + op, () => {
      const ev = this.push({ kind: 'remote', op, resource: `remote::${mfe}`, ...this.resolve(), mfe, entryUrl, ...(opts.manifestUrl ? { manifestUrl: opts.manifestUrl } : {}), ...(isolatedFrame !== undefined ? { isolatedFrame } : {}), ...(note ? { note: truncate(scrubString(note)) } : {}) });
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
  recordRemote(mfe: string, entryUrl: string, op: string, note?: string): void {
    this.safe('remote.' + op, () => {
      this.push({ kind: 'remote', op, resource: `remote::${mfe}`, ...this.resolve(), mfe, entryUrl, ...(note ? { note: truncate(scrubString(note)) } : {}) });
    });
  }

  remoteLoadFailed(mfe: string, entryUrl: string, message: string): void {
    this.safe('remote.fail', () => {
      const ev = this.push({ kind: 'remote', op: 'load-error', resource: `remote::${mfe}`, ...this.resolve(), mfe, entryUrl, note: truncate(scrubString(message)) });
      ev.card = 'yellow';
    });
  }

  async loadManifest(opts: { mfe: string; entryUrl: string; manifestPath?: string; manifestUrl?: string; isolatedFrame?: boolean }): Promise<NormalizedRemoteDescriptor> {
    const cm = this.manifests.get(opts.mfe);
    const fetchImpl = this.n.fetch ?? g.fetch;
    let d: NormalizedRemoteDescriptor;
    try {
      d = await fetchAndNormalize({ entryUrl: opts.entryUrl, manifestPath: opts.manifestPath, manifestUrl: opts.manifestUrl, crosshairsManifest: cm, remoteKey: opts.mfe, isolatedFrame: opts.isolatedFrame, fnMetaBuildId: this.mfes.get(opts.mfe)?.buildId ?? undefined }, fetchImpl);
    } catch {
      d = normalizeRemote({ entryUrl: opts.entryUrl, crosshairsManifest: cm, remoteKey: opts.mfe });
    }
    this.remotes.set(d.mfe, d);
    const st = this.mfeState(d.mfe);
    if (!st.buildId) st.buildId = d.buildId;
    return d;
  }

  registerRemote(d: NormalizedRemoteDescriptor): void { this.remotes.set(d.mfe, d); }

  // ------------------------------------------------------------------ cross-origin bridge (crosshairs:v1)

  enableBridge(origins: string[]): void {
    this.bridge = { origins: new Set(origins), lastSeq: new Map(), accepted: 0, dropped: 0 };
    this.n.winAddEventListener.call(g, 'message', (e: MessageEvent) => this.safe('bridge.receive', () => this.onBridgeMessage(e)));
  }

  private onBridgeMessage(e: MessageEvent): void {
    const b = this.bridge; if (!b) return;
    const data: any = e.data;
    if (!data || typeof data !== 'object' || data.protocol !== 'crosshairs:v1') return;
    const drop = (why: string) => { b.dropped++; this.lifecycle('bridge-drop', null, { note: why }); };
    if (!b.origins.has(e.origin)) return drop(`origin not allowlisted: ${truncate(e.origin, 60)}`);
    // event.source must be one of our frames (a child window), never ourselves or an unrelated window.
    const frames = Array.from(g.document?.querySelectorAll?.('iframe') ?? []) as HTMLIFrameElement[];
    if (!e.source || e.source === g || !frames.some((f) => f.contentWindow === e.source)) return drop('event.source is not a registered frame');
    if (rawSize(data.payload) >= 64 * 1024) return drop('payload >= 64KB');
    const key = `${e.origin}|${data.mfe}`;
    const last = b.lastSeq.get(key) ?? 0;
    if (typeof data.seq !== 'number' || data.seq <= last) return drop('replayed or non-monotonic seq');
    b.lastSeq.set(key, data.seq);
    b.accepted++;
    let payload: any = data.payload;
    if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { payload = {}; } }
    const mfe = typeof data.mfe === 'string' ? data.mfe : null;
    const resource = typeof payload?.resource === 'string' ? payload.resource : `frame::${mfe}`;
    const key2 = resource.split('::').pop() ?? '';
    const ev = this.push({
      kind: payload?.kind === 'error' ? 'error' : 'message', op: `bridge:${String(payload?.op ?? 'event').slice(0, 20)}`, resource,
      mfe, epoch: null, offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionSource: 'none', attributionConfidence: 'unknown', chainId: null,
      isolatedFrame: true, after: previewValue(key2, payload?.value), entryUrl: typeof data.entryUrl === 'string' ? truncate(data.entryUrl, 200) : undefined,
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
      const ev = this.push({ kind: 'error', op: info.source, resource: mfe ? `mfe::${mfe}` : null, ...a, mfe, chainId, after: truncate(scrubString(`${e?.name ?? 'Error'}: ${e?.message ?? String(err)}`)) });
      const { status, record } = this.evaluateCausality(chainId, ev.seq, mfe, a);
      if (status !== 'unknown' && record) {
        const v = this.addViolation(ev, {
          card: 'red', rule: 'causal-chain', resource: record.resource, causalityStatus: status, enforceable: status === 'confirmed',
          previousWriter: record.writer.mfe,
        });
        void v;
      }
      if (!this.incident) {
        this.frozen = true;
        const inc: Incident = {
          schemaVersion: 1,
          incidentId: `inc-${String(ev.seq).padStart(4, '0')}`,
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
        this.incident = redactArtifact(inc);
        if (this.env === 'dev' && (this.opts.autoFlush ?? true)) void this.postSink('incident', this.incident);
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

  snapshot(): Snapshot {
    this.checkpoint('snapshot');
    this.scanStyles();
    const trail = this.trail.toArray().map((t) => ({ ...t }));
    const lastWriterByResource: Record<string, WriterEntry[]> = {};
    for (const [k, v] of this.lastWriters) lastWriterByResource[k] = v.map((x) => ({ ...x }));
    const governanceViolationsByResource: Record<string, Violation[]> = {};
    for (const [k, v] of this.violations) governanceViolationsByResource[k] = v.map((x) => ({ ...x }));
    const mfes: Record<string, MfeState> = {};
    for (const [k, v] of this.mfes) mfes[k] = { ...v };
    const body = {
      schemaVersion: 1 as const, env: this.env, bootPhase: this.bootPhase, zoneDetectedAtSeq: this.zoneDetectedAtSeq, frozen: this.frozen, seq: this.seq,
      mfes, remotes: [...this.remotes.values()].map((d) => (this.fnBuildIds.has(d.mfe) ? { ...d, buildId: this.fnBuildIds.get(d.mfe)!, buildIdSource: 'fn-meta' as const } : { ...d })), trail, lastWriterByResource, governanceViolationsByResource,
      cards: { ...this.cards }, redCards: this.redCards.map((x) => ({ ...x })),
      incident: this.incident ? { incidentId: this.incident.incidentId, causalityStatus: this.incident.causalityStatus, card: this.incident.card } : null,
      instrumentationErrors: this.instrumentationErrors.map((x) => ({ ...x })),
      hooks: this.hooks.map((h) => ({ target: h.name, state: h.state })),
      coverage: this.coverage(),
      profiler: JSON.parse(boundedProfiler(this.profiler)),
    };
    const memoryBytes = estimateBytes(body);
    return redactArtifact({ ...body, telemetry: this.telemetry(memoryBytes) }) as Snapshot;
  }

  incidentArtifact(): Incident | null { return this.incident ? redactArtifact(this.incident) : null; }

  private async postSink(kind: 'flush' | 'incident', body: unknown): Promise<boolean> {
    const f = this.n.fetch;
    if (!f) return false;
    const base = this.opts.sinkUrl ?? '/__crosshairs';
    try {
      const res = await f(`${base}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: serializeArtifact(redactArtifact(body)) });
      return res.ok;
    } catch { return false; }
  }

  /** Dev sink: POST /__crosshairs/flush (and the frozen incident, if any). */
  async flush(): Promise<boolean> {
    const ok = await this.postSink('flush', this.snapshot());
    if (this.incident) await this.postSink('incident', this.incident);
    return ok;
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
    if (!b || boundedStringify(x, 400) !== boundedStringify(y, 400)) out.push(k);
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

/** Deterministic serialization of collector artifacts (sorted keys). Input is collector-owned, already redacted. */
export function serializeArtifact(v: unknown): string {
  return JSON.stringify(sortKeys(v), null, 2);
}

export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) o[k] = sortKeys(x);
    }
    return o;
  }
  return v;
}
