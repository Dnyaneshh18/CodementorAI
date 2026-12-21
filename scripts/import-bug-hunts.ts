import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { db, closeDb } from "../server/db";
import { bugHunts, type BugHuntVariantsMap } from "@shared/schema";

interface RawBugHuntItem {
  title: string;
  difficulty: string;
  expectedOutput: string;
  topic?: string;
  defaultLanguage: string;
  variantsJson: BugHuntVariantsMap;
}

const INPUT_PATH = path.resolve(process.cwd(), "Content", "codementor_bug_hunts_1000.json");
const REQUIRED_LANGS = ["python", "javascript", "typescript", "java", "cpp", "c"] as const;

function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function importBugHunts() {
  const items: RawBugHuntItem[] = JSON.parse(readFileSync(INPUT_PATH, "utf8"));
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Expected a non-empty JSON array of bug hunt items.");
  }

  const existing = await db
    .select({
      title: bugHunts.title,
      activeDate: bugHunts.activeDate,
    })
    .from(bugHunts);

  const existingTitles = new Set(existing.map((r) => r.title));
  const usedDates = new Set(existing.map((r) => String(r.activeDate).slice(0, 10)));

  // Start assigning new dates the day after the latest existing active_date (or today IST)
  let latestDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  for (const row of existing) {
    const d = String(row.activeDate).slice(0, 10);
    if (d > latestDate) latestDate = d;
  }

  const toInsert: Array<typeof bugHunts.$inferInsert> = [];
  let cursorDate = addDaysYmd(latestDate, 1);
  let skippedExisting = 0;
  let skippedInvalid = 0;

  for (const item of items) {
    const title = item.title?.trim();
    const expectedOutput = item.expectedOutput != null ? String(item.expectedOutput).trim() : "";
    if (!title || !expectedOutput || !item.variantsJson) {
      skippedInvalid++;
      continue;
    }
    if (existingTitles.has(title)) {
      skippedExisting++;
      continue;
    }

    const hasAllLangs = REQUIRED_LANGS.every(
      (lang) =>
        item.variantsJson[lang]?.buggyCode?.trim() &&
        item.variantsJson[lang]?.solutionHint?.trim()
    );
    if (!hasAllLangs) {
      skippedInvalid++;
      continue;
    }

    while (usedDates.has(cursorDate)) {
      cursorDate = addDaysYmd(cursorDate, 1);
    }
    usedDates.add(cursorDate);
    existingTitles.add(title);

    const defaultLang = REQUIRED_LANGS.includes(item.defaultLanguage as any)
      ? item.defaultLanguage
      : "python";
    const defaultVariant = item.variantsJson[defaultLang];
    const difficulty =
      item.difficulty === "easy" || item.difficulty === "medium" || item.difficulty === "hard"
        ? item.difficulty
        : "easy";

    toInsert.push({
      title,
      language: defaultLang,
      buggyCode: defaultVariant.buggyCode,
      expectedOutput,
      solutionHint: defaultVariant.solutionHint,
      variantsJson: item.variantsJson,
      activeDate: cursorDate,
      difficulty,
    });
    cursorDate = addDaysYmd(cursorDate, 1);
  }

  const BATCH_SIZE = 100;
  let inserted = 0;
  for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
    const chunk = toInsert.slice(i, i + BATCH_SIZE);
    await db
      .insert(bugHunts)
      .values(chunk)
      .onConflictDoNothing({ target: bugHunts.activeDate });
    inserted += chunk.length;
  }

  console.log(
    JSON.stringify(
      {
        status: "IMPORT_COMPLETE",
        sourceCount: items.length,
        inserted,
        skippedExisting,
        skippedInvalid,
        totalBefore: existing.length,
      },
      null,
      2
    )
  );
}

importBugHunts()
  .catch((err) => {
    console.error("Failed to import bug hunts:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
