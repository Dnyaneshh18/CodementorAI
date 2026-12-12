import type { Request, Response, NextFunction } from "express";
import { getRedisClient } from "./redis";

interface RateLimitOptions {
  keyPrefix: string;
  windowSeconds: number;
  maxRequests: number;
  keyBy?: "ip" | "user";
  message?: string;
}

const memoryBuckets = new Map<string, { count: number; resetAt: number }>();

// Periodically prune expired in-memory rate limit buckets
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of memoryBuckets.entries()) {
    if (v.resetAt <= now) memoryBuckets.delete(k);
  }
}, 60_000).unref();

export async function consumeRateLimit(opts: RateLimitOptions, req: Request, res?: Response) {
  const { keyPrefix, windowSeconds, maxRequests, keyBy = "ip" } = opts;
  const identifier = keyBy === "user" && req.user?.id
    ? `u:${req.user.id}`
    : `ip:${req.ip || req.socket.remoteAddress || "unknown"}`;
  const key = `rl:${keyPrefix}:${identifier}`;
  const redis = getRedisClient();
  const allowed = (count: number) => {
    res?.setHeader("X-RateLimit-Limit", String(maxRequests));
    res?.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - count)));
    return count <= maxRequests;
  };

  if (redis && redis.status === "ready") {
    try {
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, windowSeconds);
      if (res) {
        const ttl = await redis.ttl(key);
        if (ttl > 0) res.setHeader("X-RateLimit-Reset", String(ttl));
      }
      return allowed(count);
    } catch (err) {
      console.warn(`[RateLimit] Redis fallback (${keyPrefix}):`, err);
    }
  }

  const now = Date.now();
  let bucket = memoryBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowSeconds * 1000 };
    memoryBuckets.set(key, bucket);
  }
  return allowed(++bucket.count);
}

export function createRateLimiter(opts: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (await consumeRateLimit(opts, req, res)) return next();
    res.status(429).json({ message: opts.message ?? "Too many requests. Please slow down and try again shortly." });
  };
}
