import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, json, integer, boolean, real, bigint, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  email: text("email").notNull().unique(),
  password: text("password").notNull(),
  level: integer("level").notNull().default(1),
  xp: integer("xp").notNull().default(0),
  streak: integer("streak").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const codeSubmissions = pgTable("code_submissions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  code: text("code").notNull(),
  language: text("language").notNull(),
  timeComplexity: text("time_complexity"),
  spaceComplexity: text("space_complexity"),
  concepts: json("concepts").$type<string[]>().default([]),
  aiSuggestions: text("ai_suggestions"),
  debuggingResults: text("debugging_results"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const executionHistory = pgTable("execution_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  code: text("code").notNull(),
  language: text("language").notNull(),
  stdin: text("stdin"),
  output: text("output").notNull(),
  error: text("error"),
  exitCode: integer("exit_code").notNull(),
  executionTime: bigint("execution_time", { mode: 'number' }).notNull(), // in milliseconds
  memoryUsage: bigint("memory_usage", { mode: 'number' }), // in KB if available
  success: boolean("success").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const userProgress = pgTable("user_progress", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  problemsSolved: integer("problems_solved").notNull().default(0),
  bugsFixed: integer("bugs_fixed").notNull().default(0),
  languagesUsed: json("languages_used").$type<Record<string, number>>().default({}),
  achievements: json("achievements").$type<string[]>().default([]),
  totalExecutions: integer("total_executions").notNull().default(0),
  successfulExecutions: integer("successful_executions").notNull().default(0),
  lastSuccessfulDay: date("last_successful_day"),
  dailySuccesses: integer("daily_successes").notNull().default(0),
  averageExecutionTime: real("average_execution_time").notNull().default(0),
  favoriteLanguage: text("favorite_language"),
  lastActive: timestamp("last_active").notNull().defaultNow(),
});

export const learningAnalytics = pgTable("learning_analytics", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  date: timestamp("date").notNull().defaultNow(),
  language: text("language").notNull(),
  executionsCount: integer("executions_count").notNull().default(1),
  successRate: real("success_rate").notNull().default(0),
  averageTime: real("average_time").notNull().default(0),
  complexityScore: real("complexity_score").notNull().default(0),
  conceptsLearned: json("concepts_learned").$type<string[]>().default([]),
});

export interface BattleParamSpec {
  name: string;
  type: "int" | "double" | "bool" | "string" | "int[]" | "string[]" | "int[][]";
}

export interface BattleTestCase {
  id: number;
  input: Record<string, any>;
  expectedOutput: any;
  isHidden?: boolean;
}

export interface BattleTestSuite {
  functionName: string;
  params: BattleParamSpec[];
  returnType: BattleParamSpec["type"];
  cases: BattleTestCase[];
}

export interface BattleTestCaseResult {
  id: number;
  passed: boolean;
  isHidden?: boolean;
  inputDisplay: string;
  expectedDisplay: string;
  actualDisplay: string;
  stdout?: string;
  error?: string;
}

export interface BattleSubmissionTestSummary {
  passed: number;
  total: number;
  executionTimeMs: number;
  compileError?: string;
  results: BattleTestCaseResult[];
}

export const problemBank = pgTable("problem_bank", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  normalizedPrompt: text("normalized_prompt").notNull(),
  topic: text("topic").notNull().default("general"),
  difficulty: varchar("difficulty").notNull().default("medium"),
  title: text("title").notNull().unique(),
  problem: text("problem").notNull(),
  startingCode: json("starting_code").$type<Record<string, string>>().default({}),
  testCases: json("test_cases").$type<BattleTestSuite>().notNull(),
  optimalSolution: text("optimal_solution"),
  solutions: json("solutions").$type<Record<string, string>>().default({}),
  usageCount: integer("usage_count").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const battles = pgTable("battles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  creatorId: varchar("creator_id").notNull().references(() => users.id),
  problemPrompt: text("problem_prompt").notNull(),
  generatedProblem: text("generated_problem").notNull(),
  startingCode: json("starting_code").$type<Record<string, string>>().default({}),
  testCases: json("test_cases").$type<BattleTestSuite | null>().default(null),
  teamSize: integer("team_size").notNull().default(1),
  durationMinutes: integer("duration_minutes").notNull().default(30),
  status: varchar("status").notNull().default("waiting"), // waiting, active, evaluating, finished
  optimalSolution: text("optimal_solution"),
  optimalSolutions: json("optimal_solutions").$type<Record<string, string> | null>().default(null),
  startedAt: timestamp("started_at"),
  endedAt: timestamp("ended_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const battleParticipants = pgTable("battle_participants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  battleId: varchar("battle_id").notNull().references(() => battles.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id),
  joinedAt: timestamp("joined_at").notNull().defaultNow(),
});

export const battleSubmissions = pgTable("battle_submissions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  battleId: varchar("battle_id").notNull().references(() => battles.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id),
  code: text("code").notNull(),
  language: text("language").notNull(),
  isFinal: boolean("is_final").notNull().default(true),
  aiScore: integer("ai_score"),
  aiFeedback: text("ai_feedback"),
  testResults: json("test_results").$type<BattleSubmissionTestSummary | null>().default(null),
  rank: integer("rank"),
  submittedAt: timestamp("submitted_at").notNull().defaultNow(),
});

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
});

