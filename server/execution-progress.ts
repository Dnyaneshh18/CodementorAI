import type { ExecutionHistory, User, UserProgress } from "@shared/schema";

const XP_PER_SUCCESS = 10;
const XP_PER_LEVEL = 1000;
const day = (date: Date) => date.toISOString().slice(0, 10);

// A day is UTC, like AI quotas. History can be deleted, so earned XP and streaks
// live with progress rather than being recomputed from a limited history page.
export function dailyProgress(progress: UserProgress | undefined, now = new Date()) {
  const successes = progress?.lastSuccessfulDay === day(now) ? progress.dailySuccesses : 0;
  return { successes, xp: successes * XP_PER_SUCCESS };
}

export function currentStreak(user: User, progress: UserProgress | undefined, now = new Date()) {
  const last = progress?.lastSuccessfulDay;
  const yesterday = day(new Date(now.getTime() - 86_400_000));
  return last === day(now) || last === yesterday ? user.streak : 0;
}

export function executionUpdates(user: User, progress: UserProgress, run: ExecutionHistory, now = new Date()) {
  const total = progress.totalExecutions + 1;
  const languagesUsed = { ...progress.languagesUsed };
  languagesUsed[run.language] = (languagesUsed[run.language] ?? 0) + 1;
  const updates: Partial<UserProgress> = {
    languagesUsed,
    totalExecutions: total,
    averageExecutionTime: (progress.averageExecutionTime * progress.totalExecutions + run.executionTime) / total,
    lastActive: now,
  };
  if (!run.success) return { progress: updates };

  updates.successfulExecutions = progress.successfulExecutions + 1;
  updates.problemsSolved = progress.problemsSolved + 1;
  updates.dailySuccesses = dailyProgress(progress, now).successes + 1;
  updates.lastSuccessfulDay = day(now);
  const xp = user.xp + XP_PER_SUCCESS;
  const streak = currentStreak(user, progress, now) + (progress.lastSuccessfulDay === day(now) ? 0 : 1);
  return { progress: updates, user: { xp, level: 1 + Math.floor(xp / XP_PER_LEVEL), streak } };
}
