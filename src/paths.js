import os from "node:os";
import path from "node:path";

export const ENV_DATA_DIR = "QUEUECTL_DATA_DIR";

export function dataDir() {
  const raw = process.env[ENV_DATA_DIR];
  if (raw) return path.resolve(raw);
  return path.join(os.homedir(), ".queuectl");
}

export function dbPath() {
  return path.join(dataDir(), "queue.db");
}

export function workerRegistryPath() {
  return path.join(dataDir(), "workers.json");
}

export function stopFlagPath() {
  return path.join(dataDir(), "worker_stop.flag");
}
