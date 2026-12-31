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
replay_parse_tap "$LOG" "$REPLAY_ROOT/baselines/switchboard-executor.json" executor "$REPLAY_NODE_EXIT"

CHECK_LOG=$REPLAY_DIR/logs/switchboard-executor-dispatch.json
set +e
(
  cd -- "$SWB" || exit 90
  node scripts/check-ward-deployment-dispatch.mjs
) >"$CHECK_LOG" 2>&1
EXIT_C=$?
set -e

replay_parse_dispatch "$CHECK_LOG" "$REPLAY_ROOT/baselines/switchboard-executor.json" dispatch "$EXIT_C"

replay_emit_and_exit switchboard-executor "$PIN_SWB" "$REPLAY_ROOT/baselines/switchboard-executor.json"
