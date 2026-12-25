import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifestModuleCode } from '../../build-plugin/src/index.js';
import { main } from '../src/index.js';

/** doctor --dist names the Module Federation name a bundle declares when it differs from the Crosshairs mfe. */
const manifest = { mfe: 'remote-search', ownerTeam: 'team-search', buildId: 'b1', approved: { write: ['storage::local::rs:*'] }, repository: 'acme/search' };
const build = (federationName?: string) => {
  const d = mkdtempSync(join(tmpdir(), 'cx-doctor-fed-'));
  writeFileSync(join(d, 'crosshairs.manifest.json'), JSON.stringify(manifest));
  mkdirSync(join(d, 'dist'));
  writeFileSync(join(d, 'dist', 'remoteEntry.js'), manifestModuleCode(manifest, federationName) + `\n// a wrapped function's metadata, as the transform writes it (crosshairs.fnMeta)\nconst meta = ${JSON.stringify({ mfe: manifest.mfe, ownerTeam: manifest.ownerTeam, buildId: 'b1', sv: 1, pv: '0.5.0' })};\n`);
  return d;
};
const doctor = async (d: string) => { let out = ''; const code = await main(['doctor', '--manifests', d, '--dist', join(d, 'dist'), '--dir', join(d, '.none'), '--json'], { out: (s) => (out += s), err: () => undefined }); return { code, j: JSON.parse(out) }; };

describe('feat-0204 doctor shows how the federation name maps to the MFE', () => {
  it('feat-0204:happy,integration an info line names the federation name and the MFE it maps to, and doctor still passes', async () => {
    const { code, j } = await doctor(build('remote_search'));
    expect(j.checks.find((c: any) => c.check === 'federation name')).toEqual({ check: 'federation name', ok: true, required: false, info: true, detail: 'federation name remote_search maps to MFE remote-search; the runtime links them by itself, so no mfeNames entry is needed' });
    expect(code).toBe(0);
  });
  it('feat-0204:fallback no line when the bundle declares no federation name, or the same name as the MFE', async () => {
    for (const d of [build(), build('remote-search')]) expect((await doctor(d)).j.checks.some((c: any) => c.check === 'federation name')).toBe(false);
  });
});
