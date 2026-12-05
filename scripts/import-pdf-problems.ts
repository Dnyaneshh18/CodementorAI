import "dotenv/config";
import fs from "fs";
import path from "path";
import Groq from "groq-sdk";
import { db, closeDb } from "../server/db";
import { problemBank } from "@shared/schema";
import { buildStarterCode, normalizeBattlePrompt, sanitizeTestSuite } from "../server/gemini";
import { runBattleTestSuite } from "../server/battle-judge";

interface RawPdfProblem {
  number: number;
  title: string;
  normalizedPrompt: string;
  topic: string;
  shortDescription: string;
}

const INPUT_PATH = path.resolve(process.cwd(), "data", "pdf_problems_deduped.json");

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function expandBatch(
  groq: Groq,
  model: string,
  items: RawPdfProblem[]
): Promise<any[]> {
  const sysPrompt = `You are an expert competitive programming problem author.
Convert each short problem prompt into a complete, original LeetCode-style algorithm challenge with executable test cases and a verified Python 3 solution.
Supported parameter and return types ONLY: "int", "double", "bool", "string", "int[]", "string[]", "int[][]".
(If a problem involves a tree/linked-list/graph, model its input cleanly using "int[]" or "int[][]" so it runs with those types.)
Every problem MUST have:
- "title": exact title given
- "difficulty": "easy" | "medium" | "hard"
- "problem": concise Markdown description with Objective, 2 Examples, and Constraints
- "functionName": camelCase method name
- "params": [{"name": "...", "type": "..."}]
- "returnType": one of the 7 supported types
- "pythonSolution": complete "class Solution:" Python 3 code implementing functionName (using typing List/Dict/Set/Optional if needed)
- "testCases": array of 6 cases: 3 with "isHidden": false, 3 with "isHidden": true. Keys in "input" MUST match "params" names exactly.

Respond STRICTLY with JSON using this exact shape:
{
  "problems": [
    {
      "title": "Contains Duplicate",
      "difficulty": "easy",
      "problem": "### Contains Duplicate\\n\\nGiven an integer array \`nums\`, return \`true\` if any value appears at least twice.\\n\\n**Example 1:**\\n**Input:** nums = [1,2,3,1]\\n**Output:** true\\n\\n**Constraints:**\\n- \`1 <= nums.length <= 10^5\`",
      "functionName": "containsDuplicate",
      "params": [{"name": "nums", "type": "int[]"}],
      "returnType": "bool",
      "pythonSolution": "class Solution:\\n    def containsDuplicate(self, nums: List[int]) -> bool:\\n        return len(set(nums)) < len(nums)",
      "testCases": [
        {"input": {"nums": [1,2,3,1]}, "expectedOutput": true, "isHidden": false},
        {"input": {"nums": [1,2,3,4]}, "expectedOutput": false, "isHidden": false},
        {"input": {"nums": [1,1,1,3,3,4]}, "expectedOutput": true, "isHidden": false},
        {"input": {"nums": [0]}, "expectedOutput": false, "isHidden": true},
        {"input": {"nums": [-1,-1]}, "expectedOutput": true, "isHidden": true},
        {"input": {"nums": [10,20,30]}, "expectedOutput": false, "isHidden": true}
      ]
    }
  ]
}`;

  const userMsg = items
    .map((it, i) => `${i + 1}. Title: "${it.title}" | Topic: "${it.topic}" | Summary: "${it.shortDescription}"`)
    .join("\n");

  const completion = await groq.chat.completions.create({
    model,
    temperature: 0.2,
    max_tokens: 2200,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: sysPrompt },
      { role: "user", content: userMsg },
    ],
  });

  const text = completion.choices[0]?.message?.content || "{}";
  const parsed = JSON.parse(text);
  return Array.isArray(parsed.problems) ? parsed.problems : [];
}

