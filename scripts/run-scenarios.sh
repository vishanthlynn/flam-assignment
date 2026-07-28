#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export QUEUECTL_DATA_DIR="${QUEUECTL_DATA_DIR:-$ROOT/.queuectl-scenarios}"
QCTL=(node "$ROOT/bin/queuectl.js")

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; exit 1; }

fresh() {
  rm -rf "$QUEUECTL_DATA_DIR"
  mkdir -p "$QUEUECTL_DATA_DIR"
}

echo "Running assignment scenarios in $QUEUECTL_DATA_DIR"

# 1 Basic completion
fresh
"${QCTL[@]}" enqueue '{"id":"s1","command":"echo ok"}'
"${QCTL[@]}" worker start --count 1 &
WPID=$!
for _ in $(seq 1 30); do
  sleep 0.5
  C=$("${QCTL[@]}" list --state completed --json)
  if echo "$C" | grep -q s1; then break; fi
done
"${QCTL[@]}" worker stop || true
wait $WPID 2>/dev/null || true
echo "$C" | grep -q s1 && pass "basic completion" || fail "basic completion"

# 2 Retry & DLQ
fresh
"${QCTL[@]}" config set max-retries 2
"${QCTL[@]}" config set backoff-base 2
"${QCTL[@]}" enqueue '{"id":"s2","command":"false"}'
"${QCTL[@]}" worker start --count 1 &
WPID=$!
for _ in $(seq 1 60); do
  sleep 1
  D=$("${QCTL[@]}" list --state dead --json)
  if echo "$D" | grep -q s2; then break; fi
done
"${QCTL[@]}" worker stop || true
wait $WPID 2>/dev/null || true
echo "$D" | grep -q s2 && pass "retry and DLQ" || fail "retry and DLQ"

# 3 Concurrency — each job runs once
fresh
RAN_LOG="$QUEUECTL_DATA_DIR/ran.log"
touch "$RAN_LOG"
for i in $(seq 1 20); do
  "${QCTL[@]}" enqueue "{\"id\":\"c$i\",\"command\":\"sleep 0.2 && echo c$i >> '$RAN_LOG'\"}"
done
"${QCTL[@]}" worker start --count 4 &
WPID=$!
for _ in $(seq 1 40); do
  sleep 0.5
  N=$("${QCTL[@]}" list --state completed --json | grep -o '"id"' | wc -l | tr -d ' ')
  if [ "$N" = "20" ]; then break; fi
done
"${QCTL[@]}" worker stop || true
wait $WPID 2>/dev/null || true
LINES=$(wc -l < "$RAN_LOG" | tr -d ' ')
[ "$LINES" = "20" ] && pass "concurrency exact-once" || fail "concurrency exact-once"

# 4 Crash recovery — no permanent processing
fresh
"${QCTL[@]}" enqueue '{"id":"crash1","command":"sleep 5"}'
"${QCTL[@]}" worker start --count 1 &
WPID=$!
sleep 2
kill -9 $WPID 2>/dev/null || true
wait $WPID 2>/dev/null || true
"${QCTL[@]}" worker start --count 1 &
WPID=$!
for _ in $(seq 1 90); do
  sleep 1
  P=$("${QCTL[@]}" list --state processing --json)
  C=$("${QCTL[@]}" list --state completed --json)
  if echo "$C" | grep -q crash1; then break; fi
  if [ "$P" = "[]" ] && ! echo "$C" | grep -q crash1; then :; fi
done
"${QCTL[@]}" worker stop || true
wait $WPID 2>/dev/null || true
echo "$C" | grep -q crash1 && pass "crash recovery" || fail "crash recovery"

# 5 Full restart persistence
fresh
"${QCTL[@]}" enqueue '{"id":"persist1","command":"echo persisted"}'
"${QCTL[@]}" worker start --count 1 &
WPID=$!
sleep 3
"${QCTL[@]}" worker stop || true
wait $WPID 2>/dev/null || true
# simulate restart: new process, same QUEUECTL_DATA_DIR
COMP=$("${QCTL[@]}" list --state completed --json)
echo "$COMP" | grep -q persist1 && pass "full restart persistence" || fail "full restart persistence"

echo "All scenario checks completed."
