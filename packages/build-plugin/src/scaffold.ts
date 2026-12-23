import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

export const MANIFEST_FILE = 'crosshairs.manifest.json';

/**
 * The starter manifest: what the build plugin knows (mfe, ownerTeam, and the repository from package.json)
 * filled in, and every other field present but empty, so the developer can see what to fill in.
 */
export function manifestStub(o: { mfe: string; ownerTeam: string; root: string }): Record<string, unknown> {
  let repository: unknown = '';
  try {
    const r = JSON.parse(readFileSync(join(o.root, 'package.json'), 'utf8'))?.repository;
    if (typeof r === 'string' && r.trim()) repository = r.trim();
    else if (r && typeof r === 'object' && typeof r.url === 'string' && r.url.trim()) repository = { url: r.url.trim(), ...(typeof r.directory === 'string' && r.directory ? { directory: r.directory } : {}) };
  } catch { /* no package.json */ }
  return {
    $schema: 'https://crosshairsjs.dev/schemas/crosshairs.manifest.schema.json',
    mfe: o.mfe,
    ownerTeam: o.ownerTeam,
    repository,
    approved: { read: [], write: [] },
    css: { scopePrefix: '' },
    multiWriter: [],
  };
}

/** The MFE's own folder: the nearest folder at or above `from` that has a package.json (else `from`). */
export function mfeFolder(from: string): string {
  const start = resolve(from);
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, 'package.json'))) return d;
    if (dirname(d) === d) return start;
  }
}

/**
 * Writes the starter manifest into the MFE's source folder when it has none. Never overwrites: the file is
 * created exclusively, so a manifest that exists, or that another compiler wrote a moment earlier, is kept.
 * Returns the path written, or null. Never throws.
 */
export function ensureManifest(o: { mfe: string; ownerTeam: string; root: string }): string | null {
  const file = join(o.root, MANIFEST_FILE);
  try {
    writeFileSync(file, JSON.stringify(manifestStub(o), null, 2) + '\n', { flag: 'wx' });
    return file;
  } catch {
    return null; // exists already, or the folder isn't writable
  }
}
