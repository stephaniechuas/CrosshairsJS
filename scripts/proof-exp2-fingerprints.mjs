// Stage 1 proof matrix, Experiment 2: fingerprint stability and missing-stamp fallback, on the built runtime.
// Usage: node scripts/proof-exp2-fingerprints.mjs  (writes docs/proof/stage1/exp2.json, exits 1 on any failure)
import { writeFileSync, mkdirSync } from 'node:fs';
import { buildArtifact } from '../packages/runtime/dist/index.js';

const base = {
  card: 'yellow', rule: 'undeclared-write', resource: 'win::__checkoutDraft', seq: 7, t: 1, mfe: 'checkout-cart', ownerTeam: 'payments-ui',
  buildId: '2026.12.21-a8f3', offendingSymbol: 'checkout-cart::src/state/draftSync.ts#syncDraftToWindow', enclosingComponent: null, callingComponent: null,
  attributionConfidence: 'exact', offendingFile: 'src/state/draftSync.ts', offendingLine: 48, sinkKind: 'window.set', routeEpoch: 4, epoch: 2,
  approvalState: 'pending-review', policyVersion: 'pol_a', manifestVersion: '1.0.0',
};
const env = (sid, run, scen) => ({ sessionId: sid, journeyId: 'j', seq: 1, instance: {}, correlation: { runId: run, scenarioId: scen } });
const fp = (v, e = null) => buildArtifact(v, e).fingerprint;
const ref = fp(base, env('s-1', 'r1', 'sc1'));
const cases = [
  ['new session, tab, run and scenario', fp(base, env('s-2', 'r2', 'sc2')), true],
  ['new buildId (redeploy)', fp({ ...base, buildId: '2026.12.22-ffff' }), true],
  ['a different file (emitted chunk path, not the source path)', fp({ ...base, offendingFile: 'static/js/draftSync.9c1e2b7a.ts' }), false],
  ['hashed file name normalizes to the source path', fp({ ...base, offendingFile: 'src/state/draftSync.a8f3c1d2.ts' }), true],
  ['approval pending -> approved', fp({ ...base, approvalState: 'approved-partial', policyVersion: 'pol_b' }), true],
  ['card info -> yellow (governance)', fp({ ...base, card: 'info' }), true],
  ['line moved within its 10-line bucket', fp({ ...base, offendingLine: 41 }), true],
  ['line moved to another bucket', fp({ ...base, offendingLine: 61 }), false],
  ['different MFE', fp({ ...base, mfe: 'other' }), false],
];
const missing = buildArtifact({ ...base, offendingFile: null, offendingLine: null, offendingSymbol: null, sourceMapStatus: undefined }, null);
const degradedA = buildArtifact({ ...base, sourceMapStatus: 'partial-fleet', offendingLine: 3 }, null);
const degradedB = buildArtifact({ ...base, sourceMapStatus: 'partial-fleet', offendingLine: 900 }, null);
const rows = cases.map(([name, got, same]) => ({ name, expectSame: same, same: got === ref, ok: (got === ref) === same }));
rows.push({ name: 'missing stamp: unavailable, no file, line or symbol', ok: missing.fixLocation.sourceMapStatus === 'unavailable' && !missing.fixLocation.file && missing.fixLocation.line === null && missing.fixLocation.symbol === null });
rows.push({ name: 'degraded map: line excluded from fingerprint, stable across lines', ok: degradedA.fingerprint === degradedB.fingerprint && degradedA.fixLocation.line === null });
rows.push({ name: 'degraded never collides with resolved', ok: degradedA.fingerprint !== ref });
const out = { generatedAt: new Date().toISOString(), reference: ref, rows, passed: rows.filter((r) => r.ok).length, total: rows.length };
mkdirSync('docs/proof/stage1', { recursive: true });
writeFileSync('docs/proof/stage1/exp2.json', JSON.stringify(out, null, 2) + '\n');
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
console.log(`${out.passed}/${out.total} checks passed`);
process.exit(out.passed === out.total ? 0 : 1);
