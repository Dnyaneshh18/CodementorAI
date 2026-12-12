import type { Express } from "express";
import { createServer, type Server } from "http";
import { setupAuth } from "./auth";
import { storagePromise } from "./storage";
import { debugCode, analyzeComplexity, detectConcepts, analyzeAll, normalizeBattlePrompt } from "./gemini";
import { insertCodeSubmissionSchema, insertExecutionHistorySchema, insertLearningAnalyticsSchema } from "@shared/schema";
import { codeExecutionService, ExecutionResult } from "./code-execution";
import { createRateLimiter } from "./rate-limit";
import { recordExecutionAnalytics } from "./analytics-buffer";
import { publishBattleUpdate, subscribeBattleSocket } from "./realtime";
import { getCachedAnalysis, setCachedAnalysis, runSingleFlightAnalysis } from "./ai-cache";
import { consumeDailyAiQuota, getDailyAiQuotaStatus, refundDailyAiQuota } from "./ai-quota";
import { getAiQueueStats } from "./ai-queue";
import { checkSyntaxLocally, analyzeLocally } from "./local-analyzer";
import { WebSocketServer } from "ws";
import { parse } from "url";
import { spawn } from "child_process";
import { join } from "path";
import { writeFileSync, unlinkSync } from "fs";
import os from "os";
import { randomUUID } from "crypto";

