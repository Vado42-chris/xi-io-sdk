#!/usr/bin/env bash
# Lane: switchboard-executor
# Pin: Switchboard 7bb6feaa5bb2d2eee90024ef49f20c213dc49f79 plus vendored cold-start patch
#      (sha256 04caa71df1d8004313c1fa3fc9a6b35db776ea4183efe9a6e8cde103ec1832b0,
#       from Drive folder 1QqK02QC-Rwb7i5uFk3lbVE9aYSR_ziwO).
# Suites: 18 node:test cases + 22 dispatcher checks. No LIVE bind, no executor install.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/lib/common.sh"

PIN_SWB=7bb6feaa5bb2d2eee90024ef49f20c213dc49f79
URL_SWB=https://github.com/Vado42-chris/xi-io-Switchboard.git
PATCH=$REPLAY_ROOT/patches/switchboard-coldstart.patch
EXPECT_PATCH_SHA=04caa71df1d8004313c1fa3fc9a6b35db776ea4183efe9a6e8cde103ec1832b0

replay_parse_args "$@"
replay_require_platter_dir "$REPLAY_DIR"

got=$(sha256sum -- "$PATCH" | awk '{ print $1 }')
[ "$got" = "$EXPECT_PATCH_SHA" ] || die "cold-start patch sha256 mismatch (got $got)"

SWB=$REPLAY_DIR/switchboard
replay_clone_pin "$URL_SWB" "$PIN_SWB" "$SWB"
replay_apply_patch "$SWB" "$PATCH"

LOG=$REPLAY_DIR/logs/switchboard-executor.tap
replay_run_node_tests "$SWB" "$LOG" \
  --test tests/ward-deployment-pre-effect.test.mjs
replay_parse_tap "$LOG"
PASS_T=$REPLAY_PASS FAIL_T=$REPLAY_FAIL
NAMES_T=("${REPLAY_FAIL_NAMES[@]+"${REPLAY_FAIL_NAMES[@]}"}")
EXIT_T=${REPLAY_NODE_EXIT:-0}

CHECK_LOG=$REPLAY_DIR/logs/switchboard-executor-dispatch.json
set +e
(
  cd -- "$SWB" || exit 90
  node scripts/check-ward-deployment-dispatch.mjs
) >"$CHECK_LOG" 2>&1
EXIT_C=$?
set -e

CHECK_PASS=0
CHECK_FAIL=0
CHECK_NAMES=()
if python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$CHECK_LOG" 2>/dev/null; then
  read -r CHECK_PASS CHECK_FAIL < <(python3 -c '
import json,sys
d=json.load(open(sys.argv[1]))
total=int(d.get("checks") or 0)
fail=int(d.get("code_failure") or 0)
print(total-fail, fail)
' "$CHECK_LOG")
  if [ "$CHECK_FAIL" -ne 0 ] || [ "$EXIT_C" -ne 0 ]; then
    CHECK_NAMES+=("check-ward-deployment-dispatch")
    if [ "$CHECK_FAIL" -eq 0 ]; then CHECK_FAIL=1; CHECK_PASS=$((CHECK_PASS > 0 ? CHECK_PASS - 1 : 0)); fi
  fi
else
  CHECK_FAIL=1
  CHECK_NAMES+=("check-ward-deployment-dispatch: no JSON receipt (exit $EXIT_C)")
fi

REPLAY_PASS=0
REPLAY_FAIL=0
REPLAY_FAIL_NAMES=()
replay_add_tap "$PASS_T" "$FAIL_T" "${NAMES_T[@]+"${NAMES_T[@]}"}"
replay_add_tap "$CHECK_PASS" "$CHECK_FAIL" "${CHECK_NAMES[@]+"${CHECK_NAMES[@]}"}"

if [ "$REPLAY_PASS" -eq 0 ] && [ "$REPLAY_FAIL" -eq 0 ] && [ "$EXIT_T" -ne 0 ]; then
  REPLAY_FAIL=1
  REPLAY_FAIL_NAMES+=("switchboard-executor: node exited $EXIT_T with no TAP summary")
fi
replay_emit_and_exit switchboard-executor "$PIN_SWB" "$REPLAY_ROOT/baselines/switchboard-executor.json"
