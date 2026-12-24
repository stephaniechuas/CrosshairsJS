// @vitest-environment jsdom
// fix-0001: a manifest registered again with the same content passes, and doctor tells the MFE owner it needn't be.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, getCrosshairs } from '@crosshairsjs/runtime';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { doctor, fmtDoctor } from '../src/onboarding.js';
import type { Store } from '../src/store.js';

const cart = { mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] } };
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* already gone */ }
  try { delete (window as any).__CROSSHAIRS__; } catch { /* non-configurable */ }
});
const run = async (times: number) => {
  const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
  for (let i = 0; i < times; i++) (window as any).__CROSSHAIRS__.registerManifest(cart);
  const dir = mkdtempSync(join(tmpdir(), 'cx-doc-'));
  writeFileSync(join(dir, 'crosshairs.manifest.json'), JSON.stringify(cart));
  const store = { latest: { file: 'latest.json', migratedFrom: null, snap: cx.snapshot() } } as unknown as Store;
  return doctor({ manifestsDir: dir, store, runtimeVersion: '0.5.0' });
};

describe('fix-0001 doctor and repeated registration', () => {
  it('fix-0001:happy feat-0204:happy doctor shows an info line when the same manifest was registered more than once, and still passes', async () => {
    const r = await run(3);
    expect(validateArtifact('cli', r)).toEqual({ ok: true, errors: [] });
    const info = r.checks.find((c) => c.info);
    expect(info).toMatchObject({ check: 'manifest registered again', ok: true, required: false });
    expect(info!.detail).toMatch(/registered 2 more times.*doesn't need to be registered again/);
    expect(r.ok).toBe(true);
    expect(fmtDoctor(r)).toMatch(/^ {2}info manifest registered again:/m);
  });
  it('fix-0001:fallback with one registration, or no runtime evidence, doctor shows no info line', async () => {
    expect((await run(1)).checks.some((c) => c.info)).toBe(false);
    getCrosshairs() && (getCrosshairs() as any).reset();
    try { delete (window as any).__CROSSHAIRS__; } catch { /* ignore */ }
    const dir = mkdtempSync(join(tmpdir(), 'cx-doc-'));
    writeFileSync(join(dir, 'crosshairs.manifest.json'), JSON.stringify(cart));
    expect((await doctor({ manifestsDir: dir, store: null, runtimeVersion: '0.5.0' })).checks.some((c) => c.info)).toBe(false);
  });
});
