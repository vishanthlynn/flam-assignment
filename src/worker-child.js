import { runWorkerChildLoop } from "./worker.js";

process.on("error", () => {});

runWorkerChildLoop();
