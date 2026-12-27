// Fills the live examples in every README and in the docs site's reference pages from docs/examples/live (recorded in Chromium by
// examples/mf-sandbox/tests/tools/live-examples.spec.ts). A block looks like:
//   <!-- live:report -->  ...  <!-- /live -->            (docs/examples/live/report.txt, whole)
//   <!-- live:window-status.json head=40 -->  ...  <!-- /live -->
// Usage: node scripts/update-readme-live.mjs
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const live = join(root, 'docs', 'examples', 'live');
const files = [
  join(root, 'README.md'),
  ...readdirSync(join(root, 'packages')).map((p) => join(root, 'packages', p, 'README.md')),
  ...readdirSync(join(root, 'site', 'reference')).filter((f) => f.endsWith('.md')).map((f) => join(root, 'site', 'reference', f)),
].filter(existsSync);
const re = /<!-- live:([\w.-]+)((?: \w+=\S+)*) -->[\s\S]*?<!-- \/live -->/g;
let n = 0;
for (const f of files) {
  const md = readFileSync(f, 'utf8');
  const out = md.replace(re, (_all, name, args) => {
    const opts = Object.fromEntries([...args.matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1], m[2]]));
    const file = join(live, extname(name) ? name : `${name}.txt`);
    let text = readFileSync(file, 'utf8').trimEnd();
    if (opts.head) { const lines = text.split('\n'); text = lines.slice(0, Number(opts.head)).join('\n') + (lines.length > Number(opts.head) ? '\n…' : ''); }
    n++;
    const lang = extname(name) === '.json' ? 'json' : 'text';
    return `<!-- live:${name}${args} -->\n\`\`\`${lang}\n${text}\n\`\`\`\n<!-- /live -->`;
  });
  if (out !== md) writeFileSync(f, out);
}
console.log(`${n} live block(s) filled`);
