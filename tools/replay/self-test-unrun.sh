#!/usr/bin/env bash
# Tiny packaging self-test: a 0-test / unparseable run must be UNRUN, not green.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/lib/common.sh"

BASE="$REPLAY_ROOT/baselines/dataforge.json"
assert_unrun() {
  local label=$1 out=$2 ec=$3
  python3 -c '
import json,sys
label, raw, ec = sys.argv[1], sys.argv[2], int(sys.argv[3])
d=json.loads(raw)
ok = d.get("status")=="UNRUN" and d.get("passed")==0 and d.get("failed")==0 and ec!=0
print("self-test-unrun:", label, "ok" if ok else "FAIL", "exit="+str(ec), raw)
sys.exit(0 if ok else 1)
' "$label" "$out" "$ec"
}

LOG=$(mktemp)
trap 'rm -f "$LOG"' EXIT

# No parseable count
: > "$LOG"
REPLAY_RECEIPTS=()
replay_parse_tap "$LOG" "$BASE" dataforge 0
set +e
out=$(replay_emit_and_exit dataforge 8b245c14e8732ac9e55c314e93402cd3447850a9 "$BASE")
ec=$?
set -e
assert_unrun empty-log "$out" "$ec"

# Explicit 0 tests
printf '%s\n' 'TAP version 13' '1..0' '# tests 0' '# pass 0' '# fail 0' > "$LOG"
REPLAY_RECEIPTS=()
replay_parse_tap "$LOG" "$BASE" dataforge 0
set +e
out=$(replay_emit_and_exit dataforge 8b245c14e8732ac9e55c314e93402cd3447850a9 "$BASE")
ec=$?
set -e
assert_unrun explicit-zero "$out" "$ec"

# Preserve every registered child even when its sibling passes.
receipt() {
  local label=$1 expected=$2 code=$3
  set +e
  out=$(replay_emit_and_exit dataforge 8b245c14e8732ac9e55c314e93402cd3447850a9 "$BASE")
  ec=$?
  set -e
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["status"]==sys.argv[2] and int(sys.argv[3])==int(sys.argv[4]); print("self-test-receipt:",sys.argv[5],"ok",d["status"],d["passed"],d["failed"])' "$out" "$expected" "$ec" "$code" "$label"
}
summary() {
  printf '%s\n' 'TAP version 13' "1..$1" "# tests $1" '# suites 0' "# pass $2" "# fail $3" "# cancelled $4" '# skipped 0' '# todo 0' > "$LOG"
}
REPLAY_RECEIPTS=()
printf '%s\n' '# pass 1' > "$LOG"
replay_parse_tap "$LOG" "$BASE" dataforge 0
receipt partial INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 10 10 0 0
replay_parse_tap "$LOG" "$BASE" dataforge 2
receipt failed-process INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 10 9 1 0
replay_parse_tap "$LOG" "$BASE" dataforge 1
receipt unnamed-failure INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 10 9 0 1
replay_parse_tap "$LOG" "$BASE" dataforge 1
receipt cancelled INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 1 1 0 0
replay_parse_tap "$LOG" "$BASE" dataforge 0
receipt incomplete-denominator INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 10 10 0 0
replay_parse_tap "$LOG" "$BASE" dataforge 0
receipt exact-positive OK 0

# All counts below are inert parser fixtures, not executed product checks.
generic_receipt() {
  local label=$1 lane=$2 commit=$3 baseline=$4 expected=$5 code=$6
  set +e
  out=$(replay_emit_and_exit "$lane" "$commit" "$baseline")
  ec=$?
  set -e
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["status"]==sys.argv[2] and int(sys.argv[3])==int(sys.argv[4]); print("self-test-receipt:",sys.argv[5],"ok",d["status"],len(d["suites"]))' "$out" "$expected" "$ec" "$code" "$label"
}
REPLAY_RECEIPTS=()
summary 10 9 1 0
printf '%s\n' 'not ok 10 - fixture failing assertion' >> "$LOG"
replay_parse_tap "$LOG" "$BASE" dataforge 1
receipt named-new-failure FAIL 1
REPLAY_RECEIPTS=()
summary 10 10 0 0
replay_parse_tap "$LOG" "$BASE" dataforge 0
replay_parse_tap "$LOG" "$BASE" dataforge 0
receipt duplicate-child INVALID_RECEIPT 1

CBASE="$REPLAY_ROOT/baselines/connector.json"
CPIN=15c7afc27641fb17cb1b1194c4c197e00d2d92a2
REPLAY_RECEIPTS=()
summary 42 42 0 0
replay_parse_tap "$LOG" "$CBASE" switchboard 0
generic_receipt missing-sibling connector "$CPIN" "$CBASE" INVALID_RECEIPT 1
: > "$LOG"
replay_parse_tap "$LOG" "$CBASE" ward 1
generic_receipt unrun-sibling connector "$CPIN" "$CBASE" INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 42 42 0 0
replay_parse_tap "$LOG" "$CBASE" switchboard 0
summary 40 40 0 0
replay_parse_tap "$LOG" "$CBASE" ward 0
generic_receipt both-siblings connector "$CPIN" "$CBASE" OK 0

EBASE="$REPLAY_ROOT/baselines/switchboard-executor.json"
EPIN=7bb6feaa5bb2d2eee90024ef49f20c213dc49f79
REPLAY_RECEIPTS=()
summary 18 18 0 0
replay_parse_tap "$LOG" "$EBASE" executor 0
printf '%s\n' '{"checks":22,"code_failure":0}' > "$LOG"
replay_parse_dispatch "$LOG" "$EBASE" dispatch 0
generic_receipt untyped-dispatch switchboard-executor "$EPIN" "$EBASE" INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 18 18 0 0
replay_parse_tap "$LOG" "$EBASE" executor 0
printf '%s\n' '{"schema":"xiio.switchboard.ward-deployment-dispatch-check/v1","checks":22,"code_failure":0,"mock_deps":true,"real_deploy":false,"level9":false,"original_work_apply_return":false}' > "$LOG"
replay_parse_dispatch "$LOG" "$EBASE" dispatch 2
generic_receipt failed-dispatch-process switchboard-executor "$EPIN" "$EBASE" INVALID_RECEIPT 1
REPLAY_RECEIPTS=()
summary 18 18 0 0
replay_parse_tap "$LOG" "$EBASE" executor 0
printf '%s\n' '{"schema":"xiio.switchboard.ward-deployment-dispatch-check/v1","checks":22,"code_failure":0,"mock_deps":true,"real_deploy":false,"level9":false,"original_work_apply_return":false}' > "$LOG"
replay_parse_dispatch "$LOG" "$EBASE" dispatch 0
generic_receipt exact-dispatch switchboard-executor "$EPIN" "$EBASE" OK 0
