// @vitest-environment jsdom
// The adapter's own glue only: mount epochs, unmount cleanup, StrictMode, the error boundary and DOM resolution.
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { boot, getCrosshairs } from '@crosshairsjs/runtime';
import { MfeProfilerBoundary, CrosshairsBoundary, createReactAdapter, fiberFromDom } from '../src/index.js';
import * as noop from '../src/noop.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
let root: Root | null = null;
let host: HTMLElement;

function render(el: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  getCrosshairs()?.reset();
  sessionStorage.clear(); localStorage.clear();
  try { delete (window as any).__CROSSHAIRS__; } catch { /* ignore */ }
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const start = () => boot({ env: 'sit', enabled: true, console: false, manifests: [{ mfe: 'shop', ownerTeam: 'team-shop' }] })!;

describe('React adapter', () => {
  it('feat-0018:happy MfeProfilerBoundary starts a mount epoch, renders the children and profiles commits', () => {
    const cx = start();
    render(h(MfeProfilerBoundary, { mfe: 'shop' }, h('p', null, 'cart')));
    expect(host.textContent).toBe('cart');
    expect(host.querySelector('[data-crosshairs-mfe="shop"]')).not.toBeNull();
    expect(cx.activeEpoch('shop')).toBeGreaterThan(0);
  });

  it('feat-0018:order unmounting the boundary ends its epoch', () => {
    const cx = start();
    render(h(MfeProfilerBoundary, { mfe: 'shop' }, h('p', null, 'cart')));
    act(() => root!.unmount()); root = null;
    expect(cx.activeEpoch('shop')).toBeNull();
  });

  it('feat-0018:order a StrictMode double mount leaves one active epoch and no epoch race', () => {
    const cx = start();
    render(h(React.StrictMode, null, h(MfeProfilerBoundary, { mfe: 'shop' }, h('p', null, 'cart'))));
    expect(cx.activeEpoch('shop')).toBeGreaterThan(0);
    expect(cx.health().stage1!.epochRaces).toBe(0);
  });

  it('feat-0018:fallback without a collector the boundary renders only the children and throws nothing', () => {
    render(h(MfeProfilerBoundary, { mfe: 'shop' }, h('p', null, 'cart')));
    expect(host.innerHTML).toBe('<p>cart</p>');
  });

  // In a React development build the error also reaches window 'error' first, so the frozen incident can come
  // from window.error with no MFE. This test proves the boundary's own report; see the feat-0018 walkthrough note.
  it('feat-0018:fallback CrosshairsBoundary shows the fallback and reports the crash for its MFE', () => {
    const cx = start();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const report = vi.spyOn(cx, 'reportError');
    const Boom = () => { throw new Error('boom'); };
    render(h(CrosshairsBoundary, { mfe: 'shop' }, h(Boom)));
    expect(host.querySelector('[data-crosshairs-fallback="shop"]')?.textContent).toBe('shop failed to render');
    const call = report.mock.calls.find(([, info]) => info?.source === 'react.componentDidCatch');
    expect(call?.[0]).toMatchObject({ message: 'boom' });
    expect(call?.[1]).toMatchObject({ mfe: 'shop', componentStack: expect.stringContaining('Boom') });
  });

  it('feat-0018:input DOM resolution returns null for nodes React did not render, and for no node', () => {
    render(h('section', { id: 'r' }, h('span', null, 'x')));
    const foreign = document.createElement('div');
    host.querySelector('#r')!.appendChild(foreign);
    const adapter = createReactAdapter(React);
    expect(adapter.resolveFromDom!(foreign)).toBeNull();
    expect(fiberFromDom(null)).toBeNull();
    expect(adapter.resolveOwner!()).toBeNull();
  });

  it('feat-0006:happy the noop entry renders the children and starts no epoch', () => {
    const cx = start();
    render(h(noop.MfeProfilerBoundary, { mfe: 'shop' }, h('p', null, 'cart')));
    expect(host.innerHTML).toBe('<p>cart</p>');
    expect(cx.activeEpoch('shop')).toBeNull();
  });
});
