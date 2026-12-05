import { db } from "./db";
import { learningAnalytics } from "@shared/schema";
import { getRedisClient } from "./redis";

interface BufferedMetric {
  userId: string;
  language: string;
  executions: number;
  successes: number;
  totalTimeMs: number;
  bucketDate: string; // YYYY-MM-DD
}

const localBuffer = new Map<string, BufferedMetric>();
const FLUSH_INTERVAL_MS = parseInt(process.env.ANALYTICS_FLUSH_MS || "30000", 10);

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Stage 2/3 optimization: buffer per-execution analytics in memory/Redis and
 * flush aggregated batches instead of inserting a row on every code execution.
 */
export async function recordExecutionAnalytics(
  userId: string,
  language: string,
  success: boolean,
  executionTimeMs: number
): Promise<void> {
  const bucketDate = getTodayKey();
  const compositeKey = `${userId}::${language}::${bucketDate}`;

  const redis = getRedisClient();
  if (redis && redis.status === "ready") {
    try {
      const redisKey = `analytics:buf:${compositeKey}`;
      await redis
        .multi()
        .hincrby(redisKey, "executions", 1)
        .hincrby(redisKey, "successes", success ? 1 : 0)
        .hincrbyfloat(redisKey, "totalTimeMs", executionTimeMs)
        .hset(redisKey, "userId", userId, "language", language, "bucketDate", bucketDate)
        .expire(redisKey, 86400)
        .sadd("analytics:buf:keys", compositeKey)
        .exec();
      return;
    } catch (err: any) {
      console.warn("[AnalyticsBuffer] Redis error, falling back to local buffer:", err.message);
    }
  }

  const entry = localBuffer.get(compositeKey);
  if (entry) {
    entry.executions += 1;
    entry.successes += success ? 1 : 0;
    entry.totalTimeMs += executionTimeMs;
  } else {
    localBuffer.set(compositeKey, {
      userId,
      language,
      executions: 1,
      successes: success ? 1 : 0,
      totalTimeMs: executionTimeMs,
      bucketDate,
    });
  }
}

async function sendToClickHouse(rows: BufferedMetric[]): Promise<void> {
  const chUrl = process.env.CLICKHOUSE_URL;
  if (!chUrl || rows.length === 0) return;

  const payload = rows
    .map((r) =>
      JSON.stringify({
        user_id: r.userId,
        language: r.language,
        bucket_date: r.bucketDate,
        executions_count: r.executions,
        success_rate: r.executions > 0 ? (r.successes / r.executions) * 100 : 0,
        average_time_ms: r.executions > 0 ? r.totalTimeMs / r.executions : 0,
      })
    )
    .join("\n");

  const res = await fetch(`${chUrl}/?query=${encodeURIComponent("INSERT INTO execution_analytics FORMAT JSONEachRow")}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: payload,
  });

  if (!res.ok) {
    throw new Error(`ClickHouse insert failed (${res.status}): ${await res.text()}`);
  }
}

export async function flushAnalyticsBuffer(): Promise<void> {
  const batch: BufferedMetric[] = [];

  // Drain local buffer
  for (const [key, item] of localBuffer.entries()) {
    batch.push(item);
    localBuffer.delete(key);
  }

  // Drain Redis buffer if connected
  const redis = getRedisClient();
  if (redis && redis.status === "ready") {
    try {
      const keys = await redis.smembers("analytics:buf:keys");
      for (const compositeKey of keys) {
        const redisKey = `analytics:buf:${compositeKey}`;
        const raw = await redis.hgetall(redisKey);
        if (raw && raw.userId && raw.executions) {
          batch.push({
            userId: raw.userId,
            language: raw.language || "javascript",
            bucketDate: raw.bucketDate || getTodayKey(),
            executions: parseInt(raw.executions, 10) || 1,
            successes: parseInt(raw.successes || "0", 10),
            totalTimeMs: parseFloat(raw.totalTimeMs || "0"),
          });
        }
        await redis.del(redisKey);
        await redis.srem("analytics:buf:keys", compositeKey);
      }
    } catch (err: any) {
      console.warn("[AnalyticsBuffer] Redis flush error:", err.message);
    }
  }

  if (batch.length === 0) return;

  const sink = (process.env.ANALYTICS_SINK || "postgres").toLowerCase();

  if (sink === "clickhouse" && process.env.CLICKHOUSE_URL) {
    try {
      await sendToClickHouse(batch);
      return;
    } catch (err: any) {
      console.error("[AnalyticsBuffer] ClickHouse sink failed, falling back to PostgreSQL:", err.message);
    }
  }

  // Default sink: PostgreSQL / TimescaleDB batch insert
  try {
    await db.insert(learningAnalytics).values(
      batch.map((b) => ({
        userId: b.userId,
        language: b.language,
        executionsCount: b.executions,
        successRate: b.executions > 0 ? (b.successes / b.executions) * 100 : 0,
        averageTime: b.executions > 0 ? b.totalTimeMs / b.executions : 0,
        complexityScore: 0,
        conceptsLearned: [],
      }))
    );
  } catch (err: any) {
    console.error("[AnalyticsBuffer] PostgreSQL batch insert error:", err.message);
  }
}

const timer = setInterval(() => {
  flushAnalyticsBuffer().catch(() => {});
}, FLUSH_INTERVAL_MS);
timer.unref();
