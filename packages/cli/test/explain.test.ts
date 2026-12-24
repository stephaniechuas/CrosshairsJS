import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Snapshot, Violation } from '@crosshairsjs/runtime';
import { main, explainCards, detectShapeChange, findManifests, impact } from '../src/index.js';
import { validateArtifact } from '../../dev-middleware/src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIX = join(here, 'fixtures');
const MANIFESTS = join(here, '..', '..', '..', 'examples', 'mf-sandbox');
const run = async (...args: string[]) => {
  let out = ''; let err = '';
  const code = await main(args, { out: (s) => (out += s + '\n'), err: (s) => (err += s + '\n') });
  return { code, out, err };
};
const explain = (name: string, ...extra: string[]) => run('explain', 'latest', '--dir', join(FIX, name), '--manifests', MANIFESTS, ...extra);

/** The fixtures are real incidents captured from the sandbox in Chromium (tests/tools/capture-explain-fixtures.spec.ts). */
const INCIDENTS = ['confirmed-clobber', 'confirmed-error-handler', 'correlated', 'unknown'] as const;

describe('crosshairs explain: golden output from real sandbox incidents', () => {
  for (const name of INCIDENTS) {
    it(`feat-0102:happy ${name}: text and JSON match the golden files and are byte-identical across runs`, async () => {
      const a = await explain(name); const b = await explain(name);
      expect(a.out).toBe(b.out);
      expect(a.out).toMatchSnapshot('text');
      const j1 = await explain(name, '--json'); const j2 = await explain(name, '--json');
      expect(j1.out).toBe(j2.out);
      const parsed = JSON.parse(j1.out);
      expect(validateArtifact('explain', parsed)).toEqual({ ok: true, errors: [] });
      expect(parsed).toMatchSnapshot('json');
    });
  }

  it('feat-0102:happy confirmed: names the writer, the victim, their lines and the shape change', async () => {
    const j = JSON.parse((await explain('confirmed-clobber', '--json')).out);
    expect(j.causalityStatus).toBe('confirmed');
    expect(j.writer).toMatchObject({ mfe: 'remote-react', ownerTeam: 'team-cart', file: 'src/Cart.tsx', line: 29, rule: 'cross-mfe-clobber', subKey: 'currency', attributionConfidence: 'exact' });
    expect(j.victim).toMatchObject({ mfe: 'remote-angular', ownerTeam: 'team-checkout', file: 'src/checkout.component.ts', line: 48 });
    expect(j.shapeChange).toEqual({ subKey: 'currency', from: 'an object with code, symbol', to: 'the string "USD"' });
    expect(j.fixes.map((f: any) => `${f.kind}:${f.pattern}:${f.owner}`)).toEqual(['primary:keep-shape:team-cart', 'primary:own-key:team-cart', 'hardening:guard-read:team-checkout']);
    expect(j.fixes[1].diff[1]).toContain("localStorage.setItem('rr:prefs'");
    expect(j.alsoAffected).toEqual([{ mfe: 'remote-wishlist', symbol: 'remote-wishlist::src/Wishlist.tsx#readJson' }]);
  });

  it('feat-0102:fallback correlated: says it may be unrelated and offers no hardening to the crashing team', async () => {
    const r = await explain('correlated');
    expect(r.code).toBe(0);
    expect(r.out).toContain('so this may be unrelated');
    expect(r.out).toContain('Possible cause');
    expect(r.out).not.toContain('Hardening');
  });

  it('feat-0102:fallback feat-0020:fallback unknown: blames nobody, shows the last events and exits 3', async () => {
    const r = await explain('unknown');
    expect(r.code).toBe(3);
    expect(r.out).toContain('No earlier Yellow write is linked to it.');
    expect(r.out).not.toContain('Suggested fix');
    expect(r.out).toContain('Last events before the error');
  });

  it('feat-0102:input feat-0020:input exit code 1 when there is no incident, 2 for unknown commands', async () => {
    expect((await run('explain', 'latest', '--dir', join(FIX, 'cards'))).code).toBe(1);
    expect((await run('nope')).code).toBe(2);
  });

  it('feat-0102:input --no-also-affected leaves that section out', async () => {
    expect((await explain('confirmed-clobber', '--no-also-affected')).out).not.toContain('Also affected');
  });
});