async function main() {
  if (!fs.existsSync(INPUT_PATH)) {
    console.error(`Missing ${INPUT_PATH}. Run: python scripts/extract_pdf_problems.py`);
    process.exit(1);
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    console.error("GROQ_API_KEY is missing in .env");
    process.exit(1);
  }

  const maxToProcess = parseInt(process.argv[2] || "2807", 10);
  const batchSize = Math.max(1, parseInt(process.env.IMPORT_BATCH_SIZE || "2", 10));
  const delayMs = parseInt(process.env.IMPORT_DELAY_MS || "5000", 10);

  const allItems: RawPdfProblem[] = JSON.parse(fs.readFileSync(INPUT_PATH, "utf-8"));

  // Load already-cached titles & normalized prompts to avoid duplicates and support resume
  const existingRows = await db
    .select({ title: problemBank.title, normalizedPrompt: problemBank.normalizedPrompt })
    .from(problemBank);

  const existingSet = new Set<string>();
  for (const r of existingRows) {
    existingSet.add(r.normalizedPrompt);
    existingSet.add(normalizeBattlePrompt(r.title));
  }

  const pending = allItems.filter((it) => !existingSet.has(it.normalizedPrompt));
  const targetList = pending.slice(0, maxToProcess);

  console.log(
    `Total unique PDF problems: ${allItems.length} | Already in DB: ${allItems.length - pending.length} | Queued this run: ${targetList.length}`
  );

  if (targetList.length === 0) {
    console.log("All problems are already imported!");
    process.exit(0);
  }

  const groq = new Groq({ apiKey });
  const model = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";

  let savedCount = 0;
  let skippedVerification = 0;

  for (let i = 0; i < targetList.length; i += batchSize) {
    const batch = targetList.slice(i, i + batchSize);
    let expanded: any[] = [];

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        expanded = await expandBatch(groq, model, batch);
        break;
      } catch (err: any) {
        const msg = String(err?.message || err);
        const isRateLimit = err?.status === 429 || /rate limit/i.test(msg);
        if (isRateLimit) {
          const isDailyLimit = /tokens per day|TPD|daily/i.test(msg);
          if (isDailyLimit || attempt === 2) {
            console.error(
              `\n[Quota/Rate Limit Reached] Stopped cleanly after saving ${savedCount} new problems.\n` +
                `Update GROQ_API_KEY in .env (or wait for reset) and re-run to resume seamlessly.`
            );
            await closeDb().catch(() => {});
            process.exit(2);
          }
          const match = msg.match(/try again in ([0-9.]+)s/i);
          const waitSec = match ? Math.min(Math.ceil(parseFloat(match[1])) + 1, 20) : 8;
          console.warn(`[429] Waiting ${waitSec}s before retry...`);
          await sleep(waitSec * 1000);
          continue;
        }
        console.warn(`[Batch error] ${msg}`);
        break;
      }
    }

    for (let j = 0; j < expanded.length; j++) {
      const p = expanded[j];
      const src = batch[j] || batch.find((b) => normalizeBattlePrompt(b.title) === normalizeBattlePrompt(String(p?.title || "")));
      const title = String(p?.title || src?.title || "").trim();
      const norm = normalizeBattlePrompt(title);
      if (!title || !norm || existingSet.has(norm) || !p?.problem || !p?.pythonSolution) {
        console.warn(`  [Skip] '${title || "unknown"}' missing fields or already exists (problem=${!!p?.problem}, py=${!!p?.pythonSolution})`);
        skippedVerification++;
        continue;
      }

      const rawCases = Array.isArray(p.testCases)
        ? p.testCases.map((tc: any) => ({
            input: tc?.input,
            expectedOutput:
              tc && "expectedOutput" in tc
                ? tc.expectedOutput
                : tc && "expected" in tc
                  ? tc.expected
                  : tc?.output,
            isHidden: tc?.isHidden,
          }))
        : [];
      const suite = sanitizeTestSuite(p.functionName || "solve", p.params, p.returnType, rawCases);
      if (suite.cases.length < 3 || suite.params.length === 0) {
        console.warn(`  [Skip] '${title}' invalid suite (cases=${suite.cases.length}, params=${suite.params.length})`);
        skippedVerification++;
        continue;
      }

      // Self-verify the generated test cases by running pythonSolution through battle-judge
      try {
        const check = await runBattleTestSuite(String(p.pythonSolution), "python", suite, true);
        if (check.passed !== check.total || check.compileError) {
          skippedVerification++;
          console.warn(`  [Skip] '${title}' failed self-check (${check.passed}/${check.total}) ${check.compileError || check.results?.[0]?.actualDisplay || ""}`);
          continue;
        }
      } catch (err: any) {
        skippedVerification++;
        console.warn(`  [Skip] '${title}' self-check threw:`, err?.message || err);
        continue;
      }

      const startingCode = buildStarterCode(suite.functionName, suite.params, suite.returnType);
      const difficulty = ["easy", "medium", "hard"].includes(String(p.difficulty).toLowerCase())
        ? String(p.difficulty).toLowerCase()
        : "medium";

      await db
        .insert(problemBank)
        .values({
          normalizedPrompt: norm,
          topic: src?.topic || "general",
          difficulty,
          title,
          problem: String(p.problem),
          startingCode,
          testCases: suite,
          optimalSolution: String(p.pythonSolution),
        })
        .onConflictDoNothing({ target: problemBank.title });

      existingSet.add(norm);
      savedCount++;
    }

    console.log(
      `[Import] Processed ${Math.min(i + batchSize, targetList.length)}/${targetList.length} | Saved: ${savedCount} | Skipped: ${skippedVerification}`
    );

    if (i + batchSize < targetList.length) {
      await sleep(delayMs);
    }
  }

  console.log(`\nDone! Saved ${savedCount} verified unique problems into problem_bank.`);
  await closeDb();
}

main().catch(async (err) => {
  console.error("Importer fatal error:", err);
  await closeDb().catch(() => {});
  process.exit(1);
});
