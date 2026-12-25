import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { validateManifest, parseRepository, repositoryWebUrl, CLI_SCHEMA_VERSION, type CrosshairsManifest, type HostPolicy, type ManifestRepository } from '@crosshairsjs/runtime';
import { findManifestFiles } from './explain.js';
import { baseManifest, dormantGrants, droppedGlobals, retention, retentionDays } from './permissions.js';
import { unjustifiedRequests } from './fleet.js';
import type { Store } from './store.js';

/** `crosshairs init` and `crosshairs doctor`: onboarding without tribal knowledge. */

export interface InitResult { cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'init'; file: string; created: boolean; manifest: CrosshairsManifest; repositorySource: 'flag' | 'package.json' | 'git' | null; snippet: string }

export function manifestTemplate(mfe: string, team: string, host = false, repository?: ManifestRepository): CrosshairsManifest & { $schema: string } {
  const ns = mfe.replace(/^remote-/, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return {
    $schema: 'https://crosshairsjs.dev/schemas/crosshairs.manifest.schema.json',
    mfe, ownerTeam: team,
    ...(repository ? { repository } : {}),
    approved: {
      read: [`storage::local::${ns}:*`, `storage::session::${ns}:*`],
      write: [`storage::local::${ns}:*`, `storage::session::${ns}:*`, `css-var::--${ns}-*`, `cache::${ns}-*::*`],
    },
    ...(host ? { role: 'host' as const, watchGlobals: [] as string[] } : {}),
    css: { scopePrefix: `.${ns}-` },
    multiWriter: [],
  };
}

export function pluginSnippet(mfe: string, team: string): string {
  return [
    `// rsbuild.config.ts`,
    `import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';`,
    `export default defineConfig({`,
    `  plugins: [pluginCrosshairs({ mfe: '${mfe}', ownerTeam: '${team}', buildId: process.env.BUILD_ID ?? 'local', env: 'sit' })],`,
    `});`,
    `// webpack: plugins: [crosshairsWebpack({ mfe: '${mfe}', ownerTeam: '${team}', buildId })] from '@crosshairsjs/build-plugin'`,
    `// The plugin reads crosshairs.manifest.json, registers it from the bundle and copies it next to remoteEntry.js; build with ENABLE_CROSSHAIRS=true for dev/SIT only.`,
  ].join('\n');
}

/** The nearest git work tree at or above dir, and its origin remote URL (if any). */
async function gitOrigin(dir: string): Promise<{ root: string; url: string | null } | null> {
  for (let d = resolve(dir); ; d = dirname(d)) {
    try {
      if ((await stat(join(d, '.git'))).isDirectory()) {
        let cfg = ''; try { cfg = await readFile(join(d, '.git', 'config'), 'utf8'); } catch { /* none */ }
        const sec = /\[remote "origin"\]([^[]*)/.exec(cfg);
        const url = sec ? /^\s*url\s*=\s*(\S+)\s*$/m.exec(sec[1])?.[1] ?? null : null;
        return { root: d, url };
      }
    } catch { /* keep walking */ }
    if (dirname(d) === d) return null;
  }
}

/**
 * Fills `repository` for a new manifest: --repository wins, then the MFE's own package.json `repository`,
 * then the git origin remote. In a monorepo the directory is the MFE's folder relative to the git root.
 */
export async function detectRepository(dir: string, flag?: string): Promise<{ repository: ManifestRepository; source: 'flag' | 'package.json' | 'git' } | null> {
  const git = await gitOrigin(dir);
  const inRepo = git ? relative(git.root, resolve(dir)).split(sep).join('/') : '';
  const withDir = (r: ManifestRepository | undefined) => r && (r.directory || !inRepo ? r : { ...r, directory: inRepo });
  if (flag) { const r = parseRepository(flag); return r ? { repository: withDir(r)!, source: 'flag' } : null; }
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const r = withDir(parseRepository(pkg?.repository));
    if (r) return { repository: r, source: 'package.json' };
  } catch { /* no package.json */ }
  const r = git?.url ? withDir(parseRepository(git.url)) : undefined;
  return r ? { repository: r, source: 'git' } : null;
}

export async function init(o: { mfe: string; team: string; dir: string; force?: boolean; host?: boolean; repository?: string }): Promise<InitResult> {
  const file = resolve(o.dir, 'crosshairs.manifest.json');
  const repo = await detectRepository(o.dir, o.repository);
  const manifest = manifestTemplate(o.mfe, o.team, o.host, repo?.repository);
  let created = false;
  let exists = false;
  try { await stat(file); exists = true; } catch { /* new */ }
  if (!exists || o.force) {
    await mkdir(resolve(o.dir), { recursive: true });
    await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
    created = true;
  }
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'init', file, created, manifest, repositorySource: repo?.source ?? null, snippet: pluginSnippet(o.mfe, o.team) };
}

