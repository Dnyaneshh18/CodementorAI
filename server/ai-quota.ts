import { sql } from "drizzle-orm";
import { db } from "./db";
import { getRedisClient } from "./redis";

const DEFAULT_DAILY_LIMIT = Math.max(1, parseInt(process.env.AI_DAILY_LIMIT || "10", 10));
let quotaTableReady = false;

async function ensureQuotaTable(): Promise<void> {
  if (quotaTableReady) return;
  quotaTableReady = true;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS ai_daily_usage (
        user_id varchar NOT NULL,
        usage_date varchar(10) NOT NULL,
        count integer NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, usage_date)
      )
    `);
  } catch (err: any) {
    console.warn("[AIQuota] Table init warning:", err?.message || err);
    quotaTableReady = false;
  }
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface QuotaCheckResult {
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
}

export async function consumeDailyAiQuota(userId: string): Promise<QuotaCheckResult> {
  const limit = DEFAULT_DAILY_LIMIT;
  const dateKey = todayUtc();
  const redis = getRedisClient();

  if (redis && redis.status === "ready") {
    try {
      const key = `ai:quota:${userId}:${dateKey}`;
      const used = await redis.incr(key);
      if (used === 1) {
        await redis.expire(key, 86400);
      }
      if (used > limit) {
        await redis.decr(key);
        return { allowed: false, limit, used: limit, remaining: 0 };
      }
      return { allowed: true, limit, used, remaining: Math.max(0, limit - used) };
    } catch (err: any) {
      console.warn("[AIQuota] Redis fallback:", err?.message || err);
    }
  }

  try {
    await ensureQuotaTable();
    const res: any = await db.execute(sql`
      INSERT INTO ai_daily_usage (user_id, usage_date, count)
      VALUES (${userId}, ${dateKey}, 1)
      ON CONFLICT (user_id, usage_date)
      DO UPDATE SET count = ai_daily_usage.count + 1
      RETURNING count
    `);
    const row = Array.isArray(res) ? res[0] : res?.rows?.[0];
    const used = Number(row?.count ?? 1);

    if (used > limit) {
      await db.execute(sql`
        UPDATE ai_daily_usage
        SET count = GREATEST(0, count - 1)
        WHERE user_id = ${userId} AND usage_date = ${dateKey}
      `);
      return { allowed: false, limit, used: limit, remaining: 0 };
    }

    return { allowed: true, limit, used, remaining: Math.max(0, limit - used) };
  } catch (err: any) {
    console.warn("[AIQuota] DB check warning:", err?.message || err);
    return { allowed: true, limit, used: 0, remaining: limit };
  }
}

export async function refundDailyAiQuota(userId: string): Promise<void> {
  const dateKey = todayUtc();
  const redis = getRedisClient();

  if (redis && redis.status === "ready") {
    try {
      const key = `ai:quota:${userId}:${dateKey}`;
      const val = await redis.decr(key);
      if (val < 0) await redis.set(key, "0", "EX", 86400);
      return;
    } catch {}
  }

  try {
    await ensureQuotaTable();
    await db.execute(sql`
      UPDATE ai_daily_usage
      SET count = GREATEST(0, count - 1)
      WHERE user_id = ${userId} AND usage_date = ${dateKey}
    `);
  } catch {}
}

export async function getDailyAiQuotaStatus(userId: string): Promise<QuotaCheckResult> {
  const limit = DEFAULT_DAILY_LIMIT;
  const dateKey = todayUtc();
  const redis = getRedisClient();

  if (redis && redis.status === "ready") {
    try {
      const val = await redis.get(`ai:quota:${userId}:${dateKey}`);
      const used = val ? parseInt(val, 10) : 0;
      return { allowed: used < limit, limit, used, remaining: Math.max(0, limit - used) };
    } catch {}
  }

  try {
    await ensureQuotaTable();
    const res: any = await db.execute(sql`
      SELECT count FROM ai_daily_usage WHERE user_id = ${userId} AND usage_date = ${dateKey} LIMIT 1
    `);
    const row = Array.isArray(res) ? res[0] : res?.rows?.[0];
    const used = Number(row?.count ?? 0);
    return { allowed: used < limit, limit, used, remaining: Math.max(0, limit - used) };
  } catch {
    return { allowed: true, limit, used: 0, remaining: limit };
  }
}
