import { readFileSync } from 'node:fs';
import { crosshairsGate, parseIgnore, FLEET_SCOPE, serializeArtifact, type Snapshot, type Incident } from '@crosshairsjs/runtime';
import type { CrosshairsTags, ResolvedOptions } from './tags.js';

/** The parts of a Playwright Page and TestInfo that teardown uses, so it can be tested without a browser. */
export interface PageLike { isClosed(): boolean; url(): string; evaluate<R, A>(fn: (a: A) => R | Promise<R>, arg: A): Promise<R> }
export interface InfoLike {
  status?: string; expectedStatus: string;
  annotations: Array<{ type: string; description?: string }>;
  attach(name: string, o: { body: string; contentType: string }): Promise<void>;
}
export interface Read { snapshot: Snapshot; incident: Incident | null; artifacts: unknown }
type PageRead = { url: string; read: Read | null; error?: string };

/** Runs in the page: re-tags if a logout cleared the keys, flushes (bounded), then reads. Returns null with no runtime. */
export async function readInPage(a: { correlation: Record<string, string>; journeyId: string | null; ms: number; withArtifacts: boolean }): Promise<Read | null> {
  const c = (window as any).__CROSSHAIRS__;
  if (!c || Array.isArray(c) || typeof c.snapshot !== 'function') return null;
  try {
    const env = c.envelope?.();
    if (env && env.correlation?.scenarioId !== a.correlation.scenarioId) c.setCorrelation(a.correlation);
    if (a.journeyId && env && env.journeyId !== a.journeyId) c.setJourney(a.journeyId);
  } catch { /* read anyway */ }
  try { await Promise.race([c.flush?.('playwright-teardown'), new Promise((r) => setTimeout(r, a.ms))]); } catch { /* read anyway */ }
  return { snapshot: c.snapshot(), incident: c.incidentArtifact?.() ?? null, artifacts: a.withArtifacts ? c.exportArtifacts?.() ?? null : null };
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => (setTimeout(() => rej(new Error(`timed out after ${ms} ms`)), ms) as any).unref?.())]);

export interface TeardownResult { pagesRead: number; findings: number; failures: string[]; threw: boolean }

/**
 * After each test: read every open page, run the gate on each snapshot, annotate, attach the evidence when the test
 * or the gate failed, and throw only when the gate fails a test that had passed (never a second error on a failed test).
 */
