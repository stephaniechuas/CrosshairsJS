import { createHash } from 'node:crypto';
import { scrubString, type GateOptions } from '@crosshairsjs/runtime';

/** The `crosshairs` option. Everything is optional; gate options pass straight through to `crosshairsGate`. */
export interface CrosshairsOptions extends Pick<GateOptions, 'mfe' | 'failOn' | 'allowFingerprints' | 'allowRules' | 'tolerate'> {
  /** Turn Crosshairs on in every page of the test. Default true. */
  activate?: boolean;
  /** `fail` fails the test on a finding, `report` only annotates it, `off` skips the gate. Default `fail`. */
  gate?: GateMode;
  /** Fail the test when no page has the Crosshairs runtime (for example an off build). Default false: a warning. */
  required?: boolean;
  /** When to attach the snapshot, incident and artifacts to the test report. Default `on-failure`. */
  attach?: AttachMode;
  /** Use the scenario id as the journey id, set before boot. Default false. */
  journeyFromScenario?: boolean;
  /** Overrides the run id worked out from CROSSHAIRS_RUN_ID or the CI variables. */
  runId?: string;
  /** How long teardown waits for each page's flush and read, in ms. Default 5000. */
  timeoutMs?: number;
  /** Largest attachment, in bytes. Larger ones are replaced by a short note. Default 1000000. */
  maxAttachmentBytes?: number;
  /** Path of a crosshairs.ignore.json whose active entries the gate allows (same file as `check --mfe`). Read once per test. */
  ignoreFile?: string;
}
export type GateMode = 'fail' | 'report' | 'off';
export type AttachMode = 'on-failure' | 'always' | 'never';

export interface ResolvedOptions {
  activate: boolean; gate: GateMode; required: boolean; attach: AttachMode; journeyFromScenario: boolean;
  runId: string | undefined; timeoutMs: number; maxAttachmentBytes: number; ignoreFile: string | undefined; gateOptions: GateOptions; warnings: string[];
}

const KNOWN = new Set(['activate', 'gate', 'required', 'attach', 'journeyFromScenario', 'runId', 'timeoutMs', 'maxAttachmentBytes', 'mfe', 'failOn', 'allowFingerprints', 'allowRules', 'tolerate', 'ignoreFile']);
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T, name: string, warnings: string[]): T => {
  if (v === undefined) return fallback;
  if (allowed.includes(v as T)) return v as T;
  warnings.push(`crosshairs.${name} must be one of ${allowed.join(', ')}; using ${fallback}`);
  return fallback;
};
const num = (v: unknown, fallback: number, name: string, warnings: string[]): number => {
  if (v === undefined) return fallback;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  warnings.push(`crosshairs.${name} must be a positive number; using ${fallback}`);
  return fallback;
};

/** Fills defaults. A bad value never throws: it falls back to the default and adds a warning. */
export function resolveOptions(o: CrosshairsOptions | undefined): ResolvedOptions {
  const warnings: string[] = [];
  const raw = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) warnings.push(`crosshairs.${k} is not an option; ignored`);
  const { mfe, failOn, allowFingerprints, allowRules, tolerate } = raw as CrosshairsOptions;
  return {
    activate: raw.activate !== false,
    gate: pick(raw.gate, ['fail', 'report', 'off'] as const, 'fail', 'gate', warnings),
    required: raw.required === true,
    attach: pick(raw.attach, ['on-failure', 'always', 'never'] as const, 'on-failure', 'attach', warnings),
    journeyFromScenario: raw.journeyFromScenario === true,
    runId: typeof raw.runId === 'string' && raw.runId.trim() ? raw.runId.trim() : undefined,
    timeoutMs: num(raw.timeoutMs, 5000, 'timeoutMs', warnings),
    maxAttachmentBytes: num(raw.maxAttachmentBytes, 1_000_000, 'maxAttachmentBytes', warnings),
    ignoreFile: typeof raw.ignoreFile === 'string' && raw.ignoreFile.trim() ? raw.ignoreFile : undefined,
    gateOptions: { mfe, failOn, allowFingerprints, allowRules, tolerate },
    warnings,
  };
}

/** CI variables that name one pipeline run, in the order they are tried. All workers and shards of a run share them. */
const CI_RUN_VARS: Array<[string, string?]> = [
  ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'], ['CI_PIPELINE_ID'], ['BUILDKITE_BUILD_ID'], ['CIRCLE_WORKFLOW_ID'],
  ['BUILD_BUILDID'], ['BITBUCKET_BUILD_NUMBER'], ['BUILD_TAG'], ['BUILD_ID'],
];

/**
 * The run id: the option, then CROSSHAIRS_RUN_ID, then the CI system's run variable, then `local-<date>-<pid>`, where
 * pid is the Playwright runner that started the workers and the date is the worker's start, so every worker of one
 * local run gets the same id.
 */
const WORKER_START = new Date(); // once per worker, so a local run that crosses midnight keeps one id
export function resolveRunId(env: NodeJS.ProcessEnv, option?: string, runnerPid = process.ppid, now = WORKER_START): string {
  if (option) return option;
  if (env.CROSSHAIRS_RUN_ID?.trim()) return env.CROSSHAIRS_RUN_ID.trim();
  for (const [v, attempt] of CI_RUN_VARS) {
    const id = env[v]?.trim();
    if (id) return attempt && env[attempt]?.trim() ? `${id}-${env[attempt]!.trim()}` : id;
  }
  return `local-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${runnerPid}`;
}

