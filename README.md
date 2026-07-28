# QueueCTL

CLI-based background job queue for the Flam Backend Developer internship assignment.

---

## Demo video (submission)

**[Watch the CLI demo recording on Google Drive](https://drive.google.com/file/d/15n1O_LgaMhu2WaCGVyGn28uYpvqKqpUs/view?usp=sharing)**

Direct link: `https://drive.google.com/file/d/15n1O_LgaMhu2WaCGVyGn28uYpvqKqpUs/view?usp=sharing`

---

**Repository:** https://github.com/vishanthlynn/flam-assignment

## Requirements

- Node.js 18+
- Bash (for demo and scenario scripts)

## Setup

```bash
git clone https://github.com/vishanthlynn/flam-assignment.git
cd flam-assignment
npm install
npm link   # optional: install `queuectl` globally
# or run via:
node bin/queuectl.js ...
```

Use an isolated data directory during tests:

```bash
export QUEUECTL_DATA_DIR="$(pwd)/.queuectl-test"
```

Default data location (when `QUEUECTL_DATA_DIR` is unset): `~/.queuectl/`.

## Usage

```bash
queuectl enqueue '{"id":"job1","command":"echo hello"}'
queuectl worker start --count 3
queuectl worker stop          # from another terminal
queuectl status
queuectl list --state pending --json
queuectl dlq list
queuectl dlq retry job1
queuectl config set max-retries 3
queuectl config set backoff-base 2
```

## Architecture

- **Storage:** SQLite (`better-sqlite3`) with WAL mode under `~/.queuectl/queue.db` (override with `QUEUECTL_DATA_DIR`).
- **Workers:** `worker start` runs a supervisor in the foreground that forks N child processes. Each child atomically claims jobs from SQLite.
- **Crash recovery:** Processing jobs carry a lease (`lease_until`). A reaper resets expired leases back to `pending` (see `DECISIONS.md`).
- **Stop:** `worker stop` writes a stop flag and sends `SIGTERM` to the supervisor PID recorded in `workers.json`.

## Demo (run locally)

```bash
npm run demo
```

## Testing

Verify assignment scenarios locally before the live interview:

```bash
npm run test:scenarios
```

This script checks:

1. Basic job completion  
2. Retry with exponential backoff and DLQ (`dead`)  
3. Concurrent workers — each job runs exactly once  
4. SIGKILL mid-job — recovery to completed, nothing stuck in `processing`  
5. Jobs persist across worker restart (same data directory)

Design trade-offs and required decision questions are answered in `DECISIONS.md`.

## License

MIT
