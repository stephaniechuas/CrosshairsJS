import { describe, it, expect } from 'vitest';
import { transformSource, bodyHash } from '../src/transform.js';
import { crosshairsDefines, crosshairsAliases } from '../src/index.js';

const base = { mfe: 'remote-react', ownerTeam: 'team-cart', buildId: 'rr-1' };

describe('fnMeta stamping transform', () => {
  it('feat-0005:happy wraps React components, nested handlers and scheduling callbacks with provenance', () => {
    const src = `import { useEffect } from 'react';
export function Cart({ items }: { items: string[] }) {
  const handleClick = () => { localStorage.setItem('rr:cart', String(items.length)); };
  useEffect(() => { setTimeout(() => localStorage.setItem('rr:lastSeen', '1'), 5000); }, []);
  return <button onClick={handleClick} onMouseEnter={() => localStorage.setItem('rr:hover', '1')}>{items.length}</button>;
}
export const helper = (x: number) => x * 2;
function* gen() { yield 1; }
`;
    const out = transformSource(src, { ...base, relPath: 'src/Cart.tsx' })!;
    expect(out.code).toContain('const __cxBase = {"mfe":"remote-react","ownerTeam":"team-cart","buildId":"rr-1","sv":1,"pv":"0.5.0"}');
    // Stamp format 1: every instrumented module registers itself once with the attribution registry.
    expect(out.code.match(/__CROSSHAIRS_STAMPS__/g)).toHaveLength(2);
    expect(out.code).toContain('.push(__cxBase)');
    expect(out.code).toContain('Cart = __cxW(Cart, { ...__cxBase, file: "src/Cart.tsx", line: 2, symbol: "Cart", enclosingComponent: null, kind: "component" });');
    expect(out.code).toMatch(/const handleClick = __cxW\(\(\) => \{[^]*symbol: "Cart\.handleClick", enclosingComponent: "Cart", kind: "function" \}\)/);
    expect(out.code).toContain('setTimeout(__cxB(() => localStorage.setItem');
    expect(out.code).toMatch(/useEffect\(__cxW\(\(\) => \{[^]*symbol: "Cart\.useEffect", enclosingComponent: "Cart"/);
    expect(out.code).toMatch(/onClick=\{__cxW\(handleClick|onClick=\{handleClick\}/);
    expect(out.code).toContain('symbol: "helper", enclosingComponent: null');
    expect(out.code).toMatch(/onMouseEnter=\{__cxW\(\(\) => localStorage\.setItem\('rr:hover', '1'\), \{[^}]*symbol: "Cart\.onMouseEnter", enclosingComponent: "Cart"/);
    expect(out.code).not.toContain('gen = __cxW');
  });
  it('feat-0005:integration wraps Angular component methods via __cxM with enclosingComponent = class', () => {
    const src = `@Component({ selector: 'ra-checkout', template: '<button (click)="checkout()">Pay</button>' })
export class CheckoutComponent {
  total = 0;
  checkout() { return this.compute(); }
  private compute(): number { return JSON.parse(localStorage.getItem('shared:prefs')!).currency.symbol; }
  static create() { return new CheckoutComponent(); }
}`;
    const out = transformSource(src, { ...base, mfe: 'remote-angular', relPath: 'src/checkout.component.ts' })!;
    expect(out.code).toMatch(/__cxM\(CheckoutComponent, \{ "checkout": \{[^}]*symbol: "CheckoutComponent\.checkout", enclosingComponent: "CheckoutComponent", kind: "method" \}, "compute"/);
    expect(out.code).not.toContain('"create"');
  });
  it('feat-0005:input adds 8-char bodyHash only when requested; hash ignores whitespace and comments', () => {
    const a = transformSource('export function f(){ return 1 }', { ...base, relPath: 'a.ts', includeBodyHash: true })!;
    expect(a.code).toMatch(/bodyHash: "[0-9a-f]{8}"/);
    expect(bodyHash('function f(){ /* c */ return 1 }')).toBe(bodyHash('function f(){\n  return 1 // x\n}'));
    expect(transformSource('export function f(){ return 1 }', { ...base, relPath: 'a.ts' })!.code).not.toContain('bodyHash');
  });
  it('feat-0005:fallback emits code that still runs and stamps Symbol.for("crosshairs.fnMeta") without a runtime', async () => {
    const out = transformSource('export function add(a, b) { return a + b }', { ...base, relPath: 'm.js' })!;
    const mod = await import('data:text/javascript,' + encodeURIComponent(out.code));
    expect(mod.add(2, 3)).toBe(5);
    expect(mod.add[Symbol.for('crosshairs.fnMeta')]).toMatchObject({ mfe: 'remote-react', symbol: 'add', line: 1, file: 'm.js' });
  });
  it('feat-0005:input returns null on unparsable input instead of breaking the build', () => {
    expect(transformSource('this is not js {', { ...base, relPath: 'x.js' })).toBeNull();
  });
});

describe('build gating helpers', () => {
  it('feat-0006:happy defines a dead-code flag and no-op adapter aliases when disabled', () => {
    expect(crosshairsDefines({ enabled: false })).toEqual({ __CROSSHAIRS_ENABLED__: 'false', __CROSSHAIRS_ENV__: '"off"' });
    expect(crosshairsAliases({ enabled: false })['@crosshairsjs/react-adapter$']).toBe('@crosshairsjs/react-adapter/noop');
    expect(crosshairsAliases({ enabled: true, reactProfiling: true })).toEqual({ 'react-dom$': 'react-dom/profiling' });
  });
});
