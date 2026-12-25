import { readFileSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { execFileSync } from 'node:child_process';

/** Where each resolved value came from. Printed once per build so nobody has to guess. */
export type IdentitySource = 'option' | 'manifest' | 'federation' | 'ci' | 'git' | 'default';

export interface IdentityInput {
  mfe?: string;
  ownerTeam?: string;
  buildId?: string;
  /** Project root: the source manifest and git are read from here. */
  root: string;
  /** Source manifest path relative to root (default 'crosshairs.manifest.json'), or false to read none. */
  manifest?: string | false;
  /** Module Federation `name` of this build, if one was found. Used for mfe only when nothing else names it. */
  federationName?: string;
  /** Environment to read CI variables from (default process.env). */
  env?: Record<string, string | undefined>;
  /** Git commit lookup (default `git rev-parse --short=12 HEAD` in root). */
  gitCommit?: (root: string) => string | null;
}

export interface ResolvedIdentity {
  mfe: string | null;
  ownerTeam: string | null;
  buildId: string;
  sources: { mfe: IdentitySource | null; ownerTeam: IdentitySource | null; buildId: IdentitySource };
  /** The source manifest as parsed (never written back), or null when absent or unreadable. */
  manifest: Record<string, unknown> | null;
  manifestPath: string | null;
  role: 'host' | 'remote';
  warnings: string[];
}

/** CI variables that carry the commit being built, checked in this order. */
export const CI_COMMIT_VARS = ['GITHUB_SHA', 'CI_COMMIT_SHA', 'BUILD_SOURCEVERSION', 'BITBUCKET_COMMIT', 'CIRCLE_SHA1', 'GIT_COMMIT', 'COMMIT_REF', 'VERCEL_GIT_COMMIT_SHA'];

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** A full commit hash is shortened to 12 characters; anything else is kept (capped at 64). */
const shortBuild = (v: string) => (/^[0-9a-f]{13,64}$/i.test(v) ? v.slice(0, 12) : v.slice(0, 64));

const gitCache = new Map<string, string | null>();
export function gitCommit(root: string): string | null {
  if (gitCache.has(root)) return gitCache.get(root)!;
  let out: string | null = null;
  try { out = text(execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString()); } catch { /* no git */ }
  gitCache.set(root, out);
  return out;
}

/**
 * Works out the MFE id, owner team and build id. Explicit options always win, then the source manifest, then the
 * Module Federation name (mfe only, used as it is: `remote_search` is never rewritten to `remote-search`). The build
 * id comes from the option, the manifest, a CI commit variable, git, then 'local'. Never throws.
 */
export function resolveIdentity(input: IdentityInput): ResolvedIdentity {
  const warnings: string[] = [];
  let manifest: Record<string, unknown> | null = null;
  let manifestPath: string | null = null;
  if (input.manifest !== false) {
    const rel = input.manifest ?? 'crosshairs.manifest.json';
    manifestPath = isAbsolute(rel) ? rel : resolve(input.root, rel);
    let raw: string | null = null;
    try { raw = readFileSync(manifestPath, 'utf8'); } catch { /* absent */ }
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) manifest = parsed;
        else warnings.push(`${rel} is not a JSON object; ignored`);
      } catch { warnings.push(`${rel} is not valid JSON; ignored`); }
    }
  }
  const mMfe = text(manifest?.mfe) ?? text(manifest?.mfeId);
  const mTeam = text(manifest?.ownerTeam) ?? text(manifest?.team);
  const oMfe = text(input.mfe);
  const oTeam = text(input.ownerTeam);
  if (oMfe && mMfe && oMfe !== mMfe) warnings.push(`option mfe "${oMfe}" differs from the manifest's "${mMfe}"; the option is used in the stamps and the shipped manifest. Set one of them`);
  if (oTeam && mTeam && oTeam !== mTeam) warnings.push(`option ownerTeam "${oTeam}" differs from the manifest's "${mTeam}"; the option is used in the stamps and the shipped manifest. Set one of them`);

  const fedName = text(input.federationName);
  const mfe = oMfe ?? mMfe ?? fedName;
  const mfeSource: IdentitySource | null = oMfe ? 'option' : mMfe ? 'manifest' : fedName ? 'federation' : null;
  const ownerTeam = oTeam ?? mTeam;
  const teamSource: IdentitySource | null = oTeam ? 'option' : mTeam ? 'manifest' : null;

  const env = input.env ?? process.env;
  let buildId: string; let buildSource: IdentitySource;
  const oBuild = text(input.buildId); const mBuild = text(manifest?.buildId);
  const ciVar = CI_COMMIT_VARS.find((k) => text(env[k]));
  if (oBuild) { buildId = oBuild; buildSource = 'option'; }
  else if (mBuild) { buildId = mBuild; buildSource = 'manifest'; }
  else if (ciVar) { buildId = shortBuild(text(env[ciVar])!); buildSource = 'ci'; }
  else {
    const g = (input.gitCommit ?? gitCommit)(input.root);
    if (g) { buildId = shortBuild(g); buildSource = 'git'; } else { buildId = 'local'; buildSource = 'default'; }
  }
  if (!mfe) warnings.push('no MFE id: set mfe in crosshairs.manifest.json or the plugin options');
  if (!ownerTeam) warnings.push('no owner team: set ownerTeam in crosshairs.manifest.json or the plugin options');
  if (!mfe || !ownerTeam) warnings.push('this build is not instrumented and ships no manifest; the build itself goes on');
  return {
    mfe, ownerTeam, buildId,
    sources: { mfe: mfeSource, ownerTeam: teamSource, buildId: buildSource },
    manifest, manifestPath: manifest ? manifestPath : null,
    role: manifest?.role === 'host' ? 'host' : 'remote',
    warnings,
  };
}

