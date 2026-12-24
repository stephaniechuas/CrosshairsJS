import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateArtifact } from '@crosshairsjs/runtime';
import { validateArtifact } from '@crosshairsjs/dev-middleware';
import { main, BASELINE, loadStore } from '../src/index.js';

/**
 * Idea 4: save a pre-fix baseline, then a bare `diff` compares it with the snapshot the app flushed after the fix.
 * Fixtures are real 0.2.0 snapshots (schemaVersion 1), so the byte copy is also proven to migrate when read back.
 */
const fx = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const BEFORE = join(fx, 'confirmed-clobber', 'latest.json'); // has the cross-MFE clobber
const AFTER = join(fx, 'cards', 'latest.json'); // another session of the same journey
let dir = '';
const run = async (...args: string[]) => {
  let out = ''; let err = '';
  const code = await main([...args, '--dir', dir], { out: (s) => (out += s + '\n'), err: (s) => (err += s + '\n') });
  return { code, out, err, json: () => JSON.parse(out) };
};
const latest = (file: string) => copyFileSync(file, join(dir, 'latest.json'));
/** A v2 copy of a fixture with envelope fields changed. */
const variant = (file: string, change: (s: any) => void) => {
  const s = migrateArtifact(JSON.parse(readFileSync(file, 'utf8'))).artifact as any;
  change(s);
  const out = join(dir, `variant-${Math.random().toString(16).slice(2, 8)}.json`);
  writeFileSync(out, JSON.stringify(s));
  return out;
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cx-baseline-')); });

describe('crosshairs prefix-baseline', () => {
  it('feat-0105:happy saves latest.json byte for byte and prints the session and each build', async () => {
    latest(BEFORE);
    const r = await run('prefix-baseline');
    expect(r.code).toBe(0);
    expect(readFileSync(join(dir, BASELINE), 'utf8')).toBe(readFileSync(BEFORE, 'utf8'));
    expect(r.out).toMatch(/^Saved prefix-baseline\.json \(session s-5eac7133383230f8, journey legacy, seq 45\)\./);
    expect(r.out).toMatch(/remote-react build /);
    expect(r.out).toMatch(/npx crosshairs diff/);
  });
  it('feat-0105:fallback with no latest.json: exit 1 with a hint, nothing written', async () => {
    const r = await run('prefix-baseline');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/No latest\.json .* Reproduce the problem/);
    expect(r.err).toContain('await window.__CROSSHAIRS__.flush()');
    expect(existsSync(join(dir, BASELINE))).toBe(false);
  });
  it('feat-0105:input an invalid latest.json: exit 1 like every other command, nothing written, no tmp file left', async () => {
    writeFileSync(join(dir, 'latest.json'), '{"not":"a snapshot"}');
    const r = await run('prefix-baseline');
    expect(r.code).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(['latest.json']);
  });
  it('feat-0105:fallback a failed move into place leaves no tmp file, and reset sweeps stray ones', async () => {
    latest(BEFORE); mkdirSync(join(dir, BASELINE)); // a directory where the baseline goes: the rename fails
    const r = await run('prefix-baseline', '--force');
    expect(r.code).not.toBe(0);
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    writeFileSync(join(dir, `${BASELINE}.123.tmp`), 'x');
    await run('reset', '--yes');
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
  it('feat-0105:order an existing baseline is kept unless --force, which replaces it and says so', async () => {
    latest(BEFORE); await run('prefix-baseline');
    latest(AFTER);
    const kept = await run('prefix-baseline');
    expect(kept.code).toBe(2);
    expect(kept.err).toMatch(/already exists \(session s-5eac7133383230f8.*--force/);
    expect(readFileSync(join(dir, BASELINE), 'utf8')).toBe(readFileSync(BEFORE, 'utf8'));
    const forced = await run('prefix-baseline', '--force', '--json');
    expect(forced.code).toBe(0);
    expect(forced.json()).toMatchObject({ kind: 'prefix-baseline', replaced: true });
    expect(validateArtifact('cli', forced.json())).toEqual({ ok: true, errors: [] });
    expect(readFileSync(join(dir, BASELINE), 'utf8')).toBe(readFileSync(AFTER, 'utf8'));
  });
  it('feat-0105:order reset --yes keeps the baseline and says how to remove it', async () => {
    latest(BEFORE); await run('prefix-baseline');
    const r = await run('reset', '--yes');
    expect(r.out).toMatch(/Kept prefix-baseline\.json/);
    expect(existsSync(join(dir, BASELINE))).toBe(true);
    expect(existsSync(join(dir, 'latest.json'))).toBe(false);
  });
  it('feat-0105:integration the baseline never shows up in report or the store', async () => {
    latest(BEFORE); await run('prefix-baseline');
    const store = await loadStore(dir);
    expect(store.sessions.map((x) => x.file)).toEqual(['latest.json']);
    expect(store.problems).toEqual([]);
  });
});

describe('crosshairs diff with zero, one or two files', () => {
  it('feat-0106:happy bare diff compares the baseline with latest.json and shows both envelopes', async () => {
    latest(BEFORE); await run('prefix-baseline'); latest(AFTER);
    const r = await run('diff');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Baseline prefix-baseline\.json: session s-5eac7133383230f8, journey legacy, seq 45\nCurrent  latest\.json: session s-c6b9e3d20b90b704, journey legacy, seq 55\nDiff /);
    expect(r.err).toBe('');
  });
  it('feat-0106:happy,integration one file is used as the baseline; --json is schema-valid with a baseline field', async () => {
    latest(AFTER);
    const r = await run('diff', BEFORE, '--json');
    expect(r.code).toBe(0);
    const j = r.json();
    expect(validateArtifact('cli', j)).toEqual({ ok: true, errors: [] });
    expect(j.baseline).toEqual({ file: BEFORE, current: join(dir, 'latest.json') });
    expect(j.notSeenInB.some((v: any) => v.rule === 'cross-mfe-clobber')).toBe(true);
  });
  it('feat-0106:fallback no baseline: stops before reading latest.json, with both ways out', async () => {
    writeFileSync(join(dir, 'latest.json'), '{broken'); // would fail if it were read
    const r = await run('diff');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/No prefix-baseline\.json/);
    expect(r.err).toMatch(/npx crosshairs diff <baseline\.json>/);
    expect(r.err).toMatch(/stash your changes .* prefix-baseline/);
  });
  it('feat-0106:input an unreadable or missing baseline file is named, exit 2', async () => {
    latest(AFTER);
    const missing = await run('diff', join(dir, 'nope.json'));
    expect(missing.code).toBe(2); expect(missing.err).toMatch(/nope\.json not found/);
    const bad = join(dir, 'bad.json'); writeFileSync(bad, '{broken');
    const broken = await run('diff', bad);
    expect(broken.code).toBe(2); expect(broken.err).toMatch(/bad\.json is not a valid snapshot/);
  });
  it('feat-0106:input a stored baseline that is invalid is exit 1, the code for a bad stored artifact', async () => {
    latest(AFTER); writeFileSync(join(dir, BASELINE), '{broken');
    const r = await run('diff');
    expect(r.code).toBe(1); expect(r.err).toMatch(/prefix-baseline\.json is not a valid snapshot/);
  });
  it('feat-0106:order the two-file form and its --json are unchanged (no baseline field)', async () => {
    const r = await run('diff', BEFORE, AFTER, '--json');
    expect(r.code).toBe(0);
    expect(r.json().baseline).toBeUndefined();
    expect(validateArtifact('cli', r.json())).toEqual({ ok: true, errors: [] });
    expect(r.out).not.toMatch(/Baseline/);
  });
  it('feat-0106:fallback,order latest.json unchanged since the baseline: stop and ask to reproduce, so an empty diff never reads as fixed', async () => {
    latest(BEFORE); await run('prefix-baseline');
    const r = await run('diff');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/same snapshot as the baseline .* Repeat the steps in the app after the fix, then flush/);
    expect(r.err).toContain('await window.__CROSSHAIRS__.flush()');
    expect(r.out).toBe('');
  });
  it('feat-0106:fallback,order baseline saved but no latest.json yet: asks for a manual flush, with the exact console call', async () => {
    latest(BEFORE); await run('prefix-baseline');
    await run('reset', '--yes'); // latest.json gone, baseline kept
    const r = await run('diff');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/No latest\.json .* to compare with the baseline/);
    expect(r.err).toContain('await window.__CROSSHAIRS__.flush()');
    expect(r.out).toBe('');
    const one = await run('diff', BEFORE);
    expect(one.code).toBe(1); expect(one.err).toContain('await window.__CROSSHAIRS__.flush()');
  });
  it('feat-0106:input a different journey warns and still diffs', async () => {
    latest(variant(AFTER, (s) => { s.envelope.journeyId = 'browse'; }));
    const r = await run('diff', BEFORE);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/different journeys \(legacy -> browse\)/);
  });
  it('feat-0106:order a later flush of the same tab (same session, higher seq) is diffed, not stopped', async () => {
    latest(BEFORE); await run('prefix-baseline');
    latest(variant(BEFORE, (s) => { s.seq = 46; s.envelope.seq = 46; }));
    const r = await run('diff');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Current  latest\.json: .* seq 46/);
  });
  it('feat-0106:input more than two files is a usage error', async () => {
    const r = await run('diff', 'a', 'b', 'c');
    expect(r.code).toBe(2);
  });
});
