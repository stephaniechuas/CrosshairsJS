import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { validateManifest, CLI_SCHEMA_VERSION, type CrosshairsManifest } from '@crosshairsjs/runtime';
import { findManifests } from './explain.js';
import type { Store } from './store.js';

/** `crosshairs init` and `crosshairs doctor`: onboarding without tribal knowledge. */

export interface InitResult { cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'init'; file: string; created: boolean; manifest: CrosshairsManifest; snippet: string }

export function manifestTemplate(mfe: string, team: string, host = false): CrosshairsManifest & { $schema: string } {
  const ns = mfe.replace(/^remote-/, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return {
    $schema: 'https://crosshairsjs.dev/schemas/crosshairs.manifest.schema.json',
    mfe, ownerTeam: team,
    approved: {
      read: [`storage::local::${ns}:*`, `storage::session::${ns}:*`],
      write: [`storage::local::${ns}:*`, `storage::session::${ns}:*`, `css-var::--${ns}-*`, `cache::${ns}-*::*`],
    },
    ...(host ? { watchGlobals: [] as string[] } : {}),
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

export async function init(o: { mfe: string; team: string; dir: string; force?: boolean; host?: boolean }): Promise<InitResult> {
  const file = resolve(o.dir, 'crosshairs.manifest.json');
  const manifest = manifestTemplate(o.mfe, o.team, o.host);
  let created = false;
  let exists = false;
  try { await stat(file); exists = true; } catch { /* new */ }
  if (!exists || o.force) {
    await mkdir(resolve(o.dir), { recursive: true });
    await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
    created = true;
  }
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'init', file, created, manifest, snippet: pluginSnippet(o.mfe, o.team) };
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
export async function doctor(o: { manifestsDir: string; mfe?: string; dist?: string; store?: Store | null; runtimeVersion: string }): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const add = (check: string, ok: boolean, detail: string, required = true) => checks.push({ check, ok, required, detail });
  let manifest: CrosshairsManifest | null = null;
  let raw: unknown = null;
  try { raw = JSON.parse(await readFile(join(o.manifestsDir, 'crosshairs.manifest.json'), 'utf8')); } catch { /* look deeper */ }
  if (!raw) {
    const found = await findManifests(o.manifestsDir, 3);
    raw = (o.mfe ? found.find((m) => m.mfe === o.mfe) : found[0]) ?? null;
  }
  const errors: string[] = [];
  if (raw) manifest = validateManifest(raw, (e) => errors.push(e));
  const mfe = o.mfe ?? manifest?.mfe ?? null;
  add('manifest present', !!raw, raw ? `found for ${(raw as any).mfe ?? '?'}` : `no crosshairs.manifest.json under ${o.manifestsDir} (run npx crosshairs init --mfe <id> --team <team>)`);
  if (raw) add('manifest valid', !!manifest && errors.length === 0, errors.length ? errors.join('; ') : 'mfe, ownerTeam and patterns are valid');
  if (manifest) add('write patterns declared', (manifest.approved?.write?.length ?? 0) > 0, `${manifest.approved?.write?.length ?? 0} approved.write pattern(s)`, false);
  if (o.dist) {
    const files = await jsFiles(o.dist);
    let stamped = false; let fnMeta = false; let pv: string | null = null; let sv: number | null = null;
    for (const f of files) {
      let t = ''; try { t = await readFile(f, 'utf8'); } catch { continue; }
      if (t.includes('crosshairs.fnMeta')) fnMeta = true;
      const q = `["']`; const k = (n: string) => `["']?${n}["']?:`;
      const id = mfe ? mfe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : `[^"']+`;
      const m = new RegExp(`\\{${k('mfe')}${q}${id}${q},${k('ownerTeam')}${q}[^"']*${q},${k('buildId')}${q}[^"']*${q}(?:,${k('sv')}(\\d+),${k('pv')}${q}([^"']+)${q})?\\}`).exec(t);
      if (m) { stamped = true; if (m[1]) sv = Number(m[1]); if (m[2]) pv = m[2]; }
    }
    add('stamps in build output', stamped && fnMeta, stamped ? `stamp format ${sv ?? 0}${pv ? `, plugin ${pv}` : ' (pre-0.5.0 plugin)'} in ${o.dist}` : `no stamps for ${mfe ?? 'this MFE'} in ${files.length} JS file(s) under ${o.dist}: build with ENABLE_CROSSHAIRS=true and pluginCrosshairs()`);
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

export function fmtInit(r: InitResult): string {
  return [r.created ? `Created ${r.file}` : `${r.file} already exists (use --force to overwrite)`, '', 'Build plugin setup:', r.snippet, '', 'Then verify with: npx crosshairs doctor --dist <build output dir>'].join('\n');
}

export function fmtDoctor(r: DoctorResult): string {
  return [`Doctor${r.mfe ? ` for ${r.mfe}` : ''}: ${r.ok ? 'OK' : 'problems found'}`, ...r.checks.map((c) => `  ${c.info ? 'info' : c.ok ? 'ok  ' : c.required ? 'FAIL' : 'warn'} ${c.check}: ${c.detail}`)].join('\n');
}
