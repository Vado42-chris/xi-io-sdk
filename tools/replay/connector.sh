#!/usr/bin/env bash
# Lane: connector
# Pins: Switchboard feat/iba49-chatgpt-oauth 15c7afc27641fb17cb1b1194c4c197e00d2d92a2
#       Ward feat/iba53-file-drop-admission 260022ec50f223f26e96aea6a44e9caada89a662 as sibling ward-src
# Suites: OAuth 6, ward-admission 4, registration 5, file-drop 5, MCP 17, custody 5; Ward 40.
# Setup fix only (not a new test): mkdir EVIDENCE_DIR / CUSTODY / OTHERVOL in the disposable dir.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/lib/common.sh"

PIN_SWB=15c7afc27641fb17cb1b1194c4c197e00d2d92a2
PIN_WARD=260022ec50f223f26e96aea6a44e9caada89a662
URL_SWB=https://github.com/Vado42-chris/xi-io-Switchboard.git
URL_WARD=https://github.com/Vado42-chris/xi-io-ward.git

replay_parse_args "$@"
replay_require_platter_dir "$REPLAY_DIR"

# Tests import ../../ward-src from Switchboard tests/, so ward-src must be a sibling.
SWB=$REPLAY_DIR/switchboard
WARD=$REPLAY_DIR/ward-src
replay_clone_pin "$URL_SWB" "$PIN_SWB" "$SWB"
replay_clone_pin "$URL_WARD" "$PIN_WARD" "$WARD"

export EVIDENCE_DIR=$REPLAY_DIR/evidence
export CUSTODY=$REPLAY_DIR/custody
export OTHERVOL=$REPLAY_DIR/othervol
mkdir -p -- "$EVIDENCE_DIR" "$CUSTODY" "$OTHERVOL"

LOG1=$REPLAY_DIR/logs/connector-switchboard.tap
replay_run_node_tests "$SWB" "$LOG1" \
  --experimental-strip-types --experimental-sqlite --no-warnings --test \
  tests/oauth-connector.e2e.test.mjs \
  tests/ward-admission.e2e.test.mjs \
  tests/device-registration.e2e.test.mjs \
  tests/device-file-drop.e2e.test.mjs \
  tests/device-mcp.test.mjs \
  tests/device-broker-requester-custody.test.mjs
replay_parse_tap "$LOG1"
PASS1=$REPLAY_PASS FAIL1=$REPLAY_FAIL
NAMES1=("${REPLAY_FAIL_NAMES[@]+"${REPLAY_FAIL_NAMES[@]}"}")
EXIT1=${REPLAY_NODE_EXIT:-0}

LOG2=$REPLAY_DIR/logs/connector-ward.tap
replay_run_node_tests "$WARD" "$LOG2" \
  --experimental-strip-types --experimental-sqlite --no-warnings --test \
  test/custody-drop-destination.test.mjs \
  test/admission/file-drop-admission.test.mjs \
  test/admission/producer-candidate.test.mjs
replay_parse_tap "$LOG2"
PASS2=$REPLAY_PASS FAIL2=$REPLAY_FAIL
NAMES2=("${REPLAY_FAIL_NAMES[@]+"${REPLAY_FAIL_NAMES[@]}"}")
EXIT2=${REPLAY_NODE_EXIT:-0}

REPLAY_PASS=0
REPLAY_FAIL=0
REPLAY_FAIL_NAMES=()
replay_add_tap "$PASS1" "$FAIL1" "${NAMES1[@]+"${NAMES1[@]}"}"
replay_add_tap "$PASS2" "$FAIL2" "${NAMES2[@]+"${NAMES2[@]}"}"

if [ "$REPLAY_PASS" -eq 0 ] && [ "$REPLAY_FAIL" -eq 0 ] && { [ "$EXIT1" -ne 0 ] || [ "$EXIT2" -ne 0 ]; }; then
  REPLAY_FAIL=1
  REPLAY_FAIL_NAMES+=("connector: node exited swb=$EXIT1 ward=$EXIT2 with no TAP summary")
fi
replay_emit_and_exit connector "$PIN_SWB" "$REPLAY_ROOT/baselines/connector.json"
