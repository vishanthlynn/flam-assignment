import { activeWorkerCount, Storage } from "./storage.js";
import { runWorkerSupervisor, stopWorkers } from "./worker.js";

function usage() {
  console.error(`Usage:
  queuectl enqueue '<json>'
  queuectl worker start [--count N]
  queuectl worker stop
  queuectl status
  queuectl list [--state STATE] [--json]
  queuectl dlq list [--json]
  queuectl dlq retry <id>
  queuectl config set <key> <value>`);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

export async function runCli(argv) {
  if (argv.length === 0) {
    usage();
    process.exit(1);
  }

  const storage = new Storage();
  const cmd = argv[0];

  try {
    if (cmd === "enqueue") {
      const raw = argv[1];
      if (!raw) throw new Error("missing job JSON");
      const payload = JSON.parse(raw);
      storage.enqueue(payload);
      return;
    }

    if (cmd === "worker") {
      const sub = argv[1];
      if (sub === "start") {
        storage.close();
        const { flags } = parseArgs(argv.slice(2));
        const count = Number(flags.count || 1);
        if (!Number.isInteger(count) || count < 1) {
          throw new Error("invalid --count");
        }
        await runWorkerSupervisor(count);
        return;
      }
      if (sub === "stop") {
        stopWorkers();
        console.log("stop signal sent to worker supervisor(s)");
        return;
      }
      throw new Error("unknown worker subcommand");
    }

    if (cmd === "status") {
      const summary = storage.statusSummary();
      const workers = activeWorkerCount();
      console.log("Jobs:");
      for (const state of [
        "pending",
        "processing",
        "completed",
        "failed",
        "dead",
      ]) {
        console.log(`  ${state}: ${summary[state] ?? 0}`);
      }
      console.log(`Active workers: ${workers}`);
      return;
    }

    if (cmd === "list") {
      const { flags } = parseArgs(argv.slice(1));
      const state = flags.state;
      const jobs = storage.listJobs(state);
      if (flags.json) {
        process.stdout.write(JSON.stringify(jobs));
        return;
      }
      if (jobs.length === 0) {
        console.log("No jobs.");
        return;
      }
      for (const job of jobs) {
        console.log(`${job.id}\t${job.state}\t${job.command}`);
      }
      return;
    }

    if (cmd === "dlq") {
      const sub = argv[1];
      if (sub === "list") {
        const { flags } = parseArgs(argv.slice(2));
        const jobs = storage.listJobs("dead");
        if (flags.json) {
          process.stdout.write(JSON.stringify(jobs));
          return;
        }
        if (jobs.length === 0) {
          console.log("DLQ is empty.");
          return;
        }
        for (const job of jobs) {
          console.log(`${job.id}\t${job.command}`);
        }
        return;
      }
      if (sub === "retry") {
        const jobId = argv[2];
        if (!jobId) throw new Error("missing job id");
        storage.dlqRetry(jobId);
        console.log(`requeued ${jobId}`);
        return;
      }
      throw new Error("unknown dlq subcommand");
    }

    if (cmd === "config") {
      const sub = argv[1];
      if (sub === "set") {
        const key = argv[2];
        const value = argv[3];
        if (!key || value === undefined) {
          throw new Error("usage: queuectl config set <key> <value>");
        }
        const { parseConfigValue } = await import("./config.js");
        const parsed = parseConfigValue(key, value);
        storage.setConfig(key, parsed);
        console.log(`set ${key} = ${parsed}`);
        return;
      }
      throw new Error("unknown config subcommand");
    }

    usage();
    process.exit(1);
  } finally {
    if (cmd !== "worker") storage.close();
  }
}
