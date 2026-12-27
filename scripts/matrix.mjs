#!/usr/bin/env node
// Builds the proof matrix from the feature folder and the ID-tagged tests.
// Usage: pnpm matrix [--pr <number>] [--e2e] [--no-run]
//   --pr N    writes features/MATRIX-PR<N>.md with only the features whose "PR:" line or "Earlier PRs" list names #N
//   --e2e     also runs the Playwright suite (needs Chromium and a sandbox build)
//   --no-run  reuses the last results in .matrix/ instead of running tests
// Local only. Not wired into CI: the walkthrough sign-off is the gate.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FEATURES = path.join(root, 'features');
const OUT = path.join(root, '.matrix');
const argv = process.argv.slice(2);
const args = new Set(argv);
const prArg = argv.includes('--pr') ? argv[argv.indexOf('--pr') + 1] : null;
if (prArg !== null && !/^\d+$/.test(prArg ?? '')) { console.error('matrix: --pr needs a PR number, like --pr 20'); process.exit(2); }
const CHECKS = ['happy', 'fallback', 'input', 'order', 'integration'];
const LABEL = { happy: 'Happy path', fallback: 'Fallback', input: 'Bad input', order: 'Loading and order', integration: 'Integration', docs: 'Docs match code' };
const ICON = { passed: '✅', failed: '❌', skipped: '⏭️', 'not run': '⏸️' };
const TAG = /^(?:(?:feat|fix|docs)-\d{4}(?::[a-z,]+)?\s+)+/;

