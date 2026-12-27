// @vitest-environment jsdom
/** `crosshairs artifacts`: Stage 1 Journey 5 ExportFilter over a stored latest.json. */
import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot } from '../../runtime/src/index.js';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { main } from '../src/index.js';

const run = async (args: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) }); return { code, out: out.join('\n'), err: err.join('\n') }; };

it('feat-0501:happy,input filters, orders and caps artifacts; --json validates against artifact.schema.json', async () => {
  const cx = boot({ env: 'sit', enabled: true, console: false, manifests: [{ mfe: 'a', ownerTeam: 'ta' }, { mfe: 'b', ownerTeam: 'tb' }] })!;
  const meta = (mfe: string, s: string) => ({ mfe, file: `src/${s}.ts`, line: 3, symbol: s, buildId: `${mfe}-1` });
  for (let i = 0; i < 4; i++) cx.wrapFn(() => localStorage.setItem(`k${i}`, 'secret-value-xyz'), meta('a', `w${i}`))();
  cx.wrapFn(() => localStorage.setItem('kb', '1'), meta('b', 'wb'))();
  const dir = mkdtempSync(join(tmpdir(), 'xh-art-'));
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(cx.snapshot()));
  cx.reset();
  const all = await run(['artifacts', '--dir', dir, '--json']);
  expect(all.code).toBe(0);
  const body = JSON.parse(all.out);
  expect(validateArtifact('artifact', body)).toEqual({ ok: true, errors: [] });
  expect(body.matched).toBe(5);
  expect(all.out).not.toContain('secret-value-xyz');
  const fps = body.artifacts.map((a: any) => a.fingerprint);
  expect(fps).toEqual([...fps].sort());
  const a = JSON.parse((await run(['artifacts', '--dir', dir, '--json', '--mfe', 'a', '--limit', '2'])).out);
  expect(a).toMatchObject({ matched: 4, truncated: true });
  expect(a.artifacts.every((x: any) => x.owner.mfeId === 'a')).toBe(true);
  expect((await run(['artifacts', '--dir', dir, '--fingerprint', 'sha256:nope'])).code).toBe(1);
  expect((await run(['artifacts', '--dir', dir, '--limit', 'x'])).code).toBe(2);
  expect((await run(['artifacts', '--dir', dir])).out).toMatch(/^5 artifact\(s\)\n/);
});