export interface DoctorCheck { check: string; ok: boolean; required: boolean; detail: string; info?: boolean }
export interface DoctorResult { cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'doctor'; mfe: string | null; checks: DoctorCheck[]; ok: boolean }

async function jsFiles(dir: string, depth = 4): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string, n: number) => {
    if (n < 0) return;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try { entries = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory() && e.name !== 'node_modules') await walk(join(d, e.name), n - 1);
      else if (e.isFile() && /\.m?js$/.test(e.name)) out.push(join(d, e.name));
    }
  };
  await walk(dir, depth);
  return out.slice(0, 400);
}

/**
 * Verifies an MFE's setup: manifest present and valid, stamps present in the built output (and which plugin
 * version wrote them), manifest emitted next to the bundle, and, when artifacts exist, that the runtime saw
 * the MFE stamped. Required checks fail the command (exit 4).
 */
export async function doctor(o: { manifestsDir: string; mfe?: string; dist?: string; store?: Store | null; runtimeVersion: string; base?: string; hostPolicy?: HostPolicy | null; now?: Date }): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const add = (check: string, ok: boolean, detail: string, required = true) => checks.push({ check, ok, required, detail });
  let manifest: CrosshairsManifest | null = null;
  let raw: unknown = null;
  let file: string | null = join(o.manifestsDir, 'crosshairs.manifest.json');
  try { raw = JSON.parse(await readFile(file, 'utf8')); } catch { file = null; /* look deeper */ }
  if (!raw) {
    const found = await findManifestFiles(o.manifestsDir, 3);
    const hit = (o.mfe ? found.find((m) => m.raw.mfe === o.mfe) : found[0]) ?? null;
    raw = hit?.raw ?? null; file = hit?.file ?? null;
  }
  const errors: string[] = [];
  if (raw) manifest = validateManifest(raw, (e) => errors.push(e));
  const mfe = o.mfe ?? manifest?.mfe ?? null;
  add('manifest present', !!raw, raw ? `found for ${(raw as any).mfe ?? '?'}` : `no crosshairs.manifest.json under ${o.manifestsDir} (run npx crosshairs init --mfe <id> --team <team>)`);
  if (raw) add('manifest valid', !!manifest && errors.length === 0, errors.length ? errors.join('; ') : 'mfe, ownerTeam and patterns are valid');
  if (manifest) {
    const href = repositoryWebUrl(manifest.repository);
    add('repository declared', !!manifest.repository, manifest.repository ? `${manifest.repository.url}${manifest.repository.directory ? ` (${manifest.repository.directory})` : ''}${href ? '' : ', no browsable link for this URL'}` : 'no repository in crosshairs.manifest.json: add "repository": "<git URL>" (or { url, directory } in a monorepo) so findings link to the code', false);
  }
  // Requests that manifest --write added carry an empty reason until the team writes one: the build fails until then.
  if (manifest && hasReasons(raw)) {
    const missing = unjustifiedRequests(raw);
    add('requests have reasons', !missing.length, missing.length ? `no reason yet for ${missing.join(', ')}: write why the MFE needs each one in crosshairs.manifest.json (approved.reasons, or the reason of its globals.requestedPermissions entry)` : 'every request that manifest --write added has a reason');
  }
  if (manifest) await globalsLifecycle(checks, raw, manifest, file, o);
  if (manifest) add('write patterns declared', (manifest.approved?.write?.length ?? 0) > 0, `${manifest.approved?.write?.length ?? 0} approved.write pattern(s)`, false);
  if (o.dist) {
    const files = await jsFiles(o.dist);
    let stamped = false; let fnMeta = false; let pv: string | null = null; let sv: number | null = null; let fedName: string | null = null;
    for (const f of files) {
      let t = ''; try { t = await readFile(f, 'utf8'); } catch { continue; }
      if (t.includes('crosshairs.fnMeta')) fnMeta = true;
      const q = `["']`; const k = (n: string) => `["']?${n}["']?:`;
      const id = mfe ? mfe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : `[^"']+`;
      const m = new RegExp(`\\{${k('mfe')}${q}${id}${q},${k('ownerTeam')}${q}[^"']*${q},${k('buildId')}${q}[^"']*${q}(?:,${k('sv')}(\\d+),${k('pv')}${q}([^"']+)${q})?\\}`).exec(t);
      if (m) { stamped = true; if (m[1]) sv = Number(m[1]); if (m[2]) pv = m[2]; }
      // The bundle's Module Federation name, which the build plugin puts in its stamp next to mfe.
      const fm = new RegExp(`${k('mfe')}${q}${id}${q}[^{}]*?${k('federationName')}${q}([A-Za-z0-9@/._-]{1,80})${q}`).exec(t);
      if (fm && !fedName) fedName = fm[1];
    }
    add('stamps in build output', stamped && fnMeta, stamped ? `stamp format ${sv ?? 0}${pv ? `, plugin ${pv}` : ' (pre-0.5.0 plugin)'} in ${o.dist}` : `no stamps for ${mfe ?? 'this MFE'} in ${files.length} JS file(s) under ${o.dist}: build with ENABLE_CROSSHAIRS=true and pluginCrosshairs()`);
    if (fedName && mfe && fedName !== mfe) checks.push({ check: 'federation name', ok: true, required: false, info: true, detail: `federation name ${fedName} maps to MFE ${mfe}; the runtime links them by itself, so no mfeNames entry is needed` });
    if (stamped) add('plugin up to date', pv != null && pv.split('.').slice(0, 2).join('.') === o.runtimeVersion.split('.').slice(0, 2).join('.'), pv ? `plugin ${pv}, runtime ${o.runtimeVersion}` : 'stamps have no plugin version (stamp format 0): upgrade @crosshairsjs/build-plugin', false);
    let emitted = false; try { await stat(join(o.dist, 'crosshairs.manifest.json')); emitted = true; } catch { /* none */ }
    add('manifest emitted with the bundle', emitted, emitted ? 'crosshairs.manifest.json is in the build output' : 'crosshairs.manifest.json is not next to the bundle, so the host cannot fetch it', false);
  }
  if (o.store?.latest && mfe) {
    const row = o.store.latest.snap.compliance?.find((c) => c.mfe === mfe);
    const reg = (o.store.latest.snap.registries as any)?.attribution?.entries?.find((e: any) => e.mfe === mfe);
    const rep = (o.store.latest.snap.registries as any)?.contracts?.repeated?.find?.((e: any) => e?.mfe === mfe);
    const extra = Math.floor(Number(rep?.count));
    if (extra > 0) checks.push({ check: 'manifest registered again', ok: true, required: false, info: true, detail: `the same manifest was registered ${extra} more time${extra === 1 ? '' : 's'} on this page; it doesn't need to be registered again, so the extra call can go (nothing breaks if it stays)` });
    add('runtime saw stamps', !!reg || row?.stamp === 'stamped', reg ? `attribution registry: ${reg.status}, plugin ${reg.pluginVersion ?? 'unknown'}, ${reg.modules} module(s)` : row ? `compliance: ${row.stamp}` : `${mfe} not in latest.json (load it in the host, then flush)`, false);
  }
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'doctor', mfe, checks, ok: checks.every((c) => c.ok || !c.required) };
}

