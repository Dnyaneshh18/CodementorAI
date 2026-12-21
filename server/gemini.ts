import "dotenv/config";
import Groq from "groq-sdk";
import { GoogleGenAI } from "@google/genai";
import { enqueueAiTask } from "./ai-queue";

function getGroqClient(): { client: Groq; model: string } | null {
  const apiKey = process.env.GROQ_API_KEY || "";
  const model = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
  if (!apiKey) return null;
  return { client: new Groq({ apiKey }), model };
}

export type DebugResponse = {
  correctedCode: string;
  explanation: string;
  suggestions: string[];
};

export type ComplexityResponse = {
  timeComplexity: string;
  spaceComplexity: string;
  analysis: string;
};

export type ConceptResponse = {
  concepts: string[];
  recommendations: string[];
};

export type ComprehensiveAnalysisResponse = {
  debug: DebugResponse;
  complexity: ComplexityResponse;
  concepts: ConceptResponse;
};

function parseJsonPayload<T>(text: string): T {
  let cleaned = text.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.slice(7);
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.slice(3);
  }
  if (cleaned.endsWith("```")) {
    cleaned = cleaned.slice(0, -3);
  }
  cleaned = cleaned.trim();

  try {
    return JSON.parse(cleaned);
  } catch (err) {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.substring(firstBrace, lastBrace + 1));
      } catch {
        // Fall through
      }
    }
    throw new Error(`Model responded with non-JSON payload: ${cleaned.substring(0, 120)}...`);
  }
}

function summarizeProviderError(error: any): string {
  const raw = String(error?.message || error || "Unknown provider error");
  const payloadStart = raw.indexOf('"failed_generation"');
  const concise = payloadStart >= 0 ? `${raw.slice(0, payloadStart)}"failed_generation": [omitted]` : raw;
  return concise.length > 500 ? `${concise.slice(0, 500)}…` : concise;
}

async function callWithBackoff<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      const isTransient =
        error?.status === 429 ||
        error?.status >= 500 ||
        /rate limit|timeout|overloaded/i.test(String(error?.message || ""));

      if (isTransient && attempt < maxRetries) {
        const match = String(error?.message || "").match(/try again in ([0-9.]+)s/i);
        const baseSec = match ? Math.min(Math.ceil(parseFloat(match[1])), 8) : Math.pow(2, attempt + 1);
        const jitterMs = Math.floor(Math.random() * 500);
        const waitMs = baseSec * 1000 + jitterMs;
        console.warn(`[AI] Transient error (${error?.status || "err"}). Retrying in ${waitMs}ms (${attempt + 1}/${maxRetries})...`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      throw error;
    }
  }
  throw new Error("AI API request failed.");
}

async function callGeminiProvider<T>(
  prompt: string,
  systemPrompt: string,
  maxTokens: number,
  temperature: number
): Promise<T> {
  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) throw new Error("GEMINI_API_KEY not configured");

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const response = await ai.models.generateContent({
    model,
    contents: `${systemPrompt}\n\n${prompt}`,
    config: {
      temperature,
      maxOutputTokens: maxTokens,
      responseMimeType: "application/json",
    },
  });

  const text = response.text || "{}";
  return parseJsonPayload<T>(text);
}

async function callOpenAICompatibleFallback<T>(
  prompt: string,
  systemPrompt: string,
  maxTokens: number,
  temperature: number
): Promise<T> {
  const baseUrl = (process.env.FALLBACK_AI_BASE_URL || "").replace(/\/$/, "");
  const apiKey = process.env.FALLBACK_AI_API_KEY || "";
  const model = process.env.FALLBACK_AI_MODEL || "Qwen/Qwen2.5-Coder-7B-Instruct";
  if (!baseUrl) throw new Error("FALLBACK_AI_BASE_URL not configured");

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prompt },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`Fallback AI endpoint error (${res.status}): ${await res.text()}`);
  }
  const data: any = await res.json();
  const text = data?.choices?.[0]?.message?.content || "{}";
  return parseJsonPayload<T>(text);
}

