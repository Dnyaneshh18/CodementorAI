import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  BROWSER_AI_SCHEMAS,
  type BrowserAiAnalysisType,
  inspectAdapterProfile,
  buildModelCandidateLadder,
  truncateCodeForContext,
  buildAnalysisPrompts,
  extractAndRepairJson,
  containsTemplatePlaceholders,
  normalizeAndValidateResult,
} from "../browser-ai-core";
import {
  setBrowserAiDependenciesForTesting,
  isWebGpuSupported,
  isWebGpuAdapterReady,
  isBrowserAiLoaded,
  getLoadedBrowserModel,
  getBrowserAiStatus,
  initBrowserAi,
  unloadBrowserAi,
  runBrowserAiAnalysis,
} from "../browser-ai";

const ONE_GIB = 1024 * 1024 * 1024;
const ONE_MIB = 1024 * 1024;

function makeMockAdapter(options: {
  hasF16?: boolean;
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
  info?: {
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  } | null;
  requestAdapterInfo?: () => Promise<{
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  }>;
}) {
  const features = new Set<string>(options.hasF16 ? ["shader-f16"] : []);
  const adapter: Record<string, unknown> = {
    features: {
      has: (feature: string) => features.has(feature),
    },
    limits: {
      maxBufferSize: options.maxBufferSize ?? 2 * ONE_GIB,
      maxStorageBufferBindingSize:
        options.maxStorageBufferBindingSize ?? 512 * ONE_MIB,
    },
  };
  if (options.info !== undefined) {
    adapter.info = options.info;
  }
  if (options.requestAdapterInfo) {
    adapter.requestAdapterInfo = options.requestAdapterInfo;
  }
  return adapter;
}

function makeRtx3050Adapter() {
  return makeMockAdapter({
    hasF16: true,
    maxBufferSize: 4 * ONE_GIB,
    maxStorageBufferBindingSize: ONE_GIB,
    info: {
      vendor: "nvidia",
      architecture: "ampere",
      description: "NVIDIA GeForce RTX 3050 6GB Laptop GPU",
    },
  });
}

function makeIntelUhdAdapter() {
  return makeMockAdapter({
    hasF16: true,
    maxBufferSize: ONE_GIB,
    maxStorageBufferBindingSize: 512 * ONE_MIB,
    info: {
      vendor: "intel",
      architecture: "gen-12lp",
      description: "Intel(R) UHD Graphics",
    },
  });
}

function makeChatCompletion(content: string, finishReason = "stop") {
  return {
    choices: [
      {
        finish_reason: finishReason,
        message: {
          content,
        },
      },
    ],
  };
}

afterEach(async () => {
  setBrowserAiDependenciesForTesting(null);
  await unloadBrowserAi();
});

