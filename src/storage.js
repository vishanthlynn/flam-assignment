import fs from "node:fs";
import Database from "better-sqlite3";
import {
  CONFIG_BACKOFF_BASE,
  CONFIG_MAX_RETRIES,
  DEFAULT_BACKOFF_BASE,
  DEFAULT_MAX_RETRIES,
} from "./config.js";
import { dataDir, dbPath, workerRegistryPath } from "./paths.js";
import { iso, utcNow } from "./time.js";

function ensureDataDir() {
  fs.mkdirSync(dataDir(), { recursive: true });
}

function initDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      command TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      next_run_at TEXT,
      worker_id TEXT,
      lease_until TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_runnable
      ON jobs(state, next_run_at, created_at);
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

export class Storage {
  constructor(path = dbPath()) {
    ensureDataDir();
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 30000");
    initDb(this.db);
  }

  close() {
    this.db.close();
  }

  getConfig(key, defaultValue) {
    const normalized = String(key).replace(/_/g, "-");
    const row = this.db
      .prepare("SELECT value FROM config WHERE key = ?")
      .get(normalized);
    if (!row) return defaultValue;
    return Number(row.value);
  }

  setConfig(key, value) {
    const normalized = String(key).replace(/_/g, "-");
    this.db
      .prepare(
        `INSERT INTO config(key, value) VALUES(?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(normalized, String(value));
  }

  maxRetriesDefault() {
    return this.getConfig(CONFIG_MAX_RETRIES, DEFAULT_MAX_RETRIES);
  }

  backoffBase() {
    return this.getConfig(CONFIG_BACKOFF_BASE, DEFAULT_BACKOFF_BASE);
  }

  rowToJob(row) {
    return {
      id: row.id,
      command: row.command,
      state: row.state,
      attempts: row.attempts,
      max_retries: row.max_retries,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  enqueue(payload) {
    const jobId = payload.id;
    const command = payload.command;
    if (!jobId || !command) {
      throw new Error("job requires id and command");
    }
    const maxRetries = Number(
      payload.max_retries ?? this.maxRetriesDefault(),
    );
    const now = iso(utcNow());
    const existing = this.db
      .prepare("SELECT id FROM jobs WHERE id = ?")
      .get(jobId);
    if (existing) {
      throw new Error(`job already exists: ${jobId}`);
    }
    this.db
      .prepare(
        `INSERT INTO jobs(
          id, command, state, attempts, max_retries,
          created_at, updated_at, next_run_at, worker_id, lease_until
        ) VALUES (?, ?, 'pending', 0, ?, ?, ?, NULL, NULL, NULL)`,
      )
      .run(jobId, command, maxRetries, now, now);

    return this.rowToJob(
      this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId),
    );
  }

  listJobs(state) {
    let rows;
    if (state) {
      rows = this.db
        .prepare(
          "SELECT * FROM jobs WHERE state = ? ORDER BY created_at ASC",
        )
        .all(state);
    } else {
      rows = this.db
        .prepare("SELECT * FROM jobs ORDER BY created_at ASC")
        .all();
    }
    return rows.map((r) => this.rowToJob(r));
  }

  statusSummary() {
    const rows = this.db
      .prepare("SELECT state, COUNT(*) AS c FROM jobs GROUP BY state")
      .all();
    const summary = {
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      dead: 0,
    };
    for (const row of rows) {
      summary[row.state] = row.c;
    }
    return summary;
  }

  claimNextJob(workerId, leaseSeconds) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        return this._claimNextJobOnce(workerId, leaseSeconds);
      } catch (err) {
        if (
          err?.code === "SQLITE_BUSY" ||
          err?.code === "SQLITE_BUSY_SNAPSHOT"
        ) {
          const start = Date.now();
          while (Date.now() - start < 20 + attempt * 5) {
            /* spin briefly */
          }
          continue;
        }
        throw err;
      }
    }
    return null;
  }

  _claimNextJobOnce(workerId, leaseSeconds) {
    return this.db.transaction(() => {
      const now = iso(utcNow());
      const leaseUntil = iso(
        new Date(Date.now() + leaseSeconds * 1000),
      );
      const candidate = this.db
        .prepare(
          `SELECT id FROM jobs
           WHERE state = 'pending'
              OR (state = 'failed' AND (next_run_at IS NULL OR next_run_at <= ?))
           ORDER BY created_at ASC
           LIMIT 1`,
        )
        .get(now);
      if (!candidate) return null;

      const updated = this.db
        .prepare(
          `UPDATE jobs
           SET state = 'processing',
               worker_id = ?,
               lease_until = ?,
               updated_at = ?,
               attempts = attempts + 1
           WHERE id = ?
             AND (
               state = 'pending'
               OR (state = 'failed' AND (next_run_at IS NULL OR next_run_at <= ?))
             )`,
        )
        .run(workerId, leaseUntil, now, candidate.id, now);
      if (updated.changes !== 1) return null;

      return this.rowToJob(
        this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(candidate.id),
      );
    })();
  }

  renewLease(jobId, workerId, leaseSeconds) {
    const now = iso(utcNow());
    const leaseUntil = iso(new Date(Date.now() + leaseSeconds * 1000));
    this.db
      .prepare(
        `UPDATE jobs SET lease_until = ?, updated_at = ?
         WHERE id = ? AND worker_id = ? AND state = 'processing'`,
      )
      .run(leaseUntil, now, jobId, workerId);
  }

  markCompleted(jobId, workerId) {
    const now = iso(utcNow());
    this.db
      .prepare(
        `UPDATE jobs
         SET state = 'completed', updated_at = ?,
             worker_id = NULL, lease_until = NULL, next_run_at = NULL
         WHERE id = ? AND worker_id = ? AND state = 'processing'`,
      )
      .run(now, jobId, workerId);
  }

  markFailed(jobId, workerId) {
    this.db.transaction(() => {
      const nowDt = utcNow();
      const now = iso(nowDt);
      const row = this.db
        .prepare(
          "SELECT attempts, max_retries FROM jobs WHERE id = ? AND worker_id = ?",
        )
        .get(jobId, workerId);
      if (!row) return;

      if (row.attempts >= row.max_retries) {
        this.db
          .prepare(
            `UPDATE jobs
             SET state = 'dead', updated_at = ?,
                 worker_id = NULL, lease_until = NULL, next_run_at = NULL
             WHERE id = ? AND worker_id = ?`,
          )
          .run(now, jobId, workerId);
        return;
      }

      const delaySec = this.backoffBase() ** row.attempts;
      const nextRun = iso(new Date(nowDt.getTime() + delaySec * 1000));
      this.db
        .prepare(
          `UPDATE jobs
           SET state = 'failed', updated_at = ?,
               worker_id = NULL, lease_until = NULL, next_run_at = ?
           WHERE id = ? AND worker_id = ?`,
        )
        .run(now, nextRun, jobId, workerId);
    })();
  }

  requeueStaleProcessing() {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        return this._requeueStaleOnce();
      } catch (err) {
        if (
          err?.code === "SQLITE_BUSY" ||
          err?.code === "SQLITE_BUSY_SNAPSHOT"
        ) {
          continue;
        }
        throw err;
      }
    }
    return 0;
  }

  _requeueStaleOnce() {
    return this.db.transaction(() => {
      const now = iso(utcNow());
      const stale = this.db
        .prepare(
          `SELECT id, attempts FROM jobs
           WHERE state = 'processing'
             AND (lease_until IS NULL OR lease_until < ?)`,
        )
        .all(now);
      for (const row of stale) {
        const attempts = Math.max(0, row.attempts - 1);
        this.db
          .prepare(
            `UPDATE jobs
             SET state = 'pending', attempts = ?,
                 worker_id = NULL, lease_until = NULL, next_run_at = NULL,
                 updated_at = ?
             WHERE id = ? AND state = 'processing'`,
          )
          .run(attempts, now, row.id);
      }
      return stale.length;
    })();
  }

  dlqRetry(jobId) {
    return this.db.transaction(() => {
      const row = this.db
        .prepare("SELECT * FROM jobs WHERE id = ? AND state = 'dead'")
        .get(jobId);
      if (!row) {
        throw new Error(`job not in DLQ: ${jobId}`);
      }
      const now = iso(utcNow());
      this.db
        .prepare(
          `UPDATE jobs
           SET state = 'pending', attempts = 0, updated_at = ?,
               next_run_at = NULL, worker_id = NULL, lease_until = NULL
           WHERE id = ?`,
        )
        .run(now, jobId);
      return this.rowToJob(
        this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId),
      );
    })();
  }
}

export function readWorkerRegistry() {
  try {
    const raw = fs.readFileSync(workerRegistryPath(), "utf8");
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function writeWorkerRegistry(entries) {
  ensureDataDir();
  fs.writeFileSync(workerRegistryPath(), JSON.stringify(entries, null, 2));
}

export function registerWorker(pid, workerCount) {
  const entries = readWorkerRegistry().filter((e) => e.pid !== pid);
  entries.push({
    pid,
    worker_count: workerCount,
    registered_at: iso(utcNow()),
  });
  writeWorkerRegistry(entries);
}

export function unregisterWorker(pid) {
  writeWorkerRegistry(readWorkerRegistry().filter((e) => e.pid !== pid));
}

export function activeWorkerCount() {
  const alive = [];
  let total = 0;
  for (const entry of readWorkerRegistry()) {
    try {
      process.kill(entry.pid, 0);
      alive.push(entry);
      total += Number(entry.worker_count || 1);
    } catch {
      /* dead supervisor */
    }
  }
  if (alive.length !== readWorkerRegistry().length) {
    writeWorkerRegistry(alive);
  }
  return total;
}
