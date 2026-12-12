import "dotenv/config";
import { PassThrough } from "node:stream";
import type { Redis } from "ioredis";
import { getRedisClient } from "./redis";
import { codeExecutionService } from "./code-execution";
import { QUEUE_KEY, RESULT_TTL, jobKeys, type ExecutionJob } from "./execution-queue";

async function runJob(redis: Redis, job: ExecutionJob, backend: string) {
  // A producer may time out while the job is waiting in the queue.
  const remaining = job.expiresAt ? job.expiresAt - Date.now() : 30_000;
  if (remaining <= 0) return;
  const keys = jobKeys(job.jobId);
  const deadline = AbortSignal.timeout(remaining);
  const controller = new AbortController();
  const stdin = new PassThrough();
  // Blocking reads must not delay program output or the completion notification.
  const reader = job.interactive ? redis.duplicate() : undefined;
  if (reader) {
    reader.on("error", () => controller.abort(new Error("Execution input disconnected.")));
    const readInput = async () => {
      while (!controller.signal.aborted) {
        const item = await reader.blpop(keys.input, 0);
        if (!item) continue;
        const msg = JSON.parse(item[1]);
        if (msg.type === "cancel") controller.abort(new Error("Execution stopped."));
        if (msg.type === "eof") stdin.end();
        if (msg.type === "input" && stdin.writable) stdin.write(msg.data);
      }
    };
    void readInput().catch(() => controller.abort(new Error("Execution input disconnected.")));
  }

  try {
    // Deliberately bypass the API dispatcher; a worker never queues a second job.
    const result = await codeExecutionService.executeDirect(job.code, job.language, reader ? {
      stdin,
      signal: controller.signal,
      onData(type, data) {
        void redis.publish(keys.output, JSON.stringify({ type, data })).catch(() => controller.abort());
      },
    } : job.stdin ?? "", backend, deadline);
    const payload = JSON.stringify(result);
    await redis.multi()
      .set(keys.result, payload, "EX", RESULT_TTL)
      .publish(keys.done, payload)
      .del(keys.input)
      .exec();
  } finally {
    controller.abort();
    reader?.disconnect();
    stdin.destroy();
  }
}

async function startWorker() {
  const redis = getRedisClient();
  if (!redis) throw new Error("REDIS_URL must be configured to run the execution worker.");
  const configured = process.env.EXECUTION_BACKEND?.toLowerCase();
  const fallback = configured === "redis" ? "docker" : configured || "local";
  const backend = (process.env.EXECUTION_WORKER_BACKEND || fallback).toLowerCase();
  if (!["docker", "judge0", "local"].includes(backend)) throw new Error("Invalid execution worker backend.");
  console.log(`[Worker] Listening on ${QUEUE_KEY} (${backend})`);
  while (true) {
    try {
      const item = await redis.blpop(QUEUE_KEY, 5);
      if (item) await runJob(redis, JSON.parse(item[1]), backend);
    } catch (err) {
      console.error("[Worker] Job processing error:", err);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

startWorker().catch((error) => {
  console.error("[Worker]", error.message);
  process.exit(1);
});
