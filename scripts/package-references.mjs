// Writes packages/<name>/REFERENCE.md from the package's page in site/reference, so that the reference ships
// in the npm package and an agent can read it offline. Links to other site pages become absolute URLs.
// Usage: node scripts/package-references.mjs [--check]   (--check writes nothing and exits 1 when a file is stale)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SITE = 'https://stephaniechuas.github.io/CrosshairsJS';

/** Package folder name, and its page in site/reference. */
export const PAGES = {
  runtime: 'runtime',
  'build-plugin': 'build-plugin',
  'react-adapter': 'react-adapter',
  'angular-adapter': 'angular-adapter',
  'dev-middleware': 'dev-middleware',
  cli: 'cli',
  playwright: 'playwright',
};

/** Rewrites site-relative links in a page under /reference/ to absolute docs site URLs. In-page anchors stay. */
export function absoluteLinks(md) {
  return md.replace(/(\]\()([^)\s]+)(\))/g, (all, open, href, close) => {
    if (/^[a-z]+:/i.test(href) || href.startsWith('#')) return all;
    const path = href.startsWith('/') ? href : posix.join('/reference', href);
    return `${open}${SITE}${path}${close}`;
  });
}

export function render(pkg) {
  const page = PAGES[pkg];
  const md = readFileSync(join(root, 'site', 'reference', `${page}.md`), 'utf8');
  const { name, version } = JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8'));
  const [title, ...rest] = absoluteLinks(md).split('\n');
  const note = [
    `<!-- Generated from site/reference/${page}.md by scripts/package-references.mjs. Edit that page, then run the script. -->`,
    '',
    title,
    '',
    `Reference for \`${name}\` ${version}. The same page is on the [docs site](${SITE}/reference/${page}).`,
  ];
  return [...note, ...rest].join('\n');
}

export function stale() {
  return Object.keys(PAGES).filter((pkg) => {
    const file = join(root, 'packages', pkg, 'REFERENCE.md');
    return !existsSync(file) || readFileSync(file, 'utf8') !== render(pkg);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = stale();
  if (process.argv.includes('--check')) {
    for (const pkg of out) console.log(`stale: packages/${pkg}/REFERENCE.md`);
    process.exit(out.length ? 1 : 0);
  }
  for (const pkg of out) writeFileSync(join(root, 'packages', pkg, 'REFERENCE.md'), render(pkg));
  console.log(`${out.length} reference file(s) written`);
}