async function generateJsonResponse<T>(
  prompt: string,
  systemPrompt = "You are an expert programming mentor. You always respond with perfectly formatted JSON.",
  maxTokens = 1500,
  temperature = 0.2
): Promise<T> {
  return await enqueueAiTask(async () => {
    const errors: string[] = [];

    // 1. Primary provider: Groq
    const groq = getGroqClient();
    if (groq) {
      try {
        return await callWithBackoff(async () => {
          const messages = [
            { role: "system" as const, content: systemPrompt },
            { role: "user" as const, content: prompt },
          ];
          try {
            const chatCompletion = await groq.client.chat.completions.create({
              messages,
              model: groq.model,
              temperature,
              max_tokens: maxTokens,
              response_format: { type: "json_object" },
            });
            const text = chatCompletion.choices[0]?.message?.content || "{}";
            return parseJsonPayload<T>(text);
          } catch (err: any) {
            // Some Groq-hosted models occasionally fail constrained JSON generation,
            // especially when the response must reproduce a large source-code block.
            // Retry once without provider-side JSON enforcement, then parse strictly
            // before accepting the result or moving to another provider.
            const message = String(err?.message || "");
            if (!/json_validate_failed|Failed to generate JSON/i.test(message)) throw err;
            console.warn("[AI] Groq constrained JSON generation failed; retrying once with prompt-only JSON guidance.");
            const retry = await groq.client.chat.completions.create({
              messages: [
                { role: "system", content: `${systemPrompt} Return a single valid JSON object only; do not use Markdown fences.` },
                { role: "user", content: prompt },
              ],
              model: groq.model,
              temperature,
              max_tokens: maxTokens,
            });
            return parseJsonPayload<T>(retry.choices[0]?.message?.content || "{}");
          }
        });
      } catch (err: any) {
        const summary = summarizeProviderError(err);
        errors.push(`Groq: ${summary}`);
        console.warn("[AI] Primary Groq failed, trying fallback providers:", summary);
      }
    } else {
      errors.push("Groq API key is not configured");
    }

    // 2. Secondary provider fallback: Google Gemini (GEMINI_API_KEY)
    if (process.env.GEMINI_API_KEY) {
      try {
        return await callWithBackoff(() => callGeminiProvider<T>(prompt, systemPrompt, maxTokens, temperature), 1);
      } catch (err: any) {
        errors.push(`Gemini: ${err?.message || err}`);
        console.warn("[AI] Gemini fallback failed:", err?.message || err);
      }
    }

    // 3. Tertiary provider fallback: OpenAI-compatible endpoint (vLLM / Ollama / OpenAI)
    if (process.env.FALLBACK_AI_BASE_URL) {
      try {
        return await callWithBackoff(() => callOpenAICompatibleFallback<T>(prompt, systemPrompt, maxTokens, temperature), 1);
      } catch (err: any) {
        errors.push(`FallbackEndpoint: ${err?.message || err}`);
        console.warn("[AI] OpenAI-compatible fallback failed:", err?.message || err);
      }
    }

    const finalErr: any = new Error(
      errors[0]?.includes("not configured") && errors.length === 1
        ? "Groq API key is not configured. Set GROQ_API_KEY in your environment for AI features."
        : `All configured AI providers failed (${errors.join(" | ")})`
    );
    if (errors.some((e) => /429|rate limit/i.test(e))) {
      finalErr.status = 429;
    }
    throw finalErr;
  });
}

export async function debugCode(
  code: string,
  language: string,
  error?: string,
): Promise<DebugResponse> {
  const prompt = `Analyze the following ${language} code and provide debugging assistance. ${
    error ? `The error message is: ${error}` : "Look for potential bugs, errors, or improvements."
  }

Code:
\`\`\`${language}
${code}
\`\`\`

Respond strictly with JSON using this exact shape:
{
  "correctedCode": "the complete fixed source code only if you make a substantive correction; otherwise an empty string",
  "explanation": "concise, code-specific explanation of bugs or improvements",
  "suggestions": ["one or two concise, actionable suggestions"]
}

Important: Do not copy the original source into correctedCode when it is already correct. An empty correctedCode means no rewrite is needed; the application will retain the submitted source.`;

  const response = await generateJsonResponse<DebugResponse>(prompt, undefined, 1200);

  return {
    correctedCode: response.correctedCode || code,
    explanation: response.explanation || "No issues found.",
    suggestions: Array.isArray(response.suggestions) ? response.suggestions : [],
  };
}

