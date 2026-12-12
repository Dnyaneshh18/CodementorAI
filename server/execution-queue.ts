import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { ExecutionInput, ExecutionResult } from "./code-execution";
import { getRedisClient, getRedisPubSub } from "./redis";

export const QUEUE_KEY = "codementor:exec:queue";
export const RESULT_TTL = 120;

export interface ExecutionJob {
  jobId: string;
  code: string;
  language: string;
  stdin?: string;
  interactive?: boolean;
  expiresAt: number;
}

export function jobKeys(id: string) {
  return {
    result: `codementor:exec:result:${id}`,
    done: `codementor:exec:done:${id}`,
    input: `codementor:exec:input:${id}`,
    output: `codementor:exec:output:${id}`,
  };
}

export class ExecutionQueueError extends Error {
  constructor(message: string, readonly status = 503) { super(message); }
}

// One subscriber per API process, not a blocking connection per waiting request.
// Subscribe to just our own job IDs and always subscribe *before* enqueueing.
const handlers = new Map<string, (payload: string) => void>();
let subscriber: Redis | undefined;
function getSubscriber() {
  const sub = getRedisPubSub()?.sub;
  if (sub && subscriber !== sub) {
    sub.on("message", (channel, payload) => handlers.get(channel)?.(payload));
    subscriber = sub;
  }
  return sub;
}

const outputEvent = z.object({ type: z.enum(["output", "status", "stderr"]), data: z.string() });
const workerResult = z.object({
  output: z.string(), error: z.string(), exitCode: z.number().int(),
  executionTime: z.number().int().nonnegative(), memoryUsage: z.number().optional(),
});

const enqueueIfSpace = `
  if redis.call('LLEN', KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
  return redis.call('RPUSH', KEYS[1], ARGV[2])
`;

export async function enqueueExecution(code: string, language: string, input: ExecutionInput): Promise<ExecutionResult> {
  const redis = getRedisClient();
  const sub = getSubscriber();
  if (!redis || !sub) throw new ExecutionQueueError("The Redis execution queue is not configured.");
  const timeout = Math.min(60_000, Math.max(100, Number(process.env.EXECUTION_QUEUE_TIMEOUT_MS) || 45_000));
  const limit = Math.max(1, Number(process.env.EXECUTION_QUEUE_MAX_SIZE) || 100);
  const session = typeof input !== "string" ? input : undefined;
  const started = Date.now();
  const job: ExecutionJob = {
    jobId: randomUUID(), code, language, expiresAt: started + timeout,
    ...(typeof input === "string" ? { stdin: input } : { interactive: true }),
  };
  const encoded = JSON.stringify(job);
  const keys = jobKeys(job.jobId);
  const channels = session ? [keys.done, keys.output] : [keys.done];
  let timer: NodeJS.Timeout | undefined;
  const completed = new Promise<string | undefined>((resolve) => {
    handlers.set(keys.done, resolve);
    if (session) handlers.set(keys.output, (payload) => {
      try {
        const event = outputEvent.parse(JSON.parse(payload));
        session.onData(event.type, event.data);
      } catch {
        // A malformed frame must not throw out of the shared Redis listener.
        resolve(undefined);
      }
    });
    timer = setTimeout(() => resolve(undefined), timeout);
  });

  // A list (rather than Pub/Sub) keeps input typed before a worker has picked
  // up the job. Distinct EOF and cancellation events work even with empty lines.
  const send = (type: "input" | "eof" | "cancel", data?: string) => {
    void redis.multi().rpush(keys.input, JSON.stringify({ type, data }))
      .expire(keys.input, RESULT_TTL).exec().catch(() => {});
  };
  const onData = (chunk: Buffer) => send("input", chunk.toString());
  const onEnd = () => send("eof");
  const cancellation = (): ExecutionResult => ({
    output: "", error: "Execution stopped.", exitCode: 1, executionTime: Math.max(1, Date.now() - started),
  });
  const onCancel = () => {
    // A queued program should never start after its terminal has gone away.
    void redis.lrem(QUEUE_KEY, 1, encoded).then(async (removed) => {
      if (!removed) return send("cancel"); // already running
      handlers.get(keys.done)?.(JSON.stringify(cancellation()));
      await redis.del(keys.input);
    }).catch(() => send("cancel"));
  };
  let queued = false;
  try {
    await sub.subscribe(...channels);
    if (session?.signal.aborted) return cancellation();
    queued = Boolean(await redis.eval(enqueueIfSpace, 1, QUEUE_KEY, limit, encoded));
    if (!queued) throw new ExecutionQueueError("Execution queue full. Please try again shortly.");
    session?.stdin.on("data", onData).once("end", onEnd);
    session?.signal.addEventListener("abort", onCancel, { once: true });
    if (session?.signal.aborted) onCancel();

    // Recover a completed result if the subscription disconnected during the run.
    const payload = (await completed) ?? await redis.get(keys.result);
    if (!payload) throw new ExecutionQueueError("Execution worker timed out.", 504);
    return workerResult.parse(JSON.parse(payload));
  } catch (err) {
    if (queued) {
      void redis.lrem(QUEUE_KEY, 1, encoded).catch(() => {});
      if (session) send("cancel");
    }
    if (err instanceof ExecutionQueueError) throw err;
    throw new ExecutionQueueError("Execution queue unavailable. Please try again shortly.");
  } finally {
    clearTimeout(timer);
    session?.stdin.off("data", onData).off("end", onEnd);
    session?.signal.removeEventListener("abort", onCancel);
    for (const channel of channels) handlers.delete(channel);
    void sub.unsubscribe(...channels).catch(() => {});
  }
}
