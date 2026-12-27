/**
 * docs-0002: each package's REFERENCE.md lists its public API and matches the code. Every runtime export is either
 * public (in the Index) or named under "Internal exports"; option tables match the option interfaces; the CLI's
 * commands and flags match the dispatcher.
 */
// @vitest-environment jsdom
import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const ticks = (s: string) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/\(.*$/, '')).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
const section = (md: string, heading: RegExp) => { const i = md.search(heading); if (i < 0) return ''; const rest = md.slice(i).split('\n').slice(1).join('\n'); const end = rest.search(/^## /m); return end < 0 ? rest : rest.slice(0, end); };
const indexNames = (md: string) => new Set(ticks(section(md, /^## Index$/m)));
const internalNames = (md: string) => new Set(ticks(section(md, /^## Internal exports$/m)));
const tableNames = (md: string, heading: RegExp) => new Set(section(md, heading).split('\n').filter((l) => l.startsWith('| `')).map((l) => l.match(/^\| `([^`]+)`/)![1]));
const interfaceKeys = (file: string, name: string) => {
  const s = read(file); const start = s.search(new RegExp(`interface ${name}\\b[^{]*\\{`));
  let i = s.indexOf('{', start), depth = 0, j = i;
  for (; j < s.length; j++) { if (s[j] === '{') depth++; else if (s[j] === '}' && !--depth) break; }
  const keys: string[] = []; let d = 0;
  for (const line of s.slice(i + 1, j).split('\n')) { if (d === 0) { const m = line.match(/^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*[:(]/); if (m) keys.push(m[1]); } for (const c of line) { if (c === '{' || c === '(') d++; if (c === '}' || c === ')') d--; } }
  return new Set(keys);
};
const sorted = (s: Set<string>) => [...s].sort();

async function exportsCheck(pkg: string, entries: string[], extra: string[] = [], proto: object | null = null) {
  const md = read(`packages/${pkg}/REFERENCE.md`);
  const pub = indexNames(md); const internal = internalNames(md);
  const all = new Set<string>();
  for (const e of entries) for (const k of Object.keys(await import(join(root, e)))) all.add(k);
  const methods = new Set(proto ? Object.getOwnPropertyNames(proto) : []);
  expect(sorted(new Set([...all].filter((k) => !pub.has(k) && !internal.has(k)))), `${pkg}: exports not in REFERENCE.md`).toEqual([]);
  expect(sorted(new Set([...internal].filter((k) => !all.has(k)))), `${pkg}: internal names that aren't exported`).toEqual([]);
  expect(sorted(new Set([...pub].filter((k) => !all.has(k) && !methods.has(k) && !extra.includes(k)))), `${pkg}: public names that don't exist`).toEqual([]);
  return md;
}

it('docs-0002:docs runtime REFERENCE.md matches its exports, collector methods and boot options', async () => {
  const { Crosshairs } = await import(join(root, 'packages/runtime/src/index.ts'));
  const md = await exportsCheck('runtime', ['packages/runtime/src/index.ts'], [], Crosshairs.prototype);
  expect(sorted(tableNames(md, /^## `boot\(options\)`$/m))).toEqual(sorted(interfaceKeys('packages/runtime/src/types.ts', 'BootOptions')));
});

it('docs-0002:docs build plugin REFERENCE.md matches its exports and options', async () => {
  const md = await exportsCheck('build-plugin', ['packages/build-plugin/src/index.ts', 'packages/build-plugin/src/rsbuild.ts']);
  const keys = new Set([...interfaceKeys('packages/build-plugin/src/index.ts', 'CrosshairsBuildOptions'), ...interfaceKeys('packages/build-plugin/src/rsbuild.ts', 'PluginCrosshairsOptions')]);
  expect(sorted(tableNames(md, /^## Options$/m))).toEqual(sorted(keys));
});

it('docs-0002:docs dev middleware REFERENCE.md matches its exports and options', async () => {
  const md = await exportsCheck('dev-middleware', ['packages/dev-middleware/src/index.ts'], ['default']);
  expect(sorted(tableNames(md, /^## Options$/m))).toEqual(sorted(interfaceKeys('packages/dev-middleware/src/index.ts', 'MiddlewareOptions')));
});

it('docs-0002:docs Playwright REFERENCE.md matches its exports and options', async () => {
  const md = await exportsCheck('playwright', ['packages/playwright/src/index.ts'], ['crosshairs', 'crosshairsTags']);
  const known = read('packages/playwright/src/tags.ts').match(/const KNOWN = new Set\(\[([^\]]+)\]/)![1].match(/'([^']+)'/g)!.map((s) => s.slice(1, -1));
  expect(sorted(tableNames(md, /^## Options$/m))).toEqual(sorted(new Set(known)));
});

it('docs-0002:docs adapter REFERENCE.md files match their exports', async () => {
  await exportsCheck('react-adapter', ['packages/react-adapter/src/index.tsx']);
  await exportsCheck('angular-adapter', ['packages/angular-adapter/src/index.ts']);
});

it('docs-0002:docs CLI REFERENCE.md lists every command and flag the CLI accepts, and no others', () => {
  const md = read('packages/cli/REFERENCE.md'); const src = read('packages/cli/src/index.ts');
  const dispatch = src.slice(src.indexOf('switch (cmd)'));
  const commands = new Set([...dispatch.matchAll(/case '([a-z-]+)':/g)].map((m) => m[1]));
  const documented = new Set([...md.matchAll(/^## `([a-z-]+)`$/gm)].map((m) => m[1]));
  expect(sorted(documented)).toEqual(sorted(commands));
  const valueFlags = src.match(/const VALUE_FLAGS = \[([^\]]+)\]/)![1].match(/'([^']+)'/g)!.map((s) => s.slice(1, -1));
  const boolFlags = [...src.matchAll(/flags\.has\('([a-z-]+)'\)/g)].map((m) => m[1]);
  const accepted = new Set([...valueFlags, ...boolFlags].map((f) => (f === 'n' ? '-n' : `--${f}`)));
  const inDoc = new Set([...md.matchAll(/(?<![\w-])(--[a-z][a-z-]*|-n)\b/g)].map((m) => m[1]));
  expect(sorted(inDoc)).toEqual(sorted(accepted));
});

it('docs-0002:docs every package ships REFERENCE.md and its README links to it', () => {
  for (const pkg of ['runtime', 'build-plugin', 'react-adapter', 'angular-adapter', 'dev-middleware', 'cli', 'playwright']) {
    expect(JSON.parse(read(`packages/${pkg}/package.json`)).files, pkg).toContain('REFERENCE.md');
    expect(read(`packages/${pkg}/README.md`), pkg).toContain('](REFERENCE.md)');
  }
});