describe("1. JSON extraction & repair (extractAndRepairJson)", () => {
  it("parses clean JSON objects directly", () => {
    const raw = JSON.stringify({
      timeComplexity: "O(n)",
      spaceComplexity: "O(1)",
      analysis: "Single pass loop over the array.",
    });
    const parsed = extractAndRepairJson(raw);
    assert.equal(parsed.timeComplexity, "O(n)");
    assert.equal(parsed.spaceComplexity, "O(1)");
  });

  it("extracts JSON from ```json fenced blocks", () => {
    const raw = [
      "```json",
      "{",
      '  "concepts": ["Binary Search", "Divide and Conquer"],',
      '  "recommendations": ["Search in Rotated Sorted Array"]',
      "}",
      "```",
    ].join("\n");
    const parsed = extractAndRepairJson(raw);
    assert.deepEqual(parsed.concepts, ["Binary Search", "Divide and Conquer"]);
  });

  it("strips <think>...</think> blocks and surrounding prose even when trailing prose has braces", () => {
    const raw = `<think>Let me analyze the loop structure { maybe O(n) } carefully.</think>
Here is the analysis you requested:
{
  "timeComplexity": "O(n log n)",
  "spaceComplexity": "O(n)",
  "analysis": "Merge sort splits recursively and merges in linear time."
}
Hope that helps! Note: { complexity verified }.`;

    const parsed = extractAndRepairJson(raw);
    assert.equal(parsed.timeComplexity, "O(n log n)");
    assert.equal(parsed.spaceComplexity, "O(n)");
  });

  it("repairs raw unescaped newlines and tabs inside correctedCode", () => {
    const raw = `{
  "correctedCode": "def add(a, b):
\treturn a + b",
  "explanation": "Fixed indentation\tand missing colon on function definition.",
  "suggestions": ["Add type annotations"]
}`;
    const parsed = extractAndRepairJson(raw);
    assert.equal(parsed.correctedCode, "def add(a, b):\n\treturn a + b");
    assert.match(String(parsed.explanation), /indentation/);
  });

  it('repairs unescaped double quotes inside Python/JS code strings such as print("hi")', () => {
    const raw = `{
  "correctedCode": "def greet():\n    print("hi")\n    console.log("hello")",
  "explanation": "Fixed call syntax inside greet().",
  "suggestions": ["Return the greeting instead of printing"]
}`;
    const parsed = extractAndRepairJson(raw);
    assert.equal(
      parsed.correctedCode,
      'def greet():\n    print("hi")\n    console.log("hello")'
    );
  });

  it("removes trailing commas in objects and arrays", () => {
    const raw = `{
  "concepts": ["Recursion", "Memoization",],
  "recommendations": ["Climbing Stairs", "House Robber",],
}`;
    const parsed = extractAndRepairJson(raw);
    assert.deepEqual(parsed.concepts, ["Recursion", "Memoization"]);
    assert.deepEqual(parsed.recommendations, [
      "Climbing Stairs",
      "House Robber",
    ]);
  });

  it("preserves nested braces inside JSON string values", () => {
    const raw = `{
  "correctedCode": "function makeObj() { return { a: 1, b: { c: 2 } }; }",
  "explanation": "Returned object literal { a: 1 } directly.",
  "suggestions": ["Freeze returned object if immutability is required"]
}`;
    const parsed = extractAndRepairJson(raw);
    assert.equal(
      parsed.correctedCode,
      "function makeObj() { return { a: 1, b: { c: 2 } }; }"
    );
  });

  it("strictly rejects truncated mid-JSON payloads and unrecoverable garbage", () => {
    const truncatedMidString =
      '{"correctedCode": "function foo() { return 1; }';
    const truncatedMissingBrace =
      '{"timeComplexity": "O(n)", "spaceComplexity": "O(1)"';
    const truncatedArray =
      '{"concepts": ["Hash Table", "Two Pointers"';
    const garbage = "Sorry, I cannot analyze this right now without braces.";
    const empty = "   \n\t  ";

    assert.throws(() => extractAndRepairJson(truncatedMidString));
    assert.throws(() => extractAndRepairJson(truncatedMissingBrace));
    assert.throws(() => extractAndRepairJson(truncatedArray));
    assert.throws(() => extractAndRepairJson(garbage));
    assert.throws(() => extractAndRepairJson(empty));
  });

  it("preserves <think>...</think> inside valid correctedCode while stripping leading reasoning blocks", () => {
    const rawClean = JSON.stringify({
      correctedCode: 'const html = "<think>example</think>";',
      explanation: "Preserved the custom XML tag inside the template string.",
      suggestions: ["Escape HTML entities if rendered directly"],
    });
    const parsedClean = extractAndRepairJson(rawClean);
    assert.equal(
      parsedClean.correctedCode,
      'const html = "<think>example</think>";'
    );

    const rawWithLeadingThinkAndTrailingComma = `<think>Checking XML tag preservation.</think>
{
  "correctedCode": "const tag = '<think>example</think>';\nconsole.log(tag);",
  "explanation": "Preserved the <think>example</think> tag inside correctedCode.",
  "suggestions": ["Validate tag content",],
}`;
    const parsedWithLeading = extractAndRepairJson(
      rawWithLeadingThinkAndTrailingComma
    );
    assert.equal(
      parsedWithLeading.correctedCode,
      "const tag = '<think>example</think>';\nconsole.log(tag);"
    );
  });

  it("repairs unescaped non-JSON backslashes in regexes and Windows paths inside correctedCode", () => {
    const llmRaw = [
      "{",
      '  "correctedCode": "const re = /\\d+\\s*/g;\\nconst p = \'C:\\Users\\alice\\work\\data.txt\';",',
      '  "explanation": "Preserved regex and Windows path.",',
      '  "suggestions": ["Normalize path separators"]',
      "}",
    ].join("\n");
    const parsed = extractAndRepairJson(llmRaw);
    assert.equal(
      parsed.correctedCode,
      "const re = /\\d+\\s*/g;\nconst p = 'C:\\Users\\alice\\work\\data.txt';"
    );

    // Exact path with \U alongside standard JSON escapes (\t, \f) must still parse cleanly without throwing
    const llmRawWithQuotes =
      '{\n  "correctedCode": "const re = /\\d+\\s*/g; const p = "C:\\Users\\test\\file.txt";",\n  "explanation": "Fixed regex and path.",\n  "suggestions": ["Use raw strings"]\n}';
    const parsedWithQuotes = extractAndRepairJson(llmRawWithQuotes);
    assert.equal(
      parsedWithQuotes.correctedCode,
      'const re = /\\d+\\s*/g; const p = "C:\\Users\test\file.txt";'
    );

    // Truncated payload containing backslashes must still throw
    const truncatedWithBackslash =
      '{"correctedCode": "const re = /\\d+\\s*/g; const p = C:\\Users\\test';
    assert.throws(() => extractAndRepairJson(truncatedWithBackslash));
  });
});

