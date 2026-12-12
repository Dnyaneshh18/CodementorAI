import type { Express, Request, RequestHandler, Response } from "express";
import { ServerResponse, type Server } from "node:http";
import { PassThrough } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { codeExecutionService, normalizeLanguage, type InteractiveSession } from "./code-execution";
import { ExecutionQueueError } from "./execution-queue";
import { storagePromise } from "./storage";
import { recordExecutionAnalytics } from "./analytics-buffer";
import { consumeRateLimit, createRateLimiter } from "./rate-limit";

const limits = {
  keyPrefix: "exec", windowSeconds: 60, maxRequests: 30, keyBy: "user" as const,
  message: "Code execution rate limit reached. Please wait a few seconds.",
};
export const execLimiter = createRateLimiter(limits);
const MAX_INPUT = 100_000;
const submissionSchema = z.object({
  code: z.string().max(100_000).refine((code) => code.trim() && !code.includes("\0")),
  language: z.string().transform(normalizeLanguage).refine((lang) => lang !== undefined),
  stdin: z.string().max(MAX_INPUT).default(""),
});

// Both transports persist the actual program result exactly once, before reporting
// completion. The user ID always comes from the authenticated session.
async function executeAndRecord(userId: string, submission: z.infer<typeof submissionSchema>, session?: InteractiveSession) {
  const { language, code } = submission;
  const result = await codeExecutionService.executeCode(code, language, session ?? submission.stdin);
  const storage = await storagePromise;
  const success = result.exitCode === 0;
  const history = await storage.recordExecution({
    userId, code, language, success,
    // PostgreSQL text cannot contain a zero byte, including in program output.
    stdin: submission.stdin.replaceAll("\0", "\uFFFD"),
    output: result.output.replaceAll("\0", "\uFFFD"),
    error: result.error.replaceAll("\0", "\uFFFD"),
    exitCode: result.exitCode > 2147483647 ? 1 : result.exitCode,
    executionTime: result.executionTime,
    memoryUsage: result.memoryUsage,
  });
  await recordExecutionAnalytics(userId, language, success, result.executionTime);
  return { ...result, historyId: history.id };
}

function handleTerminal(ws: WebSocket, userId: string) {
  const controller = new AbortController();
  const stdin = new PassThrough();
  let submission: z.infer<typeof submissionSchema> | undefined;
  const send = (message: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  const cancel = () => {
    clearTimeout(initTimeout);
    controller.abort(new Error("Execution stopped."));
    stdin.destroy();
  };
  const fail = (data: string) => {
    cancel();
    send({ type: "error", data });
    send({ type: "exit", code: 1 });
    ws.close();
  };
  const initTimeout = setTimeout(() => fail("No program received."), 10_000);
  ws.once("close", cancel);
  ws.on("error", cancel);
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return fail("Invalid terminal message.");
    }
    if (!submission) {
      clearTimeout(initTimeout);
      const parsed = submissionSchema.safeParse(msg);
      if (msg?.type !== "init" || !parsed.success) return fail("Provide code and a supported language.");
      submission = parsed.data;
      if (submission.stdin) stdin.write(submission.stdin);
      void executeAndRecord(userId, submission, {
        stdin, signal: controller.signal,
        onData: (type, data) => send({ type, data }),
      }).then(({ exitCode, executionTime, historyId }) => {
        send({ type: "exit", code: exitCode, executionTime, historyId });
        ws.close();
      }).catch((error) => {
        if (error instanceof ExecutionQueueError) return fail(error.message);
        console.error("Interactive execution error:", error);
        fail("Could not execute or save this run.");
      });
    } else if (msg?.type === "input" && typeof msg.data === "string" && stdin.writable) {
      if (submission.stdin.length + msg.data.length > MAX_INPUT) return fail("Input limit exceeded.");
      submission.stdin += msg.data;
      stdin.write(msg.data);
    } else if (msg?.type === "eof") {
      stdin.end();
    } else if (msg?.type === "cancel") {
      cancel();
    }
  });
}

export function registerExecutionRoutes(
  app: Express, server: Server, authenticate: RequestHandler, requireAuth: RequestHandler
) {
  app.post("/api/execute", requireAuth, execLimiter, async (req, res) => {
    const parsed = submissionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Provide code and a supported language." });
    try {
      res.json(await executeAndRecord(req.user!.id, parsed.data));
    } catch (error) {
      if (error instanceof ExecutionQueueError) return res.status(error.status).json({ message: error.message });
      console.error("Code execution error:", error);
      res.status(500).json({ message: "Failed to execute code" });
    }
  });

  const terminals = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    if (request.url?.split("?")[0] !== "/api/execute-ws") return;
    const req = request as Request;
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    authenticate(req, new ServerResponse(request) as Response, async (err) => {
      if (err || !req.user) return reject("401 Unauthorized");
      const userId = req.user.id;
      if (!await consumeRateLimit(limits, req)) return reject("429 Too Many Requests");
      if (!socket.destroyed) terminals.handleUpgrade(request, socket, head, (ws) => handleTerminal(ws, userId));
    });
  });
}
