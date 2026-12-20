import * as React from 'react';
import { CANARY_JWT, CANARY_TOKEN, CANARY_SESSION } from './canaries';
import './cart.css';

const readPrefs = () => {
  try { return JSON.parse(localStorage.getItem('shared:prefs') ?? '{}'); } catch { return {}; }
};

async function syncPrefsFromServer() {
  // Native async/await: the continuation after `await` is not instrumented, so this write must report 'unknown'.
  const res = await fetch('/api/prefs');
  const body = await res.text();
  localStorage.setItem('rr:prefsSyncedAt', String(body.length));
}

export function Cart() {
  const [items, setItems] = React.useState(2);
  const [prefs] = React.useState(readPrefs);

  React.useEffect(() => {
    // Bug on purpose: this timer is never cleared, so it fires after the remote unmounts (zombie write).
    setTimeout(() => localStorage.setItem('rr:lastSeen', String(Date.now())), 5000);
    let hops = 0;
    const onPong = () => { if (hops++ < 3) window.dispatchEvent(new CustomEvent('crosshairs-demo:ping', { detail: { hop: hops } })); };
    window.addEventListener('crosshairs-demo:pong', onPong);
    return () => window.removeEventListener('crosshairs-demo:pong', onPong);
  }, []);

  const savePrefsUsd = () => {
    const p = readPrefs();
    localStorage.setItem('shared:prefs', JSON.stringify({ ...p, currency: 'USD' })); // clobbers remote-angular's currency object
  };
  const addItem = () => { setItems((n) => n + 1); localStorage.setItem('rr:cart', JSON.stringify({ items: items + 1 })); (window as any).__CART_COUNT__ = items + 1; };
  const login = () => {
    localStorage.setItem('authToken', CANARY_JWT);
    sessionStorage.setItem('session_id', CANARY_SESSION);
    (window as any).__AUTH_TOKEN__ = CANARY_TOKEN;
  };
  const warmCache = () => {
    caches.open('rr-assets').then((c) => c.put('/api/catalog', new Response(JSON.stringify({ items: 3 }), { headers: { 'content-type': 'application/json' } })))
      .then(() => document.body.setAttribute('data-cache-warm', '1'));
  };
  const ping = () => window.dispatchEvent(new CustomEvent('crosshairs-demo:ping', { detail: { hop: 0, authToken: CANARY_TOKEN } }));
  const legacyPolyfill = () => {
    // An MFE patching a shared prototype after Crosshairs booted (common with old polyfills).
    const prev = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, k: string, v: string) { (window as any).__POLYFILL_CALLS__ = ((window as any).__POLYFILL_CALLS__ ?? 0) + 1; return prev.call(this, k, v); };
  };

  return (
    <div className="rr-card" data-testid="rr-cart">
      <strong style={{ color: 'var(--brand-color)' }}>Cart</strong> <span data-testid="rr-items">{items}</span> items <span className="promo-badge" data-testid="rr-promo">sale</span>, currency {String(prefs.currency?.code ?? prefs.currency ?? 'n/a')}
      <div>
        <button data-testid="rr-add" onClick={addItem}>Add item</button>
        <button data-testid="rr-save-prefs" onClick={savePrefsUsd}>Save prefs (USD)</button>
        <button data-testid="rr-login" onClick={login}>Login</button>
        <button data-testid="rr-warm-cache" onClick={warmCache}>Warm cache</button>
        <button data-testid="rr-sync" onClick={() => { void syncPrefsFromServer(); }}>Sync prefs (async/await)</button>
        <button data-testid="rr-ping" onClick={ping}>Ping</button>
        <button data-testid="rr-polyfill" onClick={legacyPolyfill}>Legacy polyfill</button>
      </div>
    </div>
  );
}
