/**
 * crosshairs.ignore.json: findings a team has already noted, so the MFE owner view, `check --mfe` and the gate
 * stop showing them as new. Pure and fs-free: the CLI and the Playwright fixture read the file, this checks it.
 *
 * One entry is one fingerprint (fp-…, the ticket dedupe key). It stores the level it was ignored at and comes back
 * when the finding escalates past that level, or after its expiry date (end of that day, UTC).
 */
export type IgnoreLevel = 'red' | 'yellow' | 'amber' | 'info';
export interface IgnoreEntry { fingerprint: string; level: IgnoreLevel; reason?: string; expires?: string; added?: string }
export interface IgnoreFile { $schema?: string; ignoreVersion: 1; scope: string; entries: IgnoreEntry[] }

export const IGNORE_FILE = 'crosshairs.ignore.json';
export const IGNORE_SCHEMA_URL = 'https://crosshairsjs.dev/schemas/crosshairs.ignore.schema.json';
/** The scope of the platform owner's file. Any other scope is one MFE id. */
export const FLEET_SCOPE = 'fleet';
export const IGNORE_LEVELS: readonly IgnoreLevel[] = ['info', 'amber', 'yellow', 'red'];
/** red > yellow > amber > info: an entry hides a finding only at or below the level it was ignored at. */
export const levelRank = (l: string): number => IGNORE_LEVELS.indexOf(l as IgnoreLevel);

const FP = /^fp-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ENTRY_KEYS = new Set(['fingerprint', 'level', 'reason', 'expires', 'added']);
const FILE_KEYS = new Set(['$schema', 'ignoreVersion', 'scope', 'entries']);

export class IgnoreFileError extends Error {
  constructor(public errors: string[]) { super(`invalid ignore file: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`); }
}

export const isDate = (s: unknown): s is string => typeof s === 'string' && DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** An entry stays active through the whole of its expiry day, in UTC. */
export const expiresAt = (d: string): number => Date.parse(`${d}T23:59:59.999Z`);

/** Checks the parsed JSON of an ignore file. Throws IgnoreFileError listing every problem. */
export function parseIgnore(raw: unknown): IgnoreFile {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new IgnoreFileError(['the file must be a JSON object']);
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!FILE_KEYS.has(k)) errors.push(`unknown key "${k}"`);
  if (o.ignoreVersion !== 1) errors.push('ignoreVersion must be 1');
  if (typeof o.scope !== 'string' || !/^[A-Za-z0-9@/._-]{1,80}$/.test(o.scope)) errors.push('scope must be an MFE id or "fleet"');
  if (!Array.isArray(o.entries)) errors.push('entries must be an array');
  const seen = new Set<string>();
  const entries: IgnoreEntry[] = [];
  (Array.isArray(o.entries) ? o.entries : []).forEach((e: any, i: number) => {
    const at = `entries[${i}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) { errors.push(`${at} must be an object`); return; }
    for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) errors.push(`${at}: unknown key "${k}"`);
    if (typeof e.fingerprint !== 'string' || !FP.test(e.fingerprint)) errors.push(`${at}.fingerprint must look like fp-0123456789ab`);
    else if (seen.has(e.fingerprint)) errors.push(`${at}: ${e.fingerprint} is listed twice`);
    else seen.add(e.fingerprint);
    if (!IGNORE_LEVELS.includes(e.level)) errors.push(`${at}.level must be one of ${IGNORE_LEVELS.join(', ')}`);
    if (e.reason !== undefined && (typeof e.reason !== 'string' || e.reason.length > 500)) errors.push(`${at}.reason must be text of at most 500 characters`);
    if (e.level === 'red' && !(typeof e.reason === 'string' && e.reason.trim())) errors.push(`${at}: a red item needs a reason`);
    if (e.expires !== undefined && !isDate(e.expires)) errors.push(`${at}.expires must be a date like 2027-01-31`);
    if (e.added !== undefined && !isDate(e.added)) errors.push(`${at}.added must be a date like 2026-12-24`);
    entries.push({ fingerprint: e.fingerprint, level: e.level, ...(e.reason !== undefined ? { reason: e.reason } : {}), ...(e.expires ? { expires: e.expires } : {}), ...(e.added ? { added: e.added } : {}) });
  });
  if (errors.length) throw new IgnoreFileError(errors);
  return { ...(typeof o.$schema === 'string' ? { $schema: o.$schema } : {}), ignoreVersion: 1, scope: o.scope as string, entries };
}

export type IgnoreState = 'active' | 'expired' | 'escalated';
/** Whether an entry hides a finding seen now at `level`. */
export function ignoreState(e: IgnoreEntry, level: string, now = Date.now()): IgnoreState {
  if (e.expires && now > expiresAt(e.expires)) return 'expired';
  return levelRank(level) > levelRank(e.level) ? 'escalated' : 'active';
}
