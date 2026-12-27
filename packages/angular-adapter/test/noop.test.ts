// @vitest-environment jsdom
// fix-0004: with Crosshairs off, the noop CrosshairsErrorHandler still hands errors to the app's own handler.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ErrorHandler } from '@angular/core';
import * as noop from '../src/noop.js';
import * as real from '../src/index.js';

afterEach(() => vi.restoreAllMocks());

describe('fix-0004 the noop CrosshairsErrorHandler', () => {
  it('fix-0004:happy an app handler passed as delegate gets every error', () => {
    const mine = { handleError: vi.fn() };
    const err = new Error('boom');
    new noop.CrosshairsErrorHandler('checkout', mine).handleError(err);
    expect(mine.handleError).toHaveBeenCalledWith(err);
  });

  it('fix-0004:fallback with no delegate the error goes to console.error, as with the real handler', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    new noop.CrosshairsErrorHandler('checkout').handleError('x');
    expect(log).toHaveBeenCalledWith('x');
  });

  it('fix-0004:input built with no arguments, as Angular DI may do, or with a null delegate, it still handles errors', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => new (noop.CrosshairsErrorHandler as any)().handleError(1)).not.toThrow();
    expect(() => new noop.CrosshairsErrorHandler('m', null).handleError(2)).not.toThrow();
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('fix-0004:order switching the alias from the real entry to the noop one keeps the same constructor and the same delivery', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const H of [real.CrosshairsErrorHandler, noop.CrosshairsErrorHandler]) {
      const mine = { handleError: vi.fn() };
      new H('checkout', mine).handleError('e');
      expect(mine.handleError).toHaveBeenCalledWith('e');
    }
  });

  it('fix-0004:integration the noop entry exports every name the real entry exports, so the alias never breaks a build', () => {
    expect(Object.keys(real).filter((k) => !(k in noop))).toEqual([]);
    expect(noop.createAngularAdapter().resolveFromDom?.(document.body)).toBeNull();
  });

  it('fix-0004:integration it is still an Angular ErrorHandler, and the noop provideCrosshairs adds no provider', () => {
    expect(new noop.CrosshairsErrorHandler('m')).toBeInstanceOf(ErrorHandler);
    expect(noop.provideCrosshairs({ mfe: 'm' })).toEqual([]);
  });
});