export async function crosshairsTeardown(pages: PageLike[], closedEarly: number, tags: CrosshairsTags, o: ResolvedOptions, info: InfoLike): Promise<TeardownResult> {
  const reads: PageRead[] = [];
  for (const p of pages) {
    if (p.isClosed()) continue;
    const url = p.url();
    if (!url || url === 'about:blank') continue;
    try {
      const read = await withTimeout(p.evaluate(readInPage, { correlation: tags.correlation, journeyId: tags.journeyId, ms: o.timeoutMs, withArtifacts: o.attach !== 'never' }), o.timeoutMs + 2000);
      reads.push({ url, read });
    } catch (e: any) { reads.push({ url, read: null, error: String(e?.message ?? e).split('\n')[0].slice(0, 120) }); }
  }
  // Sessions a logout ended during the test: gated and attached like a page, after the open pages.
  let nLogout = 0; let nUnload = 0;
  for (const read of tags.beforeLogout as Array<Read & { reason?: string }>) {
    if (typeof read?.snapshot?.envelope !== 'object') continue;
    reads.push({ url: read.reason === 'pagehide' ? `earlier page ${++nUnload}` : `before logout ${++nLogout}`, read });
  }
  const withRuntime = reads.filter((r) => r.read);
  const note = (type: string, description: string) => info.annotations.push({ type, description });
  for (const w of o.warnings) note('crosshairs-warning', w);

  const failures: string[] = [];
  let findings = 0;
  const ignoredFp = new Set<string>();
  let gateOptions = o.gateOptions;
  if (o.gate !== 'off' && info.status !== 'skipped' && o.ignoreFile) {
    // A missing or invalid ignore file fails the gate: it must never hide findings by accident.
    // The gate still runs without it, so every finding shows.
    try {
      const ignore = parseIgnore(JSON.parse(readFileSync(o.ignoreFile, 'utf8')));
      const want = gateOptions.mfe ?? FLEET_SCOPE;
      if (ignore.scope !== want) failures.push(`crosshairs.ignoreFile ${o.ignoreFile}: the ignore file is for ${ignore.scope}, not ${gateOptions.mfe ?? 'the whole fleet (scope "fleet")'}`);
      else gateOptions = { ...gateOptions, ignore };
    } catch (e: any) { failures.push(`crosshairs.ignoreFile ${o.ignoreFile}: ${e?.code === 'ENOENT' ? 'not found' : String(e?.message ?? e).split('\n')[0].slice(0, 200)}`); }
  }
  if (o.gate !== 'off' && info.status !== 'skipped') {
    const seenFp = new Set<string>(); // the same finding in several documents is one failure
    withRuntime.forEach((r, i) => {
      let g: ReturnType<typeof crosshairsGate>;
      try { g = crosshairsGate(r.read!.snapshot, gateOptions); } catch (e: any) { note('crosshairs-warning', `could not gate ${r.url}: ${String(e?.message ?? e).slice(0, 80)}`); return; }
      for (const x of g.ignored) ignoredFp.add(x.fingerprint);
      const at = /^(before logout|earlier page)/.test(r.url) ? ` (${r.url})` : withRuntime.length > 1 ? ` (page ${i + 1}: ${r.url})` : '';
      g.failures.forEach((f) => {
        const fp = g.findings.find((x) => f.includes(`(${x.fingerprint ?? 'no fingerprint'})`))?.fingerprint;
        if (fp && seenFp.has(fp)) return;
        if (fp) { seenFp.add(fp); findings++; }
        failures.push(`${f}${at}`);
      });
    });
  }
  if (!withRuntime.length && info.status !== 'skipped') {
    const why = reads.length ? reads.map((r) => `${r.url}${r.error ? `: ${r.error}` : ''}`).join('; ') : 'no page was opened';
    if (o.required) failures.push(`Crosshairs runtime not found (${why})`);
    else note('crosshairs-warning', `Crosshairs runtime not found, nothing gated (${why})`);
  }
  // A logout rotates the session and clears its findings in the page; they went to the sink before the rotation.
  const rotated = withRuntime.filter((r) => r.read!.snapshot.trail?.some((e: any) => e.op === 'session-start' && /logout/.test(String(e.note ?? ''))));
  if (rotated.length && !tags.beforeLogout.length) note('crosshairs-warning', `a logout during the test started a new session in ${rotated.length} page(s): findings from before it were sent to the sink but are not gated here`);
  note('crosshairs', `run ${tags.runId} · scenario ${tags.scenarioId} · attempt ${tags.attempt} · ${withRuntime.length} page(s) · ${findings} finding(s)${ignoredFp.size ? ` · ${ignoredFp.size} ignored (${[...ignoredFp].join(', ')})` : ''} · gate ${o.gate}`);

  // The test body's own result, not whether it matched test.fail(): a body that passes under test.fail() is still gated.
  const testFailed = info.status === 'failed' || info.status === 'timedOut' || info.status === 'interrupted';
  // Under test.fail() a gate failure is reported, not thrown, so it can't stand in for the failure the test expects.
  const gateFailed = failures.length > 0 && o.gate !== 'report';
  const mayThrow = gateFailed && !testFailed && info.expectedStatus === 'passed';
  if (o.attach === 'always' || (o.attach === 'on-failure' && (testFailed || gateFailed || failures.length > 0))) {
    if (closedEarly > 0) note('crosshairs-warning', `${closedEarly} page(s) closed before Crosshairs could read them; their evidence is in the sink if they flushed`);
    for (const [i, r] of withRuntime.entries()) {
      const sfx = /^(before logout|earlier page)/.test(r.url) ? `-${r.url.replace(/ /g, '-')}` : withRuntime.length > 1 ? `-page${i + 1}` : '';
      await attachCapped(info, `crosshairs-snapshot${sfx}.json`, serializeArtifact(r.read!.snapshot), o.maxAttachmentBytes);
      if (r.read!.incident) await attachCapped(info, `crosshairs-incident${sfx}.json`, serializeArtifact(r.read!.incident), o.maxAttachmentBytes);
      if (r.read!.artifacts) await attachCapped(info, `crosshairs-artifacts${sfx}.json`, JSON.stringify(r.read!.artifacts, null, 2), o.maxAttachmentBytes);
    }
  }

  if (failures.length && !mayThrow) note('crosshairs-gate', failures.join('\n'));
  const threw = mayThrow;
  if (threw) throw Object.assign(new Error(`Crosshairs gate failed:\n${failures.map((f) => `  ${f}`).join('\n')}`), { crosshairsFailures: failures });
  return { pagesRead: withRuntime.length, findings, failures, threw };
}

async function attachCapped(info: InfoLike, name: string, body: string, max: number): Promise<void> {
  const bytes = Buffer.byteLength(body);
  if (bytes <= max) return info.attach(name, { body, contentType: 'application/json' });
  return info.attach(`${name}.too-large.txt`, { body: `${name} is ${bytes} bytes, over the ${max}-byte limit (crosshairs.maxAttachmentBytes). Read it from the .crosshairs store or the sink instead.`, contentType: 'text/plain' });
}
