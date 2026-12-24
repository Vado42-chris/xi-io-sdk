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
replay_parse_tap "$LOG"
set +e
out=$(replay_emit_and_exit dataforge 8b245c14e8732ac9e55c314e93402cd3447850a9 "$BASE")
ec=$?
set -e
assert_unrun empty-log "$out" "$ec"

# Explicit 0 tests
printf '%s\n' 'TAP version 13' '1..0' '# tests 0' '# pass 0' '# fail 0' > "$LOG"
replay_parse_tap "$LOG"
set +e
out=$(replay_emit_and_exit dataforge 8b245c14e8732ac9e55c314e93402cd3447850a9 "$BASE")
ec=$?
set -e
assert_unrun explicit-zero "$out" "$ec"