describe("2. Schema & prompt contracts", () => {
  const modes: BrowserAiAnalysisType[] = [
    "all",
    "debug",
    "complexity",
    "concepts",
  ];

  function assertValidSchema(schema: Record<string, unknown>, label: string) {
    assert.equal(schema.type, "object", `${label}: type must be "object"`);
    assert.ok(
      typeof schema.properties === "object" && schema.properties !== null,
      `${label}: properties must be an object`
    );
    assert.ok(
      Array.isArray(schema.required),
      `${label}: required must be an array`
    );
    const propKeys = Object.keys(schema.properties as Record<string, unknown>);
    const requiredKeys = schema.required as string[];
    for (const key of propKeys) {
      assert.ok(
        requiredKeys.includes(key),
        `${label}: required must include property "${key}"`
      );
    }
  }

  it("produces valid JSON-stringified schemaString for all 4 modes with required covering all properties", () => {
    for (const mode of modes) {
      const entry = BROWSER_AI_SCHEMAS[mode];
      assert.equal(typeof entry.schemaString, "string");
      const parsed = JSON.parse(entry.schemaString) as Record<string, unknown>;
      assertValidSchema(parsed, mode);

      if (mode === "all") {
        const props = parsed.properties as Record<
          string,
          Record<string, unknown>
        >;
        assertValidSchema(props.debug, "all.debug");
        assertValidSchema(props.complexity, "all.complexity");
        assertValidSchema(props.concepts, "all.concepts");
      }

      const payload = buildAnalysisPrompts("const x = 1;", "javascript", mode);
      assert.equal(typeof payload.schemaString, "string");
      assert.equal(payload.schemaString, entry.schemaString);
    }
  });

  it("never embeds template placeholder strings in prompts across all editor and arbitrary languages", () => {
    const languages = [
      "javascript",
      "typescript",
      "python",
      "java",
      "cpp",
      "c",
      "rust",
      "sql",
      "go",
    ];
    const forbiddenPlaceholders = [
      "O(...)",
      "O(…)",
      "concise explanation",
      "suggestion 1",
      "suggestion 2",
      "concept1",
      "concept2",
      "practice problem 1",
      "practice problem 2",
      "fixed code or original if valid",
    ];

    for (const lang of languages) {
      for (const mode of modes) {
        const payload = buildAnalysisPrompts(
          `// sample ${lang} snippet\nfn main() {}`,
          lang,
          mode,
          { contextWindowSize: 2048 }
        );
        const combined = `${payload.systemPrompt}\n${payload.userPrompt}`.toLowerCase();
        for (const forbidden of forbiddenPlaceholders) {
          assert.equal(
            combined.includes(forbidden.toLowerCase()),
            false,
            `Prompt for ${lang}/${mode} leaked forbidden placeholder "${forbidden}"`
          );
        }
      }
    }
  });

  it("scales truncateCodeForContext and maxTokens for 1024 vs 2048 without injecting comments into code", () => {
    const longPythonCode = Array.from(
      { length: 200 },
      (_, idx) => `def fn_${idx}(x):\n    return x + ${idx}`
    ).join("\n");

    const res1024 = truncateCodeForContext(longPythonCode, 1024);
    const res2048 = truncateCodeForContext(longPythonCode, 2048);

    assert.equal(res1024.truncated, true);
    assert.equal(res2048.truncated, true);
    assert.ok(res1024.code.length <= 1000);
    assert.ok(res2048.code.length <= 2400);
    assert.ok(res2048.code.length > res1024.code.length);
    assert.equal(res1024.code.includes("/*"), false);
    assert.equal(res2048.code.includes("/*"), false);

    const shortCode = "SELECT * FROM users WHERE active = true;";
    const shortRes = truncateCodeForContext(shortCode, 1024);
    assert.equal(shortRes.truncated, false);
    assert.equal(shortRes.code, shortCode);

    const p1024All = buildAnalysisPrompts(res1024.code, "python", "all", {
      contextWindowSize: 1024,
      truncated: res1024.truncated,
    });
    const p2048All = buildAnalysisPrompts(res2048.code, "python", "all", {
      contextWindowSize: 2048,
      truncated: res2048.truncated,
    });
    assert.ok(p1024All.maxTokens < p2048All.maxTokens);
    assert.equal(p1024All.maxTokens, 500);
    assert.equal(p2048All.maxTokens, 1100);
    assert.match(p1024All.userPrompt, /keep every explanation short/i);
    assert.match(p1024All.userPrompt, /empty string when the submitted code is already correct/i);
    assert.match(p1024All.userPrompt, /one concise, relevant exercise/i);
    assert.match(p1024All.userPrompt, /shortened to fit/i);
  });
});

