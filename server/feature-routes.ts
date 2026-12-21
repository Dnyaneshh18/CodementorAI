import { randomBytes } from "node:crypto";
import type { Express, RequestHandler } from "express";
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  bugHunts,
  bugHuntAttempts,
  mistakeVault,
  ioChallenges,
  miniRooms,
  miniRoomParticipants,
  problemBank,
  users,
} from "@shared/schema";
import { codeExecutionService, normalizeLanguage } from "./code-execution";
import { roastCode, optimizeCode } from "./gemini";
import { analyzeLocally } from "./local-analyzer";
import {
  getUserStreakSummary,
  grantStreakFreeze,
  istDayOfYear,
  recordUserActivity,
  startOfIstDay,
  toIstDateString,
} from "./streaks";

const bugHuntSubmitSchema = z.object({
  bugHuntId: z.string().min(1),
  submittedCode: z.string().min(1).max(100_000),
  timeTakenSec: z.number().int().min(0).max(3600).default(0),
  language: z.string().min(1).max(40).optional(),
});

const mistakeVaultCreateSchema = z.object({
  language: z.string().min(1).max(40),
  brokenLine: z.string().min(1).max(2000),
  rootCause: z.string().min(1).max(4000),
  fixLine: z.string().min(1).max(2000),
  topicTag: z.string().min(1).max(60).default("general"),
});

const mistakeVaultReviewSchema = z.object({
  mastered: z.boolean().optional(),
});

const analyzeCodeModeSchema = z.object({
  code: z.string().min(1).max(100_000),
  language: z.string().min(1).max(40),
  mode: z.enum(["roast", "optimize"]),
});

const createRoomSchema = z.object({
  problemId: z.string().min(1).optional(),
  durationMin: z.number().int().min(5).max(180).default(30),
});

const submitRoomSchema = z.object({
  passed: z.boolean(),
  timeSec: z.number().int().min(1).max(14400),
});

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateRoomCode(): string {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return out;
}

