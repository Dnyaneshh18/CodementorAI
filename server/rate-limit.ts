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

export function createRateLimiter(opts: RateLimitOptions) {
  const {
    keyPrefix,
    windowSeconds,
    maxRequests,
    keyBy = "ip",
    message = "Too many requests. Please slow down and try again shortly.",
  } = opts;

  return async (req: Request, res: Response, next: NextFunction) => {
    const identifier =
      keyBy === "user" && (req as any).user?.id
        ? `u:${(req as any).user.id}`
        : `ip:${req.ip || req.socket.remoteAddress || "unknown"}`;

    const key = `rl:${keyPrefix}:${identifier}`;
    const redis = getRedisClient();

    try {
      if (redis && redis.status === "ready") {
        const count = await redis.incr(key);
        if (count === 1) {
          await redis.expire(key, windowSeconds);
        }
        const ttl = await redis.ttl(key);
        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - count)));
        if (ttl > 0) res.setHeader("X-RateLimit-Reset", String(ttl));

        if (count > maxRequests) {
          return res.status(429).json({ message });
        }
        return next();
      }
    } catch (err: any) {
      console.warn(`[RateLimit] Redis fallback (${keyPrefix}):`, err.message);
    }

    // In-memory fallback when Redis is not configured or unavailable
    const now = Date.now();
    const existing = memoryBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      memoryBuckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
      res.setHeader("X-RateLimit-Limit", String(maxRequests));
      res.setHeader("X-RateLimit-Remaining", String(maxRequests - 1));
      return next();
    }

    existing.count += 1;
    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - existing.count)));

    if (existing.count > maxRequests) {
      return res.status(429).json({ message });
    }

    next();
  };
}