export const insertCodeSubmissionSchema = createInsertSchema(codeSubmissions).omit({
  id: true,
  createdAt: true,
});

export const insertExecutionHistorySchema = createInsertSchema(executionHistory).omit({
  id: true,
  createdAt: true,
});

export const insertUserProgressSchema = createInsertSchema(userProgress).omit({
  id: true,
});

export const insertLearningAnalyticsSchema = createInsertSchema(learningAnalytics).omit({
  id: true,
  date: true,
});

export const insertBattleSchema = createInsertSchema(battles).omit({
  id: true,
  createdAt: true,
  startedAt: true,
  endedAt: true,
  status: true,
});

export const insertBattleParticipantSchema = createInsertSchema(battleParticipants).omit({
  id: true,
  joinedAt: true,
});

export const insertBattleSubmissionSchema = createInsertSchema(battleSubmissions).omit({
  id: true,
  submittedAt: true,
});

export const insertProblemBankSchema = createInsertSchema(problemBank).omit({
  id: true,
  createdAt: true,
  usageCount: true,
});

export type InsertProblemBank = z.infer<typeof insertProblemBankSchema>;
export type ProblemBankEntry = typeof problemBank.$inferSelect;

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type InsertCodeSubmission = z.infer<typeof insertCodeSubmissionSchema>;
export type CodeSubmission = typeof codeSubmissions.$inferSelect;
export type InsertExecutionHistory = z.infer<typeof insertExecutionHistorySchema>;
export type ExecutionHistory = typeof executionHistory.$inferSelect;
export type InsertUserProgress = z.infer<typeof insertUserProgressSchema>;
export type UserProgress = typeof userProgress.$inferSelect;
export type InsertLearningAnalytics = z.infer<typeof insertLearningAnalyticsSchema>;
export type LearningAnalytics = typeof learningAnalytics.$inferSelect;
// Drizzle's insert type retains the declared JSON column shapes; the generated
// Zod schemas otherwise widen test suites, submissions and solutions to JSON.
export type InsertBattle = Omit<typeof battles.$inferInsert, "id" | "createdAt" | "startedAt" | "endedAt" | "status">;
export type Battle = typeof battles.$inferSelect;
export type InsertBattleParticipant = z.infer<typeof insertBattleParticipantSchema>;
export type BattleParticipant = typeof battleParticipants.$inferSelect;
export type InsertBattleSubmission = Omit<typeof battleSubmissions.$inferInsert, "id" | "submittedAt">;
export type BattleSubmission = typeof battleSubmissions.$inferSelect;
