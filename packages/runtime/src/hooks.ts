import { HOOK_MARK } from './ids.js';

/** One installed prototype/global hook, with everything needed to verify, re-chain and restore it. */
export interface HookRecord {
  name: string;
  owner: object;
  prop: string;
  pristine: PropertyDescriptor;
  original: Function;
  wrapper: Function;
  /** Wrappers added later when a downstream patch replaced ours without delegating to it. */
  chain: Function[];
  /** The downstream functions each re-chained wrapper wraps (parallel to chain). */
  chainInner: Function[];
  state: 'installed' | 'rechained' | 'zone-chained' | 'restored' | 'passthrough';
  /** Downstream function observed delegating to us (left in place). */
  zoneFn?: Function;
  makeWrapper: (inner: Function) => Function;
}

/** Copy name/length so wrappers are indistinguishable to feature detection. */
export function mirrorFunction(wrapper: Function, original: Function): void {
  try { Object.defineProperty(wrapper, 'name', { value: original.name, configurable: true }); } catch { /* ignore */ }
  try { Object.defineProperty(wrapper, 'length', { value: original.length, configurable: true }); } catch { /* ignore */ }
  try { Object.defineProperty(wrapper, 'toString', { value: () => Function.prototype.toString.call(original), configurable: true, writable: true, enumerable: false }); } catch { /* ignore */ }
}

export function markHook(fn: Function, name: string): void {
  try { Object.defineProperty(fn, HOOK_MARK, { value: name, configurable: true }); } catch { /* ignore */ }
}

export function isCrosshairsHook(fn: unknown): boolean {
  return typeof fn === 'function' && (fn as unknown as Record<symbol, unknown>)[HOOK_MARK] !== undefined;
}

/**
 * Install a method hook preserving the exact property descriptor attributes
 * (writable/enumerable/configurable) of the original.
 */
export function installMethodHook(
  registry: HookRecord[],
  owner: object | undefined | null,
  prop: string,
  name: string,
  makeWrapper: (inner: Function) => Function,
): HookRecord | null {
  if (!owner) return null;
  const pristine = Object.getOwnPropertyDescriptor(owner, prop);
  if (!pristine || typeof pristine.value !== 'function' || !pristine.configurable && !pristine.writable) return null;
  const original = pristine.value as Function;
  if (isCrosshairsHook(original)) return null;
  const wrapper = makeWrapper(original);
  mirrorFunction(wrapper, original);
  markHook(wrapper, name);
  Object.defineProperty(owner, prop, { ...pristine, value: wrapper });
  const rec: HookRecord = { name, owner, prop, pristine, original, wrapper, chain: [], chainInner: [], state: 'installed', makeWrapper };
  registry.push(rec);
  return rec;
}

/** Accessor hook (e.g. adoptedStyleSheets setter). */
export function installAccessorHook(
  registry: HookRecord[],
  owner: object | undefined | null,
  prop: string,
  name: string,
  onSet: (self: unknown, value: unknown) => void,
): HookRecord | null {
  if (!owner) return null;
  const pristine = Object.getOwnPropertyDescriptor(owner, prop);
  if (!pristine || typeof pristine.set !== 'function' || !pristine.configurable) return null;
  const origSet = pristine.set;
  const set = function (this: unknown, v: unknown) {
    origSet.call(this, v);
    onSet(this, v);
  };
  mirrorFunction(set, origSet);
  markHook(set, name);
  Object.defineProperty(owner, prop, { ...pristine, set });
  const rec: HookRecord = { name, owner, prop, pristine, original: origSet, wrapper: set, chain: [], chainInner: [], state: 'installed', makeWrapper: () => set };
  registry.push(rec);
  return rec;
}

const ZONE_DELEGATE = '__zone_symbol__OriginalDelegate';

/** True when a downstream patch (Zone.js style) keeps calling our wrapper as its delegate. */
export function delegatesTo(current: Function, owner: object, prop: string, ours: Function[]): boolean {
  const c = current as unknown as Record<string, unknown>;
  if (ours.includes(c[ZONE_DELEGATE] as Function)) return true;
  const sym = (owner as Record<string, unknown>)['__zone_symbol__' + prop];
  return ours.includes(sym as Function);
}

/**
 * Event-driven (never periodic) verification. When a downstream patch replaced our hook:
 *  - if it delegates to us (Zone.js keeps the original as its delegate), leave it alone: zone-chained;
 *  - otherwise wrap the downstream function so recording continues and its behaviour is preserved.
 */
export function verifyHook(rec: HookRecord): 'ok' | 'zone-chained' | 'rechained' | 'gone' {
  if (rec.state === 'restored' || rec.state === 'passthrough') return 'ok';
  const desc = Object.getOwnPropertyDescriptor(rec.owner, rec.prop);
  if (!desc) return 'gone';
  const current = desc.value ?? desc.set;
  if (typeof current !== 'function') return 'gone';
  const ours = [rec.wrapper, ...rec.chain];
  if (ours.includes(current)) return 'ok';
  if (isCrosshairsHook(current)) return 'ok';
  if (rec.zoneFn === current) return 'ok';
  if (delegatesTo(current, rec.owner, rec.prop, ours)) {
    rec.state = 'zone-chained';
    rec.zoneFn = current;
    return 'zone-chained';
  }
  if (desc.value === undefined) return 'gone'; // accessor replaced: don't fight it
  const outer = rec.makeWrapper(current);
  mirrorFunction(outer, current);
  markHook(outer, rec.name);
  Object.defineProperty(rec.owner, rec.prop, { ...desc, value: outer });
  rec.chain.push(outer);
  rec.chainInner.push(current);
  rec.state = 'rechained';
  return 'rechained';
}

/** Teardown: restore pristine where we are still on top; otherwise pass through and keep the downstream patch. */
export function restoreHook(rec: HookRecord): void {
  const desc = Object.getOwnPropertyDescriptor(rec.owner, rec.prop);
  const current = desc ? desc.value ?? desc.set : undefined;
  if (current === rec.wrapper) {
    Object.defineProperty(rec.owner, rec.prop, rec.pristine);
    rec.state = 'restored';
  } else if (rec.chain.length && current === rec.chain[rec.chain.length - 1]) {
    // Re-chained over a downstream patch: put the downstream patch back.
    Object.defineProperty(rec.owner, rec.prop, { ...desc, value: rec.chainInner[rec.chainInner.length - 1] });
    rec.state = 'passthrough';
  } else {
    rec.state = 'passthrough';
  }
}