/** Idea 6a: archived globals (valid, within the retention window), globals dropped since the base branch, dormant host grants. */
async function globalsLifecycle(checks: DoctorCheck[], raw: unknown, m: CrosshairsManifest, file: string | null, o: { base?: string; hostPolicy?: HostPolicy | null; now?: Date }): Promise<void> {
  const add = (check: string, ok: boolean, detail: string, required = true, info = false) => checks.push({ check, ok, required, detail, ...(info ? { info } : {}) });
  const days = retentionDays(o.hostPolicy);
  const r = retention(raw, o.now ?? new Date(), days);
  if (r.errors.length) add('archived globals valid', false, `${r.errors.join('; ')}: fix globals.archived in crosshairs.manifest.json`);
  if (r.expired.length) add('archived globals within retention', false, `archived more than ${days} days ago: ${r.expired.map((a) => `${a.key} (${a.archivedAt})`).join(', ')}. Their approvals can't be restored any more: run npx crosshairs permissions prune --mfe ${m.mfe}, and request a global again if the MFE still needs it`);
  if (r.expiring.length) add('archived globals within retention', false, `restore window ends soon: ${r.expiring.map((a) => `${a.key} (until ${a.until})`).join(', ')}. Restore with npx crosshairs permissions restore <key> --mfe ${m.mfe} if the MFE still needs it; otherwise nothing to do`, false);
  if (file && m.role !== 'host') {
    const b = await baseManifest(file, o.base);
    if (b && 'note' in b) add('globals dropped since base', true, `skipped: ${b.note}`, false, true);
    else if (b) {
      const gone = droppedGlobals(raw, b.raw);
      if (gone.length) add('globals dropped since base', false, `${gone.map((g) => `${g.key} (${g.access})`).join(', ')} ${gone.length === 1 ? 'is' : 'are'} declared on ${b.ref} but not here. Archive ${gone.length === 1 ? 'it' : 'each'} so a revert can restore the approval: ${[...new Set(gone.map((g) => g.key))].map((k) => `npx crosshairs permissions archive ${k} --mfe ${m.mfe}`).join('; ')}`, false);
    }
  }
  if (o.hostPolicy) {
    const d = dormantGrants(o.hostPolicy, raw, m.mfe);
    if (d.length) add('dormant host grants', true, `the host policy grants ${d.map((g) => `${g.key} (${g.access}${g.repoRef ? `, ${g.repoRef}` : ''})`).join(', ')}, which ${m.mfe}'s manifest doesn't declare. The platform team can drop ${d.length === 1 ? 'it' : 'them'} from the host policy`, false, true);
  }
}

