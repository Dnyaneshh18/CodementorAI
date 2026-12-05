import { EventEmitter } from "events";
import type { WebSocket } from "ws";
import { getRedisPubSub } from "./redis";

const CHANNEL_PREFIX = "codementor:battle:";
const localBus = new EventEmitter();
localBus.setMaxListeners(1000);

const subscribersByBattle = new Map<string, Set<WebSocket>>();
let redisSubInitialized = false;

function ensureRedisSubscription() {
  if (redisSubInitialized) return;
  const pubsub = getRedisPubSub();
  if (!pubsub) return;

  redisSubInitialized = true;
  pubsub.sub.psubscribe(`${CHANNEL_PREFIX}*`).catch((err) => {
    console.warn("[Realtime] Redis psubscribe failed:", err.message);
  });

  pubsub.sub.on("pmessage", (_pattern, channel, message) => {
    const battleId = channel.slice(CHANNEL_PREFIX.length);
    deliverToLocalSockets(battleId, message);
  });
}

function deliverToLocalSockets(battleId: string, payload: string) {
  const sockets = subscribersByBattle.get(battleId);
  if (!sockets) return;
  for (const ws of sockets) {
    if (ws.readyState === 1 /* OPEN */) {
      ws.send(payload);
    }
  }
}

localBus.on("battle:event", ({ battleId, payload }: { battleId: string; payload: string }) => {
  deliverToLocalSockets(battleId, payload);
});

export function subscribeBattleSocket(battleId: string, ws: WebSocket) {
  ensureRedisSubscription();
  if (!subscribersByBattle.has(battleId)) {
    subscribersByBattle.set(battleId, new Set());
  }
  subscribersByBattle.get(battleId)!.add(ws);

  ws.on("close", () => {
    const set = subscribersByBattle.get(battleId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) subscribersByBattle.delete(battleId);
    }
  });
}

export async function publishBattleUpdate(
  battleId: string,
  event: "joined" | "started" | "submitted" | "finished",
  meta?: Record<string, any>
) {
  const payload = JSON.stringify({ type: "battle:update", battleId, event, ...meta });
  const pubsub = getRedisPubSub();

  if (pubsub && pubsub.pub.status === "ready") {
    try {
      await pubsub.pub.publish(`${CHANNEL_PREFIX}${battleId}`, payload);
      return;
    } catch (err: any) {
      console.warn("[Realtime] Redis publish failed, using local bus:", err.message);
    }
  }

  localBus.emit("battle:event", { battleId, payload });
}
