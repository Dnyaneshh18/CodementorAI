import Redis from "ioredis";

let redisClient: Redis | null = null;
let redisPubClient: Redis | null = null;
let redisSubClient: Redis | null = null;

function createRedisConnection(name: string): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null;

  const client = new Redis(url, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  client.on("error", (err) => {
    console.warn(`[Redis:${name}] connection error:`, err.message);
  });

  client.connect().catch((err) => {
    console.warn(`[Redis:${name}] initial connect failed:`, err.message);
  });

  return client;
}

export function getRedisClient(): Redis | null {
  if (!process.env.REDIS_URL) return null;
  if (!redisClient) {
    redisClient = createRedisConnection("cache");
  }
  return redisClient;
}

export function getRedisPubSub(): { pub: Redis; sub: Redis } | null {
  if (!process.env.REDIS_URL) return null;
  if (!redisPubClient) redisPubClient = createRedisConnection("pub");
  if (!redisSubClient) redisSubClient = createRedisConnection("sub");
  if (!redisPubClient || !redisSubClient) return null;
  return { pub: redisPubClient, sub: redisSubClient };
}
