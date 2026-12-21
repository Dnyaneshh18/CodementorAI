import type { IStorage } from "./storage";
import { executionUpdates } from "./execution-progress";
import { User, InsertUser, CodeSubmission, InsertCodeSubmission, UserProgress, InsertUserProgress, ExecutionHistory, InsertExecutionHistory, LearningAnalytics, InsertLearningAnalytics, Battle, InsertBattle, BattleParticipant, InsertBattleParticipant, BattleSubmission, InsertBattleSubmission, ProblemBankEntry, InsertProblemBank } from "@shared/schema";
import { db, readDb } from "./db";
import { users, codeSubmissions, executionHistory, userProgress, learningAnalytics, battles, battleParticipants, battleSubmissions, problemBank } from "@shared/schema";
import { eq, desc, and, gte, ilike, inArray, sql } from "drizzle-orm";
import session from "express-session";
import connectPg from "connect-pg-simple";
import pg from "pg";
import { getRedisClient } from "./redis";

const PostgresqlStore = connectPg(session);

export class DatabaseStorage implements IStorage {
  public sessionStore: session.Store;

  constructor() {
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: Math.max(2, parseInt(process.env.PG_POOL_MAX || "20", 10)),
    });

    // Ensure scaling columns, problem_bank table, and indexes exist
    pool.query(`
      ALTER TABLE battles ADD COLUMN IF NOT EXISTS test_cases json DEFAULT NULL;
      ALTER TABLE battles ADD COLUMN IF NOT EXISTS optimal_solutions json DEFAULT NULL;
      ALTER TABLE battle_submissions ADD COLUMN IF NOT EXISTS test_results json DEFAULT NULL;
      CREATE TABLE IF NOT EXISTS problem_bank (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
        normalized_prompt text NOT NULL,
        topic text NOT NULL DEFAULT 'general',
        difficulty varchar NOT NULL DEFAULT 'medium',
        title text NOT NULL UNIQUE,
        problem text NOT NULL,
        starting_code json DEFAULT '{}'::json,
        test_cases json NOT NULL,
        optimal_solution text,
        solutions json DEFAULT '{}'::json,
        usage_count integer NOT NULL DEFAULT 0,
        created_at timestamp NOT NULL DEFAULT now()
      );
      ALTER TABLE problem_bank ADD COLUMN IF NOT EXISTS solutions json DEFAULT '{}'::json;
      CREATE INDEX IF NOT EXISTS idx_problem_bank_prompt ON problem_bank (normalized_prompt);
      CREATE INDEX IF NOT EXISTS idx_exec_history_user_created ON execution_history (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_battles_creator_created ON battles (creator_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_battle_participants_user ON battle_participants (user_id, battle_id);
      CREATE INDEX IF NOT EXISTS idx_battle_submissions_battle ON battle_submissions (battle_id, rank);
    `).catch((err) => console.warn("Failed to ensure scaling schema:", err.message));
    
    this.sessionStore = new PostgresqlStore({
      pool,
      createTableIfMissing: true,
      pruneSessionInterval: 60 * 24,
    });
  }

  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.username, username));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));
    return user;
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const [user] = await db.insert(users).values({ ...insertUser }).returning();
    
    await this.createUserProgress({
      userId: user.id,
      problemsSolved: 0,
      bugsFixed: 0,
      languagesUsed: {},
      achievements: [],
      lastActive: new Date()
    });
    
    return user;
  }

  async updateUser(id: string, updates: Partial<User>): Promise<User | undefined> {
    const [user] = await db.update(users).set(updates).where(eq(users.id, id)).returning();
    return user;
  }

  async createCodeSubmission(submission: InsertCodeSubmission): Promise<CodeSubmission> {
    const [result] = await db.insert(codeSubmissions).values(submission as any).returning();
    return result;
  }

  async getCodeSubmissionsByUser(userId: string): Promise<CodeSubmission[]> {
    return await readDb.select().from(codeSubmissions)
      .where(eq(codeSubmissions.userId, userId))
      .orderBy(desc(codeSubmissions.createdAt))
      .limit(50);
  }

  async getCodeSubmission(id: string): Promise<CodeSubmission | undefined> {
    const [submission] = await readDb.select().from(codeSubmissions).where(eq(codeSubmissions.id, id));
    return submission;
  }

  async getUserProgress(userId: string): Promise<UserProgress | undefined> {
    const [progress] = await readDb.select().from(userProgress).where(eq(userProgress.userId, userId));
    return progress;
  }

  async createUserProgress(progress: InsertUserProgress): Promise<UserProgress> {
    const [result] = await db.insert(userProgress).values(progress as any).returning();
    return result;
  }

  async updateUserProgress(userId: string, updates: Partial<UserProgress>): Promise<UserProgress | undefined> {
    const [progress] = await db.update(userProgress).set(updates).where(eq(userProgress.userId, userId)).returning();
    return progress;
  }

  async recordExecution(history: InsertExecutionHistory): Promise<ExecutionHistory> {
    // Lock on the primary, not a potentially stale replica. One transaction per
    // completion prevents lost counters when multiple tabs or workers finish at once.
    return db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, history.userId)).for("update");
      let [progress] = await tx.select().from(userProgress).where(eq(userProgress.userId, history.userId)).for("update");
      if (!progress) [progress] = await tx.insert(userProgress).values({ userId: history.userId }).returning();
      const [run] = await tx.insert(executionHistory).values(history).returning();
      const updates = executionUpdates(user, progress, run);
      await tx.update(userProgress).set(updates.progress).where(eq(userProgress.id, progress.id));
      if (updates.user) await tx.update(users).set(updates.user).where(eq(users.id, user.id));
      return run;
    });
  }

  async createExecutionHistory(history: InsertExecutionHistory): Promise<ExecutionHistory> {
    const [result] = await db.insert(executionHistory).values(history).returning();
    return result;
  }

  async getExecutionHistoryByUser(userId: string, limit: number = 50): Promise<ExecutionHistory[]> {
    return await readDb.select().from(executionHistory)
      .where(eq(executionHistory.userId, userId))
      .orderBy(desc(executionHistory.createdAt))
      .limit(Math.min(limit, 100));
  }

  async getExecutionHistory(id: string): Promise<ExecutionHistory | undefined> {
    const [history] = await readDb.select().from(executionHistory).where(eq(executionHistory.id, id));
    return history;
  }

  async deleteExecutionHistory(id: string): Promise<boolean> {
    const [deleted] = await db.delete(executionHistory).where(eq(executionHistory.id, id)).returning();
    return !!deleted;
  }

  async createLearningAnalytics(analytics: InsertLearningAnalytics): Promise<LearningAnalytics> {
    const [result] = await db.insert(learningAnalytics).values(analytics as any).returning();
    return result;
  }

  async getLearningAnalyticsByUser(userId: string, days: number = 30): Promise<LearningAnalytics[]> {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    
    return await readDb.select().from(learningAnalytics)
      .where(
        and(
          eq(learningAnalytics.userId, userId),
          gte(learningAnalytics.date, cutoffDate)
        )
      )
      .orderBy(desc(learningAnalytics.date))
      .limit(200);
  }

  async updateLearningAnalytics(userId: string, language: string, data: Partial<LearningAnalytics>): Promise<LearningAnalytics> {
    const [result] = await db.insert(learningAnalytics).values({
      userId,
      language,
      executionsCount: data.executionsCount || 1,
      successRate: data.successRate || 0,
      averageTime: data.averageTime || 0,
      complexityScore: data.complexityScore || 0,
      conceptsLearned: (data.conceptsLearned || []) as any
    }).returning();
    
    return result;
  }

  // Battle Methods
  async createBattle(battle: InsertBattle): Promise<Battle> {
    const [result] = await db.insert(battles).values(battle).returning();
    return result;
  }

  async getBattle(id: string): Promise<Battle | undefined> {
    const [result] = await readDb.select().from(battles).where(eq(battles.id, id));
    return result;
  }

  async updateBattle(id: string, updates: Partial<Battle>): Promise<Battle | undefined> {
    const [result] = await db.update(battles).set(updates).where(eq(battles.id, id)).returning();
    return result;
  }

  async getBattles(): Promise<Battle[]> {
    return await readDb.select().from(battles).orderBy(desc(battles.createdAt)).limit(50);
  }

  async getUserBattles(userId: string): Promise<Battle[]> {
    const userBattles = await readDb.select({
      battle: battles
    })
    .from(battles)
    .innerJoin(battleParticipants, eq(battles.id, battleParticipants.battleId))
    .where(eq(battleParticipants.userId, userId))
    .orderBy(desc(battles.createdAt))
    .limit(30);
    
    return userBattles.map(row => row.battle);
  }

  async createBattleParticipant(participant: InsertBattleParticipant): Promise<BattleParticipant> {
    const [result] = await db.insert(battleParticipants).values(participant).returning();
    return result;
  }

  async getBattleParticipants(battleId: string): Promise<BattleParticipant[]> {
    return await readDb.select().from(battleParticipants).where(eq(battleParticipants.battleId, battleId));
  }

  async createBattleSubmission(submission: InsertBattleSubmission): Promise<BattleSubmission> {
    const [result] = await db.insert(battleSubmissions).values(submission).returning();
    return result;
  }

  async getBattleSubmissions(battleId: string): Promise<BattleSubmission[]> {
    return await readDb.select().from(battleSubmissions).where(eq(battleSubmissions.battleId, battleId));
  }

  async updateBattleSubmission(id: string, updates: Partial<BattleSubmission>): Promise<BattleSubmission | undefined> {
    const [result] = await db.update(battleSubmissions).set(updates).where(eq(battleSubmissions.id, id)).returning();
    return result;
  }

  // Batched battle history query (avoids N+1 queries at scale)
  async getUserBattleHistory(userId: string, limit: number = 30) {
    const battleRows = await this.getUserBattles(userId);
    const sliced = battleRows.slice(0, limit);
    if (sliced.length === 0) return [];

    const battleIds = sliced.map((b) => b.id);
    const [allParticipants, allSubmissions] = await Promise.all([
      readDb.select().from(battleParticipants).where(inArray(battleParticipants.battleId, battleIds)),
      readDb.select().from(battleSubmissions).where(inArray(battleSubmissions.battleId, battleIds)),
    ]);

    const userIds = Array.from(new Set(allParticipants.map((p) => p.userId)));
    const userRows = userIds.length > 0
      ? await readDb.select({ id: users.id, username: users.username }).from(users).where(inArray(users.id, userIds))
      : [];
    const usernameMap = new Map(userRows.map((u) => [u.id, u.username]));

    return sliced.map((b) => ({
      battle: b,
      participants: allParticipants
        .filter((p) => p.battleId === b.id)
        .map((p) => ({ ...p, username: usernameMap.get(p.userId) })),
      submissions: allSubmissions.filter((s) => s.battleId === b.id),
    }));
  }

  // Filter out SQL/shell/concurrency problems and rows without structured test cases or examples
  private readonly battleReadyCondition = sql`(
    lower(${problemBank.topic}) NOT LIKE '%database%'
    AND lower(${problemBank.topic}) NOT LIKE '%shell%'
    AND lower(${problemBank.topic}) NOT LIKE '%concurrency%'
    AND json_typeof(${problemBank.testCases}->'cases') = 'array'
    AND json_array_length(${problemBank.testCases}->'cases') > 0
    AND ${problemBank.problem} NOT ILIKE '%result format is in the following example%'
  )`;

  // Problem Bank Caching (Exact title match first, then all-token / topic match)
  async findCachedProblem(normalizedPrompt: string): Promise<ProblemBankEntry | undefined> {
    if (!normalizedPrompt) return undefined;

    const redis = getRedisClient();
    const cacheKey = `pbank:v3:${normalizedPrompt}`;
    if (redis && redis.status === "ready") {
      try {
        const cached = await redis.get(cacheKey);
        if (cached) return JSON.parse(cached) as ProblemBankEntry;
      } catch {}
    }

    // 1. Exact title/prompt match (e.g. "two sum" -> "Two Sum", NOT "Two Sum BSTs")
    const [exact] = await readDb
      .select()
      .from(problemBank)
      .where(and(eq(problemBank.normalizedPrompt, normalizedPrompt), this.battleReadyCondition))
      .limit(1);

    if (exact) {
      if (redis && redis.status === "ready") {
        redis.set(cacheKey, JSON.stringify(exact), "EX", 3600).catch(() => {});
      }
      return exact;
    }

    // 2. All-token match (e.g. "two sum sorted" matches "Two Sum II - Input Array Is Sorted")
    const tokens = normalizedPrompt.split(" ").filter((t) => t.length >= 2);
    if (tokens.length > 0) {
      const tokenConditions = tokens.map((t) => ilike(problemBank.normalizedPrompt, `%${t}%`));
      const [closestTitle] = await readDb
        .select()
        .from(problemBank)
        .where(and(...tokenConditions, this.battleReadyCondition))
        .orderBy(sql`length(${problemBank.normalizedPrompt}) asc`, problemBank.usageCount)
        .limit(1);

      if (closestTitle) {
        if (redis && redis.status === "ready") {
          redis.set(cacheKey, JSON.stringify(closestTitle), "EX", 3600).catch(() => {});
        }
        return closestTitle;
      }
    }

    // 3. Topic match (e.g. "binary trees", "dynamic programming") rotating least-used problems
    if (normalizedPrompt.length >= 3) {
      const [byTopic] = await readDb
        .select()
        .from(problemBank)
        .where(and(ilike(problemBank.topic, `%${normalizedPrompt}%`), this.battleReadyCondition))
        .orderBy(problemBank.usageCount)
        .limit(1);

      if (byTopic) {
        return byTopic;
      }
    }

    return undefined;
  }

  async searchProblemBank(query: string, limit: number = 8): Promise<ProblemBankEntry[]> {
    const clean = query.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    if (!clean) {
      return await readDb
        .select()
        .from(problemBank)
        .where(this.battleReadyCondition)
        .orderBy(desc(problemBank.usageCount))
        .limit(limit);
    }

    const tokens = clean.split(" ").filter((t) => t.length >= 1);
    const conditions = tokens.map((t) => ilike(problemBank.normalizedPrompt, `%${t}%`));

    return await readDb
      .select()
      .from(problemBank)
      .where(and(...conditions, this.battleReadyCondition))
      .orderBy(
        sql`CASE WHEN ${problemBank.normalizedPrompt} = ${clean} THEN 0 ELSE 1 END`,
        sql`length(${problemBank.normalizedPrompt}) asc`
      )
      .limit(limit);
  }

  async saveProblemToBank(entry: InsertProblemBank): Promise<ProblemBankEntry | undefined> {
    try {
      const [inserted] = await db
        .insert(problemBank)
        .values(entry as any)
        .onConflictDoNothing({ target: problemBank.title })
        .returning();

      const result = inserted || (
        await readDb.select().from(problemBank).where(eq(problemBank.title, entry.title)).limit(1)
      )[0];

      const redis = getRedisClient();
      if (result && redis && redis.status === "ready") {
        redis.set(`pbank:${entry.normalizedPrompt}`, JSON.stringify(result), "EX", 3600).catch(() => {});
      }
      return result;
    } catch (err: any) {
      console.warn("[ProblemBank] Failed to cache problem:", err.message);
      return undefined;
    }
  }

  async incrementProblemUsage(id: string): Promise<void> {
    db.update(problemBank)
      .set({ usageCount: sql`${problemBank.usageCount} + 1` })
      .where(eq(problemBank.id, id))
      .catch(() => {});
  }
}
