import { scrubKey } from './ids.js';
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

const BASE_SENSITIVE = [
  'token', 'tok', 'secret', 'auth', 'oauth', 'password', 'passwd', 'pwd', 'cookie', 'jwt', 'bearer',
  'credential', 'credentials', 'apikey', 'xsrf', 'csrf', 'sid',
];
const BASE_PAIRS: Array<[string, string]> = [
  ['api', 'key'], ['session', 'id'], ['access', 'key'], ['private', 'key'], ['client', 'secret'],
];
const BASE_BENIGN_KEYS = ['cookie_banner_dismissed', 'cookie_consent', 'cookie_banner', 'author', 'author_name'];
const BASE_BENIGN_TOKENS = ['author', 'authors', 'authored'];

// ------------------------------------------------------------------ redaction policy registry

/**
 * Platform-extensible redaction policy (the redaction policy registry). Extensions only ever add:
 * a platform can add sensitive tokens, sensitive token pairs and benign keys, but cannot remove the
 * built-in sensitive tokens, so a misconfigured policy can never make redaction weaker than the default.
 */
export interface RedactionPolicy {
  /** Extra sensitive tokens (matched against the tokenized key, lowercase). */
  sensitiveTokens?: string[];
  /** Extra adjacent token pairs, e.g. ['card', 'number']. */
  sensitivePairs?: Array<[string, string]>;
  /** Extra benign keys (normalized with tokenize().join('_')) that never escalate. Cannot unblock built-in tokens' pairs. */
  benignKeys?: string[];
  /** Policy label shown in the registry (e.g. 'platform-2026.12'). */
  name?: string;
}
let SENSITIVE = new Set(BASE_SENSITIVE);
let PAIRS: Array<[string, string]> = [...BASE_PAIRS];
let BENIGN_KEYS = new Set(BASE_BENIGN_KEYS);
const BENIGN_TOKENS = new Set(BASE_BENIGN_TOKENS);
let policyName = 'builtin';

/** Installs a platform redaction policy on top of the built-in one (idempotent; the last call wins over earlier extensions). */
export function configureRedaction(p: RedactionPolicy = {}): void {
  const clean = (xs: unknown) => (Array.isArray(xs) ? xs : []).filter((x): x is string => typeof x === 'string' && /^[a-z0-9]{2,40}$/i.test(x)).map((x) => x.toLowerCase());
  SENSITIVE = new Set([...BASE_SENSITIVE, ...clean(p.sensitiveTokens)]);
  PAIRS = [...BASE_PAIRS, ...(Array.isArray(p.sensitivePairs) ? p.sensitivePairs : []).filter((x) => Array.isArray(x) && x.length === 2).map(([a, b]) => [String(a).toLowerCase(), String(b).toLowerCase()] as [string, string])];
  // A benign key may not be one that a built-in token alone marks sensitive (e.g. 'password' can't be allowlisted).
  const benign = (Array.isArray(p.benignKeys) ? p.benignKeys : [])
    .filter((k): k is string => typeof k === 'string' && k.length <= 80)
    .map((k) => normalizedKey(k))
    .filter((k) => k && !k.split('_').every((t) => BASE_SENSITIVE.includes(t)));
  BENIGN_KEYS = new Set([...BASE_BENIGN_KEYS, ...benign]);
  policyName = typeof p.name === 'string' ? p.name.slice(0, 40) : 'platform';
}

export function redactionPolicySummary() {
  return {
    name: policyName,
    sensitiveTokens: SENSITIVE.size,
    sensitivePairs: PAIRS.length,
    benignKeys: [...BENIGN_KEYS].sort(),
    maxPreview: MAX_PREVIEW,
    maxDepth: MAX_DEPTH,
    maxFields: MAX_FIELDS,
  };
}

// ------------------------------------------------------------------ per-boundary redaction counters

/** Where a value is being redacted. Counters feed the health report's redactionRemovals. */
export type RedactionBoundary = 'record' | 'export' | 'bridge' | 'sink' | 'console' | 'middleware' | 'cli';
export type RedactionCounters = Record<RedactionBoundary, { removed: number; truncated: number }>;
const freshCounters = (): RedactionCounters => ({
  record: { removed: 0, truncated: 0 }, export: { removed: 0, truncated: 0 }, bridge: { removed: 0, truncated: 0 },
  sink: { removed: 0, truncated: 0 }, console: { removed: 0, truncated: 0 }, middleware: { removed: 0, truncated: 0 }, cli: { removed: 0, truncated: 0 },
});
let counters = freshCounters();
let boundary: RedactionBoundary = 'record';

