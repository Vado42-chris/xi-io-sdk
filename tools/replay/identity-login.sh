#!/usr/bin/env bash
# Lane: identity-login
# Pins: xi-io.net feat/iba50-xiio-web-login 996a7af66d4c01221ebeb3052b31d1949591aa26
# Suites (existing commands only): web-login 10, identity e2e 16, account-entry 3.
# Qualification used the installed alpha.3-iba38 oath+ward payload (read-only) plus
# software passkeys; no real keyring. Prefer XIIO_OATH_ROOT / XIIO_WARD_ROOT when
# pointing at that payload. Otherwise this script clones Switchboard + Ward into
# the disposable dir as a fallback (may need npm for @simplewebauthn/server).
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/lib/common.sh"

PIN_NET=996a7af66d4c01221ebeb3052b31d1949591aa26
# Fallback oath/ward pins when env roots are unset (not the installed alpha.3 payload).
PIN_OATH=7bb6feaa5bb2d2eee90024ef49f20c213dc49f79
PIN_WARD=260022ec50f223f26e96aea6a44e9caada89a662
URL_NET=https://github.com/Vado42-chris/xi-io.net.git
URL_OATH=https://github.com/Vado42-chris/xi-io-Switchboard.git
URL_WARD=https://github.com/Vado42-chris/xi-io-ward.git

replay_parse_args "$@"
replay_require_platter_dir "$REPLAY_DIR"

SRC=$REPLAY_DIR/xi-io.net
replay_clone_pin "$URL_NET" "$PIN_NET" "$SRC"

if [ -z "${XIIO_OATH_ROOT:-}" ]; then
  export XIIO_OATH_ROOT=$REPLAY_DIR/oath
  replay_clone_pin "$URL_OATH" "$PIN_OATH" "$XIIO_OATH_ROOT"
  if [ ! -d "$XIIO_OATH_ROOT/node_modules/@simplewebauthn/server" ]; then
    printf 'replay: installing @simplewebauthn/server only (no full Switchboard npm install)\n' >&2
    (cd "$XIIO_OATH_ROOT" && npm install --omit=dev --no-fund --no-audit @simplewebauthn/server@14.1.0) >&2
  fi
fi
if [ -z "${XIIO_WARD_ROOT:-}" ]; then
  export XIIO_WARD_ROOT=$REPLAY_DIR/ward
  replay_clone_pin "$URL_WARD" "$PIN_WARD" "$XIIO_WARD_ROOT"
fi

LOG=$REPLAY_DIR/logs/identity-login.tap
replay_run_node_tests "$SRC" "$LOG" \
  --experimental-strip-types --experimental-sqlite --no-warnings --test \
  scripts/test-identity-web-sign-in.mjs \
  scripts/test-identity-server-e2e.mjs \
  scripts/test-identity-account-entry.mjs
replay_parse_tap "$LOG"
# If node never printed a TAP plan, treat a non-zero run as a hard failure.
if [ "$REPLAY_PASS" -eq 0 ] && [ "$REPLAY_FAIL" -eq 0 ] && [ "${REPLAY_NODE_EXIT:-0}" -ne 0 ]; then
  REPLAY_FAIL=1
  REPLAY_FAIL_NAMES+=("identity-login: node exited ${REPLAY_NODE_EXIT} with no TAP summary (see $LOG)")
fi
replay_emit_and_exit identity-login "$PIN_NET" "$REPLAY_ROOT/baselines/identity-login.json"
