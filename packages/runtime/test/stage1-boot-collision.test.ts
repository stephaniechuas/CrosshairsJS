// @vitest-environment jsdom
/** Own file: the non-configurable property it plants can't be removed, so it must not leak into other tests. */
import { describe, it, expect } from 'vitest';
import { boot, getCrosshairs, HOST_KEY } from '../src/index.js';

describe('Earlier BLOCK review P0: boot registration collision', () => {
  it('feat-0001:fallback P0 index.ts: a non-configurable host-owned __CROSSHAIRS__ makes boot return null, without throwing or leaving hooks', () => {
    const native = Storage.prototype.setItem;
    Object.defineProperty(window, '__CROSSHAIRS__', { value: Object.freeze({ owner: 'host' }), configurable: false, writable: false });
    let r: unknown = 'unset';
    expect(() => { r = boot({ env: 'sit', enabled: true, console: false }); }).not.toThrow();
    expect(r).toBeNull();
    expect(Storage.prototype.setItem).toBe(native);
    expect((window as any)[HOST_KEY]).toBeUndefined();
  });
  it('feat-0001:input getCrosshairs ignores a host-owned object that is not a collector', () => {
    expect(getCrosshairs()).toBeNull();
  });
});
