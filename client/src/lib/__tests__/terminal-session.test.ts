import assert from "node:assert/strict";
import { test } from "node:test";
import { startTerminalSession, type RunResult } from "../terminal-session";

function fixture() {
  const sent: string[] = [];
  const results: RunResult[] = [];
  const output: string[] = [];
  const socket = {
    readyState: 1, OPEN: 1, CONNECTING: 0,
    send: (message: string) => { sent.push(message); },
    close() {},
  } as WebSocket;
  const session = startTerminalSession(
    { code: "const x: number = 1", language: "typescript" },
    (data) => output.push(data), (result) => results.push(result), () => socket,
  );
  socket.onopen!(new Event("open"));
  const message = (msg: object) => socket.onmessage!(new MessageEvent("message", { data: JSON.stringify(msg) }));
  const close = () => socket.onclose!(new Event("close") as CloseEvent);
  return { session, sent, results, output, message, close, socket };
}

test("only exit completes a program that writes to stderr, with server timing", () => {
  const { message, close, results, sent } = fixture();
  message({ type: "stderr", data: "warning" });
  assert.equal(results.length, 0);
  message({ type: "exit", code: 0, executionTime: 127 });
  close();
  assert.deepEqual(results, [{ exitCode: 0, executionTime: 127 }]);
  assert.equal(sent.length, 1);
});

for (const event of ["error", "socket error", "close"]) {
  test(`terminal ${event} releases Run once, even without exit`, () => {
    const { message, close, results, socket } = fixture();
    if (event === "error") message({ type: "error", data: "failed" });
    if (event === "socket error") socket.onerror!(new Event("error"));
    if (event === "close") close();
    assert.equal(results.length, 1);
    close();
    assert.equal(results.length, 1);
    assert.equal(results[0].exitCode, 1);
  });
}

test("stopping a terminal waits for exit and ignores late responses", () => {
  const { session, sent, message, close, results, socket } = fixture();
  session.stop();
  message({ type: "exit", code: 1 });
  close();
  message({ type: "exit", code: 0 });
  socket.onopen!(new Event("open"));
  assert.deepEqual(sent.map((data) => JSON.parse(data).type), ["init", "cancel"]);
  assert.equal(results.length, 1);
  assert.equal(results[0].exitCode, 1);
});