export async function analyzeComplexity(
  code: string,
  language: string,
): Promise<ComplexityResponse> {
  const prompt = `Analyze the time and space complexity of the following ${language} code:

\`\`\`${language}
${code}
\`\`\`

Respond strictly with JSON using this exact shape:
{
  "timeComplexity": "Big-O notation for time complexity",
  "spaceComplexity": "Big-O notation for space complexity",
  "analysis": "detailed explanation of the complexity analysis"
}`;

  const response = await generateJsonResponse<ComplexityResponse>(prompt, undefined, 1000);

  return {
    timeComplexity: response.timeComplexity || "O(1)",
    spaceComplexity: response.spaceComplexity || "O(1)",
    analysis: response.analysis || "Analysis not available.",
  };
}

export async function detectConcepts(
  code: string,
  language: string,
): Promise<ConceptResponse> {
  const prompt = `Analyze the following ${language} code and identify the programming concepts, algorithms, and data structures being used:

\`\`\`${language}
${code}
\`\`\`

Respond strictly with JSON using this exact shape:
{
  "concepts": ["concept1", "concept2", "concept3"],
  "recommendations": ["practice problem 1", "practice problem 2", "practice problem 3"]
}`;

  const response = await generateJsonResponse<ConceptResponse>(prompt, undefined, 1000);

  return {
    concepts: Array.isArray(response.concepts) ? response.concepts : [],
    recommendations: Array.isArray(response.recommendations)
      ? response.recommendations
      : [],
  };
}

/**
 * Combined single-request analysis to avoid burning rate limits
 * with 3 separate calls.
 */
export async function analyzeAll(
  code: string,
  language: string,
): Promise<ComprehensiveAnalysisResponse> {
  const prompt = `Analyze the following ${language} code thoroughly.
Code:
\`\`\`${language}
${code}
\`\`\`

Respond strictly with JSON using this exact shape:
{
  "debug": {
    "correctedCode": "complete corrected source only if a substantive fix is needed; otherwise an empty string",
    "explanation": "concise explanation of bugs or improvements",
    "suggestions": ["one or two concise suggestions"]
  },
  "complexity": {
    "timeComplexity": "Big-O notation for time complexity (e.g. O(n))",
    "spaceComplexity": "Big-O notation for space complexity (e.g. O(1))",
    "analysis": "concise explanation of time and space complexity"
  },
  "concepts": {
    "concepts": ["concept1", "concept2"],
    "recommendations": ["practice problem 1", "practice problem 2"]
  }
}

Do not echo the submitted code when it is already correct. Use an empty string for debug.correctedCode unless you make a substantive correction; if you do, return the complete corrected source. Keep all other text fields concise.`;

  const response = await generateJsonResponse<ComprehensiveAnalysisResponse>(
    prompt,
    "You are an expert programming mentor. You always respond with perfectly formatted JSON.",
    1500,
    0.2
  );

  return {
    debug: {
      correctedCode: response.debug?.correctedCode || code,
      explanation: response.debug?.explanation || "No issues found.",
      suggestions: Array.isArray(response.debug?.suggestions) ? response.debug.suggestions : [],
    },
    complexity: {
      timeComplexity: response.complexity?.timeComplexity || "O(1)",
      spaceComplexity: response.complexity?.spaceComplexity || "O(1)",
      analysis: response.complexity?.analysis || "Analysis not available.",
    },
    concepts: {
      concepts: Array.isArray(response.concepts?.concepts) ? response.concepts.concepts : [],
      recommendations: Array.isArray(response.concepts?.recommendations) ? response.concepts.recommendations : [],
    },
  };
}

import type { BattleParamSpec, BattleTestCase, BattleTestSuite } from "@shared/schema";
import { normalizeParamType } from "./battle-judge";

