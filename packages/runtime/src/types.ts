/** CrosshairsJS shared types. Schema contracts mirror schemas/*.schema.json (schemaVersion 1). */

export type Env = 'dev' | 'sit';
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
}

export interface CrosshairsManifest {
  mfe: string;
  ownerTeam: string;
  buildId?: string;
  approved?: { read?: string[]; write?: string[] };
  /** Global window properties to intercept with accessors (host manifest usually lists shared ones). */
  watchGlobals?: string[];
  css?: { scopePrefix?: string; tokens?: string[] };
  /** Resources this MFE may share writes with other MFEs without a clobber card. */
  multiWriter?: string[];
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
    | 'causal-chain';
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
  schemaVersion: 1;
  incidentId: string;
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

export interface Snapshot {
  schemaVersion: 1;
  env: Env;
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
  hooks: Array<{ target: string; state: 'installed' | 'rechained' | 'zone-chained' | 'restored' | 'passthrough' }>;
  telemetry: Telemetry;
  coverage: Coverage;
  profiler: Record<string, { commits: number; actualMs: number; maxMs: number }>;
}

export interface CrosshairsAdapter {
  name: string;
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
}
