import "dotenv/config";
import Groq from "groq-sdk";
import { db } from "../server/db";
import { problemBank } from "@shared/schema";
import { buildStarterCode, FALLBACK_BATTLE_PROBLEMS, normalizeBattlePrompt, sanitizeTestSuite } from "../server/gemini";

const TOPICS = [
  "Arrays & Hashing",
  "Two Pointers",
  "Sliding Window",
  "Stack & Monotonic Stack",
  "Binary Search",
  "Linked List",
  "Binary Trees & BST",
  "Trie & Prefix Trees",
  "Heap / Priority Queue",
  "Backtracking",
  "Graphs & BFS/DFS",
  "Shortest Path (Dijkstra/Bellman-Ford)",
  "Dynamic Programming (1D)",
  "Dynamic Programming (2D/Grid)",
  "Greedy Algorithms",
  "Intervals & Sweep Line",
  "Bit Manipulation",
  "Math & Number Theory",
  "Union Find / Disjoint Set",
  "String Matching & Manipulation",
];

const DIFFICULTIES = ["easy", "medium", "hard"] as const;

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function seedCuratedFallbacks() {
  let inserted = 0;
  for (const item of FALLBACK_BATTLE_PROBLEMS) {
    const titleMatch = item.problem.match(/^###\s+(.+)$/m);
    const title = titleMatch ? titleMatch[1].trim() : item.functionName;
    const normalizedPrompt = normalizeBattlePrompt(title);
    const startingCode = buildStarterCode(item.functionName, item.params, item.returnType);

    try {
      await db
        .insert(problemBank)
        .values({
          normalizedPrompt,
          topic: "classic",
          difficulty: "medium",
          title,
          problem: item.problem,
          startingCode,
          testCases: {
            functionName: item.functionName,
            params: item.params,
            returnType: item.returnType,
            cases: item.testCases,
          },
        })
        .onConflictDoNothing({ target: problemBank.title });
      inserted++;
    } catch (err: any) {
      console.warn(`Skipping fallback '${title}':`, err.message);
    }
  }
  console.log(`Seeded ${inserted} curated baseline problems into problem_bank.`);
}

async function generateBatch(groq: Groq, model: string, topic: string, difficulty: string, count = 5) {
  const sysPrompt = `You are an expert algorithm problem creator.
Generate ${count} DISTINCT, classic LeetCode-style algorithm problems for topic "${topic}" at "${difficulty}" difficulty.
Supported param/return types ONLY: "int", "double", "bool", "string", "int[]", "string[]", "int[][]".
Each problem must include 6 testCases (3 with isHidden: false, 3 with isHidden: true).
Respond STRICTLY with JSON:
{
  "problems": [
    {
      "title": "Unique Problem Title",
      "problem": "### Unique Problem Title\\n\\nDescription...\\n\\n**Example 1:**...",
      "functionName": "camelCaseFn",
      "params": [{"name": "nums", "type": "int[]"}],
      "returnType": "int",
      "optimalSolution": "clean Python solution",
      "testCases": [{"input": {"nums": [1,2]}, "expectedOutput": 3, "isHidden": false}]
    }
  ]
}`;

  const res = await groq.chat.completions.create({
    model,
    temperature: 0.4,
    max_tokens: 3000,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: sysPrompt },
      { role: "user", content: `Create ${count} ${difficulty} problems on ${topic}.` },
    ],
  });

  const raw = res.choices[0]?.message?.content || "{}";
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.problems) ? parsed.problems : [];
}

async function main() {
  const targetCount = parseInt(process.argv[2] || "50", 10);
  const delayMs = parseInt(process.env.SEED_DELAY_MS || "4000", 10);

  await seedCuratedFallbacks();

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    console.log("GROQ_API_KEY not set. Curated problems seeded; skipping LLM batch generation.");
    process.exit(0);
  }

  const groq = new Groq({ apiKey });
  const model = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
  let generated = 0;

  for (const topic of TOPICS) {
    for (const difficulty of DIFFICULTIES) {
      if (generated >= targetCount) break;
      try {
        const batch = await generateBatch(groq, model, topic, difficulty, 5);
        for (const p of batch) {
          if (!p?.title || !p?.problem) continue;
          const suite = sanitizeTestSuite(p.functionName || "solve", p.params, p.returnType, p.testCases);
          if (suite.cases.length === 0) continue;
          const startingCode = buildStarterCode(suite.functionName, suite.params, suite.returnType);

          await db
            .insert(problemBank)
            .values({
              normalizedPrompt: normalizeBattlePrompt(p.title),
              topic: topic.toLowerCase(),
              difficulty,
              title: String(p.title).trim(),
              problem: String(p.problem),
              startingCode,
              testCases: suite,
              optimalSolution: p.optimalSolution ? String(p.optimalSolution) : null,
            })
            .onConflictDoNothing({ target: problemBank.title });
          generated++;
        }
        console.log(`[Seed] Progress: ${generated}/${targetCount} (${topic} - ${difficulty})`);
        await sleep(delayMs);
      } catch (err: any) {
        if (err?.status === 429) {
          console.warn("[Seed] Rate limit hit (429). Sleeping 15s before resuming...");
          await sleep(15000);
        } else {
          console.warn(`[Seed] Batch error (${topic}/${difficulty}):`, err?.message || err);
        }
      }
    }
    if (generated >= targetCount) break;
  }

  console.log(`Finished seeding. Total generated this run: ${generated}`);
  process.exit(0);
}

main().catch((e) => {
  console.error("Seeder fatal error:", e);
  process.exit(1);
});