export function normalizeBattlePrompt(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const FALLBACK_BATTLE_PROBLEMS: Array<{
  problem: string;
  functionName: string;
  params: BattleParamSpec[];
  returnType: BattleParamSpec["type"];
  testCases: BattleTestCase[];
}> = [
  {
    problem: `### Two Sum

Given an array of integers \`nums\` and an integer \`target\`, return indices of the two numbers such that they add up to \`target\`.

You may assume that each input would have exactly one solution, and you may not use the same element twice.

**Example 1:**
**Input:** nums = [2,7,11,15], target = 9
**Output:** [0,1]
**Explanation:** Because nums[0] + nums[1] == 9, we return [0, 1].

**Example 2:**
**Input:** nums = [3,2,4], target = 6
**Output:** [1,2]

**Constraints:**
- \`2 <= nums.length <= 10^4\`
- \`-10^9 <= nums[i] <= 10^9\`
- \`-10^9 <= target <= 10^9\``,
    functionName: "twoSum",
    params: [
      { name: "nums", type: "int[]" },
      { name: "target", type: "int" },
    ],
    returnType: "int[]",
    testCases: [
      { id: 1, input: { nums: [2, 7, 11, 15], target: 9 }, expectedOutput: [0, 1], isHidden: false },
      { id: 2, input: { nums: [3, 2, 4], target: 6 }, expectedOutput: [1, 2], isHidden: false },
      { id: 3, input: { nums: [3, 3], target: 6 }, expectedOutput: [0, 1], isHidden: false },
      { id: 4, input: { nums: [-1, -2, -3, -4, -5], target: -8 }, expectedOutput: [2, 4], isHidden: true },
      { id: 5, input: { nums: [0, 4, 3, 0], target: 0 }, expectedOutput: [0, 3], isHidden: true },
      { id: 6, input: { nums: [1, 5, 8, 12, 19], target: 20 }, expectedOutput: [0, 4], isHidden: true },
    ],
  },
  {
    problem: `### Valid Parentheses

Given a string \`s\` containing just the characters \`'('\`, \`')'\`, \`'{'\`, \`'}'\`, \`'['\` and \`']'\`, determine if the input string is valid.

An input string is valid if:
1. Open brackets must be closed by the same type of brackets.
2. Open brackets must be closed in the correct order.
3. Every close bracket has a corresponding open bracket of the same type.

**Example 1:**
**Input:** s = "()"
**Output:** true

**Example 2:**
**Input:** s = "()[]{}"
**Output:** true

**Example 3:**
**Input:** s = "(]"
**Output:** false

**Constraints:**
- \`1 <= s.length <= 10^4\`
- \`s\` consists of parentheses only \`'()[]{}'\`.`,
    functionName: "isValid",
    params: [{ name: "s", type: "string" }],
    returnType: "bool",
    testCases: [
      { id: 1, input: { s: "()" }, expectedOutput: true, isHidden: false },
      { id: 2, input: { s: "()[]{}" }, expectedOutput: true, isHidden: false },
      { id: 3, input: { s: "(]" }, expectedOutput: false, isHidden: false },
      { id: 4, input: { s: "([)]" }, expectedOutput: false, isHidden: true },
      { id: 5, input: { s: "{[]}" }, expectedOutput: true, isHidden: true },
      { id: 6, input: { s: "(((" }, expectedOutput: false, isHidden: true },
    ],
  },
  {
    problem: `### Longest Substring Without Repeating Characters

Given a string \`s\`, find the length of the longest substring without repeating characters.

**Example 1:**
**Input:** s = "abcabcbb"
**Output:** 3
**Explanation:** The answer is "abc", with the length of 3.

**Example 2:**
**Input:** s = "bbbbb"
**Output:** 1
**Explanation:** The answer is "b", with the length of 1.

**Constraints:**
- \`0 <= s.length <= 5 * 10^4\`
- \`s\` consists of English letters, digits, symbols and spaces.`,
    functionName: "lengthOfLongestSubstring",
    params: [{ name: "s", type: "string" }],
    returnType: "int",
    testCases: [
      { id: 1, input: { s: "abcabcbb" }, expectedOutput: 3, isHidden: false },
      { id: 2, input: { s: "bbbbb" }, expectedOutput: 1, isHidden: false },
      { id: 3, input: { s: "pwwkew" }, expectedOutput: 3, isHidden: false },
      { id: 4, input: { s: "" }, expectedOutput: 0, isHidden: true },
      { id: 5, input: { s: "dvdf" }, expectedOutput: 3, isHidden: true },
      { id: 6, input: { s: "abba" }, expectedOutput: 2, isHidden: true },
    ],
  },
];

function tsType(t: BattleParamSpec["type"]): string {
  switch (t) {
    case "int":
    case "double":
      return "number";
    case "bool":
      return "boolean";
    case "string":
      return "string";
    case "int[]":
      return "number[]";
    case "string[]":
      return "string[]";
    case "int[][]":
      return "number[][]";
  }
}

function pyType(t: BattleParamSpec["type"]): string {
  switch (t) {
    case "int":
      return "int";
    case "double":
      return "float";
    case "bool":
      return "bool";
    case "string":
      return "str";
    case "int[]":
      return "List[int]";
    case "string[]":
      return "List[str]";
    case "int[][]":
      return "List[List[int]]";
  }
}

function javaType(t: BattleParamSpec["type"]): string {
  switch (t) {
    case "int":
      return "int";
    case "double":
      return "double";
    case "bool":
      return "boolean";
    case "string":
      return "String";
    case "int[]":
      return "int[]";
    case "string[]":
      return "String[]";
    case "int[][]":
      return "int[][]";
  }
}

function cppType(t: BattleParamSpec["type"], asParam = false): string {
  switch (t) {
    case "int":
      return "int";
    case "double":
      return "double";
    case "bool":
      return "bool";
    case "string":
      return asParam ? "string" : "string";
    case "int[]":
      return asParam ? "vector<int>&" : "vector<int>";
    case "string[]":
      return asParam ? "vector<string>&" : "vector<string>";
    case "int[][]":
      return asParam ? "vector<vector<int>>&" : "vector<vector<int>>";
  }
}

function cParamDecl(p: BattleParamSpec): string {
  switch (p.type) {
    case "int":
      return `int ${p.name}`;
    case "double":
      return `double ${p.name}`;
    case "bool":
      return `bool ${p.name}`;
    case "string":
      return `char* ${p.name}`;
    case "int[]":
      return `int* ${p.name}, int ${p.name}Size`;
    default:
      return `int ${p.name}`;
  }
}

function cReturnType(t: BattleParamSpec["type"]): string {
  switch (t) {
    case "double":
      return "double";
    case "bool":
      return "bool";
    case "string":
      return "char*";
    case "int[]":
      return "int*";
    default:
      return "int";
  }
}

export function buildStarterCode(
  functionName = "solve",
  params: BattleParamSpec[] = [],
  returnType: BattleParamSpec["type"] = "int",
  customTemplates: Record<string, string> = {}
): Record<string, string> {
  const fn = functionName.trim() || "solve";
  const jsParams = params.map((p) => p.name).join(", ");
  const tsParams = params.map((p) => `${p.name}: ${tsType(p.type)}`).join(", ");
  const pyParams = params.map((p) => `${p.name}: ${pyType(p.type)}`).join(", ");
  const javaParams = params.map((p) => `${javaType(p.type)} ${p.name}`).join(", ");
  const cppParams = params.map((p) => `${cppType(p.type, true)} ${p.name}`).join(", ");
  const cParamsList = params.map(cParamDecl);
  if (returnType === "int[]") cParamsList.push("int* returnSize");

  return {
    javascript:
      customTemplates.javascript ||
      `class Solution {\n    ${fn}(${jsParams}) {\n        // Write your code here\n    }\n}`,
    typescript:
      customTemplates.typescript ||
      `class Solution {\n    ${fn}(${tsParams}): ${tsType(returnType)} {\n        // Write your code here\n    }\n}`,
    python:
      customTemplates.python ||
      `class Solution:\n    def ${fn}(self${pyParams ? ", " + pyParams : ""}) -> ${pyType(returnType)}:\n        # Write your code here\n        pass`,
    java:
      customTemplates.java ||
      `class Solution {\n    public ${javaType(returnType)} ${fn}(${javaParams}) {\n        // Write your code here\n    }\n}`,
    cpp:
      customTemplates.cpp ||
      `class Solution {\npublic:\n    ${cppType(returnType, false)} ${fn}(${cppParams}) {\n        // Write your code here\n    }\n};`,
    c:
      customTemplates.c ||
      `${cReturnType(returnType)} ${fn}(${cParamsList.join(", ")}) {\n    // Write your code here\n}`,
  };
}

export function sanitizeTestSuite(
  functionName: string,
  rawParams: any,
  rawReturnType: any,
  rawCases: any
): BattleTestSuite {
  const params: BattleParamSpec[] = Array.isArray(rawParams)
    ? rawParams.map((p: any, idx: number) =>
        typeof p === "string"
          ? { name: p, type: "int" }
          : { name: String(p?.name || `arg${idx}`), type: normalizeParamType(p?.type) }
      )
    : [];

  const returnType = normalizeParamType(rawReturnType);

  const cases: BattleTestCase[] = Array.isArray(rawCases)
    ? rawCases
        .filter((c: any) => c && typeof c.input === "object" && c.input !== null && "expectedOutput" in c)
        .map((c: any, idx: number) => ({
          id: idx + 1,
          input: c.input,
          expectedOutput: c.expectedOutput,
          isHidden: typeof c.isHidden === "boolean" ? c.isHidden : idx >= 3,
        }))
    : [];

  return {
    functionName: functionName || "solve",
    params,
    returnType,
    cases,
  };
}

export async function generateBattleProblem(
  prompt: string
): Promise<{ problem: string; startingCode: Record<string, string>; testCases: BattleTestSuite }> {
  const systemPrompt = `You are an expert algorithm problem creator.
The user will provide a problem idea (e.g. "${prompt}").
Create a concise, direct LeetCode-style problem description AND structured test cases.
DO NOT add fictional stories or flavor text.
Include:
- Direct objective
- Input constraints
- 2 or 3 Example cases in the markdown

Supported parameter/return types ONLY: "int", "double", "bool", "string", "int[]", "string[]", "int[][]".
Generate 6 testCases: first 3 with "isHidden": false (matching the examples), next 3 with "isHidden": true (edge cases).
Every testCase "input" object keys MUST match the exact param names.

Respond STRICTLY with JSON in this format:
{
  "problem": "markdown string of the problem description",
  "functionName": "methodNameInCamelCase",
  "params": [{"name": "nums", "type": "int[]"}, {"name": "target", "type": "int"}],
  "returnType": "int[]",
  "testCases": [
    {"input": {"nums": [2,7,11,15], "target": 9}, "expectedOutput": [0,1], "isHidden": false}
  ]
}`;

  try {
    const response = await generateJsonResponse<{
      problem?: string;
      functionName?: string;
      params?: any[];
      returnType?: string;
      testCases?: any[];
      startingCode?: Record<string, string>;
    }>(prompt, systemPrompt, 1400, 0.2);

    const suite = sanitizeTestSuite(
      response.functionName || "solve",
      response.params,
      response.returnType,
      response.testCases
    );

    if (suite.cases.length === 0) {
      throw new Error("Generated problem missing valid testCases");
    }

    const startingCode = buildStarterCode(
      suite.functionName,
      suite.params,
      suite.returnType,
      response.startingCode || {}
    );

    return {
      problem: response.problem || "Could not generate problem.",
      startingCode,
      testCases: suite,
    };
  } catch (error: any) {
    const isRateLimit = error?.status === 429 || error?.message?.includes("Rate limit");
    console.warn(`[BattleProblem] Groq generation failed (rate limit: ${isRateLimit}):`, error.message);

    const fallback = FALLBACK_BATTLE_PROBLEMS[Math.floor(Math.random() * FALLBACK_BATTLE_PROBLEMS.length)];
    return {
      problem: fallback.problem,
      startingCode: buildStarterCode(fallback.functionName, fallback.params, fallback.returnType),
      testCases: {
        functionName: fallback.functionName,
        params: fallback.params,
        returnType: fallback.returnType,
        cases: fallback.testCases,
      },
    };
  }
}

export type BattleEvaluation = {
  optimalSolution: string;
  rankings: {
    userId: string;
    rank: number;
    score: number;
    qualityBonus?: number;
    feedback: string;
  }[];
};

export async function evaluateBattleSubmissions(
  problem: string,
  submissions: {
    userId: string;
    code: string;
    language: string;
    testPassed?: number;
    testTotal?: number;
    executionTimeMs?: number;
  }[]
): Promise<BattleEvaluation> {
  const prompt = `You are an expert programming contest judge.
Here is the problem:
---
${problem}
---
Submissions:
${submissions
  .map(
    (s) =>
      `User ${s.userId} (${s.language})${
        s.testTotal ? ` [Test Cases: ${s.testPassed}/${s.testTotal} passed in ${s.executionTimeMs}ms]` : ""
      }:\n\`\`\`${s.language}\n${s.code}\n\`\`\``
  )
  .join("\n")}

