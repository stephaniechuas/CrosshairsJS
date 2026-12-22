import { ErrorHandler, type Provider } from '@angular/core';
import { getCrosshairs, type CrosshairsAdapter } from '@crosshairsjs/runtime';

/**
 * Angular / Zone.js adapter (team-owned template implementing the runtime adapter contract):
 * ErrorHandler hook, mount/unmount epoch lifecycle, overlay/portal container ownership and
 * DOM-to-component context resolution.
 */

const overlayOwners = new WeakMap<Element, string>();

export class CrosshairsErrorHandler implements ErrorHandler {
  constructor(private readonly mfe: string, private readonly delegate: Pick<ErrorHandler, 'handleError'> | null = null) {}
  handleError(error: unknown): void {
    try { getCrosshairs()?.reportError(error, { source: 'angular.ErrorHandler', mfe: this.mfe }); } catch { /* never break the app */ }
    if (this.delegate) this.delegate.handleError(error);
    else console.error(error);
  }
}

/** Providers for bootstrapApplication/createApplication. */
export function provideCrosshairs(opts: { mfe: string }): Provider[] {
  registerAngularAdapter();
  return [{ provide: ErrorHandler, useFactory: () => new CrosshairsErrorHandler(opts.mfe) }];
}

/** Starts a mount epoch; returns it so the remote can end exactly that epoch on unmount. */
export function crosshairsMount(mfe: string): number | null {
  registerAngularAdapter();
  return getCrosshairs()?.mount(mfe) ?? null;
}

export function crosshairsUnmount(mfe: string, epoch: number | null): void {
  getCrosshairs()?.unmount(mfe, epoch ?? undefined);
}

/** Runs framework work (bootstrap, component creation) with this MFE as the inherited context. */
export function runInMfe<T>(mfe: string, fn: () => T, component?: string): T {
  const cx = getCrosshairs();
  return cx ? cx.runWith({ mfe, component: component ?? null }, fn) : fn();
}

/** CDK-style overlay containers live outside the component tree; declare who owns them. */
export function registerOverlayContainer(el: Element, mfe: string): void {
  overlayOwners.set(el, mfe);
  try { el.setAttribute('data-crosshairs-mfe', mfe); } catch { /* ignore */ }
}

function componentNameFor(el: any): string | null {
  try {
    const ng = (globalThis as any).ng;
    const inst = ng?.getComponent?.(el);
    if (inst?.constructor?.name) return inst.constructor.name;
  } catch { /* prod mode: no ng global */ }
  if (el.__ngContext__ !== undefined && typeof el.tagName === 'string' && el.tagName.includes('-')) return el.tagName.toLowerCase();
  return null;
}

export function createAngularAdapter(): CrosshairsAdapter {
  return {
    name: 'angular',
    version: '0.5.0',
    resolveFromDom(node: unknown) {
      let el: any = node;
      let component: string | null = null;
      for (let i = 0; el && i < 60; i++, el = el.parentNode) {
        if (!component && el.nodeType === 1) component = componentNameFor(el);
        const owner = overlayOwners.get(el) ?? (el.getAttribute?.('data-crosshairs-mfe') || null);
        if (owner) return component ? { component, mfe: owner } : null;
      }
      return null;
    },
  };
}

let registered = false;
export function registerAngularAdapter(): void {
  const cx = getCrosshairs();
  if (cx && !registered) { cx.registerAdapter(createAngularAdapter()); registered = true; }
}