describe("3. Validation & placeholder rejection", () => {
  const sampleCode = "function sum(arr) {\n  return arr.reduce((a, b) => a + b, 0);\n}";

  it("rejects Big-O placeholders and malformed Big-O expressions", () => {
    for (const badBigO of [
      "O(...)",
      "O(…)",
      "O(?)",
      "O(n/a)",
      "O(unknown)",
      "linear time",
      "n^2",
    ]) {
      const res = normalizeAndValidateResult(
        "complexity",
        {
          timeComplexity: badBigO,
          spaceComplexity: "O(1)",
          analysis: "Loops through every element in arr once.",
        },
        sampleCode
      );
      assert.equal(res.ok, false, `Expected "${badBigO}" to be rejected`);
    }
  });

  it("rejects template placeholder phrases across debug, complexity, and concepts", () => {
    const badDebug = normalizeAndValidateResult(
      "debug",
      {
        correctedCode: sampleCode,
        explanation: "concise explanation",
        suggestions: ["suggestion 1", "suggestion 2"],
      },
      sampleCode
    );
    assert.equal(badDebug.ok, false);
    if (!badDebug.ok) {
      assert.equal(badDebug.isPlaceholderError, true);
    }

    const badConcepts = normalizeAndValidateResult(
      "concepts",
      {
        concepts: ["concept1", "concept2"],
        recommendations: ["practice problem 1"],
      },
      sampleCode
    );
    assert.equal(badConcepts.ok, false);
    if (!badConcepts.ok) {
      assert.equal(badConcepts.isPlaceholderError, true);
    }

    const detected = containsTemplatePlaceholders(
      { a: "practice problem 2", b: "suggestion 1" },
      sampleCode
    );
    assert.equal(detected.length, 2);
  });

  it("rejects non-code correctedCode strings such as 'No changes needed' and 'Already valid'", () => {
    for (const nonCode of [
      "No changes needed",
      "Already valid",
      "No changes required",
      "Same as original",
      "unchanged",
      "none",
      "n/a",
    ]) {
      const res = normalizeAndValidateResult(
        "debug",
        {
          correctedCode: nonCode,
          explanation: "The sum function already handles arrays correctly.",
          suggestions: ["Guard against non-array inputs"],
        },
        sampleCode
      );
      assert.equal(res.ok, false, `Expected "${nonCode}" to be rejected`);
      if (!res.ok) {
        assert.equal(res.isPlaceholderError, true);
      }
    }
  });

  it("rejects missing required fields across modes", () => {
    assert.equal(
      normalizeAndValidateResult(
        "debug",
        { correctedCode: sampleCode, explanation: "short", suggestions: ["Fix"] },
        sampleCode
      ).ok,
      false
    );
    assert.equal(
      normalizeAndValidateResult(
        "complexity",
        { timeComplexity: "O(n)", spaceComplexity: "O(1)", analysis: "short" },
        sampleCode
      ).ok,
      false
    );
    assert.equal(
      normalizeAndValidateResult(
        "concepts",
        { concepts: ["Arrays"], recommendations: [] },
        sampleCode
      ).ok,
      false
    );
    assert.equal(
      normalizeAndValidateResult(
        "all",
        {
          debug: {
            correctedCode: sampleCode,
            explanation: "Valid debug explanation here.",
            suggestions: ["Check empty array"],
          },
          complexity: {
            timeComplexity: "O(n)",
            spaceComplexity: "O(1)",
            analysis: "Single pass over array elements.",
          },
        },
        sampleCode
      ).ok,
      false
    );
  });

  it("enforces allowMissingCorrectedCodeFallback (false rejects, true falls back to originalCode and allows suggestions: [])", () => {
    const missingCodePayload = {
      explanation: "The submitted function already computes the array sum safely.",
      suggestions: [],
    };

    const strictRes = normalizeAndValidateResult(
      "debug",
      missingCodePayload,
      sampleCode,
      { allowMissingCorrectedCodeFallback: false }
    );
    assert.equal(strictRes.ok, false);

    const fallbackRes = normalizeAndValidateResult(
      "debug",
      missingCodePayload,
      sampleCode,
      { allowMissingCorrectedCodeFallback: true }
    );
    assert.equal(fallbackRes.ok, true);
    if (fallbackRes.ok) {
      assert.equal(fallbackRes.data.correctedCode, sampleCode);
      assert.deepEqual(fallbackRes.data.suggestions, []);
    }
  });

  it("lets concise comprehensive analysis reuse the original code when no fix is needed", () => {
    const result = normalizeAndValidateResult(
      "all",
      {
        debug: {
          correctedCode: "",
          explanation: "The function correctly sums the array in one pass.",
          suggestions: ["Handle a null input if callers can pass one."],
        },
        complexity: {
          timeComplexity: "O(n)",
          spaceComplexity: "O(1)",
          analysis: "It visits each element once and uses a constant-size accumulator.",
        },
        concepts: {
          concepts: ["Arrays", "Iteration"],
          recommendations: ["Try computing a prefix sum."],
        },
      },
      sampleCode,
      { allowMissingCorrectedCodeFallback: true }
    );

    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.data.debug.correctedCode, sampleCode);
  });

  it("maps snake_case keys and normalizes prefixed complexity strings", () => {
    const debugRes = normalizeAndValidateResult(
      "debug",
      {
        debug: {
          corrected_code: sampleCode,
          explanation: "Added default accumulator value to reduce().",
          suggestions: ["Add TypeScript parameter types"],
        },
      },
      sampleCode
    );
    assert.equal(debugRes.ok, true);
    if (debugRes.ok) {
      assert.equal(debugRes.data.correctedCode, sampleCode);
    }

    const compRes = normalizeAndValidateResult(
      "complexity",
      {
        time_complexity: "Time complexity: O(n).",
        space_complexity: "Space Complexity = O(1)",
        analysis: "Iterates through every element once with constant extra space.",
      },
      sampleCode
    );
    assert.equal(compRes.ok, true);
    if (compRes.ok) {
      assert.equal(compRes.data.timeComplexity, "O(n)");
      assert.equal(compRes.data.spaceComplexity, "O(1)");
    }
  });

  it("rejects placeholders and non-code strings even with trailing punctuation", () => {
    for (const badCode of ["No changes needed.", "Already valid."]) {
      const res = normalizeAndValidateResult(
        "debug",
        {
          correctedCode: badCode,
          explanation: "The function already validates its inputs properly.",
          suggestions: ["Add unit tests for empty arrays"],
        },
        sampleCode
      );
      assert.equal(res.ok, false, `Expected "${badCode}" to be rejected`);
      if (!res.ok) {
        assert.equal(res.isPlaceholderError, true);
      }
    }

    const badExplanationAndSuggestion = normalizeAndValidateResult(
      "debug",
      {
        correctedCode: sampleCode,
        explanation: "concise explanation.",
        suggestions: ["suggestion 1."],
      },
      sampleCode
    );
    assert.equal(badExplanationAndSuggestion.ok, false);
    if (!badExplanationAndSuggestion.ok) {
      assert.equal(badExplanationAndSuggestion.isPlaceholderError, true);
    }
  });

  it("accepts detailed explanations starting with 'Concise explanation of...' while rejecting unfilled template phrases", () => {
    const detailedValid = normalizeAndValidateResult(
      "debug",
      {
        correctedCode: "const x = 1;",
        explanation:
          "Concise explanation of why const x = 1 is valid: it declares an immutable binding.",
        suggestions: ["Use descriptive variable names in production code"],
      },
      "const x = 1;"
    );
    assert.equal(detailedValid.ok, true);

    for (const unfilled of [
      "Concise explanation of the code.",
      "Concise explanation of time complexity",
    ]) {
      const rejected = normalizeAndValidateResult(
        "debug",
        {
          correctedCode: sampleCode,
          explanation: unfilled,
          suggestions: ["Handle empty input"],
        },
        sampleCode
      );
      assert.equal(rejected.ok, false, `Expected "${unfilled}" to be rejected`);
      if (!rejected.ok) {
        assert.equal(rejected.isPlaceholderError, true);
      }
    }
  });

  it("handles nested Big-O parentheses, Greek Θ/Ω symbols, unbalanced rejections, and multi-bound/qualified expressions", () => {
    const nestedAndGreek = normalizeAndValidateResult(
      "complexity",
      {
        timeComplexity: "Time complexity: O(log(n)) in worst case.",
        spaceComplexity: "Θ(n)",
        analysis: "Halves the search space per step while storing auxiliary state.",
      },
      sampleCode
    );
    assert.equal(nestedAndGreek.ok, true);
    if (nestedAndGreek.ok) {
      assert.equal(nestedAndGreek.data.timeComplexity, "O(log(n)) in worst case");
      assert.equal(nestedAndGreek.data.spaceComplexity, "Θ(n)");
    }

    const directNestedAndOmega = normalizeAndValidateResult(
      "complexity",
      {
        timeComplexity: "O(log(n))",
        spaceComplexity: "Ω(n)",
        analysis: "Logarithmic recursive height with linear lower-bound storage.",
      },
      sampleCode
    );
    assert.equal(directNestedAndOmega.ok, true);
    if (directNestedAndOmega.ok) {
      assert.equal(directNestedAndOmega.data.timeComplexity, "O(log(n))");
      assert.equal(directNestedAndOmega.data.spaceComplexity, "Ω(n)");
    }

    const unbalanced = normalizeAndValidateResult(
      "complexity",
      {
        timeComplexity: "O(log(n)",
        spaceComplexity: "O(1)",
        analysis: "Malformed unbalanced Big-O expression should fail.",
      },
      sampleCode
    );
    assert.equal(unbalanced.ok, false);

    const multiBound1 = normalizeAndValidateResult(
      "complexity",
      {
        timeComplexity: "O(n) average, O(n^2) worst case",
        spaceComplexity: "O(1) amortized",
        analysis: "Quicksort-like partitioning with in-place stack.",
      },
      sampleCode
    );
    assert.equal(multiBound1.ok, true);
    if (multiBound1.ok) {
      assert.equal(
        multiBound1.data.timeComplexity,
        "O(n) average, O(n^2) worst case"
      );
      assert.equal(multiBound1.data.spaceComplexity, "O(1) amortized");
    }

    const multiBound2 = normalizeAndValidateResult(
      "complexity",
      {
        timeComplexity: "O(1) per push, O(n) total",
        spaceComplexity: "O(n)",
        analysis: "Dynamic array resizing amortizes append to constant time.",
      },
      sampleCode
    );
    assert.equal(multiBound2.ok, true);
    if (multiBound2.ok) {
      assert.equal(
        multiBound2.data.timeComplexity,
        "O(1) per push, O(n) total"
      );
    }
  });
});

