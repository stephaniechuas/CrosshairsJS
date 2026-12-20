/**
 * Token-aware secret matcher and bounded serializer.
 * Defense in depth: every value that leaves a hook passes through sanitize()/preview()
 * before it reaches the ring buffer, the ledger, postMessage, the dev sink or the CLI.
 * Unrestricted JSON.stringify is never used on application data.
 */

export const MAX_PREVIEW = 120;
export const MAX_DEPTH = 2;
export const MAX_FIELDS = 10;
export const REDACTED = '[REDACTED]';

const SENSITIVE = new Set([
  'token', 'tok', 'secret', 'auth', 'oauth', 'password', 'passwd', 'pwd', 'cookie', 'jwt', 'bearer',
  'credential', 'credentials', 'apikey', 'xsrf', 'csrf', 'sid',
]);
const PAIRS: Array<[string, string]> = [
  ['api', 'key'], ['session', 'id'], ['access', 'key'], ['private', 'key'], ['client', 'secret'],
];
/** Benign keys that must never escalate (full normalized key or exact token list). */
const BENIGN_KEYS = new Set(['cookie_banner_dismissed', 'cookie_consent', 'cookie_banner', 'author', 'author_name']);
const BENIGN_TOKENS = new Set(['author', 'authors', 'authored']);

/** Split on ::, ., _, -, whitespace, ':' and camelCase boundaries; lowercase segments. */
export function tokenize(key: string): string[] {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/::|[.\-_\s:/]+/)
    .map((s) => s.toLowerCase())
    .filter(Boolean);
}

function normalizedKey(key: string): string {
  return tokenize(key).join('_');
}

export function isBenignKey(key: string): boolean {
  const last = String(key).split('::').pop() ?? key;
  return BENIGN_KEYS.has(normalizedKey(last));
}

export function isSensitiveKey(key: string): boolean {
  if (key == null) return false;
  // Only the last segment of a canonical id names the key (storage::local::<key>).
  const last = String(key).split('::').pop() ?? String(key);
  if (isBenignKey(last)) return false;
  const toks = tokenize(last).filter((t) => !BENIGN_TOKENS.has(t));
  for (const t of toks) if (SENSITIVE.has(t)) return true;
  for (const [a, b] of PAIRS) {
    const i = toks.indexOf(a);
    if (i >= 0 && toks.indexOf(b, i + 1) === i + 1) return true;
    if (toks.includes(a + b)) return true;
  }
  return false;
}

const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{0,}/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const KEYLIKE_RE = /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{6,}/g;

/** Value-level scrub for strings that look like credentials regardless of their key. */
export function scrubString(s: string): string {
  return s.replace(JWT_RE, REDACTED).replace(BEARER_RE, `$1 ${REDACTED}`).replace(KEYLIKE_RE, REDACTED);
}

export function truncate(s: string, max = MAX_PREVIEW): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

/** Bounded structural copy: depth <= 2, <= 10 fields, sensitive keys redacted, strings scrubbed and capped. */
export function sanitize(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string') return truncate(scrubString(value as string));
  if (t === 'number' || t === 'boolean') return value;
  if (t === 'bigint') return `${String(value)}n`;
  if (t === 'symbol') return String(value);
  if (t === 'function') return `[Function ${(value as Function).name || 'anonymous'}]`;
  const obj = value as object;
  if (seen.has(obj)) return '[Circular]';
  if (typeof (obj as { nodeType?: unknown }).nodeType === 'number') {
    const n = obj as { nodeName?: string };
    return `[Node ${n.nodeName ?? '?'}]`;
  }
  if (obj instanceof Error) return { name: obj.name, message: truncate(scrubString(String(obj.message))) };
  if (depth >= MAX_DEPTH) return Array.isArray(obj) ? `[Array(${(obj as unknown[]).length})]` : '[Object]';
  seen.add(obj);
  if (Array.isArray(obj)) {
    const out: unknown[] = obj.slice(0, MAX_FIELDS).map((v) => sanitize(v, depth + 1, seen));
    if (obj.length > MAX_FIELDS) out.push(`…+${obj.length - MAX_FIELDS}`);
    return out;
  }
  const out: Record<string, unknown> = {};
  let n = 0;
  let keys: string[];
  try { keys = Object.keys(obj); } catch { return '[Unreadable]'; }
  for (const k of keys) {
    if (n >= MAX_FIELDS) { out['…'] = `+${keys.length - MAX_FIELDS}`; break; }
    let v: unknown;
    try { v = (obj as Record<string, unknown>)[k]; } catch { v = '[Getter threw]'; }
    out[k] = isSensitiveKey(k) ? REDACTED : sanitize(v, depth + 1, seen);
    n++;
  }
  return out;
}

/** Bounded serializer over already-sanitized data. Never recurses deeper than the sanitizer allows. */
export function boundedStringify(value: unknown, max = MAX_PREVIEW): string {
  const s = stringifyBounded(sanitize(value), 0);
  return truncate(s, max);
}

function stringifyBounded(v: unknown, depth: number): string {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (depth > MAX_DEPTH + 1) return '…';
  if (Array.isArray(v)) return '[' + v.map((x) => stringifyBounded(x, depth + 1)).join(',') + ']';
  if (typeof v === 'object') {
    return '{' + Object.keys(v as object).map((k) => JSON.stringify(k) + ':' + stringifyBounded((v as Record<string, unknown>)[k], depth + 1)).join(',') + '}';
  }
  return JSON.stringify(String(v));
}

/**
 * Preview of a seam value keyed by `key`. Sensitive keys never expose their value.
 * Strings that hold JSON are parsed and sanitized so nested secrets are redacted too.
 */
export function previewValue(key: string | null, value: unknown): string {
  if (key != null && isSensitiveKey(key)) return REDACTED;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length < 1_000_000) {
      try { return boundedStringify(JSON.parse(trimmed)); } catch { /* not JSON */ }
    }
    return truncate(scrubString(value));
  }
  return boundedStringify(value);
}

/** Deep re-sanitizer for whole artifacts (snapshot, incident) before they leave the page or hit disk. */
export function redactArtifact<T>(artifact: T, depth = 0): T {
  if (artifact === null || typeof artifact !== 'object') {
    return (typeof artifact === 'string' ? scrubString(artifact) : artifact) as T;
  }
  if (depth > 12) return artifact;
  if (Array.isArray(artifact)) return artifact.map((v) => redactArtifact(v, depth + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(artifact as Record<string, unknown>)) {
    // Value-bearing fields keyed by a sensitive resource are already [REDACTED]; re-check anyway.
    out[k] = redactArtifact(v, depth + 1);
  }
  // A preview attached to a sensitive resource is always replaced, whatever it holds.
  const res = (artifact as Record<string, unknown>).resource;
  if (typeof res === 'string' && isSensitiveKey(res)) {
    for (const f of ['before', 'after']) if (f in out) out[f] = REDACTED;
  }
  return out as T;
}

/** Returns every planted needle found in the serialized text (for tests and invariants). */
export function findLeaks(text: string, needles: string[]): string[] {
  return needles.filter((n) => n && text.includes(n));
}