Evaluate each submission based on time/space complexity, algorithm elegance, and code quality.
Give each user a "qualityBonus" from 0 to 10 (where 10 = optimal complexity & clean code, 0 = brute force or broken), and a "score" from 0 to 100.
Provide concise feedback for each and an optimal solution in Python or C++.
Respond strictly with JSON:
{
  "optimalSolution": "complete clean code",
  "rankings": [
    {
      "userId": "exact user id",
      "rank": 1,
      "score": 95,
      "qualityBonus": 9,
      "feedback": "short feedback"
    }
  ]
}`;

  return await generateJsonResponse<BattleEvaluation>(
    prompt,
    "You are an expert programming judge. Always respond with valid JSON.",
    1500,
    0.2
  );
}

export interface RoastCodeResponse {
  roast: string;
  burns: string[];
  score: number;
}

export interface OptimizeCodeResponse {
  currentTime: string;
  currentSpace: string;
  optimalTime: string;
  optimalSpace: string;
  bottleneck: string;
  challengePrompt: string;
}

export async function roastCode(code: string, language: string): Promise<RoastCodeResponse> {
  const prompt = `Roast this ${language} code concisely, wittily, and honestly. Critique variable naming, redundancy, readability, and missing edge cases—be funny like a senior engineer doing a blunt code review, never mean.