export async function registerRoutes(app: Express): Promise<Server> {
  // sets up /api/register, /api/login, /api/logout, /api/user
  await setupAuth(app);

  // Middleware to check authentication for protected routes
  const requireAuth = (req: any, res: any, next: any) => {
    if (!req.isAuthenticated() || !req.user) {
      return res.status(401).json({ message: "Authentication required" });
    }
    next();
  };

  const aiLimiter = createRateLimiter({
    keyPrefix: "ai",
    windowSeconds: 60,
    maxRequests: 15,
    keyBy: "user",
    message: "AI request limit reached. Please wait a few seconds.",
  });

  const execLimiter = createRateLimiter({
    keyPrefix: "exec",
    windowSeconds: 60,
    maxRequests: 30,
    keyBy: "user",
    message: "Code execution rate limit reached. Please wait a few seconds.",
  });

  async function runCachedQuotaAi(
    req: any,
    res: any,
    code: string,
    language: string,
    type: "all" | "debug" | "complexity" | "concepts",
    errorText?: string
  ): Promise<{ data?: any; blockedStatus?: number; blockedMessage?: string }> {
    const cached = await getCachedAnalysis(code, language, type, errorText);
    if (cached) {
      res.setHeader("X-AI-Cache", "HIT");
      return { data: cached };
    }

    // Local syntax/compile & static heuristic pre-check (0 LLM tokens)
    const syntaxErr = type === "all" || type === "debug" ? await checkSyntaxLocally(code, language) : null;
    const localStatic = analyzeLocally(code, language, syntaxErr);

    if ((type === "complexity" || type === "concepts") && localStatic.canServeDirectly) {
      res.setHeader("X-AI-Cache", "LOCAL");
      const localPayload = type === "complexity"
        ? { complexity: localStatic.complexity }
        : { concepts: localStatic.concepts };
      return { data: localPayload };
    }

    const quota = await consumeDailyAiQuota(req.user!.id);
    res.setHeader("X-AI-Quota-Limit", String(quota.limit));
    res.setHeader("X-AI-Quota-Remaining", String(quota.remaining));
    if (!quota.allowed) {
      return {
        blockedStatus: 429,
        blockedMessage: `Daily AI analysis quota reached (${quota.limit}/day). Resets at UTC midnight.`,
      };
    }

    let fresh: any;
    try {
      const effectiveError = errorText || syntaxErr || undefined;
      fresh = await runSingleFlightAnalysis(
        code,
        language,
        type,
        async () => {
          let payload: any = {};
          if (type === "all") {
            const combined = await analyzeAll(code, language);
            payload = {
              debug: combined.debug,
              complexity: combined.complexity,
              concepts: combined.concepts,
            };
          } else if (type === "debug") {
            payload = { debug: await debugCode(code, language, effectiveError) };
          } else if (type === "complexity") {
            payload = { complexity: await analyzeComplexity(code, language) };
          } else {
            payload = { concepts: await detectConcepts(code, language) };
          }
          await setCachedAnalysis(code, language, type, payload, errorText);
          return payload;
        },
        errorText
      );
    } catch (err: any) {
      await refundDailyAiQuota(req.user!.id);
      // Graceful 0-token fallback if local syntax check caught an error or upstream is rate-limited
      if (syntaxErr || err?.status === 429 || /rate limit|not configured/i.test(String(err?.message || ""))) {
        res.setHeader("X-AI-Cache", "LOCAL-FALLBACK");
        if (type === "all") return { data: { debug: localStatic.debug, complexity: localStatic.complexity, concepts: localStatic.concepts } };
        if (type === "debug") return { data: { debug: localStatic.debug } };
        if (type === "complexity") return { data: { complexity: localStatic.complexity } };
        return { data: { concepts: localStatic.concepts } };
      }
      throw err;
    }

    res.setHeader("X-AI-Cache", "MISS");
    return { data: fresh };
  }

  app.get("/api/ai/status", requireAuth, async (req, res) => {
    const quota = await getDailyAiQuotaStatus(req.user!.id);
    res.json({ quota, queue: getAiQueueStats() });
  });

  // Debug endpoint
  app.post("/api/debug", requireAuth, aiLimiter, async (req, res) => {
    try {
      const storage = await storagePromise;
      const { code, language, error } = req.body;
      
      if (!code || !language) {
        return res.status(400).json({ message: "Code and language are required" });
      }

      const ai = await runCachedQuotaAi(req, res, code, language, "debug", error);
      if (ai.blockedStatus) {
        return res.status(ai.blockedStatus).json({ message: ai.blockedMessage });
      }
      const debugResult = ai.data.debug;
      
      // Save submission to database
      const submission = await storage.createCodeSubmission({
        userId: req.user!.id,
        code,
        language,
        debuggingResults: JSON.stringify(debugResult),
        timeComplexity: null,
        spaceComplexity: null,
        concepts: [],
        aiSuggestions: debugResult.explanation
      });

      // Update user progress
      const userProgress = await storage.getUserProgress(req.user!.id);
      if (userProgress) {
        await storage.updateUserProgress(req.user!.id, {
          bugsFixed: userProgress.bugsFixed + 1,
          lastActive: new Date()
        });
      }

      res.json(debugResult);
    } catch (error: any) {
      console.error("Debug error:", error);
      const isRateLimit = error?.status === 429 || error?.message?.includes("Rate limit");
      const status = error?.status === 503 ? 503 : isRateLimit ? 429 : 500;
      const message = isRateLimit
        ? "AI rate limit reached. Please wait a few seconds before retrying."
        : (error?.message || "Failed to debug code");
      res.status(status).json({ message });
    }
  });

  // Complexity analysis endpoint
  app.post("/api/complexity", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { code, language } = req.body;
      
      if (!code || !language) {
        return res.status(400).json({ message: "Code and language are required" });
      }

      const ai = await runCachedQuotaAi(req, res, code, language, "complexity");
      if (ai.blockedStatus) {
        return res.status(ai.blockedStatus).json({ message: ai.blockedMessage });
      }
      const complexityResult = ai.data.complexity;
      
      // Save or update submission
      const storage = await storagePromise;
      const submission = await storage.createCodeSubmission({
        userId: req.user!.id,
        code,
        language,
        timeComplexity: complexityResult.timeComplexity,
        spaceComplexity: complexityResult.spaceComplexity,
        debuggingResults: null,
        concepts: [],
        aiSuggestions: complexityResult.analysis
      });

      res.json(complexityResult);
    } catch (error: any) {
      console.error("Complexity analysis error:", error);
      const isRateLimit = error?.status === 429 || error?.message?.includes("Rate limit");
      const status = error?.status === 503 ? 503 : isRateLimit ? 429 : 500;
      const message = isRateLimit
        ? "AI rate limit reached. Please wait a few seconds before retrying."
        : (error?.message || "Failed to analyze complexity");
      res.status(status).json({ message });
    }
  });

  // Recommendations endpoint
  app.post("/api/recommendations", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { code, language } = req.body;
      
      if (!code || !language) {
        return res.status(400).json({ message: "Code and language are required" });
      }

      const ai = await runCachedQuotaAi(req, res, code, language, "concepts");
      if (ai.blockedStatus) {
        return res.status(ai.blockedStatus).json({ message: ai.blockedMessage });
      }
      const conceptResult = ai.data.concepts;
      
      // Save or update submission
      const storage = await storagePromise;
      const submission = await storage.createCodeSubmission({
        userId: req.user!.id,
        code,
        language,
        concepts: conceptResult.concepts,
        timeComplexity: null,
        spaceComplexity: null,
        debuggingResults: null,
        aiSuggestions: JSON.stringify(conceptResult.recommendations)
      });

      res.json(conceptResult);
    } catch (error: any) {
      console.error("Recommendations error:", error);
      const isRateLimit = error?.status === 429 || error?.message?.includes("Rate limit");
      const status = error?.status === 503 ? 503 : isRateLimit ? 429 : 500;
      const message = isRateLimit
        ? "AI rate limit reached. Please wait a few seconds before retrying."
        : (error?.message || "Failed to get recommendations");
      res.status(status).json({ message });
    }
  });

  // Get user progress
  app.get("/api/progress", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const userProgress = await storage.getUserProgress(req.user!.id);
      const submissions = await storage.getCodeSubmissionsByUser(req.user!.id);
      
      res.json({
        progress: userProgress,
        submissions: submissions.slice(-10), // Last 10 submissions
        user: req.user
      });
    } catch (error) {
      console.error("Progress error:", error);
      res.status(500).json({ message: "Failed to fetch progress" });
    }
  });

  // Get code submissions history
  app.get("/api/submissions", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const submissions = await storage.getCodeSubmissionsByUser(req.user!.id);
      res.json(submissions);
    } catch (error) {
      console.error("Submissions error:", error);
      res.status(500).json({ message: "Failed to fetch submissions" });
    }
  });

  // Real-time code execution endpoint
  app.post("/api/execute", requireAuth, execLimiter, async (req, res) => {
    try {
      const { code, language, stdin } = req.body;
      
      if (!code || !language) {
        return res.status(400).json({ message: "Code and language are required" });
      }

      const executionResult = await codeExecutionService.executeCode(code, language, stdin);
      
      // Save execution to database
      const storage = await storagePromise;
      
      // Save to execution history
      const executionHistory = await storage.createExecutionHistory({
        userId: req.user!.id,
        code,
        language,
        stdin: stdin || "",
        output: executionResult.output || "",
        error: executionResult.error || "",
        exitCode: executionResult.exitCode > 2147483647 ? 1 : (executionResult.exitCode | 0),
        executionTime: executionResult.executionTime,
        memoryUsage: executionResult.memoryUsage,
        success: executionResult.exitCode === 0
      });

      // Update user progress
      const userProgress = await storage.getUserProgress(req.user!.id);
      if (userProgress) {
        const languageUsed = { ...userProgress.languagesUsed };
        languageUsed[language] = (languageUsed[language] || 0) + 1;
        
        // Calculate new averages
        const totalExecutions = userProgress.totalExecutions + 1;
        const successfulExecutions = userProgress.successfulExecutions + (executionResult.exitCode === 0 ? 1 : 0);
        const averageExecutionTime = (userProgress.averageExecutionTime * userProgress.totalExecutions + executionResult.executionTime) / totalExecutions;
        
        await storage.updateUserProgress(req.user!.id, {
          problemsSolved: userProgress.problemsSolved + 1,
          languagesUsed: languageUsed,
          totalExecutions,
          successfulExecutions,
          averageExecutionTime,
          lastActive: new Date()
        });
      }

      // Stage 2/3: Buffer analytics in Redis/memory instead of per-run DB insert
      await recordExecutionAnalytics(
        req.user!.id,
        language,
        executionResult.exitCode === 0,
        executionResult.executionTime
      );

      res.json({ ...executionResult, historyId: executionHistory.id });
    } catch (error) {
      console.error("Code execution error:", error);
      res.status(500).json({ message: "Failed to execute code" });
    }
  });

  // Get code template for a language
  app.get("/api/template/:language", requireAuth, async (req, res) => {
    try {
      const { language } = req.params;
      const template = codeExecutionService.getTemplate(language);
      res.json({ template, language });
    } catch (error) {
      console.error("Template error:", error);
      res.status(500).json({ message: "Failed to get template" });
    }
  });

  // Enhanced AI analysis endpoint (combines all AI features)
  app.post("/api/analyze", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { code, language, analysisType = "all" } = req.body;
      
      if (!code || !language) {
        return res.status(400).json({ message: "Code and language are required" });
      }

      const normalizedType =
        analysisType === "debug" || analysisType === "complexity" || analysisType === "concepts"
          ? analysisType
          : "all";

      const ai = await runCachedQuotaAi(req, res, code, language, normalizedType);
      if (ai.blockedStatus) {
        return res.status(ai.blockedStatus).json({ message: ai.blockedMessage });
      }
      const results = ai.data;

      // Save comprehensive analysis to database
      const storage = await storagePromise;
      const submission = await storage.createCodeSubmission({
        userId: req.user!.id,
        code,
        language,
        timeComplexity: results.complexity?.timeComplexity || null,
        spaceComplexity: results.complexity?.spaceComplexity || null,
        concepts: results.concepts?.concepts || [],
        aiSuggestions: JSON.stringify({
          debug: results.debug?.suggestions || [],
          recommendations: results.concepts?.recommendations || []
        }),
        debuggingResults: JSON.stringify(results.debug || null)
      });

      // Update user progress
      const userProgress = await storage.getUserProgress(req.user!.id);
      if (userProgress) {
        await storage.updateUserProgress(req.user!.id, {
          bugsFixed: userProgress.bugsFixed + (results.debug ? 1 : 0),
          lastActive: new Date()
        });
      }

      res.json(results);
    } catch (error: any) {
      console.error("AI analysis error:", error);
      const isRateLimit = error?.status === 429 || error?.message?.includes("Rate limit");
      const status = error?.status === 503 ? 503 : isRateLimit ? 429 : 500;
      const message = isRateLimit
        ? "AI rate limit reached. Please wait a few moments before requesting another analysis."
        : (error?.message || "Failed to analyze code");
      res.status(status).json({ message });
    }
  });

  // Get execution history
  app.get("/api/execution-history", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const limit = parseInt(req.query.limit as string) || 50;
      const history = await storage.getExecutionHistoryByUser(req.user!.id, limit);
      res.json(history);
    } catch (error) {
      console.error("Execution history error:", error);
      res.status(500).json({ message: "Failed to fetch execution history" });
    }
  });

  // Get specific execution history item
  app.get("/api/execution-history/:id", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const history = await storage.getExecutionHistory(req.params.id);
      
      if (!history || history.userId !== req.user!.id) {
        return res.status(404).json({ message: "Execution history not found" });
      }
      
      res.json(history);
    } catch (error) {
      console.error("Execution history item error:", error);
      res.status(500).json({ message: "Failed to fetch execution history item" });
    }
  });

  // Delete execution history item
  app.delete("/api/execution-history/:id", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const history = await storage.getExecutionHistory(req.params.id);
      
      if (!history || history.userId !== req.user!.id) {
        return res.status(404).json({ message: "Execution history not found" });
      }
      
      await storage.deleteExecutionHistory(req.params.id);
      res.json({ message: "Execution history deleted successfully" });
    } catch (error) {
      console.error("Delete execution history error:", error);
      res.status(500).json({ message: "Failed to delete execution history" });
    }
  });

  // Get learning analytics
  app.get("/api/analytics", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const days = parseInt(req.query.days as string) || 30;
      const analytics = await storage.getLearningAnalyticsByUser(req.user!.id, days);
      
      // Get user progress for additional stats
      const progress = await storage.getUserProgress(req.user!.id);
      
      res.json({ analytics, progress });
    } catch (error) {
      console.error("Analytics error:", error);
      res.status(500).json({ message: "Failed to fetch analytics" });
    }
  });

  // Get dashboard data (combined analytics and history)
  app.get("/api/dashboard", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const days = parseInt(req.query.days as string) || 7;
      
      const [analytics, progress, recentHistory, user] = await Promise.all([
        storage.getLearningAnalyticsByUser(req.user!.id, days),
        storage.getUserProgress(req.user!.id),
        storage.getExecutionHistoryByUser(req.user!.id, 10),
        storage.getUser(req.user!.id)
      ]);
      
      // Calculate additional metrics
      const totalExecutions = progress?.totalExecutions || 0;
      const successRate = totalExecutions > 0 ? ((progress?.successfulExecutions || 0) / totalExecutions) * 100 : 0;
      const favoriteLanguage = progress?.favoriteLanguage || 
        Object.keys(progress?.languagesUsed || {}).reduce((a, b) => 
          (progress?.languagesUsed?.[a] || 0) > (progress?.languagesUsed?.[b] || 0) ? a : b, 'javascript');
      
      res.json({
        analytics,
        progress,
        recentHistory,
        metrics: {
          totalExecutions,
          successRate,
          favoriteLanguage,
          averageExecutionTime: progress?.averageExecutionTime || 0,
          streak: user?.streak || 0,
          level: user?.level || 1
        }
      });
    } catch (error) {
      console.error("Dashboard error:", error);
      res.status(500).json({ message: "Failed to fetch dashboard data" });
    }
  });

  // --- Battle Mode Endpoints ---

  app.get("/api/problems/search", requireAuth, async (req, res) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q : "";
      const storage = await storagePromise;
      const results = await storage.searchProblemBank(q, 12);
      res.json(
        results.map((r) => ({
          id: r.id,
          title: r.title,
          topic: r.topic,
          difficulty: r.difficulty,
          cached: true,
        }))
      );
    } catch (error) {
      console.error("Problem search error:", error);
      res.status(500).json({ message: "Failed to search problems" });
    }
  });
  
  app.post("/api/battles/create", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { prompt, durationMinutes, teamSize } = req.body;
      if (!prompt) return res.status(400).json({ message: "Problem prompt is required" });

      const storage = await storagePromise;
      const normalized = normalizeBattlePrompt(prompt);

      // Check PostgreSQL/Redis problem_bank first (0 Groq tokens on match)
      const cached = await storage.findCachedProblem(normalized);
      let problemText: string;
      let startingCode: Record<string, string>;
      let testCases: any;
      let optimalSolution: string | null = null;
      let optimalSolutions: Record<string, string> | null = null;

      if (cached) {
        problemText = cached.problem;
        startingCode = cached.startingCode || {};
        testCases = cached.testCases;
        optimalSolutions = cached.solutions && Object.keys(cached.solutions).length > 0 ? cached.solutions : null;
        optimalSolution =
          cached.optimalSolution ||
          cached.solutions?.python ||
          cached.solutions?.cpp ||
          cached.solutions?.java ||
          null;
        await storage.incrementProblemUsage(cached.id);
      } else {
        // Only call Groq when the user asks a brand-new question not in problem_bank
        const { generateBattleProblem } = await import("./gemini");
        const generatedResult = await generateBattleProblem(prompt);
        problemText = generatedResult.problem;
        startingCode = generatedResult.startingCode;
        testCases = generatedResult.testCases;

        const titleMatch = problemText.match(/^###\s+(.+)$/m);
        const generatedTitle = titleMatch ? titleMatch[1].trim() : "";
        const targetTitle = generatedTitle || `${prompt.slice(0, 60)} (${Date.now()})`;
        await storage.saveProblemToBank({
          normalizedPrompt: normalized || targetTitle.toLowerCase(),
          topic: "custom",
          difficulty: "medium",
          title: targetTitle,
          problem: problemText,
          startingCode,
          testCases,
          optimalSolution: null,
          solutions: {},
        });
      }

      const battle = await storage.createBattle({
        creatorId: req.user!.id,
        problemPrompt: prompt,
        generatedProblem: problemText,
        startingCode,
        testCases,
        optimalSolution,
        optimalSolutions,
        teamSize: teamSize || 1,
        durationMinutes: durationMinutes || 30
      });

      await storage.createBattleParticipant({
        battleId: battle.id,
        userId: req.user!.id
      });

      res.json(battle);
    } catch (error: any) {
      console.error("Battle creation error:", error);
      const isRateLimit = error?.status === 429 || error?.message?.includes("Rate limit");
      const status = isRateLimit ? 429 : 500;
      const message = isRateLimit
        ? "AI rate limit reached. Please wait a few moments before creating another battle."
        : (error?.message || "Failed to create battle");
      res.status(status).json({ message });
    }
  });

  app.post("/api/battles/:id/join", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const battle = await storage.getBattle(req.params.id);
      if (!battle) return res.status(404).json({ message: "Battle not found" });
      
      if (battle.status !== "waiting") {
        return res.status(400).json({ message: "Battle has already started or finished" });
      }

      const participants = await storage.getBattleParticipants(battle.id);
      if (participants.some(p => p.userId === req.user!.id)) {
        return res.json({ message: "Already joined" }); // Idempotent
      }

      await storage.createBattleParticipant({
        battleId: battle.id,
        userId: req.user!.id
      });

      await publishBattleUpdate(battle.id, "joined", { userId: req.user!.id });
      res.json({ success: true });
    } catch (error) {
      console.error("Battle join error:", error);
      res.status(500).json({ message: "Failed to join battle" });
    }
  });

  app.post("/api/battles/:id/start", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const battle = await storage.getBattle(req.params.id);
      if (!battle) return res.status(404).json({ message: "Battle not found" });

      if (battle.creatorId !== req.user!.id) {
        return res.status(403).json({ message: "Only the creator can start the battle" });
      }

      const updated = await storage.updateBattle(battle.id, {
        status: "active",
        startedAt: new Date()
      });

      await publishBattleUpdate(battle.id, "started");
      res.json(updated);
    } catch (error) {
      console.error("Battle start error:", error);
      res.status(500).json({ message: "Failed to start battle" });
    }
  });

  app.get("/api/battles/history", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const historyData = await storage.getUserBattleHistory(req.user!.id, 30);
      res.json(historyData);
    } catch (error) {
      console.error("Battle history fetch error:", error);
      res.status(500).json({ message: "Failed to fetch battle history" });
    }
  });

  app.get("/api/battles/:id", requireAuth, async (req, res) => {
    try {
      const storage = await storagePromise;
      const battle = await storage.getBattle(req.params.id);
      if (!battle) return res.status(404).json({ message: "Battle not found" });

      const participants = await storage.getBattleParticipants(battle.id);
      
      // Get full user profiles for participants
      const users = await Promise.all(
        participants.map(async (p) => {
          const user = await storage.getUser(p.userId);
          return { ...p, username: user?.username };
        })
      );

      const submissions = await storage.getBattleSubmissions(battle.id);

      // Never leak hidden judge test cases to clients while battle is in progress
      const sanitizedBattle = battle.testCases
        ? {
            ...battle,
            testCases: {
              ...battle.testCases,
              totalCount: battle.testCases.cases.length,
              hiddenCount: battle.testCases.cases.filter((c) => c.isHidden).length,
              cases: battle.testCases.cases.filter((c) => !c.isHidden),
            },
          }
        : battle;

      res.json({ battle: sanitizedBattle, participants: users, submissions });
    } catch (error) {
      console.error("Battle fetch error:", error);
      res.status(500).json({ message: "Failed to fetch battle" });
    }
  });

  app.post("/api/battles/:id/run-tests", requireAuth, execLimiter, async (req, res) => {
    try {
      const { code, language } = req.body;
      if (!code || !language) {
        return res.status(400).json({ message: "Code and language are required" });
      }

      const storage = await storagePromise;
      const battle = await storage.getBattle(req.params.id);
      if (!battle) return res.status(404).json({ message: "Battle not found" });
      if (battle.status !== "active") {
        return res.status(400).json({ message: "Battle is not active" });
      }
      if (!battle.testCases || !battle.testCases.cases?.length) {
        return res.status(400).json({ message: "No test cases configured for this battle" });
      }

      const { runBattleTestSuite } = await import("./battle-judge");
      const summary = await runBattleTestSuite(code, language, battle.testCases, false);
      res.json(summary);
    } catch (error: any) {
      console.error("Battle run-tests error:", error);
      res.status(500).json({ message: error?.message || "Failed to run tests" });
    }
  });

  app.post("/api/battles/:id/submit", requireAuth, async (req, res) => {
    try {
      const { code, language } = req.body;
      const storage = await storagePromise;
      const battle = await storage.getBattle(req.params.id);
      
      if (!battle) return res.status(404).json({ message: "Battle not found" });
      if (battle.status !== "active" && battle.status !== "evaluating") {
        return res.status(400).json({ message: "Battle is not active" });
      }

      const { runBattleTestSuite, calculateHybridBattleScore } = await import("./battle-judge");
      const testSummary =
        battle.testCases && battle.testCases.cases?.length
          ? await runBattleTestSuite(code, language, battle.testCases, true)
          : null;

      // Check if user already submitted
      const existingSubmissions = await storage.getBattleSubmissions(battle.id);
      let userSub = existingSubmissions.find(s => s.userId === req.user!.id);
      
      if (!userSub) {
        userSub = await storage.createBattleSubmission({
          battleId: battle.id,
          userId: req.user!.id,
          code,
          language,
          isFinal: true,
          testResults: testSummary
        });
      } else {
        userSub = await storage.updateBattleSubmission(userSub.id, {
          code,
          language,
          isFinal: true,
          testResults: testSummary
        });
      }

      // Check if everyone has submitted
      const participants = await storage.getBattleParticipants(battle.id);
      const allSubmissions = await storage.getBattleSubmissions(battle.id);
      
      const allSubmitted = participants.every(p => 
        allSubmissions.some(s => s.userId === p.userId && s.isFinal)
      );

      if (allSubmitted && battle.status === "active") {
        // Mark as evaluating to prevent double trigger
        await storage.updateBattle(battle.id, { status: "evaluating" });
        
        const hasPreStoredSolution =
          Boolean(battle.optimalSolution) ||
          Boolean(battle.optimalSolutions && Object.keys(battle.optimalSolutions).length > 0);
        const allHaveTests = allSubmissions.every((s) => s.testResults && s.testResults.total > 0);

        let evalResult: { optimalSolution?: string; rankings: Array<{ userId: string; score: number; qualityBonus?: number; feedback: string }> } | null = null;

        // Skip Groq completely if problem_bank already provided solutions AND test cases ran (0 Groq tokens)
        if (!hasPreStoredSolution || !allHaveTests) {
          const { evaluateBattleSubmissions } = await import("./gemini");
          try {
            evalResult = await evaluateBattleSubmissions(
              battle.generatedProblem,
              allSubmissions.map((s) => ({
                userId: s.userId,
                code: s.code,
                language: s.language,
                testPassed: s.testResults?.passed,
                testTotal: s.testResults?.total,
                executionTimeMs: s.testResults?.executionTimeMs,
              }))
            );
          } catch (evalError) {
            console.error("AI evaluation failed, scoring deterministically from test cases:", evalError);
          }
        }

        // Compute deterministic hybrid scores (80 pts test cases + 10 pts speed + 10 pts quality)
        const scored = allSubmissions.map(sub => {
          const aiInfo = evalResult?.rankings?.find(r => r.userId === sub.userId);
          if (sub.testResults && sub.testResults.total > 0) {
            const { score, breakdown } = calculateHybridBattleScore(sub.testResults, aiInfo?.qualityBonus);
            const feedback = aiInfo?.feedback ? `${breakdown} — ${aiInfo.feedback}` : breakdown;
            return { sub, score, feedback };
          }
          return {
            sub,
            score: aiInfo?.score ?? 0,
            feedback: aiInfo?.feedback ?? "Evaluated without test suite.",
          };
        });

        // Rank by score desc, then passed tests desc, then runtime asc, then submittedAt asc
        scored.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          const passedDiff = (b.sub.testResults?.passed ?? 0) - (a.sub.testResults?.passed ?? 0);
          if (passedDiff !== 0) return passedDiff;
          const timeDiff = (a.sub.testResults?.executionTimeMs ?? 999999) - (b.sub.testResults?.executionTimeMs ?? 999999);
          if (timeDiff !== 0) return timeDiff;
          return new Date(a.sub.submittedAt).getTime() - new Date(b.sub.submittedAt).getTime();
        });

        for (let i = 0; i < scored.length; i++) {
          const { sub, score, feedback } = scored[i];
          await storage.updateBattleSubmission(sub.id, {
            aiScore: score,
            aiFeedback: feedback,
            rank: i + 1,
          });
        }

        await storage.updateBattle(battle.id, {
          status: "finished",
          optimalSolution: evalResult?.optimalSolution || battle.optimalSolution,
          endedAt: new Date(),
        });
        await publishBattleUpdate(battle.id, "finished");
      } else {
        await publishBattleUpdate(battle.id, "submitted", { userId: req.user!.id });
      }

      res.json({ success: true, submission: userSub, testResults: testSummary });
    } catch (error) {
      console.error("Battle submit error:", error);
      res.status(500).json({ message: "Failed to submit solution" });
    }
  });

  const httpServer = createServer(app);

  const wss = new WebSocketServer({ noServer: true });
  
  const tempDir = join(os.tmpdir(), "codementor");

  wss.on('connection', (ws) => {
    let currentProcess: any = null;
    let fileToClean: string | null = null;
    
    ws.on('message', async (message) => {
      try {
        const msg = JSON.parse(message.toString());
        if (msg.type === "init") {
          const { code, language } = msg;
          const id = randomUUID();
          
          let command = "";
          let args: string[] = [];
          
          if (language === "python" || language === "py") {
             const file = join(tempDir, `${id}.py`);
             writeFileSync(file, code);
             fileToClean = file;
             command = "python";
             args = [file];
          } else if (language === "javascript" || language === "js") {
             const file = join(tempDir, `${id}.js`);
             writeFileSync(file, code);
             fileToClean = file;
             command = "node";
             args = [file];
          } else if (language === "cpp" || language === "c++") {
             const srcFile = join(tempDir, `${id}.cpp`);
             const outFile = join(tempDir, process.platform === 'win32' ? `${id}.exe` : `${id}_a.out`);
             writeFileSync(srcFile, code);
             fileToClean = srcFile;
             
             // Compile first
             ws.send(JSON.stringify({ type: "output", data: "Compiling...\r\n" }));
             const compile = spawn("g++", ["-O2", "-static", srcFile, "-o", outFile]);
             await new Promise((resolve) => compile.on("close", resolve));
             
             command = outFile;
             args = [];
             // we should clean outfile too later
          } else {
             ws.send(JSON.stringify({ type: "error", data: `Language ${language} interactive mode not fully supported yet.\r\n` }));
             ws.close();
             return;
          }

          currentProcess = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });

          currentProcess.stdout.on("data", (data: any) => {
            // Send stdout back to xterm
            ws.send(JSON.stringify({ type: "output", data: data.toString() }));
          });

          currentProcess.stderr.on("data", (data: any) => {
            ws.send(JSON.stringify({ type: "output", data: data.toString() }));
          });

          currentProcess.on("close", (code: number) => {
            ws.send(JSON.stringify({ type: "exit", code }));
            if (fileToClean) {
              try { unlinkSync(fileToClean); } catch (e) {}
            }
          });
          
          currentProcess.on("error", (err: any) => {
             ws.send(JSON.stringify({ type: "error", data: err.message }));
          });

        } else if (msg.type === "input" && currentProcess && currentProcess.stdin) {
          currentProcess.stdin.write(msg.data);
        }
      } catch (err) {
        console.error("WS msg error", err);
      }
    });

    ws.on('close', () => {
      if (currentProcess) {
        currentProcess.kill();
      }
      if (fileToClean) {
        try { unlinkSync(fileToClean); } catch (e) {}
      }
    });
  });

  const battleWss = new WebSocketServer({ noServer: true });
  battleWss.on("connection", (ws, request) => {
    const { query } = parse(request.url || "", true);
    const battleId = typeof query.battleId === "string" ? query.battleId : "";
    if (!battleId) {
      ws.close();
      return;
    }
    subscribeBattleSocket(battleId, ws);
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const { pathname } = parse(request.url || '');
    if (pathname === '/api/execute-ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else if (pathname === '/api/battles-ws') {
      battleWss.handleUpgrade(request, socket, head, (ws) => {
        battleWss.emit('connection', ws, request);
      });
    }
  });

  return httpServer;
}
