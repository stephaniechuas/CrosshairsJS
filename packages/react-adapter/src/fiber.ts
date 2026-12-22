import type { CrosshairsAdapter } from '@crosshairsjs/runtime';
import { sanitize } from './util.js';

type Fiber = { type?: any; return?: Fiber | null; memoizedProps?: Record<string, unknown>; stateNode?: any; tag?: number };

function nameOf(type: any): string | null {
  if (!type) return null;
  if (typeof type === 'string') return null; // host component (div, button)
  return type.displayName || type.name || (type.render && (type.render.displayName || type.render.name)) || null;
}

/** React 18: __SECRET_INTERNALS…ReactCurrentOwner.current; React 19: __CLIENT_INTERNALS….A.getOwner(). */
export function currentOwnerFiber(React: any): Fiber | null {
  try {
    const r19 = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    if (r19?.A?.getOwner) return r19.A.getOwner() ?? null;
    const r18 = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
    return r18?.ReactCurrentOwner?.current ?? null;
  } catch { return null; }
}

/**
 * Walk __reactFiber$* upward from a DOM node to the nearest function/class component.
 * strict: every element on the way must itself be React-rendered. An element without a fiber under a React
 * node was put there by something else (another framework's remote mounted into a host slot, innerHTML),
 * so attributing it to the host component would be a guess: return null instead.
 */
export function fiberFromDom(node: any, strict = false): Fiber | null {
  let el = node;
  for (let i = 0; el && i < 50; i++, el = el.parentNode) {
    let keys: string[] = [];
    try { keys = Object.keys(el); } catch { return null; }
    const k = keys.find((x) => x.startsWith('__reactFiber$'));
    if (k) return el[k] as Fiber;
    if (strict && el.nodeType === 1) return null;
  }
  return null;
}

export function nearestComponent(f: Fiber | null): { component: string; fiber: Fiber } | null {
  for (let i = 0; f && i < 200; i++, f = f.return ?? null) {
    const n = nameOf(f.type);
    if (n) return { component: n, fiber: f };
  }
  return null;
}

/** Find the MFE that owns a fiber by walking to the enclosing <Profiler id={mfe}> (MfeProfilerBoundary). */
export function mfeOfFiber(f: Fiber | null): string | null {
  for (let i = 0; f && i < 500; i++, f = f.return ?? null) {
    const p = f.memoizedProps as any;
    if (p && typeof p.id === 'string' && typeof p.onRender === 'function') return p.id;
  }
  return null;
}

/** Per-prop budgeted first-error fiber summary (<= 10 props, each redacted and capped at 120 chars). */
export function summarizeFiber(f: Fiber | null): Record<string, unknown> | null {
  const c = nearestComponent(f);
  if (!c) return null;
  const props: Record<string, unknown> = {};
  const src = c.fiber.memoizedProps ?? {};
  for (const k of Object.keys(src).slice(0, 10)) {
    if (k === 'children') { props[k] = '[children]'; continue; }
    props[k] = (sanitize({ [k]: src[k] }) as Record<string, unknown>)[k];
  }
  return { component: c.component, mfe: mfeOfFiber(c.fiber), props };
}

export function createReactAdapter(React: any): CrosshairsAdapter {
  return {
    name: 'react',
    version: '0.5.0',
    resolveOwner() {
      const f = currentOwnerFiber(React);
      const c = nearestComponent(f);
      return c ? { component: c.component, mfe: mfeOfFiber(c.fiber) } : null;
    },
    resolveFromDom(node: unknown) {
      const c = nearestComponent(fiberFromDom(node, true));
      return c ? { component: c.component, mfe: mfeOfFiber(c.fiber) } : null;
    },
  };
}

