/** docs-0002: each package README covers setup and links to REFERENCE.md, which ships in the package and matches its site page. */
import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain ESM script, no types
import { PAGES, root, stale, absoluteLinks, SITE } from '../package-references.mjs';

const pkgs = Object.keys(PAGES) as string[];

it('docs-0002:docs every REFERENCE.md matches its page in site/reference', () => {
  expect(stale()).toEqual([]);
});

it('docs-0002:docs every package ships REFERENCE.md and its README links to it', () => {
  for (const pkg of pkgs) {
    const json = JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8'));
    expect(json.files, pkg).toContain('REFERENCE.md');
    expect(readFileSync(join(root, 'packages', pkg, 'README.md'), 'utf8'), pkg).toContain('](REFERENCE.md)');
  }
});

it('docs-0002:docs site links become absolute and in-page anchors stay', () => {
  const md = '[a](/examples) [b](./playwright) [c](../guide/x#y) [d](#sinks) [e](https://example.com/z)';
  expect(absoluteLinks(md)).toBe(`[a](${SITE}/examples) [b](${SITE}/reference/playwright) [c](${SITE}/guide/x#y) [d](#sinks) [e](https://example.com/z)`);
});
