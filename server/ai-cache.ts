import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { db, readDb } from "./db";
import { getRedisClient } from "./redis";

type AnalysisType = "all" | "debug" | "complexity" | "concepts";

const memoryCache = new Map<string, any>();
const inFlightRequests = new Map<string, Promise<any>>();
const MAX_MEM_ITEMS = 500;
let tableEnsured = false;

async function ensureCacheTable(): Promise<void> {
  if (tableEnsured) return;
  tableEnsured = true;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS ai_analysis_cache (
        cache_key varchar(64) PRIMARY KEY,
        language text NOT NULL,
        analysis_type varchar(20) NOT NULL,
        response json NOT NULL,
        hits integer NOT NULL DEFAULT 1,
        created_at timestamp NOT NULL DEFAULT now()
      )
    `);
  } catch (err: any) {
    console.warn("[AICache] Table init warning:", err?.message || err);
    tableEnsured = false;
  }
}

export function buildAnalysisCacheKey(
  code: string,
  language: string,
  analysisType: AnalysisType,
  error?: string
): string {
  const payload = `${language.toLowerCase()}::${analysisType}::${code.trim()}::${(error || "").trim()}`;
  return createHash("sha256").update(payload).digest("hex");
}

function setMemory(key: string, value: any) {
  if (memoryCache.size >= MAX_MEM_ITEMS) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, value);
}

async function readCacheKey(key: string): Promise<any | null> {
  if (memoryCache.has(key)) {
    return memoryCache.get(key);
  }

  const redis = getRedisClient();
  if (redis && redis.status === "ready") {
    try {
      const raw = await redis.get(`ai:cache:${key}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        setMemory(key, parsed);
        return parsed;
      }
    } catch {}
  }

  try {
    await ensureCacheTable();
    const rows: any = await readDb.execute(
      sql`SELECT response FROM ai_analysis_cache WHERE cache_key = ${key} LIMIT 1`
    );
    const row = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
    if (row?.response) {
      const parsed = typeof row.response === "string" ? JSON.parse(row.response) : row.response;
      setMemory(key, parsed);
      if (redis && redis.status === "ready") {
        redis.set(`ai:cache:${key}`, JSON.stringify(parsed), "EX", 86400).catch(() => {});
      }
      db.execute(sql`UPDATE ai_analysis_cache SET hits = hits + 1 WHERE cache_key = ${key}`).catch(() => {});
      return parsed;
    }
  } catch (err: any) {
    console.warn("[AICache] Read warning:", err?.message || err);
  }

  return null;
}

export async function getCachedAnalysis(
  code: string,
  language: string,
  analysisType: AnalysisType,
  error?: string
): Promise<any | null> {
  const exactKey = buildAnalysisCacheKey(code, language, analysisType, error);
  const exactHit = await readCacheKey(exactKey);
  if (exactHit) return exactHit;

  // If requesting an individual analysis (without custom error), check if "all" is already cached
  if (analysisType !== "all" && !error) {
    const allKey = buildAnalysisCacheKey(code, language, "all");
    const allHit = await readCacheKey(allKey);
    if (allHit && allHit[analysisType]) {
      return { [analysisType]: allHit[analysisType] };
    }
  }

  return null;
}

export async function setCachedAnalysis(
  code: string,
  language: string,
  analysisType: AnalysisType,
  response: any,
  error?: string
): Promise<void> {
  const key = buildAnalysisCacheKey(code, language, analysisType, error);
  setMemory(key, response);

  const redis = getRedisClient();
  if (redis && redis.status === "ready") {
    redis.set(`ai:cache:${key}`, JSON.stringify(response), "EX", 86400).catch(() => {});
  }

  try {
    await ensureCacheTable();
    await db.execute(sql`
      INSERT INTO ai_analysis_cache (cache_key, language, analysis_type, response)
      VALUES (${key}, ${language.toLowerCase()}, ${analysisType}, ${JSON.stringify(response)}::json)
      ON CONFLICT (cache_key) DO UPDATE SET response = EXCLUDED.response, hits = ai_analysis_cache.hits + 1
    `);
  } catch (err: any) {
    console.warn("[AICache] Write warning:", err?.message || err);
  }
}

/**
 * Single-flight deduplication: if 100 users request the exact same uncached
 * analysis concurrently, only 1 upstream LLM job executes and all 100 await it.
 */
export async function runSingleFlightAnalysis<T>(
  code: string,
  language: string,
  analysisType: AnalysisType,
  compute: () => Promise<T>,
  error?: string
): Promise<T> {
  const key = buildAnalysisCacheKey(code, language, analysisType, error);
  const existing = inFlightRequests.get(key);
  if (existing) {
    return existing as Promise<T>;
  }

  const promise = compute().finally(() => {
    inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, promise);
  return promise;
}