/** The copy that ships: the source manifest with the resolved identity and build id. The source file is untouched. */
export function builtManifest(id: ResolvedIdentity): Record<string, unknown> | null {
  if (!id.manifest || !id.mfe || !id.ownerTeam) return null;
  const { $schema: _schema, mfeId: _a, team: _b, ...rest } = rejectUnjustified(id.manifest).manifest;
  return { ...rest, mfe: id.mfe, ownerTeam: id.ownerTeam, buildId: id.buildId };
}

/**
 * The build rejects each request that has an empty reason (what `crosshairs manifest --check --write` adds until the
 * team writes why): an approved.read or approved.write entry whose approved.reasons value is blank, and a
 * globals.requestedPermissions entry whose reason is blank. They are left out of the shipped manifest, so the runtime
 * treats the access as not requested. An entry with no reason field was written by hand and is kept.
 * `crosshairs manifest --check` applies the same rule (packages/cli/src/fleet.ts rejectUnjustified).
 */
export function rejectUnjustified(m: Record<string, unknown>): { manifest: Record<string, unknown>; rejected: string[] } {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { manifest: m, rejected: [] };
  const blank = (v: unknown) => typeof v !== 'string' || !v.trim();
  const rejected = new Set<string>();
  const out: Record<string, any> = { ...m };
  const ap = m.approved as Record<string, unknown> | undefined;
  const reasons = ap && typeof ap === 'object' && ap.reasons && typeof ap.reasons === 'object' && !Array.isArray(ap.reasons) ? ap.reasons as Record<string, unknown> : null;
  if (ap && typeof ap === 'object' && reasons) {
    const listed = new Set([ap.read, ap.write].flatMap((x) => (Array.isArray(x) ? x : [])));
    const bad = new Set(Object.entries(reasons).filter(([k, v]) => listed.has(k) && blank(v)).map(([k]) => k));
    if (bad.size) {
      out.approved = { ...ap };
      for (const k of ['read', 'write']) if (Array.isArray(ap[k])) out.approved[k] = (ap[k] as unknown[]).filter((x) => !bad.has(x as string));
      out.approved.reasons = Object.fromEntries(Object.entries(reasons).filter(([k]) => !bad.has(k)));
      for (const k of bad) rejected.add(k);
    }
  }
  const g = m.globals as Record<string, unknown> | undefined;
  if (g && typeof g === 'object' && Array.isArray(g.requestedPermissions)) {
    const isBad = (p: any) => !!p && typeof p === 'object' && 'reason' in p && typeof p.key === 'string' && blank(p.reason);
    const perms = g.requestedPermissions as unknown[];
    if (perms.some(isBad)) {
      for (const p of perms) if (isBad(p)) rejected.add(`win::${(p as any).key}`);
      out.globals = { ...g, requestedPermissions: perms.filter((p) => !isBad(p)) };
    }
  }
  return { manifest: out, rejected: [...rejected].sort() };
}

const printed = new Set<string>();
/** One line per build root, so a multi-compiler build doesn't repeat it. */
export function printIdentity(id: ResolvedIdentity, root: string, log: (s: string) => void = (s) => console.log(s)): void {
  const key = `${root}\0${id.mfe}\0${id.buildId}`;
  if (printed.has(key)) return;
  printed.add(key);
  const part = (k: string, v: string | null, s: IdentitySource | null) => `${k}=${v ?? '(none)'}${s ? ` (${s})` : ''}`;
  log(`[crosshairs] ${part('mfe', id.mfe, id.sources.mfe)} ${part('ownerTeam', id.ownerTeam, id.sources.ownerTeam)} ${part('buildId', id.buildId, id.sources.buildId)}`);
  for (const w of id.warnings) log(`[crosshairs] warning: ${w}`);
  const rejected = id.manifest && id.role !== 'host' ? rejectUnjustified(id.manifest).rejected : [];
  if (rejected.length) log(`[crosshairs] rejected ${rejected.length} request(s), reason: no justification: ${rejected.join(', ')}. Write why in crosshairs.manifest.json to request them.`);
}
