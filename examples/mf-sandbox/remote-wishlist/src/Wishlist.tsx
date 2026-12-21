import * as React from 'react';
import './wishlist.css';

const readJson = (key: string, fallback: unknown) => {
  try { return JSON.parse(localStorage.getItem(key) ?? '') ?? fallback; } catch { return fallback; }
};

const addStyle = (id: string, css: string) => {
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (el) el.remove();
  el = document.createElement('style');
  el.id = id;
  el.textContent = css;
  document.head.appendChild(el);
};

// Stage 1 incident class 3: a module-level store shared by every mount of this remote. The host's collector
// hashes its keys (never its values) on route change and unmount; it is reached through the host symbol.
const filters: { query: string; locale: string } = { query: '', locale: 'en' };
try {
  (window as any)[Symbol.for('crosshairs.host.v1')]?.registerSingleton?.({ mfe: 'remote-wishlist', name: 'filters', read: () => filters });
} catch { /* the collector is optional */ }

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });

export function Wishlist() {
  const [items, setItems] = React.useState<string[]>(() => readJson('wl:items', []) as string[]);
  const prefs = readJson('shared:prefs', {}) as { currency?: { code?: string } | string };
  const currency = typeof prefs.currency === 'string' ? prefs.currency : prefs.currency?.code ?? 'n/a';
  const [seen, setSeen] = React.useState('');
  const add = () => {
    const next = [...items, `item-${items.length + 1}`];
    setItems(next);
    localStorage.setItem('wl:items', JSON.stringify(next));
  };

  // Planted, harmless changes (no bug, no crash). Each shared surface gets three buttons:
  // a change to Wishlist's own data, a read of Cart's data, and a change that overrides Cart's value.

  // localStorage (own change is "Add to wishlist" above)
  const peekCart = () => {
    const cart = readJson('rr:cart', { items: 0 }) as { items?: number };
    setSeen(`cart has ${cart.items ?? 0}`);
  };
  const resetCartCount = () => {
    localStorage.setItem('rr:cart', JSON.stringify({ items: 0 }));
  };

  // CacheStorage
  const cacheOwn = async () => {
    const c = await caches.open('wl-images');
    await c.put('/wl/hero.json', json({ hero: 'wishlist' }));
    setSeen('wishlist cache saved');
  };
  const cachePeek = async () => {
    const c = await caches.open('rr-assets');
    const r = await c.match('/api/catalog');
    setSeen(r ? `catalog ${await r.text()}` : 'no catalog');
  };
  const cacheOverride = async () => {
    const c = await caches.open('rr-assets');
    await c.put('/api/catalog', json({ items: 0, from: 'wishlist' }));
    setSeen('catalog replaced');
  };

  // window global
  const globalOwn = () => { (window as any).__WISHLIST_COUNT__ = items.length; };
  const globalPeek = () => { setSeen(`cart badge ${String((window as any).__CART_COUNT__)}`); };
  const globalOverride = () => { (window as any).__CART_COUNT__ = 0; };

  // CSS
  const cssOwn = () => addStyle('wl-planted-own', ':root { --wl-accent: #7c3aed; }');
  const cssPeek = () => {
    const card = document.querySelector('.rr-card') ?? document.documentElement;
    setSeen(`cart accent ${getComputedStyle(card).getPropertyValue('--rr-accent').trim()}`);
  };
  const cssVarOverride = () => addStyle('wl-planted-var', ':root { --rr-accent: #7c3aed; }');
  const cssClassOverride = () => addStyle('wl-planted-class', '.promo-badge { background: #ddd6fe; color: #5b21b6; }');

  // Stage 1 planted incidents (harmless; each shows up only as a finding).
  const leakListener = () => {
    window.addEventListener('resize', () => setSeen('resized')); // never removed: class 1 after unmount
    setInterval(() => undefined, 60_000); // never cleared: class 1 after unmount
    setSeen('listener added');
  };
  const openPopover = () => {
    const el = document.createElement('div');
    el.className = 'wl-popover';
    el.style.zIndex = '9999'; // over this remote's layout budget
    el.textContent = 'Saved!';
    document.body.appendChild(el); // outside the host's declared portal roots: class 4
    setTimeout(() => el.remove(), 2000);
  };
  const setFilter = () => { filters.query = 'shoes'; setSeen('filter set'); }; // kept across routes: class 3

  return (
    <div className="wl-card" data-testid="wl-card">
      <strong>Wishlist (MF2)</strong> <span data-testid="wl-count">{items.length}</span> saved, prices in {currency}
      <button data-testid="wl-add" onClick={add}>Add to wishlist</button>
      <div className="wl-planted">
        <span>localStorage:</span>
        <button data-testid="wl-ls-info" onClick={peekCart}>Peek at cart</button>
        <button data-testid="wl-ls-yellow" onClick={resetCartCount}>Reset cart count</button>
      </div>
      <div className="wl-planted">
        <span>Cache:</span>
        <button data-testid="wl-cache-own" onClick={() => { void cacheOwn(); }}>Save own image</button>
        <button data-testid="wl-cache-info" onClick={() => { void cachePeek(); }}>Peek at catalog</button>
        <button data-testid="wl-cache-yellow" onClick={() => { void cacheOverride(); }}>Replace catalog</button>
      </div>
      <div className="wl-planted">
        <span>Global:</span>
        <button data-testid="wl-win-own" onClick={globalOwn}>Set own count</button>
        <button data-testid="wl-win-info" onClick={globalPeek}>Peek at cart badge</button>
        <button data-testid="wl-win-yellow" onClick={globalOverride}>Reset cart badge</button>
      </div>
      <div className="wl-planted">
        <span>CSS:</span>
        <button data-testid="wl-css-own" onClick={cssOwn}>Set own accent</button>
        <button data-testid="wl-css-info" onClick={cssPeek}>Peek at cart accent</button>
        <button data-testid="wl-css-var-yellow" onClick={cssVarOverride}>Restyle cart accent</button>
        <button data-testid="wl-css-class-yellow" onClick={cssClassOverride}>Restyle promo badge</button>
      </div>
      <div className="wl-planted">
        <span>Stage 1:</span>
        <button data-testid="wl-s1-leak" onClick={leakListener}>Add resize listener</button>
        <button data-testid="wl-s1-portal" onClick={openPopover}>Open popover</button>
        <button data-testid="wl-s1-filter" onClick={setFilter}>Set filter</button>
      </div>
      <span data-testid="wl-seen">{seen}</span>
    </div>
  );
}
