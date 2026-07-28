# DECISIONS.md

Design notes for QueueCTL (Node.js + SQLite).

## 1. Concurrency — atomic job claim across OS processes

**Mechanism:** SQLite transaction with `BEGIN IMMEDIATE` semantics via `better-sqlite3`'s `db.transaction()` wrapper, which acquires a reserved lock before the claim `UPDATE`.

**Exact code:** `src/storage.js`, method `_claimNextJobOnce` (called from `claimNextJob`):

1. Select the oldest runnable job (`pending`, or `failed` with `next_run_at <= now`).
2. `UPDATE ... WHERE id = ? AND state` still matches — only one concurrent worker succeeds (`updated.changes !== 1` → claim aborted).

The conditional `UPDATE` is the line that prevents double execution: if two workers read the same candidate, only one `UPDATE` succeeds.

SQLite serializes writers; two worker processes cannot both update the same row successfully. WAL mode allows concurrent readers while one writer claims.

## 2. Crash recovery (SIGKILL mid-job)

**Steps:**

1. Worker claims job → `state = processing`, `attempts++`, `lease_until = now + 30s` (default).
2. Worker renews lease every 15s while the shell command runs.
3. If the worker is SIGKILL'd, renewal stops; after `lease_until` passes, the reaper (`requeueStaleProcessing`) runs (every 5s in supervisor and children).
4. Reaper sets `state = pending`, clears `worker_id` / `lease`, and decrements `attempts` by 1 so the crash does not consume a retry attempt.
5. Another worker claims the job and runs the command again.

**Worst-case delay:** lease timeout (30s) + reaper interval (5s) ≈ **35s** (under the 60s requirement with default settings).

## 3. Why `dlq retry` resets `attempts`

Dead jobs reached `attempts >= max_retries`. Requeueing is an **operator override** — a deliberate decision to try again. Resetting `attempts` to `0` treats the job as a fresh enqueue while keeping the same `id` and `command`. Without a reset, the job would immediately fail the retry threshold on the next failure.

## 4. `worker stop` — signaling design

**Chosen:** Supervisor PID file (`workers.json`) + `worker_stop.flag` + `SIGTERM` to supervisor.

- Supervisor registers its PID when `worker start` runs.
- `worker stop` (another terminal) writes the stop flag and signals the supervisor.
- Supervisor forwards graceful shutdown to child workers via IPC; children finish the in-flight shell command before exiting.

**Rejected:**

- **Signaling children only by PID:** child PIDs change on restart; supervisor is the stable handle.
- **Unix domain socket RPC:** more flexible but unnecessary for stop-only control.
- **DB-only stop flag without signal:** workers would only notice on idle poll (up to 300ms when idle, but less responsive under load without SIGTERM).

## 5. Extensibility — job priorities

**Would survive:** SQLite persistence, worker processes, lease/reaper, DLQ, config.

**Would need changes:**

- Claim query currently orders by `created_at ASC` only — priorities require `ORDER BY priority DESC, created_at ASC`.
- Index on `(state, priority, next_run_at)`.
- Enqueue schema/API must accept `priority`; config docs should state whether priority changes apply to already-enqueued jobs (typically no — stored on the job row at enqueue time).

## Configuration and existing jobs

- `max_retries` and `backoff-base` are read when marking failure / at enqueue default resolution. Jobs store their own `max_retries` at enqueue time; changing global config does not rewrite existing rows.
- Backoff base is read at failure time, so changing `backoff-base` affects future backoff delays for jobs that fail after the change.

## Persistence locking story

- Single SQLite file with WAL.
- All state transitions use short transactions (`claimNextJob`, `markCompleted`, `markFailed`, `requeueStaleProcessing`).
- `busy_timeout = 30000` reduces spurious lock errors under multi-process load.
