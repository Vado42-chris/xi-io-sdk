#!/usr/bin/env bash
# Shared helpers for tools/replay lane scripts. No AI. No live deploys.
# A disposable work dir MUST be supplied by the caller and must not sit on
# the OS root filesystem unless --allow-root is passed (box /workspace is a
# separate volume and is fine without that flag).

set -euo pipefail

REPLAY_LIB_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPLAY_ROOT=$(CDPATH= cd -- "$REPLAY_LIB_DIR/.." && pwd)

die() { printf '%s\n' "replay: $*" >&2; exit 2; }

usage_dir() {
  cat >&2 <<'U'
Usage: <lane-script> --dir PATH [--allow-root]

  --dir PATH      Caller-supplied disposable directory (required). Clones and
                  fixtures are written only under this path.
  --allow-root    Permit PATH when it lives on the OS root filesystem.
                  Do not use this on Aries or Loki. On those hosts pass a
                  platter path instead:
                    Aries: /media/chrishallberg/Storage 22/xiio-work/<lane>
                           (Storage 22 only. Storage 1 is reserved for case
                           custody. Storage 11 and xiio-bins-custod are refused.)
                    Loki:  /home/chrishallberg/drives/big2/xiio-work/
                           or the fresh-install tree
                           /home/chrishallberg/drives/big1/Xibalba-Projects/xi-io_framework_dec_05_2026/
                  Never use Loki /home/chrishallberg/drives/big2/00_web/.
U
}

# Resolve --dir / --allow-root / a bare positional path.
replay_parse_args() {
  REPLAY_DIR=""
  REPLAY_ALLOW_ROOT=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --dir)
        [ $# -ge 2 ] || die "--dir needs a path"
        REPLAY_DIR=$2
        shift 2
        ;;
      --allow-root)
        REPLAY_ALLOW_ROOT=1
        shift
        ;;
      -h|--help)
        usage_dir
        exit 0
        ;;
      --)
        shift
        break
        ;;
      -*)
        die "unknown flag: $1"
        ;;
      *)
        if [ -z "$REPLAY_DIR" ]; then
          REPLAY_DIR=$1
          shift
        else
          die "unexpected argument: $1"
        fi
        ;;
    esac
  done
  [ -n "$REPLAY_DIR" ] || { usage_dir; die "a disposable --dir is required (no implicit /tmp or home path)"; }
}

# True if PATH (or its nearest existing parent) is on the same device as /.
replay_on_root_fs() {
  local path=$1 probe=$1 root_src path_src
  while [ ! -e "$probe" ]; do
    [ "$probe" = "/" ] && break
    probe=$(dirname -- "$probe")
  done
  root_src=$(df -P / | awk 'NR==2 { print $1 }')
  path_src=$(df -P "$probe" | awk 'NR==2 { print $1 }')
  [ -n "$root_src" ] && [ "$root_src" = "$path_src" ]
}