/** Same rule as the runtime's journey ids, so a scenario id can always be used as a journey. */
export const SCENARIO_ID = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,79}$/;
export const SCENARIO_ANNOTATION = 'crosshairs-scenario';

/**
 * The scenario id. An annotation `{ type: 'crosshairs-scenario', description }` wins when it is a valid id. Otherwise a
 * slug of the describe blocks and title (lowercase letters, digits and dashes, at most 60 characters) plus an 8-character
 * hash of the whole title path, file included, so two tests with the same title stay apart. The slug is made before the
 * runtime scrubs correlation values, so an email in a title can't turn into [REDACTED].
 */
export function scenarioIdFor(titlePath: readonly string[], annotations: ReadonlyArray<{ type: string; description?: string }> = []): { id: string; warning?: string } {
  const a = [...annotations].reverse().find((x) => x.type === SCENARIO_ANNOTATION);
  let warning: string | undefined;
  if (a) {
    // It must also survive the runtime's scrub of correlation values, or the stored id would differ from this one.
    if (a.description && SCENARIO_ID.test(a.description) && scrubString(a.description) === a.description) return { id: a.description };
    warning = `crosshairs-scenario annotation "${String(a.description ?? '').slice(0, 40)}" is not a valid id (letters, digits, _ . : @ / -, at most 80, nothing that looks like an email or a key); using the title`;
  }
  const [, ...rest] = titlePath; // titlePath[0] is the file
  const slug = (rest.length ? rest : titlePath).join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'test';
  const hash = createHash('sha1').update(titlePath.join(' > ')).digest('hex').slice(0, 8);
  return { id: `${slug}-${hash}`, ...(warning ? { warning } : {}) };
}

export interface CrosshairsTags {
  runId: string;
  scenarioId: string;
  attempt: number;
  project: string;
  /** The correlation keys set in every page. */
  correlation: Record<string, string>;
  /** Set when `journeyFromScenario` is on. */
  journeyId: string | null;
  /** Snapshots handed over before a session ended in this test: right before a logout, or as a page unloaded. Filled as the test runs; the gate reads them too. */
  beforeLogout: Array<{ reason: 'logout' | 'pagehide'; snapshot: unknown; incident: unknown; artifacts: unknown }>;
}

export function tagsFor(info: { titlePath: readonly string[]; annotations: ReadonlyArray<{ type: string; description?: string }>; retry: number; project: { name: string } }, o: ResolvedOptions, env: NodeJS.ProcessEnv = process.env): CrosshairsTags & { warning?: string } {
  const runId = resolveRunId(env, o.runId).slice(0, 80);
  const s = scenarioIdFor(info.titlePath, info.annotations);
  const correlation: Record<string, string> = { runId, scenarioId: s.id, attempt: String(info.retry) };
  if (info.project.name) correlation.project = info.project.name.slice(0, 80);
  return { runId, scenarioId: s.id, attempt: info.retry, project: info.project.name, correlation, journeyId: o.journeyFromScenario ? s.id : null, beforeLogout: [], ...(s.warning ? { warning: s.warning } : {}) };
}

/**
 * Runs in every page and frame before any page script (context.addInitScript). Turns Crosshairs on and queues the
 * correlation keys, so the first event of the session already carries them. If the collector is already there, it
 * calls it directly. Never throws.
 */
export function initScript(a: { activate: boolean; correlation: Record<string, string>; journeyId: string | null; withArtifacts?: boolean }): void {
  try {
    const w = window as any;
    if (a.activate) w.__CROSSHAIRS_PLAYWRIGHT__ = true;
    if (a.journeyId) w.__CROSSHAIRS_JOURNEY__ = a.journeyId;
    // Hand a session's last snapshot to the fixture before it ends: right before a logout rotates it, and when the
    // document unloads (a navigation or a logout that races one). The binding survives the page navigating away.
    const keep = (reason: 'logout' | 'pagehide') => {
      try {
        const c = w.__CROSSHAIRS__; const send = w.__crosshairsBeforeLogout__;
        if (!c || Array.isArray(c) || typeof c.snapshot !== 'function') return;
        // The rotation right after a logout clears the keys and journey: tag the new session again.
        if (reason === 'logout') Promise.resolve().then(() => { try { c.setCorrelation(a.correlation); if (a.journeyId) c.setJourney(a.journeyId); } catch { /* ignore */ } });
        if (typeof send !== 'function') return;
        const snapshot = c.snapshot();
        if (!snapshot || typeof snapshot.envelope !== 'object') return;
        send({ reason, snapshot, incident: c.incidentArtifact?.() ?? null, artifacts: a.withArtifacts === false ? null : c.exportArtifacts?.() ?? null });
      } catch { /* never break the logout */ }
    };
    const onLogout = () => keep('logout');
    // One listener per document, calling this script's latest `keep`.
    w.__crosshairsKeep__ = keep;
    if (!w.__crosshairsPagehide__) { try { w.addEventListener?.('pagehide', () => w.__crosshairsKeep__?.('pagehide')); w.__crosshairsPagehide__ = true; } catch { /* ignore */ } }
    const q = w.__CROSSHAIRS__;
    const entries = [['setCorrelation', a.correlation], ['onBeforeLogout', onLogout]];
    if (q === undefined) w.__CROSSHAIRS__ = entries;
    else if (Array.isArray(q)) q.push(...entries);
    else if (q && typeof q.setCorrelation === 'function') { q.setCorrelation(a.correlation); q.onBeforeLogout?.(onLogout); }
  } catch { /* never break the page */ }
}
