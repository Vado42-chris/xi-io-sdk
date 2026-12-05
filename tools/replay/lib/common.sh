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

# Parse TAP (# pass / # fail and "not ok" names) from LOG into globals.
# REPLAY_TAP_SEEN is 1 only when a node:test summary line is present.
replay_parse_tap() {
  local log=$1
  REPLAY_PASS=0
  REPLAY_FAIL=0
  REPLAY_TAP_SEEN=0
  REPLAY_FAIL_NAMES=()
  if [ ! -s "$log" ]; then
    return 0
  fi
  if grep -qE '^# (pass|fail|tests) ' "$log"; then
    REPLAY_TAP_SEEN=1
  fi
  # node:test prints a trailing plan summary; take the last # pass / # fail.
  local p f
  p=$(awk '/^# pass / { v=$3 } END { print v+0 }' "$log")
  f=$(awk '/^# fail / { v=$3 } END { print v+0 }' "$log")
  REPLAY_PASS=$p
  REPLAY_FAIL=$f
  # Collect failed test titles (skip the diagnostic "not ok" in YAML if any).
  mapfile -t REPLAY_FAIL_NAMES < <(awk '
    /^not ok / {
      name=$0
      sub(/^not ok [0-9]+ - /, "", name)
      # Drop trailing "# time=..." annotations
      sub(/[ \t]+#.*/, "", name)
      print name
    }
  ' "$log")
}

# Compare fail names against a baseline JSON { "known_failures": ["..."] }.
# Sets REPLAY_NEW_FAILURES (array) and prints one JSON line, then exits 0/1.
replay_emit_and_exit() {
  local lane=$1 commit=$2 baseline=$3
  local nodever known new_json exitc
  nodever=$(node -v)
  known='[]'
  if [ -f "$baseline" ]; then
    known=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])).get("known_failures",[])))' "$baseline")
  fi
  new_json=$(python3 -c '
import json,sys
known=set(json.loads(sys.argv[1]))
fails=json.loads(sys.argv[2])
new=[n for n in fails if n not in known]
print(json.dumps(new, separators=(",", ":")))
' "$known" "$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "${REPLAY_FAIL_NAMES[@]+"${REPLAY_FAIL_NAMES[@]}"}")")
  # 0 tests, or no parseable # pass/# fail/# tests (those default to 0+0).
  local status="OK"
  if [ $((REPLAY_PASS + REPLAY_FAIL)) -eq 0 ]; then
    status="UNRUN"
  fi
  python3 -c '
import json,sys
out={
  "lane": sys.argv[1],
  "commit": sys.argv[2],
  "node": sys.argv[3],
  "passed": int(sys.argv[4]),
  "failed": int(sys.argv[5]),
  "new_failures": json.loads(sys.argv[6]),
  "status": sys.argv[7],
}
print(json.dumps(out, separators=(",", ":")))
sys.exit(0 if out["status"]=="OK" and not out["new_failures"] else 1)
' "$lane" "$commit" "$nodever" "$REPLAY_PASS" "$REPLAY_FAIL" "$new_json" "$status"
}

# Merge two TAP parses by summing pass/fail and concatenating fail names.
replay_add_tap() {
  local add_pass=$1 add_fail=$2
  shift 2
  REPLAY_PASS=$((REPLAY_PASS + add_pass))
  REPLAY_FAIL=$((REPLAY_FAIL + add_fail))
  if [ $# -gt 0 ]; then
    REPLAY_FAIL_NAMES+=("$@")
  fi
}
