/**
 * Stage 1 offline violation artifacts (tech design §2, implementation spec slices 1, 2 and 4).
 *
 * Pure functions: everything here runs on an already-recorded, already-redacted Violation, so the browser
 * (`exportArtifacts`) and the CLI (`crosshairs artifacts`, on a stored snapshot) produce byte-identical output.
 * No values are ever copied into an artifact: owner, contract, sink, fix location and metadata only.
 */
import { sha256Hex } from './sha256.js';
import { sortKeys } from './serialize.js';
import { matchResource } from './ids.js';
import type { AttributionConfidence, Envelope, Snapshot, Violation } from './types.js';

export const ARTIFACT_ENVELOPE_VERSION = '1.0.0';
/** Manifest schema major this runtime reads (`schemaVersion` "1.x"). */
export const MANIFEST_SCHEMA_MAJOR = 1;
/** Line bucket width for `sourceAnchor.originalLineBucket` (a small refactor above a function keeps its fingerprint). */
export const LINE_BUCKET = 10;
export const EXPORT_LIMIT_DEFAULT = 50;
export const EXPORT_LIMIT_MAX = 512;

export type IncidentClass = 'unbounded-retention' | 'shared-global-pollution' | 'esm-singleton-bleed' | 'layout-interference';
export const INCIDENT_CLASS_NUMBER: Record<IncidentClass, 1 | 2 | 3 | 4> = {
  'unbounded-retention': 1, 'shared-global-pollution': 2, 'esm-singleton-bleed': 3, 'layout-interference': 4,
};
export type ApprovalState = 'host-default' | 'approved-partial' | 'pending-review' | 'unmanifested';
export type SourceMapStatus = 'resolved' | 'partial-fleet' | 'unavailable';
export type MapOrigin = 'local' | 'remote-artifact' | 'none';
export type RootKind = 'document' | 'shadow-open' | 'shadow-closed';
export type SeamReason = 'third-party-vendor' | 'uninstrumented-esm' | 'epoch-expired' | 'missing-manifest';

export interface ArtifactEnvelope {
  schemaVersion: string;
  artifactId: string;
  fingerprint: string;
  incidentClass: IncidentClass;
  confidence: AttributionConfidence;
  seam: { status: 'direct' | 'vendor' | 'unstamped' | 'expired'; vendorScript: string | null; reason: SeamReason | null; dualInstance: boolean; epochRace: boolean; hookTiming: 'pre-host' | 'post-host' };
  owner: { mfeId: string; team: string | null; buildId: string | null; manifestVersion: string | null };
  /** Host-side triage state: changes with review and policy, so it is never part of the fingerprint or the contract. */
  governance: { approvalState: ApprovalState; hostDecision: 'denied' | 'revoked' | null; card: string };
  violatedContract: { ruleId: string; manifestPath: string; summary: string; legacyRule: string };
  sink: { kind: string; target: string; mountEpoch: number | null; routeEpoch: number | null; rootKind: RootKind };
  fixLocation: { sourceMapStatus: SourceMapStatus; mapOrigin: MapOrigin; file: string | null; line: number | null; column: number | null; symbol: string | null };
  redaction: { payloadPolicy: 'keys-and-types-only'; urlPolicy: 'parameterized-path-only' };
  meta: { sessionId: string | null; tabId: string | null; runId: string | null; scenarioId: string | null; policyVersion: string | null; journeyId: string | null; seq: number };
}

/** Coding-agent filter (Journey 5). Every field is optional; an empty or out-of-range filter yields []. */
export interface ExportFilter {
  /** Only artifacts whose mountEpoch is >= this value (mount epochs are one global counter per page load). */
  sinceEpoch?: number;
  /** Only artifacts recorded in this route epoch. */
  routeEpoch?: number;
  mfeId?: string;
  fingerprint?: string;
  /** Default 50, max 512. */
  limit?: number;
}
export interface ExportResult { schemaVersion: string; artifacts: ArtifactEnvelope[]; matched: number; truncated: boolean }

