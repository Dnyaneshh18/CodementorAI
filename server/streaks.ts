import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import {
  activityLog,
  userStreaks,
  type ActivityType,
  type UserStreak,
} from "@shared/schema";

export function toUtcDateString(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

// India Standard Time (Asia/Kolkata, UTC+05:30) YYYY-MM-DD formatter
const istDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function toIstDateString(date = new Date()): string {
  return istDateFormatter.format(date);
}

export function startOfIstDay(date = new Date()): Date {
  return new Date(`${toIstDateString(date)}T00:00:00+05:30`);
}

export function istDayOfYear(date = new Date()): number {
  const ymd = toIstDateString(date);
  const [y, m, d] = ymd.split("-").map(Number);
  const start = Date.UTC(y, 0, 0);
  const current = Date.UTC(y, m - 1, d);
  return Math.floor((current - start) / 86_400_000);
}

function diffUtcDays(earlierYmd: string, laterYmd: string): number {
  const a = Date.parse(`${earlierYmd}T00:00:00Z`);
  const b = Date.parse(`${laterYmd}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export interface StreakHeatmapPoint {
  date: string;
  count: number;
}

export interface StreakSummary {
  currentStreak: number;
  longestStreak: number;
  freezeCount: number;
  lastActiveDate: string | null;
  freezeUsedToday: boolean;
  heatmap: StreakHeatmapPoint[];
}

export async function recordUserActivity(
  userId: string,
  activityType: ActivityType,
  now = new Date()
): Promise<{ streak: UserStreak; freezeUsed: boolean }> {
  const today = toUtcDateString(now);

  return db.transaction(async (tx) => {
    await tx.insert(activityLog).values({
      userId,
      activityType,
      date: today,
    });

    await tx
      .insert(userStreaks)
      .values({
        userId,
        currentStreak: 0,
        longestStreak: 0,
        freezeCount: 0,
        lastActiveDate: null,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: userStreaks.userId });

    const [existing] = await tx
      .select()
      .from(userStreaks)
      .where(eq(userStreaks.userId, userId));

    let currentStreak = existing?.currentStreak ?? 0;
    let longestStreak = existing?.longestStreak ?? 0;
    let freezeCount = existing?.freezeCount ?? 0;
    let freezeUsed = false;
    const lastActive = existing?.lastActiveDate ?? null;

    if (!lastActive) {
      currentStreak = 1;
    } else {
      const gap = diffUtcDays(lastActive, today);
      if (gap <= 0) {
        currentStreak = Math.max(1, currentStreak);
      } else if (gap === 1) {
        currentStreak = Math.max(0, currentStreak) + 1;
      } else if (gap === 2 && freezeCount > 0) {
        // Auto-consume 1 earned freeze when the user missed exactly 1 day
        freezeCount -= 1;
        freezeUsed = true;
        currentStreak = Math.max(0, currentStreak) + 1;
      } else {
        currentStreak = 1;
      }
    }

    longestStreak = Math.max(longestStreak, currentStreak);

    const [updated] = await tx
      .update(userStreaks)
      .set({
        currentStreak,
        longestStreak,
        freezeCount,
        lastActiveDate: today,
        updatedAt: now,
      })
      .where(eq(userStreaks.userId, userId))
      .returning();

    return { streak: updated, freezeUsed };
  });
}

export async function grantStreakFreeze(
  userId: string,
  amount = 1,
  now = new Date()
): Promise<UserStreak> {
  const delta = Math.max(0, Math.floor(amount));
  await db
    .insert(userStreaks)
    .values({
      userId,
      currentStreak: 0,
      longestStreak: 0,
      freezeCount: 0,
      lastActiveDate: null,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: userStreaks.userId });

  const [updated] = await db
    .update(userStreaks)
    .set({
      freezeCount: sql`${userStreaks.freezeCount} + ${delta}`,
      updatedAt: now,
    })
    .where(eq(userStreaks.userId, userId))
    .returning();

  return updated;
}

export async function getUserStreakSummary(
  userId: string,
  now = new Date()
): Promise<StreakSummary> {
  const today = toUtcDateString(now);
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 364);
  const startDate = toUtcDateString(start);

  const [streakRow] = await db
    .select()
    .from(userStreaks)
    .where(eq(userStreaks.userId, userId));

  const grouped = await db
    .select({
      date: activityLog.date,
      count: sql<number>`count(*)::int`,
    })
    .from(activityLog)
    .where(and(eq(activityLog.userId, userId), gte(activityLog.date, startDate)))
    .groupBy(activityLog.date)
    .orderBy(activityLog.date);

  const countMap = new Map<string, number>();
  for (const row of grouped) {
    countMap.set(String(row.date).slice(0, 10), Number(row.count));
  }

  const heatmap: StreakHeatmapPoint[] = [];
  const cursor = new Date(start);
  for (let i = 0; i < 365; i++) {
    const d = toUtcDateString(cursor);
    heatmap.push({ date: d, count: countMap.get(d) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  // Compute display streak without mutating DB if user missed >1 day and has no freeze
  let effectiveStreak = streakRow?.currentStreak ?? 0;
  const lastActive = streakRow?.lastActiveDate ? String(streakRow.lastActiveDate).slice(0, 10) : null;
  if (lastActive) {
    const gap = diffUtcDays(lastActive, today);
    if (gap > 2 || (gap === 2 && (streakRow?.freezeCount ?? 0) === 0)) {
      effectiveStreak = 0;
    }
  } else {
    effectiveStreak = 0;
  }

  return {
    currentStreak: effectiveStreak,
    longestStreak: streakRow?.longestStreak ?? 0,
    freezeCount: streakRow?.freezeCount ?? 0,
    lastActiveDate: lastActive,
    freezeUsedToday: false,
    heatmap,
  };
}
