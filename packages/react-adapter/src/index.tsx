import * as React from 'react';
import { getCrosshairs } from '@crosshairsjs/runtime';
import { createReactAdapter, fiberFromDom, summarizeFiber } from './fiber.js';

export { createReactAdapter, fiberFromDom, summarizeFiber, currentOwnerFiber, nearestComponent, mfeOfFiber } from './fiber.js';

let registered = false;
function ensureAdapter() {
  const cx = getCrosshairs();
  if (cx && !registered) { cx.registerAdapter(createReactAdapter(React)); registered = true; }
  return cx;
}

/** Registers the React adapter with the collector (idempotent). Call once in the host bootstrap. */
export function registerReactAdapter(): void { ensureAdapter(); }

export interface CrosshairsBoundaryProps { mfe: string; fallback?: React.ReactNode; children?: React.ReactNode }

/** componentDidCatch freeze hook: reports the first error with componentStack and a budgeted fiber summary. */
export class CrosshairsBoundary extends React.Component<CrosshairsBoundaryProps, { error: unknown }> {
  state = { error: null as unknown };
  private host = React.createRef<HTMLDivElement>();
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    const cx = ensureAdapter();
    if (!cx) return;
    const fiber = summarizeFiber(fiberFromDom(this.host.current?.firstElementChild ?? null) as any);
    cx.reportError(error, { source: 'react.componentDidCatch', mfe: this.props.mfe, componentStack: info.componentStack ?? undefined, fiber });
  }
  render() {
    if (this.state.error) return this.props.fallback ?? React.createElement('div', { role: 'alert', 'data-crosshairs-fallback': this.props.mfe }, `${this.props.mfe} failed to render`);
    return React.createElement('div', { ref: this.host, style: { display: 'contents' }, 'data-crosshairs-mfe': this.props.mfe }, this.props.children);
  }
}

/**
 * <Profiler id={mfe}> per MFE root plus the per-MFE mount-epoch lifecycle.
 * The epoch starts in a layout effect (before passive effects schedule timers) and ends on unmount,
 * so timers that fire afterwards are detected as zombie writes.
 */
export function MfeProfilerBoundary({ mfe, children, fallback }: CrosshairsBoundaryProps) {
  const epoch = React.useRef<number | null>(null);
  const cx = ensureAdapter();
  React.useLayoutEffect(() => {
    const c = getCrosshairs();
    if (!c) return;
    epoch.current = c.mount(mfe);
    return () => { c.unmount(mfe, epoch.current ?? undefined); epoch.current = null; };
  }, [mfe]);
  const onRender = React.useCallback((_id: string, _phase: string, actualDuration: number) => { getCrosshairs()?.recordProfile(mfe, actualDuration); }, [mfe]);
  if (!cx) return React.createElement(React.Fragment, null, children);
  return React.createElement(React.Profiler, { id: mfe, onRender }, React.createElement(CrosshairsBoundary, { mfe, fallback }, children));
}
