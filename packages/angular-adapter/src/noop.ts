import { ErrorHandler, type Provider } from '@angular/core';
/** ENABLE_CROSSHAIRS=false entry point: same API, nothing instrumented. */
export class CrosshairsErrorHandler extends ErrorHandler {}
export const provideCrosshairs = (_o: { mfe: string }): Provider[] => [];
export const crosshairsMount = (_mfe: string): number | null => null;
export const crosshairsUnmount = (_mfe: string, _e: number | null): void => {};
export const runInMfe = <T>(_mfe: string, fn: () => T): T => fn();
export const registerOverlayContainer = (_el: Element, _mfe: string): void => {};
export const registerAngularAdapter = (): void => {};
