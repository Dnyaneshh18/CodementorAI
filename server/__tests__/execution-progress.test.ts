import { test } from "node:test";
import assert from "node:assert/strict";
import { currentStreak, dailyProgress, executionUpdates } from "../execution-progress";
import type { ExecutionHistory, User, UserProgress } from "@shared/schema";

const today = new Date("2026-12-12T00:00:01Z");
const user: User = { id: "1", createdAt: today, email: "", username: "", password: "", level: 1, xp: 990, streak: 2 };
const progress: UserProgress = {
  id: "1", userId: user.id, problemsSolved: 1, totalExecutions: 2, successfulExecutions: 1,
  lastSuccessfulDay: "2026-12-11", dailySuccesses: 1, averageExecutionTime: 20, lastActive: today,
  languagesUsed: { python: 2 }, achievements: [], favoriteLanguage: null, bugsFixed: 0,
};
const run: ExecutionHistory = {
  id: "1", userId: user.id, createdAt: today, language: "python", code: "", output: "", error: "", stdin: "",
  exitCode: 0, success: true, executionTime: 50, memoryUsage: null,
};

test("failures update attempts and averages only", () => {
  const updates = executionUpdates(user, progress, { ...run, success: false, exitCode: 1 }, today);
  const after = { ...progress, ...updates.progress };
  assert.equal(after.totalExecutions, 3);
  assert.equal(after.averageExecutionTime, 30);
  assert.equal(after.languagesUsed?.python, 3);
  assert.equal(after.problemsSolved, 1);
  assert.equal(after.successfulExecutions, 1);
  assert.equal(updates.user, undefined);
  assert.deepEqual(dailyProgress(after, today), { successes: 0, xp: 0 });
});

test("XP, level and streak use actual successes and UTC midnight, not a history page", () => {
  let current = user;
  let stats = progress;
  for (let i = 0; i < 6; i++) {
    const update = executionUpdates(current, stats, run, today);
    current = { ...current, ...update.user };
    stats = { ...stats, ...update.progress };
  }
  assert.equal(stats.problemsSolved, 7);
  assert.equal(stats.successfulExecutions, 7);
  assert.equal(current.xp, 1050);
  assert.equal(current.level, 2);
  assert.equal(current.streak, 3);
  assert.deepEqual(dailyProgress(stats, today), { successes: 6, xp: 60 });
  const later = new Date("2026-12-14T00:00:00Z");
  assert.equal(currentStreak(current, stats, later), 0);
  assert.equal(dailyProgress(stats, later).xp, 0);
  assert.equal(executionUpdates(current, stats, run, later).user?.streak, 1);
});
