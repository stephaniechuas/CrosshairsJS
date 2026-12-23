// Re-runs every command under "## Example outputs" in site/reference/cli.md (from examples/mf-sandbox,
// against committed fixtures) and writes the real output back, so the CLI reference never drifts from the CLI.
// Usage: node scripts/update-cli-readme-examples.mjs [--check]   (--check exits 1 when an example is stale)
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'site', 'reference', 'cli.md');
const md = readFileSync(file, 'utf8');
const at = md.indexOf('## Example outputs');
const head = md.slice(0, at);
let tail = md.slice(at);
const re = /(### .+\n[\s\S]*?```sh\n)(.+)(\n```[\s\S]*?```(?:text|json)\n)([\s\S]*?)(\n```)/g;
let stale = 0;
tail = tail.replace(re, (all, a, cmd, b, out, c) => {
  let live;
  try { live = execSync(cmd, { cwd: join(root, 'examples', 'mf-sandbox'), encoding: 'utf8', shell: '/bin/bash' }); }
  catch (e) { live = String(e.stdout ?? ''); }
  live = live.trimEnd();
  if (live !== out.trimEnd()) { stale++; console.log(`updated: ${cmd}`); }
  return a + cmd + b + live + c;
});
if (process.argv.includes('--check')) process.exit(stale ? 1 : 0);
writeFileSync(file, head + tail);
console.log(`${stale} example(s) updated`);
