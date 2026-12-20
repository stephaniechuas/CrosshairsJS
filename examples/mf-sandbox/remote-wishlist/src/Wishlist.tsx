import * as React from 'react';
import './wishlist.css';

const readJson = (key: string, fallback: unknown) => {
  try { return JSON.parse(localStorage.getItem(key) ?? '') ?? fallback; } catch { return fallback; }
};

export function Wishlist() {
  const [items, setItems] = React.useState<string[]>(() => readJson('wl:items', []) as string[]);
  const prefs = readJson('shared:prefs', {}) as { currency?: { code?: string } | string };
  const currency = typeof prefs.currency === 'string' ? prefs.currency : prefs.currency?.code ?? 'n/a';
  const add = () => {
    const next = [...items, `item-${items.length + 1}`];
    setItems(next);
    localStorage.setItem('wl:items', JSON.stringify(next));
  };
  return (
    <div className="wl-card" data-testid="wl-card">
      <strong>Wishlist (MF2)</strong> <span data-testid="wl-count">{items.length}</span> saved, prices in {currency}
      <button data-testid="wl-add" onClick={add}>Add to wishlist</button>
    </div>
  );
}
