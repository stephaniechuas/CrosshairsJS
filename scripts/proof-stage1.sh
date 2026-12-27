#!/usr/bin/env bash
# Regenerates every Stage 1 proof-matrix output into docs/proof/stage1/ (raw command output, one file per gate).
# Usage: bash scripts/proof-stage1.sh   (needs Chromium for Playwright: PLAYWRIGHT_BROWSERS_PATH if not default)
#        SKIP_BROWSER=1 bash scripts/proof-stage1.sh   (no Chromium: re-runs the other gates, keeps the browser outputs)
set -u
export FORCE_COLOR=0 NO_COLOR=1
cd "$(dirname "$0")/.."
OUT=docs/proof/stage1
mkdirp() { mkdir -p "$OUT"; }; mkdirp
run() { # run <file> <command...>: tee raw output, record the exit code at the end
  local name="$1" f="$OUT/$1"; shift
  # SKIP_BROWSER=1 (no Chromium on this machine): browser gates keep their last recorded output, stamped with its commit.
  if [ "${SKIP_BROWSER:-0}" = 1 ] && [[ "$name" =~ ^(4|5|6|8)- ]]; then echo "$name: skipped (SKIP_BROWSER=1), kept $(sed -n 2p "$f" 2>/dev/null)"; return; fi
  { echo "\$ $*"; echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ) · node $(node -v) · $(git rev-parse --short HEAD)"; "$@" 2>&1; echo "# exit code $?"; } > "$f"
  echo "$name: $(tail -n 1 "$f")"
}
# The packages import each other's built types, so typecheck after a quiet build. Gate 2 shows the build output.
run 1-typecheck.txt bash -ec 'pnpm -s build >/dev/null 2>&1 || true; for p in packages/*; do echo "== $p"; (cd "$p" && npx tsc --noEmit -p . && echo "tsc --noEmit: 0 errors"); done; echo "== examples/mf-sandbox"; (cd examples/mf-sandbox && npx tsc --noEmit -p . && echo "tsc --noEmit: 0 errors")'
run 2-build.txt bash -c 'pnpm build && pnpm sandbox:build'
run 3-unit-and-invariants.txt npx vitest run
run 4-playwright-sit-and-gating.txt bash -c 'cd examples/mf-sandbox && npx playwright test --project=gating --project=sit'
run 5-playwright-crosshairs-off.txt bash -c 'cd examples/mf-sandbox && npx playwright test -c playwright.off.config.ts'
run 6-experiment-1.txt bash -c 'cd examples/mf-sandbox && STAGE1_EXPERIMENTS=1 npx playwright test --project=tools tests/tools/stage1-experiments.spec.ts && cat ../../docs/proof/stage1/metrics.json'
run 7-experiment-2.txt node scripts/proof-exp2-fingerprints.mjs
run 8-bundle-gzip.txt node -e '
const m=require("./docs/proof/stage1/metrics.json").bundle; const t=(o)=>Object.values(o).reduce((a,b)=>a+b,0);
for (const a of Object.keys(m.sit)) console.log(a.padEnd(16), "sit", String(m.sit[a]).padStart(7), "off", String(m.off[a]).padStart(7), "delta", String(m.sit[a]-m.off[a]).padStart(6), "bytes gzip");
console.log("total delta", t(m.sit)-t(m.off), "bytes gzip (", m.deltaKiB, "KiB ); runtime dependencies:", JSON.stringify(m.runtimeDependencies));'

# Fail when any gate failed, so CI and callers see it.
failed=0
for f in "$OUT"/[0-9]-*.txt; do [ "$(tail -n 1 "$f")" = "# exit code 0" ] || { echo "FAILED: $(basename "$f")"; tail -n 120 "$f" | sed "s/^/    /"; failed=1; }; done
exit $failed
