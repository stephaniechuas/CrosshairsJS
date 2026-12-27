export const FN_META = Symbol.for('crosshairs.fnMeta');
export const INSTALLED = Symbol.for('crosshairs.installed');
/** Stage 1 host registration key (frozen): one active collector per page, never overwritten once bound. */
export const HOST_KEY = Symbol.for('crosshairs.host.v1');
export const HOOK_MARK = Symbol.for('crosshairs.hook');

// Pre-buffer key redaction: a resource id is built from page-supplied key names, which can themselves carry a
// token or an email. Those parts are replaced before the id reaches the ring, a ledger or an artifact.
const KEY_SECRET_RES = [
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, // JWT
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{6,}/g, // API keys
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, // email
  /\b[A-Fa-f0-9]{32,}\b/g, // long hex tokens
  /\b[A-Za-z0-9+/_-]{40,}={0,2}/g, // long base64-ish tokens
  /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g, // UUID (user, order, session ids)
  /\+\d[\d\s().-]{6,}\d/g, // international phone number
  /\d{8,}/g, // long digit runs (phone, card, account or national id numbers)
];
export function scrubKey(k: string): string {
  let out = String(k);
  for (const re of KEY_SECRET_RES) out = out.replace(re, '[REDACTED]');
  return out.length > 300 ? out.slice(0, 299) + '…' : out;
}
const stripQuery = (u: string) => { const i = u.search(/[?#]/); return i < 0 ? u : u.slice(0, i); };

export const id = {
  fn: (mfe: string, relPath: string, symbol: string) => `${mfe}::${relPath}#${symbol}`,
  cssVar: (token: string) => `css-var::${token}`,
  cssRule: (mfe: string, selector: string) => `css-rule::${mfe}::${selector}`,
  cssClass: (selector: string, prop: string) => `css-class::${selector}::${prop}`,
  storage: (area: 'local' | 'session', key: string) => `storage::${area}::${scrubKey(key)}`,
  cache: (cacheName: string, requestUrl: string) => `cache::${scrubKey(cacheName)}::${scrubKey(stripQuery(requestUrl))}`,
  win: (prop: string) => `win::${scrubKey(prop)}`,
  event: (name: string) => `custom-event::${scrubKey(name)}`,
};

/**
 * Glob match for manifest resource patterns: `*` matches any run of characters.
 * Linear-time two-pointer matcher (no regex, no backtracking blow-up): manifests
 * come from remotes, so a pattern like `*a*a*a*b` must not stall every write.
 */
export function matchResource(pattern: string, resource: string): boolean {
  if (pattern === resource) return true;
  if (!pattern.includes('*')) return false;
  let p = 0, r = 0, star = -1, mark = 0;
  const pl = pattern.length, rl = resource.length;
  while (r < rl) {
    if (p < pl && pattern.charCodeAt(p) === 42 /* * */) { star = p++; mark = r; }
    else if (p < pl && pattern.charCodeAt(p) === resource.charCodeAt(r)) { p++; r++; }
    else if (star >= 0) { p = star + 1; r = ++mark; }
    else return false;
  }
  while (p < pl && pattern.charCodeAt(p) === 42) p++;
  return p === pl;
}

/**
 * Does this manifest ask for `resource` in `mode`? approved.* for storage, cache, CSS and events; for window globals
 * (`win::<key>`) also globals.reads/writes and globals.requestedPermissions. A write covers a read. This is the MFE's
 * request only: the runtime still needs a host grant before a remote's window-global access counts as approved.
 * Shared by the runtime and `crosshairs manifest --check` so both read a manifest the same way.
 */
export function manifestRequests(m: ManifestRequestShape | null | undefined, resource: string, mode: 'read' | 'write'): boolean {
  if (!m || typeof resource !== 'string') return false;
  const list = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
  const pats = mode === 'read' ? [...list(m.approved?.read), ...list(m.approved?.write)] : list(m.approved?.write);
  if (pats.some((p) => matchResource(p, resource))) return true;
  if (!resource.startsWith('win::')) return false;
  const key = resource.slice(5);
  const g = m.globals;
  const keys = mode === 'read' ? [...list(g?.reads), ...list(g?.writes)] : list(g?.writes);
  if (keys.some((k) => matchResource(k, key))) return true;
  const perms = Array.isArray(g?.requestedPermissions) ? g!.requestedPermissions : [];
  return perms.some((r) => !!r && typeof r.key === 'string' && matchResource(r.key, key) && (mode === 'read' || r.access === 'write' || r.access === 'readwrite'));
}

/** The parts of a manifest that `manifestRequests` reads. */
export interface ManifestRequestShape {
  approved?: { read?: string[]; write?: string[] };
  globals?: { reads?: string[]; writes?: string[]; requestedPermissions?: Array<{ key: string; access: string }> };
}