describe('crosshairs explain --cards', () => {
  it('feat-0102:happy explains every Yellow and Info card from the planted live check, schema-valid and deterministic', async () => {
    const a = await run('explain', '--cards', '--dir', join(FIX, 'cards'), '--manifests', MANIFESTS);
    const b = await run('explain', '--cards', '--dir', join(FIX, 'cards'), '--manifests', MANIFESTS);
    expect(a.out).toBe(b.out);
    expect(a.out).toMatchSnapshot('cards text');
    const j = JSON.parse((await run('explain', '--cards', '--json', '--dir', join(FIX, 'cards'), '--manifests', MANIFESTS)).out);
    expect(validateArtifact('explain', j)).toEqual({ ok: true, errors: [] });
    expect(j.cards.map((c: any) => `${c.card}:${c.rule}:${c.resource}`)).toEqual([
      'yellow:css-var-collision:css-var::--brand-color',
      'yellow:css-selector-bleed:css-rule::remote-angular::button',
      'yellow:undeclared-write:storage::local::rr:cart',
      'yellow:undeclared-write:win::__CART_COUNT__',
      'yellow:css-var-collision:css-var::--rr-accent',
      'yellow:css-class-collision:css-class::.promo-badge::background-color',
      'yellow:css-class-collision:css-class::.promo-badge::color',
      'info:undeclared-read:storage::local::rr:cart',
      'info:undeclared-read:win::__CART_COUNT__',
    ]);
  });

  it('feat-0017:happy every rule renders a summary and a fix with nothing left unfilled', () => {
    const base = { seq: 1, t: 1, mfe: 'remote-wishlist', ownerTeam: 'team-wishlist', buildId: null, offendingSymbol: 'remote-wishlist::src/W.tsx#W.go',
      enclosingComponent: 'W', callingComponent: 'W', attributionConfidence: 'exact' as const, offendingFile: 'src/W.tsx', offendingLine: 7 };
    const cases: Array<Partial<Violation> & { rule: Violation['rule']; resource: string; card: 'yellow' | 'info' }> = [
      { card: 'info', rule: 'undeclared-read', resource: 'cache::rr-assets::/api/catalog' },
      { card: 'yellow', rule: 'undeclared-write', resource: 'storage::local::rr:cart', before: '{"items":3}', after: '{"items":0}' },
      { card: 'yellow', rule: 'cross-mfe-clobber', resource: 'storage::local::shared:prefs', subKey: 'currency', previousWriter: 'remote-angular', before: '{"currency":{"code":"SGD"}}', after: '{"currency":"USD"}' },
      { card: 'yellow', rule: 'zombie-write', resource: 'storage::local::wl:items', epoch: 1, activeEpoch: null },
      { card: 'yellow', rule: 'css-var-collision', resource: 'css-var::--brand-color', previousWriter: 'host', before: '#000', after: '#fff' },
      { card: 'yellow', rule: 'css-class-collision', resource: 'css-class::.badge::color', previousWriter: 'remote-react', before: 'red', after: 'blue' },
      { card: 'yellow', rule: 'css-selector-bleed', resource: 'css-rule::remote-wishlist::button', selector: 'button' },
      { card: 'yellow', rule: 'event-cycle', resource: 'custom-event::demo:ping' },
      { card: 'yellow', rule: 'event-depth-exceeded', resource: 'custom-event::demo:deep' },
    ];
    const snap = { governanceViolationsByResource: Object.fromEntries(cases.map((c, i) => [c.resource, [{ ...base, ...c, seq: i + 1 } as Violation]])),
      mfes: {}, coverage: { storage: 'active', cacheStorage: 'active', windowGlobals: 'partial', css: 'active', asyncContext: 'partial', crossOriginFrames: 'partial', limitations: [] } } as unknown as Snapshot;
    const r = explainCards(snap, { manifests: [{ mfe: 'remote-wishlist', ownerTeam: 'team-wishlist', approved: { write: ['storage::local::wl:*'] }, css: { scopePrefix: '.wl-' } }] });
    expect(r.cards).toHaveLength(cases.length);
    for (const c of r.cards) {
      const text = JSON.stringify(c);
      expect(c.fixes.length, c.rule).toBeGreaterThan(0);
      expect(text, c.rule).not.toMatch(/undefined|\$\{|<key>|<own key>|<after>/);
    }
  });
});

describe('shape-change detection', () => {
  it('feat-0102:happy object to string at a subkey', () => {
    expect(detectShapeChange('{"currency":{"code":"SGD","symbol":"S$"}}', '{"currency":"USD"}', 'currency')).toEqual({ subKey: 'currency', from: 'an object with code, symbol', to: 'the string "USD"' });
  });
  it('feat-0102:happy present to missing', () => {
    expect(detectShapeChange('{"a":1,"b":2}', '{"a":1}', 'b')).toEqual({ subKey: 'b', from: 'the number 2', to: 'missing' });
  });
  it('feat-0102:happy whole value type change', () => {
    expect(detectShapeChange('{"items":3}', '"empty"', null)).toEqual({ subKey: null, from: 'an object with items', to: 'the string "empty"' });
  });
  it('feat-0102:input same type is not a shape change', () => {
    expect(detectShapeChange('{"currency":"SGD"}', '{"currency":"USD"}', 'currency')).toBeNull();
  });
  it('feat-0102:fallback truncated or redacted previews give no shape change', () => {
    expect(detectShapeChange('{"currency":{"code":"SG…', '{"currency":"USD"}', 'currency')).toBeNull();
    expect(detectShapeChange('[REDACTED]', '{"currency":"USD"}', 'currency')).toBeNull();
    expect(detectShapeChange('{"currency":"[REDACTED]"}', '{"currency":{"code":"USD"}}', 'currency')).toBeNull();
    // redaction elsewhere in the value doesn't hide a shape change at the subkey
    expect(detectShapeChange('{"currency":{"code":"SGD"},"note":"[REDACTED]"}', '{"currency":"USD","note":"[REDACTED]"}', 'currency')).toEqual({ subKey: 'currency', from: 'an object with code', to: 'the string "USD"' });
  });
});

describe('impact fixes', () => {
  const snap = JSON.parse(readFileSync(join(FIX, 'confirmed-clobber', 'latest.json'), 'utf8')) as Snapshot;
  it('feat-0104:input says when --depth is capped', async () => {
    const r = await run('impact', 'storage::local::shared:prefs', '--depth', '10', '--dir', join(FIX, 'confirmed-clobber'));
    expect(r.out).toContain('(depth 6, capped at 6: asked 10)');
    const j = JSON.parse((await run('impact', 'storage::local::shared:prefs', '--depth', '10', '--json', '--dir', join(FIX, 'confirmed-clobber'))).out);
    expect(j).toMatchObject({ depth: 6, requestedDepth: 10, ownership: true });
  });
  it('feat-0104:input --no-ownership skips owns and wrote edges', () => {
    const r = impact(snap, 'storage::local::shared:prefs', 6, { ownership: false });
    expect(r.nodes.some((n) => n.relation.startsWith('owns') || n.relation.startsWith('wrote'))).toBe(false);
    expect(r.nodes.some((n) => n.id === 'css-var::--brand-color')).toBe(false);
  });
  it('feat-0104:happy marks a shared helper once and does not expand through it', () => {
    const cards = JSON.parse(readFileSync(join(FIX, 'cards', 'latest.json'), 'utf8')) as Snapshot;
    const r = impact(cards, 'storage::local::shared:prefs', 3, { ownership: false });
    const helper = r.nodes.find((n) => n.id === 'remote-wishlist::src/Wishlist.tsx#readJson');
    expect(helper?.helper).toBe(true);
    expect(r.nodes.filter((n) => n.via === helper?.id)).toEqual([]);
  });
  it('feat-0104:happy cards from stylesheets show fn=(stylesheet)', async () => {
    const r = await run('impact', 'css-var::--brand-color', '--dir', join(FIX, 'cards'));
    expect(r.out).toContain('fn=(stylesheet)');
  });
});

describe('manifest discovery', () => {
  it('feat-0204:happy finds one manifest per MFE and skips build output', async () => {
    expect((await findManifests(MANIFESTS)).map((m) => m.mfe)).toEqual(['host', 'remote-angular', 'remote-react', 'remote-wishlist']);
  });
});
