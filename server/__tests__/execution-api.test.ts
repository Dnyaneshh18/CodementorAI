import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import express from "express";
import WebSocket from "ws";

// Opt in with a disposable, schema-initialized PostgreSQL database. An optional
// isolated TEST_REDIS_URL also exercises a real worker and the no-worker timeout.
const database = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;

test("authenticated execution API, terminal, history and progress", {
  skip: !database && "requires TEST_DATABASE_URL",
  timeout: 45_000,
}, async (t) => {
  process.env.DATABASE_URL = database!;
  process.env.DATABASE_READ_URL = "";
  process.env.REDIS_URL = redisUrl ?? "";
  process.env.SESSION_SECRET = randomUUID();
  process.env.ANALYTICS_SINK = "postgres";
  process.env.EXECUTION_BACKEND = "local";
  const { registerRoutes } = await import("../routes");
  const { closeDb } = await import("../db");
  const { flushAnalyticsBuffer } = await import("../analytics-buffer");
  const { getRedisClient, getRedisPubSub } = await import("../redis");
  const app = express();
  app.use(express.json());
  const server = await registerRoutes(app);
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    getRedisClient()?.disconnect();
    getRedisPubSub()?.pub.disconnect();
    getRedisPubSub()?.sub.disconnect();
    await closeDb();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const root = `127.0.0.1:${address.port}/api`;
  const url = `ws://${root}/execute-ws`;
  const post = (path: string, body: object, cookie = "") => fetch(`http://${root}/${path}`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const username = `test${randomUUID().slice(0, 12)}`;
  const register = await post("register", { username, password: randomUUID(), email: `${username}@example.test` });
  assert.equal(register.status, 201);
  const cookie = register.headers.get("set-cookie")!.split(";")[0];
  const userId = (await register.json()).id;
  const get = async (path: string) => {
    const response = await fetch(`http://${root}/${path}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const terminal = async (code: string, language: string, answer?: string) => {
    const ws = new WebSocket(url, { headers: { cookie } });
    const events: { type: string; data: string; code: number; historyId: string; executionTime: number }[] = [];
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      events.push(msg);
      if (answer && msg.type === "output" && msg.data.includes("ready")) {
        ws.send(JSON.stringify({ type: "input", data: answer }));
        ws.send(JSON.stringify({ type: "eof" }));
      }
    });
    await once(ws, "open");
    const init = JSON.stringify({ type: "init", code, language, userId: "ignored" });
    ws.send(init);
    ws.send(init); // duplicate messages must not create a second process or history row
    await once(ws, "close");
    const exits = events.filter((event) => event.type === "exit");
    assert.equal(exits.length, 1, JSON.stringify(events));
    return { exit: exits[0], events };
  };

  await t.test("requires a session for both transports", async () => {
    assert.equal((await post("execute", { code: "42", language: "js" })).status, 401);
    const socket = new WebSocket(url);
    await assert.rejects(once(socket, "open"), /401/);
  });

  const runChecks = async (attempts: number) => {
    const { exit, events } = await terminal(
      'const n: number = 2; console.log("ready"); process.stdin.on("data", (s) => console.log(n * Number(s)));',
      "typescript", "21\n",
    );
    assert.equal(exit.code, 0);
    assert.ok(events.some((msg) => msg.type === "output" && msg.data.includes("42")));
    const run = await get(`execution-history/${exit.historyId}`);
    assert.equal(run.userId, userId);
    assert.equal(run.success, true);
    assert.equal(run.stdin, "21\n");
    assert.equal(run.output, "ready\n42");
    assert.ok(exit.executionTime > 0);
    assert.equal(run.executionTime, exit.executionTime);
    const broken = await terminal("const x: =", "typescript");
    assert.notEqual(broken.exit.code, 0);
    assert.match((await get(`execution-history/${broken.exit.historyId}`)).error, /error/i);
    const results = await Promise.all(["console.log(42)", "process.exit(1)", "console.log(2)"].map(async (code) => {
      const response = await post("execute", { code, language: "javascript" }, cookie);
      assert.equal(response.status, 200);
      return response.json();
    }));
    assert.deepEqual(results.map((r) => r.exitCode), [0, 1, 0]);
    assert.equal(results[0].output, "42");
    const { progress, daily, user } = await get("progress");
    assert.equal((await get("execution-history")).length, attempts * 5);
    assert.equal(progress.totalExecutions, attempts * 5);
    assert.equal(progress.successfulExecutions, attempts * 3);
    assert.equal(progress.problemsSolved, attempts * 3);
    assert.equal(progress.languagesUsed.typescript, attempts * 2);
    assert.equal(daily.xp, 30 * attempts);
    assert.equal(user.xp, daily.xp);
    await flushAnalyticsBuffer();
    const { analytics } = await get("analytics");
    assert.equal(analytics.reduce((sum: number, row: { executionsCount: number }) => sum + row.executionsCount, 0), attempts * 5);
  };
  await t.test("one saved outcome per local run, including failures and concurrent requests", () => runChecks(1));
  if (!redisUrl) return;

  process.env.EXECUTION_BACKEND = "redis";
  await t.test("a missing worker times out instead of executing locally", async () => {
    process.env.EXECUTION_QUEUE_TIMEOUT_MS = "300";
    const response = await post("execute", { language: "js", code: "console.log(0)" }, cookie);
    assert.equal(response.status, 504);
    assert.equal(await getRedisClient()!.llen("codementor:exec:queue"), 0);
  });
  await t.test("Redis worker returns interactive output and normal HTTP results", async () => {
    process.env.EXECUTION_QUEUE_TIMEOUT_MS = "10000";
    const worker = spawn(process.execPath, ["--import", "tsx", "server/worker.ts"], {
      env: { ...process.env, EXECUTION_WORKER_BACKEND: "local" }, stdio: "inherit",
    });
    try {
      await runChecks(2);
    } finally {
      if (worker.exitCode === null) {
        worker.kill();
        await once(worker, "exit");
      }
    }
  });
});