describe("4. Adapter profiling & model ladder", () => {
  it("builds the 3-tier 1.5B -> 0.5B@2048 -> 0.5B@1024 ladder for NVIDIA RTX 3050 with shader-f16 and 4GB buffer", () => {
    const profile = inspectAdapterProfile(makeRtx3050Adapter());
    assert.equal(profile.available, true);
    assert.equal(profile.hasF16, true);
    assert.equal(profile.isDiscreteGpu, true);
    assert.equal(profile.isIntegratedOrSoftware, false);

    const ladder = buildModelCandidateLadder(profile);
    assert.deepEqual(
      ladder.map((t) => [t.modelId, t.contextWindowSize]),
      [
        ["Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC", 2048],
        ["Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC", 2048],
        ["Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC", 1024],
      ]
    );
  });

  it("builds the 2-tier 0.5B ladder for Intel UHD (shader-f16, 1GB maxBufferSize)", () => {
    const profile = inspectAdapterProfile(makeIntelUhdAdapter());
    assert.equal(profile.available, true);
    assert.equal(profile.hasF16, true);
    assert.equal(profile.isIntegratedOrSoftware, true);
    assert.equal(profile.isDiscreteGpu, false);

    const ladder = buildModelCandidateLadder(profile);
    assert.deepEqual(
      ladder.map((t) => [t.modelId, t.contextWindowSize]),
      [
        ["Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC", 2048],
        ["Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC", 1024],
      ]
    );
  });

  it("enforces mutual exclusivity when integrated keywords appear alongside high buffer size", () => {
    const hybridAdapter = makeMockAdapter({
      hasF16: true,
      maxBufferSize: 4 * ONE_GIB,
      maxStorageBufferBindingSize: ONE_GIB,
      info: {
        vendor: "intel",
        description: "Intel(R) Iris(R) Xe / NVIDIA Hybrid",
      },
    });
    const profile = inspectAdapterProfile(hybridAdapter);
    assert.equal(profile.isIntegratedOrSoftware, true);
    assert.equal(profile.isDiscreteGpu, false);

    const ladder = buildModelCandidateLadder(profile);
    assert.equal(ladder.length, 2);
    assert.equal(ladder[0].modelId, "Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC");
  });

  it("uses q4f32_1 quantization when shader-f16 is absent", () => {
    const noF16Adapter = makeMockAdapter({
      hasF16: false,
      maxBufferSize: 4 * ONE_GIB,
      maxStorageBufferBindingSize: ONE_GIB,
      info: {
        vendor: "nvidia",
        description: "NVIDIA GeForce RTX 3050",
      },
    });
    const profile = inspectAdapterProfile(noF16Adapter);
    assert.equal(profile.hasF16, false);

    const ladder = buildModelCandidateLadder(profile);
    assert.deepEqual(
      ladder.map((t) => [t.modelId, t.contextWindowSize]),
      [
        ["Qwen2.5-Coder-0.5B-Instruct-q4f32_1-MLC", 2048],
        ["Qwen2.5-Coder-0.5B-Instruct-q4f32_1-MLC", 1024],
      ]
    );
  });

  it("supports legacy requestAdapterInfo() fallback when adapter.info is absent", async () => {
    let legacyCalled = false;
    setBrowserAiDependenciesForTesting({
      requestAdapter: async () =>
        makeMockAdapter({
          hasF16: true,
          maxBufferSize: 4 * ONE_GIB,
          maxStorageBufferBindingSize: ONE_GIB,
          requestAdapterInfo: async () => {
            legacyCalled = true;
            return {
              vendor: "nvidia",
              architecture: "ampere",
              description: "NVIDIA GeForce RTX 3050 Legacy Info",
            };
          },
        }),
    });

    assert.equal(isWebGpuSupported(), true);
    const ready = await isWebGpuAdapterReady();
    assert.equal(ready, true);
    assert.equal(legacyCalled, true);

    const status = getBrowserAiStatus();
    assert.match(status.adapterLabel || "", /RTX 3050 Legacy Info/);
  });
});