Code:
\`\`\`${language}
${code}
\`\`\`

Respond strictly with valid JSON:
{
  "roast": "2-3 sentence witty overall roast",
  "burns": ["specific pointed critique 1", "specific pointed critique 2", "specific pointed critique 3"],
  "score": 7
}`;

  const raw = await generateJsonResponse<Partial<RoastCodeResponse>>(
    prompt,
    "You are a witty senior engineer giving honest, constructive code roasts. Respond ONLY with valid JSON.",
    700,
    0.6
  );

  return {
    roast: typeof raw.roast === "string" && raw.roast.trim() ? raw.roast.trim() : "It compiles, so you've already beaten half of production.",
    burns: Array.isArray(raw.burns) ? raw.burns.filter((b): b is string => typeof b === "string" && b.trim().length > 0).slice(0, 5) : [],
    score: typeof raw.score === "number" && Number.isFinite(raw.score) ? Math.min(10, Math.max(1, Math.round(raw.score))) : 6,
  };
}

export async function optimizeCode(code: string, language: string): Promise<OptimizeCodeResponse> {
  const prompt = `Analyze the time and space complexity of this ${language} code and explain how to beat it with a more optimal approach.

Code:
\`\`\`${language}
${code}
\`\`\`

Respond strictly with valid JSON matching these exact keys:
{
  "currentTime": "O(...)",
  "currentSpace": "O(...)",
  "optimalTime": "O(...)",
  "optimalSpace": "O(...)",
  "bottleneck": "exact reason the current solution is slower or heavier",
  "challengePrompt": "a short concrete challenge telling the developer how to optimize it without giving away the full code"
}`;

  const raw = await generateJsonResponse<Partial<OptimizeCodeResponse>>(
    prompt,
    "You are an algorithms coach. Respond ONLY with strict valid JSON using the exact requested keys.",
    700,
    0.2
  );

  return {
    currentTime: typeof raw.currentTime === "string" && raw.currentTime.trim() ? raw.currentTime.trim() : "O(n)",
    currentSpace: typeof raw.currentSpace === "string" && raw.currentSpace.trim() ? raw.currentSpace.trim() : "O(1)",
    optimalTime: typeof raw.optimalTime === "string" && raw.optimalTime.trim() ? raw.optimalTime.trim() : "O(n)",
    optimalSpace: typeof raw.optimalSpace === "string" && raw.optimalSpace.trim() ? raw.optimalSpace.trim() : "O(1)",
    bottleneck: typeof raw.bottleneck === "string" && raw.bottleneck.trim() ? raw.bottleneck.trim() : "Review inner loop operations and redundant allocations.",
    challengePrompt: typeof raw.challengePrompt === "string" && raw.challengePrompt.trim() ? raw.challengePrompt.trim() : "Try reducing repeated lookups using a Hash Map or two-pointer scan.",
  };
}