// ------------------------------------------------------------------ rule mapping (legacy 0.5.0 rule -> Stage 1 contract)

interface RuleMap { incidentClass: IncidentClass; ruleId: string; manifestPath: string }
/** Coverage findings (unstamped remotes) are fleet metrics, not incidents, so they are not artifacts. */
export const NON_INCIDENT_RULES = new Set(['unstamped-remote']);

export function ruleContract(rule: string, resource: string): RuleMap | null {
  const kind = resource.split('::')[0];
  const surface = kind === 'win' ? 'globals' : kind === 'storage' ? 'storage' : kind === 'cache' ? 'cache' : kind === 'custom-event' ? 'events' : kind;
  switch (rule) {
    case 'retained-handle': return { incidentClass: 'unbounded-retention', ruleId: 'lifecycle.handles.retained', manifestPath: 'lifecycle.maxRetainedHandles' };
    case 'zombie-write': return { incidentClass: 'unbounded-retention', ruleId: 'lifecycle.write-after-unmount', manifestPath: 'lifecycle.teardownGraceMs' };
    case 'undeclared-write': return { incidentClass: 'shared-global-pollution', ruleId: `${surface}.writes.undeclared`, manifestPath: kind === 'win' ? 'globals.writes' : 'approved.write' };
    case 'undeclared-read': return { incidentClass: 'shared-global-pollution', ruleId: `${surface}.reads.undeclared`, manifestPath: kind === 'win' ? 'globals.reads' : 'approved.read' };
    case 'dormant-grant': return { incidentClass: 'shared-global-pollution', ruleId: 'globals.grant.undeclared', manifestPath: 'globals.requestedPermissions' };
    case 'global-delete': return { incidentClass: 'shared-global-pollution', ruleId: 'globals.deletes.undeclared', manifestPath: 'globals.writes' };
    case 'cross-mfe-clobber': return { incidentClass: 'shared-global-pollution', ruleId: `${surface}.clobber.cross-mfe`, manifestPath: 'multiWriter' };
    case 'secret-write': return { incidentClass: 'shared-global-pollution', ruleId: 'redaction.secret-in-shared-state', manifestPath: 'approved.write' };
    case 'event-cycle': return { incidentClass: 'shared-global-pollution', ruleId: 'events.cycle', manifestPath: 'approved.write' };
    case 'event-depth-exceeded': return { incidentClass: 'shared-global-pollution', ruleId: 'events.depth-exceeded', manifestPath: 'approved.write' };
    case 'causal-chain': return { incidentClass: 'shared-global-pollution', ruleId: `${surface}.clobber.caused-crash`, manifestPath: 'multiWriter' };
    case 'esm-singleton-bleed': return { incidentClass: 'esm-singleton-bleed', ruleId: 'state.esmSingletons.bleed', manifestPath: 'state.esmSingletons' };
    case 'esm-singleton-not-reset': return { incidentClass: 'esm-singleton-bleed', ruleId: 'state.esmSingletons.not-reset', manifestPath: 'state.esmSingletons' };
    case 'layout-portal-escape': return { incidentClass: 'layout-interference', ruleId: 'layout.portal.undeclared', manifestPath: 'layout.allowedPortalSelectors' };
    case 'layout-zindex-budget': return { incidentClass: 'layout-interference', ruleId: 'layout.zindex.over-budget', manifestPath: 'layout.maxZIndex' };
    case 'css-var-collision': return { incidentClass: 'layout-interference', ruleId: 'layout.style.var-collision', manifestPath: 'css.scopePrefix' };
    case 'css-class-collision': return { incidentClass: 'layout-interference', ruleId: 'layout.style.class-collision', manifestPath: 'css.scopePrefix' };
    case 'css-selector-bleed': return { incidentClass: 'layout-interference', ruleId: 'layout.style.unscoped-selector', manifestPath: 'layout.styleScopeMode' };
    default: return null;
  }
}

