import { spawn } from "node:child_process";
import {
  DEFAULT_LEASE_SECONDS,
  DEFAULT_REAPER_INTERVAL_MS,
} from "./config.js";
import { stopFlagPath, dataDir } from "./paths.js";
import fs from "node:fs";
import { fork } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  registerWorker,
  Storage,
  unregisterWorker,
  readWorkerRegistry,
} from "./storage.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workerChildEntry = path.join(__dirname, "worker-child.js");

function clearStopFlag() {
  fs.mkdirSync(dataDir(), { recursive: true });
  try {
    fs.unlinkSync(stopFlagPath());
  } catch {
    /* absent */
  }
}

function stopRequested() {
  return fs.existsSync(stopFlagPath());
}

export async function runWorkerSupervisor(count) {
  clearStopFlag();
  registerWorker(process.pid, count);

  const children = [];
  let shuttingDown = false;

  const requestShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) {
      if (child.killed || !child.connected) continue;
      try {
        child.send({ type: "shutdown" });
      } catch {
        /* child already exited */
      }
    }
  };

  process.on("SIGINT", requestShutdown);
  process.on("SIGTERM", requestShutdown);

  await Promise.all(
    Array.from({ length: count }, () => {
      const child = fork(workerChildEntry, [], {
        env: process.env,
        stdio: "inherit",
      });
      child.on("error", () => {});
      children.push(child);

      child.on("message", (msg) => {
        if (msg?.type === "idle" && (shuttingDown || stopRequested())) {
          if (child.killed || !child.connected) return;
          try {
            child.send({ type: "shutdown" });
          } catch {
            /* ignore */
          }
        }
      });

      return new Promise((resolve) => {
        child.on("exit", resolve);
      });
    }),
  );

  unregisterWorker(process.pid);
}

export function stopWorkers() {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(stopFlagPath(), String(Date.now()));

  for (const entry of readWorkerRegistry()) {
    try {
      process.kill(entry.pid, "SIGTERM");
    } catch {
      /* already stopped */
    }
  }
}

export function runWorkerChildLoop() {
  const storage = new Storage();
  const workerId = `worker-${process.pid}`;
  const leaseSeconds = DEFAULT_LEASE_SECONDS;
  let currentJobId = null;
  let shuttingDown = false;
  let activeChild = null;

  process.on("message", (msg) => {
    if (msg?.type === "shutdown") {
      shuttingDown = true;
      if (!activeChild) process.exit(0);
    }
  });

  const reaper = setInterval(() => {
    storage.requeueStaleProcessing();
  }, DEFAULT_REAPER_INTERVAL_MS);

  const renew = setInterval(() => {
    if (currentJobId) {
      storage.renewLease(currentJobId, workerId, leaseSeconds);
    }
  }, Math.floor((leaseSeconds * 1000) / 2));

  const loop = async () => {
    while (!shuttingDown && !stopRequested()) {
      storage.requeueStaleProcessing();
      const job = storage.claimNextJob(workerId, leaseSeconds);
      if (!job) {
        sendParent({ type: "idle" });
        await sleep(300);
        continue;
      }

      currentJobId = job.id;
      const exitCode = await runShell(job.command, (child) => {
        activeChild = child;
      });
      activeChild = null;

      if (exitCode === 0) {
        storage.markCompleted(job.id, workerId);
      } else {
        storage.markFailed(job.id, workerId);
      }
      currentJobId = null;

      if (shuttingDown || stopRequested()) break;
    }

    clearInterval(reaper);
    clearInterval(renew);
    storage.close();
    process.exit(0);
  };

  loop().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

function sendParent(message) {
  if (!process.send) return;
  try {
    process.send(message);
  } catch {
    /* supervisor exited */
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runShell(command, onSpawn) {
  return new Promise((resolve) => {
    const child = spawn(command, {
      shell: true,
      stdio: "inherit",
    });
    onSpawn?.(child);
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}