/** Runs `fn` with redaction counted against `b`. */
export function withBoundary<T>(b: RedactionBoundary, fn: () => T): T {
  const prev = boundary; boundary = b;
  try { return fn(); } finally { boundary = prev; }
}
export function redactionCounters(): RedactionCounters { return JSON.parse(JSON.stringify(counters)); }
export function resetRedactionCounters(): void { counters = freshCounters(); }
const removed = () => { counters[boundary].removed++; };
const truncated = () => { counters[boundary].truncated++; };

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
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Value-level scrub for strings that look like credentials regardless of their key. */
export function scrubString(s: string): string {
  const out = s.replace(JWT_RE, REDACTED).replace(BEARER_RE, `$1 ${REDACTED}`).replace(KEYLIKE_RE, REDACTED).replace(EMAIL_RE, REDACTED);
  if (out !== s) removed();
  return out;
}

export function truncate(s: string, max = MAX_PREVIEW): string {
  if (s.length <= max) return s;
  truncated();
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
    if (isSensitiveKey(k)) { out[k] = REDACTED; if (v !== REDACTED) removed(); }
    else out[k] = sanitize(v, depth + 1, seen);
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
  if (key != null && isSensitiveKey(key)) { if (value != null && value !== REDACTED) removed(); return REDACTED; }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length < 1_000_000) {
      try { return boundedStringify(JSON.parse(trimmed)); } catch { /* not JSON */ }
    }
    return truncate(scrubString(value));
  }
  return boundedStringify(value);
}

/** Byte-length bucket for keys-and-types previews (never the length itself). */
function byteBucket(n: number): string { return n === 0 ? '0B' : n < 16 ? '<16B' : n < 64 ? '16-63B' : n < 256 ? '64-255B' : n < 1024 ? '256B-1KB' : n < 16384 ? '1-16KB' : '>16KB'; }

function shapeOf(v: unknown, depth: number): unknown {
  if (v === null) return 'null';
  if (Array.isArray(v)) return depth >= 2 ? `array(${v.length})` : [v.length ? shapeOf(v[0], depth + 1) : 'empty'];
  if (typeof v === 'object') {
    if (depth >= 2) return 'object';
    const o: Record<string, unknown> = {};
    // Key names are page data too (a phone number or user id used as a key): scrubbed like resource keys.
    for (const k of Object.keys(v as object).slice(0, 10)) o[isSensitiveKey(k) ? REDACTED : scrubKey(k)] = isSensitiveKey(k) ? REDACTED : shapeOf((v as Record<string, unknown>)[k], depth + 1);
    return o;
  }
  return typeof v;
}

/**
 * Keys-and-types-only preview (tech design §2 redaction): the shape of a value without any value in it, e.g.
 * {"currency":"string","locale":"string"} or string(16-63B). Used when payloadPolicy is 'keys-and-types-only'.
 */
export function shapePreview(key: string | null, value: unknown): string {
  if (key != null && isSensitiveKey(key)) { if (value != null && value !== REDACTED) removed(); return REDACTED; }
  if (typeof value === 'string') {
    const t = value.trim();
    if ((t.startsWith('{') || t.startsWith('[')) && t.length < 1_000_000) { try { return truncate(JSON.stringify(shapeOf(JSON.parse(t), 0))); } catch { /* not JSON */ } }
    return `string(${byteBucket(value.length)})`;
  }
  if (value === undefined) return 'undefined';
  return truncate(JSON.stringify(shapeOf(value, 0)) ?? typeof value);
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
    for (const f of ['before', 'after']) if (f in out && out[f] !== REDACTED) { out[f] = REDACTED; removed(); }
  }
  return out as T;
}

/** Returns every planted needle found in the serialized text (for tests and invariants). */
export function findLeaks(text: string, needles: string[]): string[] {
  return needles.filter((n) => n && text.includes(n));
}

const VALUE_FIELDS = new Set(['before', 'after', 'args', 'ret', 'value', 'firstErrorFiber', 'componentStack']);

/**
 * Data-class filter for sinks whose egress approval covers metadata only (`dataClass: 'metadata'`):
 * every recorded value preview is dropped and only ids, attribution, cards and counts remain.
 */
export function stripValues<T>(artifact: T, depth = 0): T {
  if (artifact === null || typeof artifact !== 'object' || depth > 12) return artifact;
  if (Array.isArray(artifact)) return artifact.map((v) => stripValues(v, depth + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(artifact as Record<string, unknown>)) {
    if (VALUE_FIELDS.has(k)) { if (v !== undefined && v !== null) removed(); continue; }
    out[k] = stripValues(v, depth + 1);
  }
  return out as T;
}