export function fmtInit(r: InitResult): string {
  const repo = r.manifest.repository;
  const repoLine = repo ? `Repository: ${repo.url}${repo.directory ? ` (${repo.directory})` : ''}, from ${r.repositorySource === 'flag' ? '--repository' : r.repositorySource}` : 'Repository: not found in package.json or git; add "repository" to the manifest, or rerun with --repository <git URL>';
  return [r.created ? `Created ${r.file}` : `${r.file} already exists (use --force to overwrite)`, repoLine, '', 'Build plugin setup:', r.snippet, '', 'Then verify with: npx crosshairs doctor --dist <build output dir>'].join('\n');
}

export function fmtDoctor(r: DoctorResult): string {
  return [`Doctor${r.mfe ? ` for ${r.mfe}` : ''}: ${r.ok ? 'OK' : 'problems found'}`, ...r.checks.map((c) => `  ${c.info ? 'info' : c.ok ? 'ok  ' : c.required ? 'FAIL' : 'warn'} ${c.check}: ${c.detail}`)].join('\n');
}

/** Does the manifest use reasons at all (approved.reasons, or a reason field on a requested permission)? */
function hasReasons(raw: unknown): boolean {
  const m = raw as any;
  const r = m?.approved?.reasons;
  return (!!r && typeof r === 'object' && Object.keys(r).length > 0) || (Array.isArray(m?.globals?.requestedPermissions) && m.globals.requestedPermissions.some((p: any) => p && typeof p === 'object' && 'reason' in p));
}
