import "dotenv/config";
import { getRedisClient } from "./redis";
import { codeExecutionService } from "./code-execution";

const QUEUE_KEY = "codementor:exec:queue";
const RESULT_PREFIX = "codementor:exec:result:";

/**
 * Standalone sandboxed execution worker for Stage 2/3 horizontal scaling.
 * Pulls code execution jobs from Redis list queue (`BLPOP`) and publishes results.
 * Run with: npm run worker
 */
async function startWorker() {
  const redis = getRedisClient();
  if (!redis) {
    console.error("[Worker] REDIS_URL must be configured to run the execution worker.");
    process.exit(1);
  }

  console.log("[Worker] Sandboxed Code Execution Worker listening on queue:", QUEUE_KEY);

  while (true) {
    try {
      const item = await redis.blpop(QUEUE_KEY, 5);
      if (!item) continue;

      const job = JSON.parse(item[1]) as {
        jobId: string;
        code: string;
        language: string;
        stdin?: string;
      };

      const result = await codeExecutionService.executeCode(job.code, job.language, job.stdin);
      await redis.set(`${RESULT_PREFIX}${job.jobId}`, JSON.stringify(result), "EX", 120);
      await redis.publish(`codementor:exec:done:${job.jobId}`, JSON.stringify(result));
    } catch (err: any) {
      console.error("[Worker] Job processing error:", err?.message || err);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

startWorker();