# True if PATH is PREFIX or a descendant (PREFIX may contain spaces).
replay_path_under() {
  local path=$1 prefix=$2
  case "$path" in
    "$prefix"|"$prefix"/*) return 0 ;;
  esac
  return 1
}

replay_require_platter_dir() {
  local dir=$1
  local resolved
  resolved=$(realpath -m -- "$dir")
  case "$resolved" in
    */00_web|*/00_web/*)
      die "refusing Loki live web root ($resolved). Use /home/chrishallberg/drives/big2/xiio-work/ or /home/chrishallberg/drives/big1/Xibalba-Projects/xi-io_framework_dec_05_2026/ instead."
      ;;
  esac
  if replay_path_under "$resolved" "/media/chrishallberg/Storage 11"; then
    die "refusing Aries Storage 11 ($resolved). Software and replay work goes on /media/chrishallberg/Storage 22/xiio-work/<lane>. Storage 1 is reserved for case custody."
  fi
  case "$resolved" in
    */xiio-bins-custod|*/xiio-bins-custod/*)
      die "refusing the xiio-bins-custod custody volume ($resolved). Software and replay work goes on /media/chrishallberg/Storage 22/xiio-work/<lane>."
      ;;
  esac
  if replay_on_root_fs "$resolved"; then
    if [ "$REPLAY_ALLOW_ROOT" -eq 1 ]; then
      printf 'replay: WARNING: %s is on the OS root filesystem (--allow-root set)\n' "$resolved" >&2
    else
      die "refusing to write clones or fixtures on the OS root filesystem ($resolved). Pass a platter path as --dir, or --allow-root only on a non-host box volume such as /workspace."
    fi
  fi
  mkdir -p -- "$resolved"
  REPLAY_DIR=$resolved
  replay_redirect_temp
}

# Send tool caches and os.tmpdir() under --dir, never the OS home or /tmp root.
replay_redirect_temp() {
  export TMPDIR="$REPLAY_DIR/tmp"
  export npm_config_cache="$REPLAY_DIR/cache/npm"
  export XDG_CACHE_HOME="$REPLAY_DIR/cache/xdg"
  export PLAYWRIGHT_BROWSERS_PATH="$REPLAY_DIR/cache/playwright"
  export PIP_CACHE_DIR="$REPLAY_DIR/cache/pip"
  mkdir -p -- "$TMPDIR" "$npm_config_cache" "$XDG_CACHE_HOME" "$PLAYWRIGHT_BROWSERS_PATH" "$PIP_CACHE_DIR"
}

# Shallow-fetch an exact commit into DEST. Verifies HEAD matches SHA.
replay_clone_pin() {
  local url=$1 sha=$2 dest=$3
  local actual
  mkdir -p -- "$dest"
  if [ ! -d "$dest/.git" ]; then
    git init --quiet "$dest"
    git -C "$dest" remote add origin "$url"
  fi
  git -C "$dest" fetch --quiet --depth 1 origin "$sha"
  git -C "$dest" checkout --quiet --detach FETCH_HEAD
  # A shallow fetch of a long SHA may store the abbreviated object; compare prefix.
  actual=$(git -C "$dest" rev-parse HEAD)
  case "$actual" in
    "$sha"*) ;;
    *)
      # If the remote advertised a different tip, fail closed.
      die "clone of $url did not land on $sha (got $actual)"
      ;;
  esac
  printf 'replay: checked out %s @ %s -> %s\n' "$url" "$actual" "$dest" >&2
}

replay_apply_patch() {
  local dest=$1 patch=$2
  git -C "$dest" apply --check "$patch"
  git -C "$dest" apply "$patch"
  printf 'replay: applied %s in %s\n' "$patch" "$dest" >&2
}

# Run node --test with TAP on stdout+stderr captured to LOG. Does not exit on test fail.
# Remaining args are node argv (flags and test files). CWD is the first arg.
replay_run_node_tests() {
  local cwd=$1 log=$2
  shift 2
  mkdir -p -- "$(dirname -- "$log")"
  set +e
  (
    cd -- "$cwd" || exit 90
    node --test-reporter=tap "$@"
  ) >"$log" 2>&1
  REPLAY_NODE_EXIT=$?
  set -e
  return 0
}

# Record each child independently; a successful sibling cannot hide an absent,
# partial or failed child. The expected suites come from the existing pinned
# baseline, not from the observed output.
REPLAY_RECEIPTS=()
replay_parse_tap() {
  local log=$1 baseline=$2 child=$3 exit_code=$4 row
  row=$(python3 - "$log" "$baseline" "$child" "$exit_code" <<'PY'
import json, re, sys
from pathlib import Path
log, baseline, child, code = sys.argv[1:]
expected = json.loads(Path(baseline).read_text())["expected_suites"][child]
assert type(expected) is int and expected > 0
code = int(code)
text = Path(log).read_text() if Path(log).is_file() else ""
fields = ("tests", "pass", "fail", "cancelled", "skipped", "todo")
matches = {k: re.findall(r"^# "+k+r" ([0-9]+)$", text, re.M) for k in fields}
counts = {k: int(v[0]) if len(v)==1 else None for k,v in matches.items()}
passed, failed = counts["pass"] or 0, counts["fail"] or 0
names = [re.split(r"\s+#", m, 1)[0] for m in
         re.findall(r"^\s*not ok [0-9]+ - ([^\n]+)$", text, re.M)]
if not text.strip() or (counts["tests"] == 0 and passed == failed == 0):
    status="UNRUN"
elif (any(v is None for v in counts.values()) or counts["tests"] != expected
      or passed+failed != expected or any(counts[k] != 0 for k in ("cancelled","skipped","todo"))
      or len(names)!=failed or len(set(names))!=len(names)
      or code != (1 if failed else 0)):
    status="INVALID_RECEIPT"
else:
    status="OK"
print(json.dumps(dict(child=child, expected=expected, observed=counts["tests"],
    passed=passed, failed=failed, failure_names=names, exit_code=code, status=status)))
PY
)
  REPLAY_RECEIPTS+=("$row")
}

# The existing dispatcher emits a distinct typed, no-effect JSON receipt.
replay_parse_dispatch() {
  local log=$1 baseline=$2 child=$3 exit_code=$4 row
  row=$(python3 - "$log" "$baseline" "$child" "$exit_code" <<'PY'
import json, sys
from pathlib import Path
log, baseline, child, code = sys.argv[1:]
expected = json.loads(Path(baseline).read_text())["expected_suites"][child]
assert type(expected) is int and expected > 0
code=int(code)
try:
    d=json.loads(Path(log).read_text())
except (OSError, ValueError):
    d=None
valid = (isinstance(d,dict) and d.get("schema")=="xiio.switchboard.ward-deployment-dispatch-check/v1"
    and type(d.get("checks")) is int and d["checks"]==expected
    and type(d.get("code_failure")) is int and d["code_failure"]==0 and code==0
    and d.get("mock_deps") is True and d.get("real_deploy") is False
    and d.get("level9") is False and d.get("original_work_apply_return") is False)
print(json.dumps(dict(child=child, expected=expected,
    observed=d.get("checks") if isinstance(d,dict) else None,
    passed=expected if valid else 0,
    failed=d["code_failure"] if isinstance(d,dict) and type(d.get("code_failure")) is int and d["code_failure"]>0 else 0,
    failure_names=[],
    exit_code=code, status="OK" if valid else "INVALID_RECEIPT")))
PY
)
  REPLAY_RECEIPTS+=("$row")
}

# Compare completed named failures against the existing pinned baseline. The
# entire child denominator must exist before any result can be accepted.
replay_emit_and_exit() {
  local lane=$1 commit=$2 baseline=$3
  python3 - "$lane" "$commit" "$(node -v)" "$baseline" "${REPLAY_RECEIPTS[@]}" <<'PY'
import json,sys
from pathlib import Path
lane,commit,node,baseline,*rows=sys.argv[1:]
b=json.loads(Path(baseline).read_text())
children=b["expected_suites"]
receipts=[json.loads(row) for row in rows]
observed=[r["child"] for r in receipts]
passed=sum(r["passed"] for r in receipts)
failed=sum(r["failed"] for r in receipts)
known=set(b["known_failures"])
new=[n for r in receipts for n in r["failure_names"] if n not in known]
complete=(b["lane"]==lane and b["commit"]==commit and len(observed)==len(set(observed))
          and set(observed)==set(children)
          and all(r["expected"]==children[r["child"]] for r in receipts))
if not complete:
    status="INVALID_RECEIPT"
elif all(r["status"]=="UNRUN" for r in receipts):
    status="UNRUN"
elif any(r["status"]!="OK" for r in receipts):
    status="INVALID_RECEIPT"
elif new:
    status="FAIL"
elif failed:
    status="KNOWN_FAILURES"
else:
    status="OK"
out=dict(lane=lane,commit=commit,node=node,passed=passed,failed=failed,
         new_failures=new,status=status,suites=receipts)
print(json.dumps(out,separators=(",",":")))
sys.exit(0 if status in ("OK","KNOWN_FAILURES") else 1)
PY
}
