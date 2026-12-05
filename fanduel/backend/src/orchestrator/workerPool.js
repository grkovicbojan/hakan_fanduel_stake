import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { logger } from "../lib/logger.js";
import { insertAlert } from "../db/alertsRepo.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WORKER_SCRIPT = path.resolve(__dirname, "../workers/compareWorker.js");
const RESTART_DELAY_MS = 1000;

export class WorkerPool {
  constructor({ workerCount, queue }) {
    this.workerCount = workerCount;
    this.queue = queue;
    this.idleWorkers = [];
  }

  async start() {
    for (let index = 0; index < this.workerCount; index += 1) this.spawn(index);
    this.runLoop();
  }

  spawn(index) {
    const worker = new Worker(WORKER_SCRIPT);
    worker.on("message", (message) => this.onMessage(worker, message));
    worker.on("error", (error) => {
      logger.error("Worker crashed", { error: error.message, worker: index });
      insertAlert({ type: "worker_error", message: error.message, worker: index });
    });
    // A worker that stops is replaced, so the pool keeps its size and no task is sent to a dead worker.
    worker.on("exit", (code) => {
      this.idleWorkers = this.idleWorkers.filter((w) => w !== worker);
      logger.warn(`Worker ${index} exited with code ${code}; starting a new one`);
      setTimeout(() => {
        this.spawn(index);
        this.runLoop();
      }, RESTART_DELAY_MS);
    });
    this.idleWorkers.push(worker);
  }

  async onMessage(worker, message) {
    if (message?.type === "error") {
      await insertAlert({ type: "task_error", message: message.error, task: message.task });
    }
    this.idleWorkers.push(worker);
    this.runLoop();
  }

  runLoop() {
    while (this.idleWorkers.length > 0) {
      const task = this.queue.pop();
      if (!task) {
        break;
      }
      const worker = this.idleWorkers.pop();
      worker.postMessage(task);
    }
  }
}
