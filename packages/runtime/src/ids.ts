export const FN_META = Symbol.for('crosshairs.fnMeta');
export const INSTALLED = Symbol.for('crosshairs.installed');
/** Stage 1 host registration key (frozen): one active collector per page, never overwritten once bound. */
export const HOST_KEY = Symbol.for('crosshairs.host.v1');
export const HOOK_MARK = Symbol.for('crosshairs.hook');

export const id = {
  fn: (mfe: string, relPath: string, symbol: string) => `${mfe}::${relPath}#${symbol}`,
  cssVar: (token: string) => `css-var::${token}`,
  cssRule: (mfe: string, selector: string) => `css-rule::${mfe}::${selector}`,
  cssClass: (selector: string, prop: string) => `css-class::${selector}::${prop}`,
  storage: (area: 'local' | 'session', key: string) => `storage::${area}::${key}`,
  cache: (cacheName: string, requestUrl: string) => `cache::${cacheName}::${requestUrl}`,
  win: (prop: string) => `win::${prop}`,
  event: (name: string) => `custom-event::${name}`,
};

/** Glob match for manifest resource patterns: `*` matches any run of characters. */
export function matchResource(pattern: string, resource: string): boolean {
  if (pattern === resource) return true;
  if (!pattern.includes('*')) return false;
  const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return re.test(resource);
}
