#!/usr/bin/env bash
# Lane: dataforge
# Pin: xi-io-sdk feat/iba51-dataforge-schemas 8b245c14e8732ac9e55c314e93402cd3447850a9
# Suite: node --test packages/dataforge-schemas/test/dataforge-ingest.test.mjs (10).
# Synthetic fixtures only. Does not ingest real records or touch installed ~/.local xiio.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/lib/common.sh"

PIN_SDK=8b245c14e8732ac9e55c314e93402cd3447850a9
URL_SDK=https://github.com/Vado42-chris/xi-io-sdk.git

replay_parse_args "$@"
replay_require_platter_dir "$REPLAY_DIR"

SRC=$REPLAY_DIR/xi-io-sdk
replay_clone_pin "$URL_SDK" "$PIN_SDK" "$SRC"

LOG=$REPLAY_DIR/logs/dataforge.tap
replay_run_node_tests "$SRC" "$LOG" \
  --test packages/dataforge-schemas/test/dataforge-ingest.test.mjs
replay_parse_tap "$LOG" "$REPLAY_ROOT/baselines/dataforge.json" dataforge "$REPLAY_NODE_EXIT"
replay_emit_and_exit dataforge "$PIN_SDK" "$REPLAY_ROOT/baselines/dataforge.json"