// ------------------------------------------------------------------ normalization (URL, file, target)

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Strips query and hash and replaces dynamic path segments (numbers, UUIDs, long hex or tokens) with :id. */
export function normalizeUrl(url: string): string {
  let s = String(url ?? '');
  s = s.replace(/[?#].*$/, '');
  return s.split('/').map((seg) => {
    if (!seg) return seg;
    if (/^\d+$/.test(seg) || /^[0-9a-f]{12,}$/i.test(seg) || /^[A-Za-z0-9_-]{24,}$/.test(seg) && /\d/.test(seg)) return ':id';
    return seg.replace(UUID, ':id');
  }).join('/');
}

/** Source file without bundler prefixes, query strings or content hashes. */
export function normalizeFile(file: string | null | undefined): string | null {
  if (!file) return null;
  let s = String(file).replace(/^webpack(-internal)?:\/\/\/?(\.\/)?/, '').replace(/^\.\//, '').replace(/[?#].*$/, '');
  s = s.replace(/([.-])[0-9a-f]{8,}(?=\.[a-z]+$)/i, '');
  return s;
}

/** Readable, stable target: no dynamic ids, no attribute values in selectors. */
export function normalizeTarget(resource: string): string {
  const parts = resource.split('::');
  const dyn = (s: string) => s.replace(UUID, ':id').replace(/\d{3,}/g, ':n');
  switch (parts[0]) {
    case 'storage': return `${parts[1] === 'session' ? 'sessionStorage' : 'localStorage'}[${JSON.stringify(dyn(parts.slice(2).join('::')))}]`;
    case 'win': return `window.${dyn(parts.slice(1).join('::'))}`;
    case 'cache': return `caches[${JSON.stringify(dyn(parts[1] ?? ''))}]${normalizeUrl(parts.slice(2).join('::'))}`;
    case 'css-var': return parts.slice(1).join('::');
    case 'css-rule': return `${parts[1]}::${stripSelectorValues(parts.slice(2).join('::'))}`;
    case 'custom-event': return `CustomEvent:${dyn(parts.slice(1).join('::'))}`;
    default: return dyn(resource);
  }
}

export function stripSelectorValues(sel: string): string {
  return sel.replace(/\[([^\]=~|^$*]+)[~|^$*]?=(["']?)[^\]]*?\2\]/g, '[$1]').replace(/#[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*/g, '#:id');
}

// ------------------------------------------------------------------ fingerprint

export interface FingerprintInput {
  incidentClass: IncidentClass;
  ruleId: string;
  mfeId: string;
  sinkKind: string;
  normalizedTarget: string;
  sourceAnchor: { originalFile: string | null; originalLineBucket?: number | null; symbolName: string | null };
  confidenceTier: AttributionConfidence;
}

export function canonicalJson(v: unknown): string { return JSON.stringify(sortKeys(v)); }

/**
 * sha256 over canonical structural + source-anchored fields. Never includes meta (sessionId, tabId, runId,
 * scenarioId, policyVersion), buildId or approvalState. The line bucket is left out unless the source
 * location is resolved, so a degraded map never hashes volatile offsets.
 */
export function fingerprintV1(f: FingerprintInput, sourceMapStatus: SourceMapStatus): string {
  const anchor: Record<string, unknown> = { originalFile: f.sourceAnchor.originalFile, symbolName: f.sourceAnchor.symbolName };
  if (sourceMapStatus === 'resolved' && f.sourceAnchor.originalLineBucket != null) anchor.originalLineBucket = f.sourceAnchor.originalLineBucket;
  return 'sha256:' + sha256Hex(canonicalJson({
    schemaVersion: ARTIFACT_ENVELOPE_VERSION, incidentClass: INCIDENT_CLASS_NUMBER[f.incidentClass], ruleId: f.ruleId, mfeId: f.mfeId,
    sinkKind: f.sinkKind, normalizedTarget: f.normalizedTarget, sourceAnchor: anchor, confidenceTier: f.confidenceTier,
  }));
}

// ------------------------------------------------------------------ artifact builder

function symbolName(fnId: string | null | undefined): string | null {
  if (!fnId) return null;
  const i = fnId.lastIndexOf('#');
  return i >= 0 ? fnId.slice(i + 1) : fnId;
}

function summary(v: Violation, target: string, owner: string): string {
  switch (v.rule) {
    case 'undeclared-write': return `Undeclared write to ${target} by ${owner}.`;
    case 'undeclared-read': return `Undeclared read of ${target} by ${owner}.`;
    case 'dormant-grant': return `${owner} used its host grant for ${target}, which its manifest no longer declares.`;
    case 'global-delete': return `Undeclared delete of ${target}.`;
    case 'cross-mfe-clobber': return `${owner} overwrote ${target}${v.subKey ? ` (${v.subKey})` : ''}, last written by ${v.previousWriter ?? 'another MFE'}.`;
    case 'causal-chain': return `${owner}'s write to ${target} preceded a crash in ${v.mfe ?? 'another MFE'} (${v.causalityStatus ?? 'unknown'}).`;
    case 'secret-write': return `Sensitive key written to shared ${target}.`;
    case 'zombie-write': return `${owner} wrote ${target} after its mount ended (stale epoch).`;
    case 'retained-handle': return `${owner} left ${target} alive after unmount plus the teardown grace period.`;
    case 'esm-singleton-bleed': return `Module singleton ${target} kept state from the previous route.`;
    case 'esm-singleton-not-reset': return `Module singleton ${target} was not reset on unmount.`;
    case 'layout-portal-escape': return `${owner} appended ${target} to document.body outside its declared portal roots.`;
    case 'layout-zindex-budget': return `${owner} set z-index on ${target} above its layout budget.`;
    case 'css-var-collision': return `${owner} redefined CSS variable ${target}${v.previousWriter ? ` set by ${v.previousWriter}` : ''}.`;
    case 'css-class-collision': return `${owner} restyled shared class ${target}.`;
    case 'css-selector-bleed': return `${owner} added an unscoped selector ${target}.`;
    case 'event-cycle': return `CustomEvent cycle on ${target}.`;
    case 'event-depth-exceeded': return `CustomEvent chain deeper than the limit on ${target}.`;
    default: return `${v.rule} on ${target}.`;
  }
}

/** One Violation -> one Stage 1 artifact, or null for coverage-only findings. */
export function buildArtifact(v: Violation, envelope: Envelope | null, extra: { policyVersion?: string | null } = {}): ArtifactEnvelope | null {
  if (NON_INCIDENT_RULES.has(v.rule)) return null;
  const c = ruleContract(v.rule, v.resource);
  if (!c) return null;
  const owner = v.rule === 'causal-chain' && v.previousWriter ? v.previousWriter : v.mfe;
  const mfeId = owner ?? '__unknown__';
  const target = normalizeTarget(v.resource);
  const sinkKind = v.sinkKind ?? 'unknown';
  const anyFile = v.fixFile ?? v.offendingFile;
  // Only the collector knows whether the owner shipped stamps, so only it may say partial-fleet.
  const sourceMapStatus: SourceMapStatus = v.sourceMapStatus ?? (anyFile ? 'resolved' : 'unavailable');
  const mapOrigin: MapOrigin = v.mapOrigin ?? (anyFile ? 'remote-artifact' : 'none');
  const fix = v.fixFile !== undefined ? { file: v.fixFile, line: v.fixLine ?? null, symbol: v.fixSymbol ?? null } : { file: v.offendingFile ?? null, line: v.offendingLine ?? null, symbol: v.offendingSymbol };
  const file = normalizeFile(fix.file);
  const line = sourceMapStatus === 'resolved' ? fix.line : null;
  const sym = symbolName(fix.symbol);
  const confidence = v.attributionConfidence;
  const fingerprint = fingerprintV1({
    incidentClass: c.incidentClass, ruleId: c.ruleId, mfeId, sinkKind, normalizedTarget: target,
    sourceAnchor: { originalFile: file, originalLineBucket: line != null ? Math.floor(line / LINE_BUCKET) * LINE_BUCKET : null, symbolName: sym },
    confidenceTier: confidence,
  }, sourceMapStatus);
  const corr = envelope?.correlation ?? {};
  const core = {
    schemaVersion: ARTIFACT_ENVELOPE_VERSION,
    fingerprint,
    incidentClass: c.incidentClass,
    confidence,
    seam: {
      status: v.seamReason === 'third-party-vendor' ? 'vendor' as const : v.seamReason === 'epoch-expired' ? 'expired' as const : v.seamReason === 'uninstrumented-esm' ? 'unstamped' as const : 'direct' as const,
      vendorScript: v.vendorScript ?? null, reason: v.seamReason ?? null, dualInstance: v.dualInstance === true, epochRace: v.epochRace === true,
      hookTiming: v.hookTiming ?? 'pre-host',
    },
    owner: { mfeId, team: owner === v.mfe ? v.ownerTeam : v.escalationOwner ?? null, buildId: owner === v.mfe ? v.buildId : null, manifestVersion: v.manifestVersion ?? null },
    governance: { approvalState: v.approvalState ?? (v.manifestVersion ? 'host-default' : 'unmanifested'), hostDecision: v.hostDecision ?? null, card: v.card },
    violatedContract: { ruleId: c.ruleId, manifestPath: c.manifestPath, summary: summary(v, target, mfeId), legacyRule: v.rule },
    sink: { kind: sinkKind, target, mountEpoch: v.epoch ?? null, routeEpoch: v.routeEpoch ?? null, rootKind: v.rootKind ?? 'document' },
    fixLocation: { sourceMapStatus, mapOrigin, file, line, column: null, symbol: sym },
    redaction: { payloadPolicy: 'keys-and-types-only' as const, urlPolicy: 'parameterized-path-only' as const },
  };
  // artifactId covers the observed finding (everything except meta and governance, which change with review and
  // policy): identical findings share one id whatever their approval state.
  const { governance: _governance, ...observed } = core;
  const artifactId = 'sha256:' + sha256Hex(canonicalJson(observed));
  return {
    ...core, artifactId,
    meta: {
      sessionId: envelope?.sessionId ?? null,
      // Sessions are per tab in CrosshairsJS (ADR-0001 D11), so tabId and sessionId carry the same id.
      tabId: envelope?.sessionId ?? null,
      runId: typeof corr.runId === 'string' ? corr.runId : null,
      scenarioId: typeof corr.scenarioId === 'string' ? corr.scenarioId : null,
      policyVersion: v.policyVersion ?? extra.policyVersion ?? null,
      journeyId: envelope?.journeyId ?? null,
      seq: v.seq,
    },
  } as ArtifactEnvelope;
}

export function allViolationsOf(s: Pick<Snapshot, 'governanceViolationsByResource'>): Violation[] {
  return Object.values(s.governanceViolationsByResource ?? {}).flat();
}

/**
 * Deterministic, context-budgeted slice for agents (Journey 5): filtered, deduplicated by artifactId,
 * ordered by fingerprint then artifactId (never by arrival order), capped by `limit`.
 */
export function exportArtifacts(s: Pick<Snapshot, 'governanceViolationsByResource' | 'envelope'>, filter: ExportFilter = {}): ExportResult {
  const limit = Math.max(0, Math.min(EXPORT_LIMIT_MAX, Number.isFinite(filter.limit) ? Math.floor(filter.limit as number) : EXPORT_LIMIT_DEFAULT));
  const byId = new Map<string, ArtifactEnvelope>();
  for (const v of allViolationsOf(s)) {
    let a: ArtifactEnvelope | null = null;
    try { a = buildArtifact(v, s.envelope ?? null); } catch { a = null; }
    if (!a) continue;
    if (filter.mfeId != null && a.owner.mfeId !== filter.mfeId) continue;
    if (filter.fingerprint != null && a.fingerprint !== filter.fingerprint) continue;
    if (filter.routeEpoch != null && a.sink.routeEpoch !== filter.routeEpoch) continue;
    if (filter.sinceEpoch != null && (a.sink.mountEpoch == null || a.sink.mountEpoch < filter.sinceEpoch)) continue;
    const prev = byId.get(a.artifactId);
    if (!prev || a.meta.seq < prev.meta.seq) byId.set(a.artifactId, a);
  }
  const sorted = [...byId.values()].sort((x, y) => (x.fingerprint < y.fingerprint ? -1 : x.fingerprint > y.fingerprint ? 1 : x.artifactId < y.artifactId ? -1 : x.artifactId > y.artifactId ? 1 : 0));
  return { schemaVersion: ARTIFACT_ENVELOPE_VERSION, artifacts: sorted.slice(0, limit), matched: sorted.length, truncated: sorted.length > limit };
}

// ------------------------------------------------------------------ host policy and approval state

export interface HostGrant {
  mfe: string; resource: string; access: 'read' | 'write' | 'readwrite'; state: 'approved' | 'denied' | 'revoked'; repoRef?: string;
  /** The ticket that records the decision (e.g. a Jira key). The runtime ignores it; the CLI writes and lists it. */
  ticketRef?: string;
}
export interface HostPolicy {
  /** Published effective-policy version, copied to artifacts as meta.policyVersion. */
  policyVersion?: string;
  /** Host default allowlist (resource patterns any MFE may read and write), e.g. vendor or legacy globals. */
  allow?: string[];
  grants?: HostGrant[];
  /**
   * A grant for a window global counts only while the MFE's manifest declares the global. Off (the default) is
   * shadow mode: the access is still allowed and the runtime records a dormant-grant Info finding.
   */
  requireDeclaration?: boolean;
  /** Days an archived global can be restored before the MFE's CI asks for a new request (CLI only; default 90). */
  archiveRetentionDays?: number;
}

/** Effective host policy with monotonic precedence: a denial or revocation beats any approval, whatever the order. */
export class HostPolicyRegistry {
  version: string | null = null;
  private allow: string[] = [];
  private grants: HostGrant[] = [];
  requireDeclaration = false;
  set(p: HostPolicy | undefined | null): void {
    if (!p || typeof p !== 'object') return;
    this.requireDeclaration = p.requireDeclaration === true;
    this.version = typeof p.policyVersion === 'string' ? p.policyVersion.slice(0, 60) : null;
    this.allow = (Array.isArray(p.allow) ? p.allow : []).filter((x) => typeof x === 'string').slice(0, 500);
    this.grants = (Array.isArray(p.grants) ? p.grants : []).filter((g) => g && typeof g.mfe === 'string' && typeof g.resource === 'string'
      && ['read', 'write', 'readwrite'].includes(g.access) && ['approved', 'denied', 'revoked'].includes(g.state)
      // An approval only counts with an immutable commit reference (CI-approved request).
      && (g.state !== 'approved' || (typeof g.repoRef === 'string' && /^[0-9a-f]{40}$/i.test(g.repoRef.split('@').pop() ?? '')))).slice(0, 2000);
  }
  get configured(): boolean { return this.version != null || this.allow.length > 0 || this.grants.length > 0; }
  hostAllows(resource: string): boolean { return this.allow.some((p) => matchResource(p, resource)); }
  /** 'approved' | 'denied' | 'revoked' | null for one access; denial/revocation always wins. */
  decision(mfe: string, resource: string, mode: 'read' | 'write'): 'approved' | 'denied' | 'revoked' | null {
    let approved = false; let neg: 'denied' | 'revoked' | null = null;
    for (const g of this.grants) {
      if (g.mfe !== mfe || !matchResource(g.resource, resource)) continue;
      if (g.access !== 'readwrite' && g.access !== mode) continue;
      if (g.state === 'approved') approved = true; else neg = neg === 'revoked' || g.state === 'revoked' ? 'revoked' : 'denied';
    }
    return neg ?? (approved ? 'approved' : null);
  }
  anyApproved(mfe: string, resource: string): boolean {
    return this.grants.some((g) => g.mfe === mfe && g.state === 'approved' && matchResource(g.resource, resource));
  }
}