describe("5. Engine lifecycle, concurrency & recovery integration tests", () => {
  it("passes response_format { type: 'json_object', schema: <string> } and context_window_size chatOpts", async () => {
    const seenCreateCalls: Array<{
      modelId: string;
      chatOpts: Record<string, unknown> | undefined;
    }> = [];
    const seenCompletionRequests: Array<Record<string, unknown>> = [];

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeRtx3050Adapter(),
      createEngine: async (modelId, engineConfig, chatOpts) => {
        seenCreateCalls.push({
          modelId,
          chatOpts: chatOpts as Record<string, unknown> | undefined,
        });
        engineConfig?.initProgressCallback?.({
          progress: 1,
          text: "Loaded",
          timeElapsed: 0.1,
        });
        return {
          unload: async () => undefined,
          chat: {
            completions: {
              create: async (req: Record<string, unknown>) => {
                seenCompletionRequests.push(req);
                return makeChatCompletion(
                  JSON.stringify({
                    timeComplexity: "O(1)",
                    spaceComplexity: "O(1)",
                    analysis: "Direct arithmetic return executes in constant time.",
                  })
                );
              },
            },
          },
        } as any;
      },
    });

    const result = await runBrowserAiAnalysis(
      "function add(a, b) { return a + b; }",
      "javascript",
      "complexity"
    );

    assert.equal(seenCreateCalls.length, 1);
    assert.equal(
      seenCreateCalls[0].modelId,
      "Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC"
    );
    assert.equal(seenCreateCalls[0].chatOpts?.context_window_size, 2048);

    assert.equal(seenCompletionRequests.length, 1);
    const rf = seenCompletionRequests[0].response_format as {
      type?: string;
      schema?: unknown;
    };
    assert.equal(rf?.type, "json_object");
    assert.equal(typeof rf?.schema, "string");
    assert.equal(rf?.schema, BROWSER_AI_SCHEMAS.complexity.schemaString);
    assert.equal(result.complexity.timeComplexity, "O(1)");
    assert.equal(isBrowserAiLoaded(), true);
    assert.equal(
      getLoadedBrowserModel(),
      "Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC"
    );
  });

  it("falls back cleanly to unconstrained JSON call on GrammarMatcherInitError", async () => {
    const responseFormatsSeen: Array<unknown> = [];
    let createCalls = 0;

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeRtx3050Adapter(),
      createEngine: async () => {
        createCalls++;
        return {
          unload: async () => undefined,
          chat: {
            completions: {
              create: async (req: Record<string, unknown>) => {
                responseFormatsSeen.push(req.response_format);
                if (responseFormatsSeen.length === 1) {
                  const err = new Error(
                    "Failed to initialize the grammar matcher for response format 'json_object': Cannot pass non-string to std::string"
                  );
                  err.name = "GrammarMatcherInitError";
                  throw err;
                }
                return makeChatCompletion(
                  JSON.stringify({
                    concepts: ["Functions", "Arithmetic Operators"],
                    recommendations: ["Implement a basic calculator function"],
                  })
                );
              },
            },
          },
        } as any;
      },
    });

    const res = await runBrowserAiAnalysis(
      "const mul = (a, b) => a * b;",
      "javascript",
      "concepts"
    );

    assert.equal(createCalls, 1);
    assert.equal(responseFormatsSeen.length, 2);
    assert.ok(responseFormatsSeen[0] !== undefined);
    assert.equal(responseFormatsSeen[1], undefined);
    assert.deepEqual(res.concepts.concepts, [
      "Functions",
      "Arithmetic Operators",
    ]);
  });

  it("recovers from initBrowserAi() load-time DeviceLostError by awaiting unload and stepping down the tier ladder", async () => {
    const attemptedModels: Array<{ modelId: string; ctx: unknown }> = [];

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeRtx3050Adapter(),
      createEngine: async (modelId, _cfg, chatOpts) => {
        attemptedModels.push({
          modelId,
          ctx: (chatOpts as Record<string, unknown> | undefined)
            ?.context_window_size,
        });
        if (attemptedModels.length === 1) {
          const err = new Error("WebGPU device was lost during shader init");
          err.name = "DeviceLostError";
          throw err;
        }
        return {
          unload: async () => undefined,
          chat: {
            completions: {
              create: async () =>
                makeChatCompletion(
                  JSON.stringify({
                    timeComplexity: "O(n)",
                    spaceComplexity: "O(1)",
                    analysis: "Loops once over n items.",
                  })
                ),
            },
          },
        } as any;
      },
    });

    await initBrowserAi();
    assert.deepEqual(attemptedModels, [
      { modelId: "Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC", ctx: 2048 },
      { modelId: "Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC", ctx: 2048 },
    ]);
    assert.equal(
      getLoadedBrowserModel(),
      "Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC"
    );
  });

  it("recovers from inference-time device.lost / ModelNotLoadedError / Instance is disposed, awaits unload, downgrades tier, and rebuilds truncation/prompt for 1024", async () => {
    const events: string[] = [];
    const seenPrompts: Array<{
      modelId: string;
      userPromptLen: number;
      maxTokens: unknown;
      hasTruncatedNote: boolean;
    }> = [];
    let unloadCompleted = false;
    let engineSeq = 0;

    // 1800-char code fits in 2048 budget (2400) without truncation,
    // but MUST be truncated when downgraded to 1024 budget (1000).
    const code1800 = Array.from(
      { length: 45 },
      (_, i) => `const item_${String(i).padStart(2, "0")} = ${i} * 2; // padding line`
    ).join("\n");
    assert.ok(code1800.length > 1000 && code1800.length <= 2400);

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeRtx3050Adapter(),
      createEngine: async (modelId, _cfg, chatOpts) => {
        const mySeq = ++engineSeq;
        events.push(`create:${modelId}@${chatOpts?.context_window_size}`);
        return {
          unload: async () => {
            await new Promise((r) => setTimeout(r, 15));
            unloadCompleted = true;
            events.push(`unload:${mySeq}`);
          },
          chat: {
            completions: {
              create: async (req: Record<string, unknown>) => {
                const messages = req.messages as Array<{ content: string }>;
                const userPrompt = messages[1]?.content ?? "";
                seenPrompts.push({
                  modelId,
                  userPromptLen: userPrompt.length,
                  maxTokens: req.max_tokens,
                  hasTruncatedNote: /shortened to fit/i.test(userPrompt),
                });

                if (mySeq === 1) {
                  const err = new Error(
                    "Model not loaded before trying to complete ChatCompletionRequest (device.lost)"
                  );
                  err.name = "ModelNotLoadedError";
                  throw err;
                }
                if (mySeq === 2) {
                  assert.equal(
                    unloadCompleted,
                    true,
                    "Previous engine unload() must finish before creating next tier"
                  );
                  unloadCompleted = false;
                  throw new Error("Instance is disposed");
                }
                assert.equal(unloadCompleted, true);
                return makeChatCompletion(
                  JSON.stringify({
                    correctedCode: "const fixed = true;",
                    explanation:
                      "Replaced repeated bindings with a clear constant declaration.",
                    suggestions: ["Use an array or loop instead of numbered variables"],
                  })
                );
              },
            },
          },
        } as any;
      },
    });

    const result = await runBrowserAiAnalysis(code1800, "javascript", "debug");

    assert.equal(result.debug.correctedCode, "const fixed = true;");
    assert.deepEqual(events, [
      "create:Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC@2048",
      "unload:1",
      "create:Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC@2048",
      "unload:2",
      "create:Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC@1024",
    ]);

    assert.equal(seenPrompts.length, 3);
    assert.equal(seenPrompts[0].hasTruncatedNote, false);
    assert.equal(seenPrompts[0].maxTokens, 700);
    assert.equal(seenPrompts[2].hasTruncatedNote, true);
    assert.equal(seenPrompts[2].maxTokens, 350);
    assert.ok(seenPrompts[2].userPromptLen < seenPrompts[0].userPromptLen);
    assert.equal(getBrowserAiStatus().contextWindowSize, 1024);
  });

  it("recovers from ContextWindowSizeExceededError by shrinking code budget", async () => {
    const promptLengths: number[] = [];
    const bigCode = Array.from(
      { length: 80 },
      (_, i) => `function step${i}(n) { return n + ${i}; }`
    ).join("\n");

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeIntelUhdAdapter(),
      createEngine: async () =>
        ({
          unload: async () => undefined,
          chat: {
            completions: {
              create: async (req: Record<string, unknown>) => {
                const messages = req.messages as Array<{ content: string }>;
                promptLengths.push((messages[1]?.content ?? "").length);
                if (promptLengths.length === 1) {
                  const err = new Error("Prompt exceed context window size");
                  err.name = "ContextWindowSizeExceededError";
                  throw err;
                }
                return makeChatCompletion(
                  JSON.stringify({
                    timeComplexity: "O(1)",
                    spaceComplexity: "O(1)",
                    analysis: "Each helper executes a single addition.",
                  })
                );
              },
            },
          },
        }) as any,
    });

    const res = await runBrowserAiAnalysis(bigCode, "javascript", "complexity");
    assert.equal(promptLengths.length, 2);
    assert.ok(promptLengths[1] < promptLengths[0]);
    assert.equal(res.complexity.timeComplexity, "O(1)");
  });

  it("retries on finish_reason === 'length' or placeholder response and succeeds on valid retry, or throws if retry stays truncated", async () => {
    const temps: Array<unknown> = [];
    const retryHints: Array<boolean> = [];
    let scenario: "length-then-valid" | "placeholder-then-valid" | "always-length" =
      "length-then-valid";

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeIntelUhdAdapter(),
      createEngine: async () =>
        ({
          unload: async () => undefined,
          chat: {
            completions: {
              create: async (req: Record<string, unknown>) => {
                temps.push(req.temperature);
                const messages = req.messages as Array<{ content: string }>;
                retryHints.push(/Correction required:/i.test(messages[1]?.content ?? ""));

                if (scenario === "always-length") {
                  return makeChatCompletion('{"timeComplexity": "O(n)"', "length");
                }
                if (scenario === "length-then-valid" && temps.length === 1) {
                  return makeChatCompletion('{"timeComplexity": "O(n)"', "length");
                }
                if (scenario === "placeholder-then-valid" && temps.length === 1) {
                  return makeChatCompletion(
                    JSON.stringify({
                      timeComplexity: "O(...)",
                      spaceComplexity: "O(1)",
                      analysis: "concise explanation",
                    })
                  );
                }
                return makeChatCompletion(
                  JSON.stringify({
                    timeComplexity: "O(n)",
                    spaceComplexity: "O(1)",
                    analysis: "Single for-loop visits each element once.",
                  })
                );
              },
            },
          },
        }) as any,
    });

    const res1 = await runBrowserAiAnalysis(
      "for (let i = 0; i < n; i++) {}",
      "javascript",
      "complexity"
    );
    assert.equal(res1.complexity.timeComplexity, "O(n)");
    assert.deepEqual(temps, [0.2, 0.15]);
    assert.deepEqual(retryHints, [false, true]);

    temps.length = 0;
    retryHints.length = 0;
    scenario = "placeholder-then-valid";

    const res2 = await runBrowserAiAnalysis(
      "for (let i = 0; i < n; i++) {}",
      "javascript",
      "complexity"
    );
    assert.equal(res2.complexity.timeComplexity, "O(n)");
    assert.deepEqual(temps, [0.2, 0.15]);
    assert.deepEqual(retryHints, [false, true]);

    temps.length = 0;
    scenario = "always-length";
    await assert.rejects(
      () =>
        runBrowserAiAnalysis(
          "for (let i = 0; i < n; i++) {}",
          "javascript",
          "complexity"
        ),
      /could not produce a valid complexity analysis/i
    );
  });

  it("falls back from truncated 'all' mode to sequential split debug + complexity + concepts calls", async () => {
    const requestedSchemas: Array<string> = [];

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeIntelUhdAdapter(),
      createEngine: async () =>
        ({
          unload: async () => undefined,
          chat: {
            completions: {
              create: async (req: Record<string, unknown>) => {
                const rf = req.response_format as { schema?: string } | undefined;
                const schemaStr = rf?.schema ?? "";
                requestedSchemas.push(schemaStr);

                if (schemaStr === BROWSER_AI_SCHEMAS.all.schemaString) {
                  return makeChatCompletion('{"debug": {"correctedCode": "x', "length");
                }
                if (schemaStr === BROWSER_AI_SCHEMAS.debug.schemaString) {
                  return makeChatCompletion(
                    JSON.stringify({
                      correctedCode: "def sq(x):\n    return x * x",
                      explanation: "Multiplies x by itself as intended.",
                      suggestions: ["Add numeric type hints"],
                    })
                  );
                }
                if (schemaStr === BROWSER_AI_SCHEMAS.complexity.schemaString) {
                  return makeChatCompletion(
                    JSON.stringify({
                      timeComplexity: "O(1)",
                      spaceComplexity: "O(1)",
                      analysis: "Single multiplication operation.",
                    })
                  );
                }
                if (schemaStr === BROWSER_AI_SCHEMAS.concepts.schemaString) {
                  return makeChatCompletion(
                    JSON.stringify({
                      concepts: ["Functions", "Arithmetic"],
                      recommendations: ["Implement power(x, n) with exponentiation by squaring"],
                    })
                  );
                }
                throw new Error("Unexpected schema");
              },
            },
          },
        }) as any,
    });

    const res = await runBrowserAiAnalysis(
      "def sq(x):\n    return x * x",
      "python",
      "all"
    );

    assert.deepEqual(requestedSchemas, [
      BROWSER_AI_SCHEMAS.all.schemaString,
      BROWSER_AI_SCHEMAS.debug.schemaString,
      BROWSER_AI_SCHEMAS.complexity.schemaString,
      BROWSER_AI_SCHEMAS.concepts.schemaString,
    ]);
    assert.equal(res.debug.correctedCode, "def sq(x):\n    return x * x");
    assert.equal(res.complexity.timeComplexity, "O(1)");
    assert.deepEqual(res.concepts.concepts, ["Functions", "Arithmetic"]);
  });

  it("serializes concurrent Promise.all([runBrowserAiAnalysis(...), runBrowserAiAnalysis(...)]) via mutex without overlapping create, completion, or unload", async () => {
    let activeEngineOps = 0;
    let maxConcurrentEngineOps = 0;
    const timeline: string[] = [];

    function enterOp(label: string) {
      activeEngineOps++;
      if (activeEngineOps > maxConcurrentEngineOps) {
        maxConcurrentEngineOps = activeEngineOps;
      }
      timeline.push(`start:${label}`);
    }
    function exitOp(label: string) {
      timeline.push(`end:${label}`);
      activeEngineOps--;
    }

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeRtx3050Adapter(),
      createEngine: async (modelId) => {
        enterOp(`create:${modelId}`);
        await new Promise((r) => setTimeout(r, 20));
        exitOp(`create:${modelId}`);
        let callCount = 0;
        return {
          unload: async () => {
            enterOp("unload");
            await new Promise((r) => setTimeout(r, 10));
            exitOp("unload");
          },
          chat: {
            completions: {
              create: async () => {
                const id = ++callCount;
                enterOp(`chat:${id}`);
                await new Promise((r) => setTimeout(r, 20));
                exitOp(`chat:${id}`);
                return makeChatCompletion(
                  JSON.stringify({
                    timeComplexity: "O(1)",
                    spaceComplexity: "O(1)",
                    analysis: `Completed serialized call ${id}.`,
                  })
                );
              },
            },
          },
        } as any;
      },
    });

    const [r1, r2] = await Promise.all([
      runBrowserAiAnalysis("const a = 1;", "javascript", "complexity"),
      runBrowserAiAnalysis("const b = 2;", "javascript", "complexity"),
    ]);

    assert.equal(maxConcurrentEngineOps, 1);
    assert.equal(r1.complexity.analysis, "Completed serialized call 1.");
    assert.equal(r2.complexity.analysis, "Completed serialized call 2.");
    assert.deepEqual(timeline, [
      "start:create:Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC",
      "end:create:Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC",
      "start:chat:1",
      "end:chat:1",
      "start:chat:2",
      "end:chat:2",
    ]);

    await unloadBrowserAi();
    assert.equal(maxConcurrentEngineOps, 1);
  });

  it("recovers from Embind BindingError ('A valid external Instance reference no longer exists.') and 'Instance.dispose() / Please initialize again' via await unload() and tier downgrade", async () => {
    const events: string[] = [];
    let engineSeq = 0;

    setBrowserAiDependenciesForTesting({
      requestAdapter: async () => makeRtx3050Adapter(),
      createEngine: async (modelId, _cfg, chatOpts) => {
        const mySeq = ++engineSeq;
        events.push(`create:${modelId}@${chatOpts?.context_window_size}`);
        return {
          unload: async () => {
            await new Promise((r) => setTimeout(r, 10));
            events.push(`unload:${mySeq}`);
          },
          chat: {
            completions: {
              create: async () => {
                if (mySeq === 1) {
                  const embindErr = new Error(
                    "A valid external Instance reference no longer exists."
                  );
                  embindErr.name = "BindingError";
                  throw embindErr;
                }
                if (mySeq === 2) {
                  throw new Error(
                    "Device lost, calling Instance.dispose(). Please initialize again."
                  );
                }
                return makeChatCompletion(
                  JSON.stringify({
                    timeComplexity: "O(n)",
                    spaceComplexity: "O(1)",
                    analysis: "Iterates through nums once to compute the maximum.",
                  })
                );
              },
            },
          },
        } as any;
      },
    });

    const res = await runBrowserAiAnalysis(
      "def find_max(nums):\n    return max(nums)",
      "python",
      "complexity"
    );

    assert.equal(res.complexity.timeComplexity, "O(n)");
    assert.deepEqual(events, [
      "create:Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC@2048",
      "unload:1",
      "create:Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC@2048",
      "unload:2",
      "create:Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC@1024",
    ]);
    assert.equal(getBrowserAiStatus().contextWindowSize, 1024);
  });
});