// 1. Features: features/<journey>/<id>.md, title from the H1.
const journeys = fs.readdirSync(FEATURES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const features = new Map();
for (const j of journeys) {
  for (const f of fs.readdirSync(path.join(FEATURES, j)).filter((f) => /^(feat|fix|docs)-\d{4}\.md$/.test(f)).sort()) {
    const id = f.slice(0, -3);
    const file = path.join(FEATURES, j, f);
    const text = fs.readFileSync(file, 'utf8');
    const h1 = text.match(/^# (.+)$/m)?.[1] ?? id;
    const pr = text.match(/^PR: #(\d+)/m)?.[1] ?? null;
    const earlier = [...(text.match(/^## Earlier PRs\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? '').matchAll(/^- #(\d+)/gm)].map((m) => m[1]);
    features.set(id, { id, journey: j, file, title: h1.replace(id, '').trim(), pr, earlier, proof: {} });
  }
}

// 2. Tagged tests, found statically so tests that didn't run still show up.
const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
const testFiles = [
  ...fs.readdirSync(path.join(root, 'packages')).flatMap((p) => walk(path.join(root, 'packages', p, 'test'))),
  ...fs.readdirSync(path.join(root, 'examples')).flatMap((e) => walk(path.join(root, 'examples', e, 'tests'))),
  ...walk(path.join(root, 'scripts', 'test')),
].filter((f) => /\.(test|spec)\.ts$/.test(f));

const tests = []; let untagged = 0;
for (const file of testFiles) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const m = line.match(/\b(?:it|test)(?:\.(?:only|skip|fixme|concurrent))*\(\s*(['"`])/) || line.match(/^\s*(['"`])(?=(?:feat|fix|docs)-\d{4})/);
    if (!m) return;
    const q = m[1]; const start = m.index + m[0].length;
    let end = start; while (end < line.length && !(line[end] === q && line[end - 1] !== '\\')) end++;
    const literal = line.slice(start, end);
    const tags = literal.match(TAG)?.[0];
    if (!tags) { if (!/^\s*\(/.test(literal)) untagged++; return; }
    const proves = tags.trim().split(/\s+/).map((t) => { const [id, c] = t.split(':'); return { id, checks: c ? c.split(',') : [] }; });
    tests.push({ file: path.relative(root, file), line: i + 1, literal, title: literal.slice(tags.length), proves, status: 'not run' });
  });
}

// 3. Run the tests with the JSON reporter, unless --no-run.
fs.mkdirSync(OUT, { recursive: true });
const run = (cmd, argv, env = {}) => {
  try { execFileSync(cmd, argv, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }); return true; } catch { return false; }
};
let ok = true;
if (!args.has('--no-run')) {
  ok = run('npx', ['vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile=${path.join(OUT, 'vitest.json')}`]) && ok;
  if (args.has('--e2e')) ok = run('pnpm', ['--filter', 'mf-sandbox', 'exec', 'playwright', 'test', '--reporter=list,json'], { PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(OUT, 'playwright.json') }) && ok;
}

// 4. Join results to the static tests by file and title.
const results = new Map(); // relative file -> [{ title, status }]
const add = (file, title, status) => { const k = path.relative(root, path.resolve(root, file)); (results.get(k) ?? results.set(k, []).get(k)).push({ title, status }); };
const read = (f) => fs.existsSync(path.join(OUT, f)) ? JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')) : null;
for (const r of read('vitest.json')?.testResults ?? []) for (const a of r.assertionResults) add(r.name, a.title, a.status === 'pending' || a.status === 'skipped' ? 'skipped' : a.status);
const pw = read('playwright.json');
const pwWalk = (s) => { for (const spec of s.specs ?? []) for (const t of spec.tests) {
  const last = t.results.at(-1)?.status; add(path.join(pw.config.rootDir, spec.file), spec.title, !last || last === 'skipped' ? 'skipped' : last === 'passed' ? 'passed' : 'failed'); }
  for (const c of s.suites ?? []) pwWalk(c); };
for (const s of pw?.suites ?? []) pwWalk(s);

const pattern = (lit) => new RegExp('^' + lit.split(/\$\{[^}]*\}|%[sdifjo]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+') + '$');
for (const t of tests) {
  const re = pattern(t.literal);
  const hits = (results.get(t.file) ?? []).filter((r) => re.test(r.title));
  if (hits.length) t.status = hits.some((h) => h.status === 'failed') ? 'failed' : hits.every((h) => h.status === 'skipped') ? 'skipped' : 'passed';
}

// 5. Attach proof to features.
const orphans = new Set();
for (const t of tests) for (const p of t.proves) {
  const f = features.get(p.id); if (!f) { orphans.add(p.id); continue; }
  for (const c of p.checks.length ? p.checks : ['happy']) (f.proof[c] ??= []).push(t);
}
const checksFor = (id) => id.startsWith('docs-') ? ['docs'] : CHECKS;
const cellState = (list) => !list?.length ? 'gap' : list.some((t) => t.status === 'failed') ? 'failed' : list.some((t) => t.status === 'passed') ? 'passed' : 'not run';

// 6. Write the proof back into each feature file.
const START = '<!-- proof:start (written by pnpm matrix) -->'; const END = '<!-- proof:end -->';
for (const f of features.values()) {
  const rel = (t) => path.relative(path.dirname(f.file), path.join(root, t.file));
  const body = checksFor(f.id).map((c) => {
    const list = f.proof[c] ?? [];
    return `**${LABEL[c]}:** ${list.length ? '' : 'gap'}\n` + list.map((t) => `- ${ICON[t.status]} [${t.title}](${rel(t)}#L${t.line})`).join('\n');
  }).join('\n\n');
  const text = fs.readFileSync(f.file, 'utf8');
  const block = `${START}\n${body}\n${END}`;
  fs.writeFileSync(f.file, text.includes(START) ? text.replace(new RegExp(`${START.replace(/[()]/g, '\\$&')}[\\s\\S]*?${END}`), block) : `${text.trimEnd()}\n\n## Proof\n\n${block}\n`);
}

// 7. The matrix.
const gaps = Object.fromEntries([...CHECKS, 'docs'].map((c) => [c, 0]));
const cell = (f, c) => {
  const list = f.proof[c]; const s = cellState(list);
  if (s === 'gap') { gaps[c]++; return '**gap**'; }
  const counts = {}; for (const t of list) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const where = `${f.journey}/${f.id}.md#proof`;
  return Object.entries(counts).map(([st, n]) => `[${ICON[st]} ${n}](${where})`).join(' ');
};
const inScope = (f) => !prArg || f.pr === prArg || f.earlier.includes(prArg);
const noPr = [...features.values()].filter((f) => !f.pr).map((f) => f.id);
let md = `# Proof matrix${prArg ? ` for PR #${prArg}` : ''}\n\nGenerated by \`pnpm matrix\` on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Each cell links to the feature's proof list. ✅ passed, ❌ failed, ⏸️ not run (Playwright needs \`--e2e\`), **gap** = no test proves it.\n`;
for (const j of journeys) {
  const list = [...features.values()].filter((f) => f.journey === j && inScope(f));
  if (!list.length) continue;
  md += `\n## ${j}\n\n| Feature | ${CHECKS.map((c) => LABEL[c]).join(' | ')} |\n|---|${CHECKS.map(() => '---').join('|')}|\n`;
  for (const f of list.filter((f) => !f.id.startsWith('docs-'))) md += `| [${f.id}](${j}/${f.id}.md) ${f.title} | ${CHECKS.map((c) => cell(f, c)).join(' | ')} |\n`;
  for (const f of list.filter((f) => f.id.startsWith('docs-'))) md += `| [${f.id}](${j}/${f.id}.md) ${f.title} | ${LABEL.docs}: ${cell(f, 'docs')} | | | | |\n`;
}
const failed = tests.filter((t) => t.status === 'failed');
md += `\n## Summary\n\n- Features: ${[...features.values()].filter(inScope).length}${prArg ? ` of ${features.size}` : ''}. Tagged tests: ${tests.length}. Untagged tests: ${untagged}.\n`;
md += `- Gaps by check: ${Object.entries(gaps).filter(([, n]) => n).map(([c, n]) => `${LABEL[c]} ${n}`).join(', ') || 'none'}.\n`;
md += `- Failed tests: ${failed.length ? failed.map((t) => `${t.file}:${t.line}`).join(', ') : 'none'}.\n`;
if (noPr.length) md += `- Feature files with no PR line: ${noPr.join(', ')}.\n`;
if (orphans.size) md += `- Tags with no feature file: ${[...orphans].join(', ')}.\n`;
const outName = prArg ? `MATRIX-PR${prArg}.md` : 'MATRIX.md';
fs.writeFileSync(path.join(FEATURES, outName), md);
console.log(`\nmatrix${prArg ? ` PR #${prArg}` : ''}: ${[...features.values()].filter(inScope).length} features, ${tests.length} tagged tests, ${untagged} untagged, gaps ${JSON.stringify(gaps)}, ${failed.length} failed -> features/${outName}`);
process.exit(ok && !failed.length ? 0 : 1);
