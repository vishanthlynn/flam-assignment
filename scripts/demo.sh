#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export QUEUECTL_DATA_DIR="${QUEUECTL_DATA_DIR:-$ROOT/.queuectl-demo}"
QCTL=(node "$ROOT/bin/queuectl.js")

rm -rf "$QUEUECTL_DATA_DIR"
mkdir -p "$QUEUECTL_DATA_DIR"

echo "=== QueueCTL demo (data: $QUEUECTL_DATA_DIR) ==="

echo
echo "--- Enqueue jobs ---"
"${QCTL[@]}" enqueue '{"id":"hello","command":"echo hello-from-queuectl"}'
"${QCTL[@]}" enqueue '{"id":"fail-once","command":"bash -c \"exit 1\""}'
"${QCTL[@]}" config set max-retries 2
"${QCTL[@]}" config set backoff-base 2

echo
echo "--- Start workers (background) ---"
"${QCTL[@]}" worker start --count 2 &
WPID=$!
sleep 4

echo
echo "--- Status ---"
"${QCTL[@]}" status

echo
echo "--- List completed (json) ---"
"${QCTL[@]}" list --state completed --json
echo

echo
echo "--- Stop workers ---"
"${QCTL[@]}" worker stop || true
wait $WPID 2>/dev/null || true

echo
echo "--- Final status ---"
"${QCTL[@]}" status

echo
echo "Demo finished."
