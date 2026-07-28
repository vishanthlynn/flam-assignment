# QueueCTL

CLI-based background job queue for the Flam Backend Developer internship assignment.

## Requirements

- Node.js 18+
- Bash (for demo/test scripts)

## Setup

```bash
npm install
npm link   # optional: install `queuectl` globally
# or run via:
node bin/queuectl.js ...
```

Use an isolated data directory during tests:

```bash
export QUEUECTL_DATA_DIR="$(pwd)/.queuectl-test"
```

## Usage

```bash
queuectl enqueue '{"id":"job1","command":"echo hello"}'
queuectl worker start --count 3
queuectl worker stop          # from another terminal
queuectl status
queuectl list --state pending --json
queuectl dlq list
queuectl dlq retry job1
queuectl config set max_retries 3
queuectl config set backoff-base 2
```

## Architecture

- **Storage:** SQLite (`better-sqlite3`) with WAL mode under `~/.queuectl/queue.db` (override with `QUEUECTL_DATA_DIR`).
- **Workers:** `worker start` runs a supervisor in the foreground that forks N child processes. Each child atomically claims jobs from SQLite.
- **Crash recovery:** Processing jobs carry a lease (`lease_until`). A reaper resets expired leases back to `pending` (see `DECISIONS.md`).
- **Stop:** `worker stop` writes a stop flag and sends `SIGTERM` to the supervisor PID recorded in `workers.json`.

## Demo

```bash
npm run demo
```

## Testing

```bash
npm run test:scenarios
```

## Demo video

Record a short screen capture of `npm run demo` and add the link here before submission.

## License

MIT
