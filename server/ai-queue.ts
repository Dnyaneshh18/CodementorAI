const MAX_CONCURRENCY = Math.max(1, parseInt(process.env.AI_MAX_CONCURRENCY || "10", 10));
const MAX_QUEUE_SIZE = Math.max(10, parseInt(process.env.AI_MAX_QUEUE_SIZE || "200", 10));

interface QueuedTask<T> {
  fn: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: any) => void;
}

let activeCount = 0;
const queue: QueuedTask<any>[] = [];

function pumpQueue() {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    const task = queue.shift()!;
    activeCount++;
    task
      .fn()
      .then((res) => task.resolve(res))
      .catch((err) => task.reject(err))
      .finally(() => {
        activeCount--;
        pumpQueue();
      });
  }
}

export function getAiQueueStats() {
  return {
    active: activeCount,
    queued: queue.length,
    maxConcurrency: MAX_CONCURRENCY,
    maxQueueSize: MAX_QUEUE_SIZE,
  };
}

/**
 * Bounded concurrency queue for LLM calls so traffic spikes (e.g. 100 concurrent
 * users) process smoothly at MAX_CONCURRENCY instead of slamming the upstream API.
 */
export function enqueueAiTask<T>(fn: () => Promise<T>): Promise<T> {
  if (queue.length >= MAX_QUEUE_SIZE) {
    const err: any = new Error("AI queue is currently full. Please retry in a few seconds.");
    err.status = 503;
    return Promise.reject(err);
  }

  return new Promise<T>((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pumpQueue();
  });
}
