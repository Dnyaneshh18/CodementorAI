import "dotenv/config";
import fs from "fs";
import path from "path";
import { db, closeDb } from "../server/db";
import { problemBank, type BattleParamSpec, type BattleTestCase } from "@shared/schema";
import { buildStarterCode } from "../server/gemini";
import { normalizeParamType } from "../server/battle-judge";

interface ExtractedProblem {
  problemId: number;
  title: string;
  normalizedPrompt: string;
  topic: string;
  difficulty: string;
  problem: string;
  functionName: string;
  params: Array<{ name: string; type: string }>;
  returnType: string;
  cases: BattleTestCase[];
  solutions: Record<string, string>;
}

const INPUT_PATH = path.resolve(process.cwd(), "data", "complete_problems.json");

async function main() {
  if (!fs.existsSync(INPUT_PATH)) {
    console.error(`Missing ${INPUT_PATH}. Run: python scripts/extract_complete_pdf.py`);
    process.exit(1);
  }

  const items: ExtractedProblem[] = JSON.parse(fs.readFileSync(INPUT_PATH, "utf-8"));
  console.log(`Loaded ${items.length} problems from complete_problems.json`);

  const CHUNK_SIZE = 150;
  let inserted = 0;

  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE).map((item) => {
      const params: BattleParamSpec[] = (item.params || []).map((p, idx) => ({
        name: p.name || `arg${idx}`,
        type: normalizeParamType(p.type),
      }));
      const returnType = normalizeParamType(item.returnType);
      const fnName = item.functionName || "solve";
      const startingCode = buildStarterCode(fnName, params, returnType);

      const primarySol =
        item.solutions?.python ||
        item.solutions?.cpp ||
        item.solutions?.java ||
        null;

      return {
        normalizedPrompt: item.normalizedPrompt,
        topic: (item.topic || "general").slice(0, 200),
        difficulty: ["easy", "medium", "hard"].includes(item.difficulty) ? item.difficulty : "medium",
        title: item.title,
        problem: item.problem,
        startingCode,
        testCases: {
          functionName: fnName,
          params,
          returnType,
          cases: item.cases || [],
        },
        optimalSolution: primarySol,
        solutions: item.solutions || {},
      };
    });

    await db
      .insert(problemBank)
      .values(chunk as any)
      .onConflictDoNothing({ target: problemBank.title });

    inserted += chunk.length;
    console.log(`Imported ${inserted}/${items.length}...`);
  }

  console.log("Bulk import complete!");
  await closeDb();
}

main().catch(async (err) => {
  console.error("Bulk import failed:", err);
  await closeDb().catch(() => {});
  process.exit(1);
});