export function registerFeatureRoutes(
  app: Express,
  requireAuth: RequestHandler,
  aiLimiter: RequestHandler,
  execLimiter: RequestHandler
) {
  // Phase 1: Streaks, earned freezes, and 365-day activity heatmap
  app.get("/api/streaks/me", requireAuth, async (req, res) => {
    try {
      const summary = await getUserStreakSummary(req.user!.id);
      res.json(summary);
    } catch (error) {
      console.error("Failed to fetch streak summary:", error);
      res.status(500).json({ message: "Failed to load streak data" });
    }
  });

  // Phase 2: Daily 3-Minute Bug Hunt Sprint (scheduled daily at 12:00 AM IST / Asia/Kolkata)
  app.get("/api/bug-hunts/today", requireAuth, async (req, res) => {
    try {
      const todayIst = toIstDateString();
      let [hunt] = await db.select().from(bugHunts).where(eq(bugHunts.activeDate, todayIst));
      if (!hunt) {
        const allHunts = await db.select().from(bugHunts).orderBy(asc(bugHunts.activeDate));
        if (allHunts.length === 0) {
          return res.status(404).json({ message: "No bug hunts seeded yet." });
        }
        hunt = allHunts[istDayOfYear() % allHunts.length];
      }

      const startOfDay = startOfIstDay();
      const attempts = await db
        .select()
        .from(bugHuntAttempts)
        .where(
          and(
            eq(bugHuntAttempts.userId, req.user!.id),
            eq(bugHuntAttempts.bugHuntId, hunt.id),
            gte(bugHuntAttempts.createdAt, startOfDay)
          )
        );
      const passedAttempts = attempts.filter((a) => a.passed);
      const bestTimeSec =
        passedAttempts.length > 0
          ? Math.min(...passedAttempts.map((a) => a.timeTakenSec))
          : null;

      const variantKeys = Object.keys(hunt.variantsJson ?? {});
      const availableLanguages =
        variantKeys.length > 0
          ? variantKeys
          : [hunt.language];

      res.json({
        hunt,
        availableLanguages,
        todayIst,
        timezone: "IST (Asia/Kolkata)",
        solvedToday: passedAttempts.length > 0,
        attemptsToday: attempts.length,
        bestTimeSec,
      });
    } catch (error) {
      console.error("Failed to load today's bug hunt:", error);
      res.status(500).json({ message: "Failed to load daily bug hunt" });
    }
  });

  app.post("/api/bug-hunts/submit", requireAuth, execLimiter, async (req, res) => {
    const parsed = bugHuntSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid bug hunt submission." });
    }

    try {
      const { bugHuntId, submittedCode, timeTakenSec, language } = parsed.data;
      const [hunt] = await db.select().from(bugHunts).where(eq(bugHunts.id, bugHuntId));
      if (!hunt) {
        return res.status(404).json({ message: "Bug hunt not found." });
      }

      const execLanguage = normalizeLanguage(language || hunt.language);
      if (!execLanguage) {
        return res.status(400).json({ message: `Unsupported language: ${language}` });
      }

      const execResult = await codeExecutionService.executeCode(submittedCode, execLanguage, "");
      const normalize = (s: string) => s.replace(/\r\n/g, "\n").trim();
      const passed =
        execResult.exitCode === 0 &&
        normalize(execResult.output) === normalize(hunt.expectedOutput);

      const startOfDay = startOfIstDay();
      const priorPassesToday = passed
        ? await db
            .select({ id: bugHuntAttempts.id })
            .from(bugHuntAttempts)
            .where(
              and(
                eq(bugHuntAttempts.userId, req.user!.id),
                eq(bugHuntAttempts.bugHuntId, hunt.id),
                eq(bugHuntAttempts.passed, true),
                gte(bugHuntAttempts.createdAt, startOfDay)
              )
            )
        : [];

      const [attempt] = await db
        .insert(bugHuntAttempts)
        .values({
          userId: req.user!.id,
          bugHuntId: hunt.id,
          submittedCode,
          passed,
          timeTakenSec,
        })
        .returning();

      let freezeGranted = false;
      let streakUpdate: Awaited<ReturnType<typeof recordUserActivity>> | null = null;
      let freezeCount: number | undefined;

      if (passed) {
        streakUpdate = await recordUserActivity(req.user!.id, "bug_hunt");
        freezeCount = streakUpdate.streak.freezeCount;
        if (priorPassesToday.length === 0) {
          const updated = await grantStreakFreeze(req.user!.id, 1);
          freezeCount = updated.freezeCount;
          freezeGranted = true;
        }
      }

      res.json({
        passed,
        output: execResult.output,
        error: execResult.error,
        expectedOutput: hunt.expectedOutput,
        exitCode: execResult.exitCode,
        executionTime: execResult.executionTime,
        attempt,
        freezeGranted,
        currentStreak: streakUpdate?.streak.currentStreak,
        freezeCount,
      });
    } catch (error) {
      console.error("Failed to submit bug hunt:", error);
      res.status(500).json({ message: "Failed to evaluate bug hunt submission" });
    }
  });

  // Phase 3: Error-to-Flashcard Mistake Vault
  app.post("/api/mistake-vault", requireAuth, async (req, res) => {
    const parsed = mistakeVaultCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid mistake card payload." });
    }
    try {
      const [card] = await db
        .insert(mistakeVault)
        .values({
          userId: req.user!.id,
          ...parsed.data,
        })
        .returning();
      res.status(201).json(card);
    } catch (error) {
      console.error("Failed to save mistake card:", error);
      res.status(500).json({ message: "Failed to save mistake card" });
    }
  });

  app.get("/api/mistake-vault", requireAuth, async (req, res) => {
    try {
      const unmasteredOnly = req.query.unmastered === "true";
      const rows = await db
        .select()
        .from(mistakeVault)
        .where(
          unmasteredOnly
            ? and(eq(mistakeVault.userId, req.user!.id), eq(mistakeVault.mastered, false))
            : eq(mistakeVault.userId, req.user!.id)
        )
        .orderBy(desc(mistakeVault.createdAt));
      res.json(rows);
    } catch (error) {
      console.error("Failed to list mistake cards:", error);
      res.status(500).json({ message: "Failed to load mistake vault" });
    }
  });

  app.patch("/api/mistake-vault/:id/review", requireAuth, async (req, res) => {
    const parsed = mistakeVaultReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid review payload." });
    }
    try {
      const [existing] = await db
        .select()
        .from(mistakeVault)
        .where(and(eq(mistakeVault.id, req.params.id), eq(mistakeVault.userId, req.user!.id)));
      if (!existing) {
        return res.status(404).json({ message: "Mistake card not found." });
      }
      const nextMastered = parsed.data.mastered ?? !existing.mastered;
      const [updated] = await db
        .update(mistakeVault)
        .set({
          reviewCount: sql`${mistakeVault.reviewCount} + 1`,
          mastered: nextMastered,
        })
        .where(and(eq(mistakeVault.id, req.params.id), eq(mistakeVault.userId, req.user!.id)))
        .returning();
      res.json(updated);
    } catch (error) {
      console.error("Failed to review mistake card:", error);
      res.status(500).json({ message: "Failed to update mistake card" });
    }
  });

  app.delete("/api/mistake-vault/:id", requireAuth, async (req, res) => {
    try {
      const deleted = await db
        .delete(mistakeVault)
        .where(and(eq(mistakeVault.id, req.params.id), eq(mistakeVault.userId, req.user!.id)))
        .returning({ id: mistakeVault.id });
      if (deleted.length === 0) {
        return res.status(404).json({ message: "Mistake card not found." });
      }
      res.json({ deleted: true, id: deleted[0].id });
    } catch (error) {
      console.error("Failed to delete mistake card:", error);
      res.status(500).json({ message: "Failed to delete mistake card" });
    }
  });

  // Phase 4: "Roast My Code" & "Optimize to O(n)" modes
  app.post("/api/ai/analyze-code", requireAuth, aiLimiter, async (req, res) => {
    const parsed = analyzeCodeModeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Provide code, language, and mode ('roast' | 'optimize')." });
    }
    const { code, language, mode } = parsed.data;
    try {
      if (mode === "roast") {
        const result = await roastCode(code, language);
        return res.json({ mode, ...result });
      }
      const result = await optimizeCode(code, language);
      return res.json({ mode, ...result });
    } catch (error: any) {
      console.warn(`[AI:${mode}] Upstream LLM fallback:`, error?.message || error);
      const local = analyzeLocally(code, language, null);
      if (mode === "roast") {
        return res.json({
          mode,
          roast: `Your ${language} code runs cleanly (${local.complexity.timeComplexity} time, ${local.complexity.spaceComplexity} space), though our AI roaster is taking a quick coffee break.`,
          burns: local.debug.suggestions,
          score: local.complexity.timeComplexity === "O(n^2)" ? 5 : 7,
          fallback: true,
        });
      }
      const currentTime = local.complexity.timeComplexity;
      return res.json({
        mode,
        currentTime,
        currentSpace: local.complexity.spaceComplexity,
        optimalTime: currentTime === "O(n^2)" ? "O(n)" : currentTime,
        optimalSpace: currentTime === "O(n^2)" ? "O(n)" : local.complexity.spaceComplexity,
        bottleneck: local.complexity.analysis,
        challengePrompt: local.concepts.recommendations[0] || "Can you solve this in fewer passes or less memory?",
        fallback: true,
      });
    }
  });

  // Battle-ready problem list for Private Mini-Rooms
  app.get("/api/rooms/problems", requireAuth, async (_req, res) => {
    try {
      const battleReady = sql`(
        lower(${problemBank.topic}) NOT LIKE '%database%'
        AND lower(${problemBank.topic}) NOT LIKE '%shell%'
        AND lower(${problemBank.topic}) NOT LIKE '%concurrency%'
        AND json_typeof(${problemBank.testCases}->'cases') = 'array'
        AND json_array_length(${problemBank.testCases}->'cases') > 0
        AND ${problemBank.problem} NOT ILIKE '%result format is in the following example%'
      )`;

      const problems = await db
        .select({
          id: problemBank.id,
          title: problemBank.title,
          difficulty: problemBank.difficulty,
        })
        .from(problemBank)
        .where(battleReady)
        .orderBy(desc(problemBank.usageCount), asc(problemBank.title))
        .limit(25);

      res.json(problems);
    } catch (error) {
      console.error("Failed to list room problems:", error);
      res.status(500).json({ message: "Failed to load problems" });
    }
  });

  // Phase 6: Live Terminal IO Challenges
  app.get("/api/io-challenges", requireAuth, async (_req, res) => {
    try {
      const rows = await db.select().from(ioChallenges).orderBy(asc(ioChallenges.title));
      res.json(rows);
    } catch (error) {
      console.error("Failed to list IO challenges:", error);
      res.status(500).json({ message: "Failed to load IO challenges" });
    }
  });

  app.get("/api/io-challenges/:id", requireAuth, async (req, res) => {
    try {
      const [challenge] = await db
        .select()
        .from(ioChallenges)
        .where(eq(ioChallenges.id, req.params.id));
      if (!challenge) {
        return res.status(404).json({ message: "IO challenge not found." });
      }
      res.json(challenge);
    } catch (error) {
      console.error("Failed to fetch IO challenge:", error);
      res.status(500).json({ message: "Failed to load IO challenge" });
    }
  });

  app.post("/api/io-challenges/:id/complete", requireAuth, async (req, res) => {
    try {
      const [challenge] = await db
        .select()
        .from(ioChallenges)
        .where(eq(ioChallenges.id, req.params.id));
      if (!challenge) {
        return res.status(404).json({ message: "IO challenge not found." });
      }
      const streakRes = await recordUserActivity(req.user!.id, "io_challenge");
      res.json({
        completed: true,
        challengeId: challenge.id,
        currentStreak: streakRes.streak.currentStreak,
        freezeCount: streakRes.streak.freezeCount,
      });
    } catch (error) {
      console.error("Failed to complete IO challenge:", error);
      res.status(500).json({ message: "Failed to record IO challenge completion" });
    }
  });

  // Phase 7: Private Friend & College Mini-Rooms (polling, zero-WebSocket)
  app.post("/api/rooms", requireAuth, async (req, res) => {
    const parsed = createRoomSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid room creation payload." });
    }
    try {
      let problemId = parsed.data.problemId;
      if (!problemId) {
        const [first] = await db.select({ id: problemBank.id }).from(problemBank).limit(1);
        if (!first) return res.status(400).json({ message: "No problems available in problem bank." });
        problemId = first.id;
      } else {
        const [exists] = await db.select({ id: problemBank.id }).from(problemBank).where(eq(problemBank.id, problemId));
        if (!exists) return res.status(404).json({ message: "Problem not found." });
      }

      const startsAt = new Date();
      const endsAt = new Date(startsAt.getTime() + parsed.data.durationMin * 60_000);

      let room = undefined;
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = generateRoomCode();
        const [created] = await db
          .insert(miniRooms)
          .values({
            code,
            hostUserId: req.user!.id,
            problemId,
            durationMin: parsed.data.durationMin,
            startsAt,
            endsAt,
          })
          .onConflictDoNothing({ target: miniRooms.code })
          .returning();
        if (created) {
          room = created;
          break;
        }
      }
      if (!room) {
        return res.status(500).json({ message: "Could not generate a unique room code. Please retry." });
      }

      await db
        .insert(miniRoomParticipants)
        .values({ roomId: room.id, userId: req.user!.id, passed: false })
        .onConflictDoNothing({ target: [miniRoomParticipants.roomId, miniRoomParticipants.userId] });

      res.status(201).json({ room, sharePath: `/room/${room.code}` });
    } catch (error) {
      console.error("Failed to create room:", error);
      res.status(500).json({ message: "Failed to create mini-room" });
    }
  });

  app.get("/api/rooms/:code", requireAuth, async (req, res) => {
    try {
      const code = req.params.code.toUpperCase();
      const [room] = await db.select().from(miniRooms).where(eq(miniRooms.code, code));
      if (!room) {
        return res.status(404).json({ message: "Mini-room not found." });
      }
      const [problem] = await db
        .select({
          id: problemBank.id,
          title: problemBank.title,
          difficulty: problemBank.difficulty,
          problem: problemBank.problem,
          startingCode: problemBank.startingCode,
        })
        .from(problemBank)
        .where(eq(problemBank.id, room.problemId));

      const participants = await db
        .select({
          id: miniRoomParticipants.id,
          userId: miniRoomParticipants.userId,
          username: users.username,
          passed: miniRoomParticipants.passed,
          bestTimeSec: miniRoomParticipants.bestTimeSec,
          submittedAt: miniRoomParticipants.submittedAt,
        })
        .from(miniRoomParticipants)
        .innerJoin(users, eq(miniRoomParticipants.userId, users.id))
        .where(eq(miniRoomParticipants.roomId, room.id));

      participants.sort((a, b) => {
        if (a.passed !== b.passed) return a.passed ? -1 : 1;
        const ta = a.bestTimeSec ?? Number.MAX_SAFE_INTEGER;
        const tb = b.bestTimeSec ?? Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        return (a.submittedAt?.getTime() ?? 0) - (b.submittedAt?.getTime() ?? 0);
      });

      const joined = participants.some((p) => p.userId === req.user!.id);
      res.json({ room, problem, participants, joined });
    } catch (error) {
      console.error("Failed to fetch room:", error);
      res.status(500).json({ message: "Failed to load mini-room" });
    }
  });

  app.post("/api/rooms/:code/join", requireAuth, async (req, res) => {
    try {
      const code = req.params.code.toUpperCase();
      const [room] = await db.select().from(miniRooms).where(eq(miniRooms.code, code));
      if (!room) {
        return res.status(404).json({ message: "Mini-room not found." });
      }
      await db
        .insert(miniRoomParticipants)
        .values({ roomId: room.id, userId: req.user!.id, passed: false })
        .onConflictDoNothing({ target: [miniRoomParticipants.roomId, miniRoomParticipants.userId] });

      const [participant] = await db
        .select()
        .from(miniRoomParticipants)
        .where(and(eq(miniRoomParticipants.roomId, room.id), eq(miniRoomParticipants.userId, req.user!.id)));
      res.json({ joined: true, participant });
    } catch (error) {
      console.error("Failed to join room:", error);
      res.status(500).json({ message: "Failed to join mini-room" });
    }
  });

  app.post("/api/rooms/:code/submit", requireAuth, async (req, res) => {
    const parsed = submitRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid room submission payload." });
    }
    try {
      const code = req.params.code.toUpperCase();
      const [room] = await db.select().from(miniRooms).where(eq(miniRooms.code, code));
      if (!room) {
        return res.status(404).json({ message: "Mini-room not found." });
      }

      await db
        .insert(miniRoomParticipants)
        .values({ roomId: room.id, userId: req.user!.id, passed: false })
        .onConflictDoNothing({ target: [miniRoomParticipants.roomId, miniRoomParticipants.userId] });

      const [existing] = await db
        .select()
        .from(miniRoomParticipants)
        .where(and(eq(miniRoomParticipants.roomId, room.id), eq(miniRoomParticipants.userId, req.user!.id)));

      const nextPassed = Boolean(existing?.passed || parsed.data.passed);
      const nextBestTime =
        parsed.data.passed
          ? existing?.bestTimeSec != null
            ? Math.min(existing.bestTimeSec, parsed.data.timeSec)
            : parsed.data.timeSec
          : existing?.bestTimeSec ?? null;

      const [updated] = await db
        .update(miniRoomParticipants)
        .set({
          passed: nextPassed,
          bestTimeSec: nextBestTime,
          submittedAt: new Date(),
        })
        .where(and(eq(miniRoomParticipants.roomId, room.id), eq(miniRoomParticipants.userId, req.user!.id)))
        .returning();

      if (parsed.data.passed) {
        await recordUserActivity(req.user!.id, "problem_solved");
      }
      res.json({ participant: updated });
    } catch (error) {
      console.error("Failed to submit room run:", error);
      res.status(500).json({ message: "Failed to record room submission" });
    }
  });
}
