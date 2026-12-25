import { ErrorHandler, type Provider } from '@angular/core';
import type { CrosshairsAdapter } from '@crosshairsjs/runtime';
/** ENABLE_CROSSHAIRS=false entry point: same API, nothing instrumented. */
export class CrosshairsErrorHandler extends ErrorHandler {
  // Same constructor as the real handler, so an app's own handler passed as `delegate` still gets every error.
  constructor(_mfe?: string, private readonly delegate: Pick<ErrorHandler, 'handleError'> | null = null) { super(); }
  override handleError(error: unknown): void {
    if (this.delegate) this.delegate.handleError(error);
    else console.error(error);
  }
}
export const provideCrosshairs = (_o: { mfe: string }): Provider[] => [];
export const crosshairsMount = (_mfe: string): number | null => null;
export const crosshairsUnmount = (_mfe: string, _e: number | null): void => {};
export const runInMfe = <T>(_mfe: string, fn: () => T): T => fn();
export const registerOverlayContainer = (_el: Element, _mfe: string): void => {};
export const registerAngularAdapter = (): void => {};
export const createAngularAdapter = (): CrosshairsAdapter => ({ name: 'angular', version: '0.5.0', resolveFromDom: () => null });
