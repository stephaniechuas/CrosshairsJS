import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { CrosshairsManifest } from '@crosshairsjs/runtime';

// The pure explain core lives in @crosshairsjs/dev-middleware so the dev server can print the incident headline
// without depending on the CLI. The CLI's public API is unchanged: everything is re-exported here.
export * from '@crosshairsjs/dev-middleware/explain';

// ------------------------------------------------------------------ manifest discovery

const SKIP = /^(node_modules|\.git|dist.*|\.crosshairs|test-results|playwright-report|coverage)$/;

/** Finds crosshairs.manifest.json files under `root` (depth 5, skipping build output), one per mfe. */
export async function findManifests(root: string, depth = 5): Promise<CrosshairsManifest[]> {
  const out = new Map<string, CrosshairsManifest>();
  const walk = async (dir: string, d: number): Promise<void> => {
    if (d < 0) return;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.isFile() && e.name === 'crosshairs.manifest.json') {
        try {
          const m = JSON.parse(await readFile(join(dir, e.name), 'utf8')) as CrosshairsManifest;
          if (m && typeof m.mfe === 'string' && !out.has(m.mfe)) out.set(m.mfe, m);
        } catch { /* ignore unreadable manifests */ }
      } else if (e.isDirectory() && !SKIP.test(e.name)) await walk(join(dir, e.name), d - 1);
    }
  };
  await walk(root, depth);
  return [...out.values()].sort((a, b) => a.mfe.localeCompare(b.mfe));
}
