export type BrowserAiAnalysisType = "all" | "debug" | "complexity" | "concepts";

export interface DebugAnalysisResult {
  correctedCode: string;
  explanation: string;
  suggestions: string[];
}

export interface ComplexityAnalysisResult {
  timeComplexity: string;
  spaceComplexity: string;
  analysis: string;
}

export interface ConceptAnalysisResult {
  concepts: string[];
  recommendations: string[];
}

export interface ComprehensiveAnalysisResult {
  debug: DebugAnalysisResult;
  complexity: ComplexityAnalysisResult;
  concepts: ConceptAnalysisResult;
}

export interface WebGpuAdapterProfile {
  available: boolean;
  hasF16: boolean;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
  vendor: string;
  architecture: string;
  description: string;
  isDiscreteGpu: boolean;
  isIntegratedOrSoftware: boolean;
  adapterLabel: string;
}

export interface BrowserAiModelTier {
  modelId: string;
  label: string;
  contextWindowSize: number;
  estimatedVramMB: number;
}

export interface BrowserAiPromptPayload {
  systemPrompt: string;
  userPrompt: string;
  schemaObject: Record<string, unknown>;
  schemaString: string;
  maxTokens: number;
}

export interface BrowserAiSchemaEntry {
  schemaObject: Record<string, unknown>;
  schemaString: string;
}

export interface WebGpuAdapterInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

export interface WebGpuAdapterLike {
  features?: { has?: (feature: string) => boolean } | null;
  limits?: {
    maxBufferSize?: number;
    maxStorageBufferBindingSize?: number;
  } | null;
  info?: WebGpuAdapterInfoLike | null;
}

export interface TruncateCodeResult {
  code: string;
  truncated: boolean;
}

export interface BuildAnalysisPromptsOptions {
  contextWindowSize?: number;
  truncated?: boolean;
  strictRetryHint?: string;
}

export interface NormalizeValidateOptions {
  allowMissingCorrectedCodeFallback?: boolean;
}

export type NormalizeValidateResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; reason: string; isPlaceholderError: boolean };

const ONE_GIB = 1024 * 1024 * 1024;
const STORAGE_256_MIB = 256 * 1024 * 1024;

const debugSchemaObject: Record<string, unknown> = {
  type: "object",
  properties: {
    correctedCode: { type: "string" },
    explanation: { type: "string" },
    suggestions: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["correctedCode", "explanation", "suggestions"],
  additionalProperties: false,
};

const complexitySchemaObject: Record<string, unknown> = {
  type: "object",
  properties: {
    timeComplexity: { type: "string" },
    spaceComplexity: { type: "string" },
    analysis: { type: "string" },
  },
  required: ["timeComplexity", "spaceComplexity", "analysis"],
  additionalProperties: false,
};

const conceptsSchemaObject: Record<string, unknown> = {
  type: "object",
  properties: {
    concepts: {
      type: "array",
      items: { type: "string" },
    },
    recommendations: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["concepts", "recommendations"],
  additionalProperties: false,
};

const allSchemaObject: Record<string, unknown> = {
  type: "object",
  properties: {
    debug: debugSchemaObject,
    complexity: complexitySchemaObject,
    concepts: conceptsSchemaObject,
  },
  required: ["debug", "complexity", "concepts"],
  additionalProperties: false,
};

export const BROWSER_AI_SCHEMAS: Record<BrowserAiAnalysisType, BrowserAiSchemaEntry> = {
  debug: {
    schemaObject: debugSchemaObject,
    schemaString: JSON.stringify(debugSchemaObject),
  },
  complexity: {
    schemaObject: complexitySchemaObject,
    schemaString: JSON.stringify(complexitySchemaObject),
  },
  concepts: {
    schemaObject: conceptsSchemaObject,
    schemaString: JSON.stringify(conceptsSchemaObject),
  },
  all: {
    schemaObject: allSchemaObject,
    schemaString: JSON.stringify(allSchemaObject),
  },
};

export function inspectAdapterProfile(
  adapter: WebGpuAdapterLike | null | undefined,
  resolvedInfo?: WebGpuAdapterInfoLike | null
): WebGpuAdapterProfile {
  if (!adapter) {
    return {
      available: false,
      hasF16: false,
      maxBufferSize: 0,
      maxStorageBufferBindingSize: 0,
      vendor: "",
      architecture: "",
      description: "",
      isDiscreteGpu: false,
      isIntegratedOrSoftware: true,
      adapterLabel: "No WebGPU Adapter",
    };
  }

  const hasF16 = Boolean(adapter.features?.has?.("shader-f16"));
  const maxBufferSize =
    typeof adapter.limits?.maxBufferSize === "number" &&
    Number.isFinite(adapter.limits.maxBufferSize)
      ? adapter.limits.maxBufferSize
      : 0;
  const maxStorageBufferBindingSize =
    typeof adapter.limits?.maxStorageBufferBindingSize === "number" &&
    Number.isFinite(adapter.limits.maxStorageBufferBindingSize)
      ? adapter.limits.maxStorageBufferBindingSize
      : 0;

  const vendor = String(resolvedInfo?.vendor || adapter.info?.vendor || "").trim();
  const architecture = String(
    resolvedInfo?.architecture || adapter.info?.architecture || ""
  ).trim();
  const device = String(resolvedInfo?.device || adapter.info?.device || "").trim();
  const description = String(
    resolvedInfo?.description || adapter.info?.description || device || ""
  ).trim();

  const combinedInfo = [vendor, architecture, device, description]
    .filter(Boolean)
    .join(" ")
    .trim();

  const isIntegratedOrSoftware =
    /intel|uhd|iris|hd graphics|microsoft basic|swiftshader|llvmpipe|software/i.test(
      combinedInfo
    ) || maxBufferSize < ONE_GIB;

  const isDiscreteGpu =
    !isIntegratedOrSoftware &&
    /nvidia|geforce|rtx|gtx|quadro|amd|radeon|rx\s*\d|apple/i.test(combinedInfo) &&
    maxBufferSize >= ONE_GIB &&
    maxStorageBufferBindingSize >= STORAGE_256_MIB;

  let adapterLabel = "";
  if (description) {
    adapterLabel =
      vendor && !description.toLowerCase().includes(vendor.toLowerCase())
        ? `${vendor} ${description}`
        : description;
  } else {
    adapterLabel = [vendor, device, architecture].filter(Boolean).join(" ");
  }

  if (!adapterLabel) {
    adapterLabel = isDiscreteGpu ? "Discrete WebGPU Adapter" : "WebGPU Adapter";
  }

  return {
    available: true,
    hasF16,
    maxBufferSize,
    maxStorageBufferBindingSize,
    vendor,
    architecture,
    description,
    isDiscreteGpu,
    isIntegratedOrSoftware,
    adapterLabel,
  };
}

export function buildModelCandidateLadder(
  profile: WebGpuAdapterProfile
): BrowserAiModelTier[] {
  const quant = profile.hasF16 ? "q4f16_1" : "q4f32_1";

  if (
    profile.isDiscreteGpu &&
    profile.hasF16 &&
    profile.maxBufferSize >= ONE_GIB
  ) {
    return [
      {
        modelId: "Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC",
        label: "Qwen2.5-Coder-1.5B",
        contextWindowSize: 2048,
        estimatedVramMB: 1350,
      },
      {
        modelId: "Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC",
        label: "Qwen2.5-Coder-0.5B",
        contextWindowSize: 2048,
        estimatedVramMB: 945,
      },
      {
        modelId: "Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC",
        label: "Qwen2.5-Coder-0.5B (Compact)",
        contextWindowSize: 1024,
        estimatedVramMB: 750,
      },
    ];
  }

  const baseVram2k = profile.hasF16 ? 945 : 1060;
  const baseVram1k = profile.hasF16 ? 750 : 880;

  return [
    {
      modelId: `Qwen2.5-Coder-0.5B-Instruct-${quant}-MLC`,
      label: "Qwen2.5-Coder-0.5B",
      contextWindowSize: 2048,
      estimatedVramMB: baseVram2k,
    },
    {
      modelId: `Qwen2.5-Coder-0.5B-Instruct-${quant}-MLC`,
      label: "Qwen2.5-Coder-0.5B (Compact)",
      contextWindowSize: 1024,
      estimatedVramMB: baseVram1k,
    },
  ];
}

export function truncateCodeForContext(
  code: string,
  contextWindowSize: number
): TruncateCodeResult {
  const maxChars = contextWindowSize <= 1024 ? 1000 : 2400;
  if (code.length <= maxChars) {
    return { code, truncated: false };
  }

  const candidate = code.slice(0, maxChars);
  const lastNewline = candidate.lastIndexOf("\n");
  const cleanCut =
    lastNewline >= Math.floor(maxChars * 0.8)
      ? candidate.slice(0, lastNewline)
      : candidate;

  return {
    code: cleanCut,
    truncated: true,
  };
}

function getMaxTokensForMode(
  analysisType: BrowserAiAnalysisType,
  contextWindowSize: number
): number {
  if (contextWindowSize <= 1024) {
    switch (analysisType) {
      case "debug":
        return 350;
      case "complexity":
        return 250;
      case "concepts":
        return 250;
      case "all":
        return 500;
    }
  }

  switch (analysisType) {
    case "debug":
      return 700;
    case "complexity":
      return 400;
    case "concepts":
      return 400;
    case "all":
      return 1100;
  }
}

export function buildAnalysisPrompts(
  code: string,
  language: string,
  analysisType: BrowserAiAnalysisType,
  contextWindowSizeOrOptions?: number | BuildAnalysisPromptsOptions,
  maybeOptions?: Omit<BuildAnalysisPromptsOptions, "contextWindowSize"> & {
    contextWindowSize?: number;
  }
): BrowserAiPromptPayload {
  let contextWindowSize = 2048;
  let options: BuildAnalysisPromptsOptions = {};

  if (typeof contextWindowSizeOrOptions === "number") {
    contextWindowSize = contextWindowSizeOrOptions;
    options = maybeOptions ?? {};
  } else if (contextWindowSizeOrOptions) {
    options = contextWindowSizeOrOptions;
    if (typeof options.contextWindowSize === "number") {
      contextWindowSize = options.contextWindowSize;
    }
  }

  const langLabel = String(language || "unknown").trim() || "unknown";
  const schemaEntry = BROWSER_AI_SCHEMAS[analysisType];
  const maxTokens = getMaxTokensForMode(analysisType, contextWindowSize);

  const systemPrompt = [
    "You are an expert multi-language software engineer, code mentor, and static analyzer.",
    "Respond ONLY with a single valid JSON object matching the requested schema, with no markdown fences and no surrounding commentary.",
    'Escape all newlines as \\n and all double quotes as \\" inside JSON string values.',
    "Analyze the actual syntax, symbols, control flow, and semantics of the submitted snippet even if its actual programming language differs from the editor label.",
    "Write specific, code-grounded analysis referencing real identifiers and behavior in the snippet, never generic filler labels.",
  ].join(" ");

  const truncationNote = options.truncated
    ? "\nNote: The submitted snippet was shortened to fit the local GPU context window. Base your analysis strictly on the visible code above."
    : "";

  const retryNote = options.strictRetryHint
    ? `\nCorrection required: ${options.strictRetryHint}`
    : "";

  const debugFieldSpec = [
    '- "correctedCode": string containing the complete, valid source code in the snippet\'s actual language with any bugs fixed (or the submitted code verbatim if it is already bug-free; never empty and never commentary).',
    '- "explanation": string giving a specific technical explanation referencing the actual symbols, lines, logic bugs, or behavior in the submitted code.',
    '- "suggestions": array of 2 to 4 concrete, code-specific improvements or edge cases to test.',
  ].join("\n");

  const complexityFieldSpec = [
    '- "timeComplexity": string containing the exact Big-O time complexity (such as O(1), O(log n), O(n), O(n log n), O(n^2), O(2^n), or O(V + E)) derived from the actual loops, recursion, or operations in the snippet.',
    '- "spaceComplexity": string containing the exact Big-O auxiliary/total space complexity derived from allocations and recursion depth in the snippet.',
    '- "analysis": string giving a specific justification referencing the loops, recursive calls, sorting, or data structures in the submitted code.',
  ].join("\n");

  const conceptsFieldSpec = [
    '- "concepts": array of 2 to 5 specific programming, algorithm, or data-structure concepts actually present in the submitted code.',
    '- "recommendations": array of 2 to 4 concrete next coding exercises or problems tailored to those concepts.',
  ].join("\n");

  let taskInstructions = "";
  if (analysisType === "debug") {
    taskInstructions = `Return a JSON object with these required fields:\n${debugFieldSpec}`;
  } else if (analysisType === "complexity") {
    taskInstructions = `Return a JSON object with these required fields:\n${complexityFieldSpec}`;
  } else if (analysisType === "concepts") {
    taskInstructions = `Return a JSON object with these required fields:\n${conceptsFieldSpec}`;
  } else {
    const compactDebugSpec = [
      '- "correctedCode": full corrected source only when a fix is needed; use an empty string when the submitted code is already correct.',
      '- "explanation": one concise, code-specific sentence.',
      '- "suggestions": an array of one or two short, actionable suggestions.',
    ].join("\n");
    const compactComplexitySpec = [
      '- "timeComplexity": exact Big-O time complexity based on the code.',
      '- "spaceComplexity": exact Big-O space complexity based on the code.',
      '- "analysis": one concise sentence explaining both estimates.',
    ].join("\n");
    const compactConceptsSpec = [
      '- "concepts": an array of one or two concepts actually used in the code.',
      '- "recommendations": an array with one concise, relevant exercise.',
    ].join("\n");
    taskInstructions = [
      'Return one JSON object with exactly three sections: "debug", "complexity", and "concepts".',
      'Keep every explanation short to make local analysis faster.',
      'Section "debug":', compactDebugSpec,
      'Section "complexity":', compactComplexitySpec,
      'Section "concepts":', compactConceptsSpec,
    ].join("\n");
  }

  const userPrompt = [
    `Analyze the following code (editor language setting: ${langLabel}). If the snippet uses a different language, analyze it in its actual language.`,
    "",
    `\`\`\`${langLabel}`,
    code,
    "```",
    truncationNote,
    "",
    taskInstructions,
    retryNote,
  ]
    .filter((line, idx, arr) => {
      if (line !== "") return true;
      return idx > 0 && arr[idx - 1] !== "";
    })
    .join("\n");

  return {
    systemPrompt,
    userPrompt,
    schemaObject: schemaEntry.schemaObject,
    schemaString: schemaEntry.schemaString,
    maxTokens,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(candidate);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function stripThinkBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function stripOuterCodeFence(raw: string): string {
  let text = raw.trim();
  const fenceStart = /^```(?:json)?\s*\r?\n?/i;
  if (fenceStart.test(text)) {
    text = text.replace(fenceStart, "");
    if (text.trimEnd().endsWith("```")) {
      const idx = text.lastIndexOf("```");
      text = text.slice(0, idx);
    }
  }
  return text.trim();
}

function extractFencedCandidates(raw: string): string[] {
  const results: string[] = [];
  const regex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const inner = match[1]?.trim();
    if (inner && inner.includes("{")) {
      results.push(inner);
    }
  }
  return results;
}

function findBalancedObjectSpans(text: string): string[] {
  const spans: string[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          spans.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return spans;
}

function nextNonWhitespaceIndex(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
      return i;
    }
  }
  return -1;
}

function removeTrailingCommasOutsideStrings(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      const nextIdx = nextNonWhitespaceIndex(text, i + 1);
      if (nextIdx !== -1 && (text[nextIdx] === "}" || text[nextIdx] === "]")) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function escapeControlChar(ch: string): string | null {
  if (ch === "\n") return "\\n";
  if (ch === "\r") return "\\r";
  if (ch === "\t") return "\\t";
  const code = ch.charCodeAt(0);
  if (code < 0x20) {
    return `\\u${code.toString(16).padStart(4, "0")}`;
  }
  return null;
}

function normalizeEscapeInRepair(
  span: string,
  backslashIndex: number
): { replacement: string; advanceByExtra: number } | null {
  if (backslashIndex + 1 >= span.length) {
    return null;
  }
  const next = span[backslashIndex + 1];
  if (
    next === '"' ||
    next === "\\" ||
    next === "/" ||
    next === "b" ||
    next === "f" ||
    next === "n" ||
    next === "r" ||
    next === "t"
  ) {
    return { replacement: "\\" + next, advanceByExtra: 1 };
  }
  if (next === "u") {
    const hex = span.slice(backslashIndex + 2, backslashIndex + 6);
    if (hex.length === 4 && /^[0-9a-fA-F]{4}$/.test(hex)) {
      return { replacement: "\\u" + hex, advanceByExtra: 5 };
    }
  }
  // Non-JSON escape such as \d, \s, \U in regexes or Windows paths: escape the backslash itself.
  return { replacement: "\\\\", advanceByExtra: 0 };
}

function repairControlCharsAndCommas(span: string): string | null {
  let out = "";
  let inString = false;
  let depth = 0;

  for (let i = 0; i < span.length; i++) {
    const ch = span[i];
    if (inString) {
      if (ch === "\\") {
        const escSeq = normalizeEscapeInRepair(span, i);
        if (!escSeq) return null;
        out += escSeq.replacement;
        i += escSeq.advanceByExtra;
      } else if (ch === '"') {
        inString = false;
        out += ch;
      } else {
        const esc = escapeControlChar(ch);
        out += esc !== null ? esc : ch;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
    } else {
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      out += ch;
    }
  }

  if (inString || depth !== 0) {
    return null;
  }

  return removeTrailingCommasOutsideStrings(out);
}

function looksLikeObjectKeyAfterComma(text: string, commaIdx: number): boolean {
  const afterComma = nextNonWhitespaceIndex(text, commaIdx + 1);
  if (afterComma === -1) return false;
  if (text[afterComma] === "}") return true;
  if (text[afterComma] !== '"') return false;

  let escaped = false;
  for (let j = afterComma + 1; j < text.length; j++) {
    const ch = text[j];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      return false;
    }
    if (ch === '"') {
      const afterKey = nextNonWhitespaceIndex(text, j + 1);
      return afterKey !== -1 && text[afterKey] === ":";
    }
  }
  return false;
}

function repairWithQuoteHeuristic(span: string): string | null {
  let out = "";
  const containerStack: Array<"{" | "["> = [];
  let expectKeyInObject = false;
  let inString = false;
  let currentStringIsKey = false;

  for (let i = 0; i < span.length; i++) {
    const ch = span[i];

    if (inString) {
      if (ch === "\\") {
        const escSeq = normalizeEscapeInRepair(span, i);
        if (!escSeq) return null;
        out += escSeq.replacement;
        i += escSeq.advanceByExtra;
        continue;
      }
      if (ch === '"') {
        const nextIdx = nextNonWhitespaceIndex(span, i + 1);
        const nextCh = nextIdx === -1 ? "" : span[nextIdx];
        const topContainer = containerStack[containerStack.length - 1];

        let isClosingQuote = false;
        if (currentStringIsKey) {
          isClosingQuote = nextCh === ":";
        } else if (nextCh === "") {
          isClosingQuote = containerStack.length === 0;
        } else if (nextCh === "}") {
          isClosingQuote = topContainer === "{";
        } else if (nextCh === "]") {
          isClosingQuote = topContainer === "[";
        } else if (nextCh === ",") {
          if (topContainer === "{") {
            isClosingQuote = looksLikeObjectKeyAfterComma(span, nextIdx);
          } else {
            isClosingQuote = topContainer === "[";
          }
        }

        if (isClosingQuote) {
          inString = false;
          currentStringIsKey = false;
          out += ch;
        } else {
          out += '\\"';
        }
        continue;
      }

      const esc = escapeControlChar(ch);
      out += esc !== null ? esc : ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      currentStringIsKey = expectKeyInObject;
      expectKeyInObject = false;
      out += ch;
    } else if (ch === "{") {
      containerStack.push("{");
      expectKeyInObject = true;
      out += ch;
    } else if (ch === "[") {
      containerStack.push("[");
      expectKeyInObject = false;
      out += ch;
    } else if (ch === "}" || ch === "]") {
      const expected = ch === "}" ? "{" : "[";
      if (containerStack.length === 0 || containerStack[containerStack.length - 1] !== expected) {
        return null;
      }
      containerStack.pop();
      expectKeyInObject = false;
      out += ch;
    } else if (ch === ",") {
      expectKeyInObject = containerStack[containerStack.length - 1] === "{";
      out += ch;
    } else if (ch === ":") {
      expectKeyInObject = false;
      out += ch;
    } else {
      out += ch;
    }
  }

  if (inString || containerStack.length !== 0) {
    return null;
  }

  return removeTrailingCommasOutsideStrings(out);
}

function tryRepairAndParseSpan(span: string): Record<string, unknown> | null {
  const direct = tryParseJsonObject(span);
  if (direct) return direct;

  const pass1 = repairControlCharsAndCommas(span);
  if (pass1) {
    const parsed1 = tryParseJsonObject(pass1);
    if (parsed1) return parsed1;
  }

  const pass2 = repairWithQuoteHeuristic(span);
  if (pass2) {
    const parsed2 = tryParseJsonObject(pass2);
    if (parsed2) return parsed2;
  }

  return null;
}

export function extractAndRepairJson(raw: string): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("Browser AI returned an empty response.");
  }

  // Attempt strict JSON parsing BEFORE stripping <think> blocks so valid JSON
  // containing <think>...</think> inside code or text is preserved verbatim.
  const directRaw = tryParseJsonObject(raw.trim());
  if (directRaw) return directRaw;

  const rawUnfenced = stripOuterCodeFence(raw);
  const directUnfenced = tryParseJsonObject(rawUnfenced);
  if (directUnfenced) return directUnfenced;

  // Strip leading reasoning blocks before falling back to full think-block removal
  // so <think> tags inside repairable JSON payloads are preserved when possible.
  const leadingThinkStripped = raw
    .replace(/^\s*(?:<think>[\s\S]*?<\/think>\s*)+/i, "")
    .trim();
  const leadingCleaned = stripOuterCodeFence(leadingThinkStripped);
  const noThink = stripThinkBlocks(raw);
  const cleaned = stripOuterCodeFence(noThink);

  const directCleaned =
    tryParseJsonObject(leadingCleaned) ?? tryParseJsonObject(cleaned);
  if (directCleaned) return directCleaned;

  const candidates: string[] = Array.from(
    new Set([
      rawUnfenced,
      ...extractFencedCandidates(raw),
      leadingCleaned,
      ...extractFencedCandidates(leadingThinkStripped),
      cleaned,
      ...extractFencedCandidates(noThink),
    ])
  ).filter((c) => c.length > 0);

  for (const candidate of candidates) {
    const spans = findBalancedObjectSpans(candidate);
    for (const span of spans) {
      const parsed = tryRepairAndParseSpan(span);
      if (parsed) return parsed;
    }
  }

  // Fallback for cases where unescaped quotes inside string values skewed brace matching:
  // scan candidate slices from each `{` to each subsequent `}` (outermost first) without auto-closing.
  for (const candidate of candidates) {
    const firstBrace = candidate.indexOf("{");
    if (firstBrace === -1) continue;
    for (let end = candidate.lastIndexOf("}"); end > firstBrace; end = candidate.lastIndexOf("}", end - 1)) {
      const slice = candidate.slice(firstBrace, end + 1);
      const parsed = tryRepairAndParseSpan(slice);
      if (parsed) return parsed;
    }
  }

  throw new Error("Browser AI returned invalid or truncated JSON. Please retry.");
}

const EXACT_PLACEHOLDER_STRINGS = new Set([
  "o(...)",
  "o(…)",
  "o(?)",
  "o(n/a)",
  "o(unknown)",
  "big-o",
  "concise explanation",
  "detailed explanation",
  "fixed code or original if valid",
  "the fixed version of the code",
  "fixed version of the code",
]);

const NON_CODE_CORRECTED_STRINGS = new Set([
  "no changes needed",
  "no changes required",
  "already valid",
  "same as original",
  "unchanged",
  "none",
  "n/a",
]);

function isPlaceholderText(
  raw: string,
  fieldKey: string,
  originalCode: string
): boolean {
  const trimmed = raw.trim();
  const stripped = trimmed.replace(/[.!?:;]+$/, "").trim();
  const lower = trimmed.toLowerCase();
  const lowerStripped = stripped.toLowerCase();
  if (!lower) return false;

  const isCorrectedCodeField =
    fieldKey === "correctedCode" || fieldKey === "corrected_code";

  if (
    isCorrectedCodeField &&
    (NON_CODE_CORRECTED_STRINGS.has(lower) ||
      NON_CODE_CORRECTED_STRINGS.has(lowerStripped))
  ) {
    return true;
  }

  if (
    EXACT_PLACEHOLDER_STRINGS.has(lower) ||
    EXACT_PLACEHOLDER_STRINGS.has(lowerStripped)
  ) {
    return true;
  }

  // If correctedCode exactly preserves the user's original source code, do not flag
  // comments/strings that were already part of originalCode.
  if (
    isCorrectedCodeField &&
    originalCode &&
    trimmed === originalCode.trim()
  ) {
    return false;
  }

  if (/\bo\s*\(\s*(?:\.\.\.|…|\?|n\/a|unknown)\s*\)/i.test(trimmed)) {
    return true;
  }

  if (
    /^(suggestion|concept|practice problem|recommendation)\s*\d+$/i.test(
      stripped
    )
  ) {
    return true;
  }

  if (/^(concept|suggestion)\d+$/i.test(stripped)) {
    return true;
  }

  if (
    /^big-o notation/i.test(stripped) ||
    /^concise explanation of\s+(?:the\s+|this\s+|your\s+|how\s+(?:the\s+|this\s+)?)?(?:code|snippet|function|program|bugs?|errors?|(?:time(?:\s+and\s+space)?|space)(?:\s+complexity)?|complexity|algorithm|solution|issues?|problems?|fix)(?:\s+works)?$/i.test(
      stripped
    ) ||
    /^placeholder$/i.test(stripped) ||
    /^\.\.\.$/.test(trimmed)
  ) {
    return true;
  }

  return false;
}

export function containsTemplatePlaceholders(
  value: unknown,
  originalCode = ""
): string[] {
  const offending: string[] = [];

  function visit(node: unknown, path: string, fieldKey: string): void {
    if (typeof node === "string") {
      if (isPlaceholderText(node, fieldKey, originalCode)) {
        offending.push(path ? `${path}: ${node.trim()}` : node.trim());
      }
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], `${path}[${i}]`, fieldKey);
      }
      return;
    }

    if (isPlainObject(node)) {
      for (const [k, v] of Object.entries(node)) {
        const nextPath = path ? `${path}.${k}` : k;
        visit(v, nextPath, k);
      }
    }
  }

  visit(value, "", "");
  return offending;
}

function coerceStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  return [];
}

interface BalancedBigOMatch {
  start: number;
  end: number;
  normalized: string;
}

function findBalancedBigOMatches(text: string): BalancedBigOMatch[] {
  const matches: BalancedBigOMatch[] = [];
  const headRegex = /(Theta|Omega|O|Θ|Ω)\s*\(/gi;
  let match: RegExpExecArray | null;

  while ((match = headRegex.exec(text)) !== null) {
    const start = match.index;
    if (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1])) {
      continue;
    }

    const openParenIdx = start + match[0].length - 1;
    let depth = 1;
    let end = -1;
    for (let i = openParenIdx + 1; i < text.length; i++) {
      if (text[i] === "(") {
        depth++;
      } else if (text[i] === ")") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }

    if (end === -1) continue;

    const inner = text.slice(openParenIdx + 1, end - 1).trim();
    if (!inner) continue;

    const rawSymbol = match[1];
    const lowerSymbol = rawSymbol.toLowerCase();
    const normalizedSymbol =
      lowerSymbol === "o"
        ? "O"
        : lowerSymbol === "theta"
          ? "Theta"
          : lowerSymbol === "omega"
            ? "Omega"
            : rawSymbol;

    matches.push({
      start,
      end,
      normalized: `${normalizedSymbol}(${inner})`,
    });

    headRegex.lastIndex = end;
  }

  return matches;
}

function normalizeComplexityExpression(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.trim();
  if (!text) return "";

  text = text.replace(
    /^(?:the\s+)?(?:auxiliary\s+)?(?:time|space)\s*(?:complexity)?\s*(?:is|[:=-])\s*/i,
    ""
  ).trim();

  if (!text.endsWith("...)")) {
    text = text.replace(/\.+$/, "").trim();
  }

  const matches = findBalancedBigOMatches(text);
  if (matches.length === 0) {
    return text;
  }

  const first = matches[0];
  const afterFirst = text.slice(first.end).trim();

  if (!afterFirst) {
    return first.normalized;
  }

  if (matches.length > 1) {
    // Preserve multi-bound expressions such as "O(n) average, O(n^2) worst case"
    // or "O(1) per push, O(n) total" while normalizing each Big-O token.
    let rebuilt = "";
    let cursor = first.start;
    for (const m of matches) {
      rebuilt += text.slice(cursor, m.start) + m.normalized;
      cursor = m.end;
    }
    rebuilt += text.slice(cursor);
    return rebuilt.replace(/\.+$/, "").trim();
  }

  const cleanedTail = afterFirst.replace(/\.+$/, "").trim();
  const isQualifierTail =
    cleanedTail.length <= 32 &&
    !/^(?:because|since|due\s+to|as\s+|where\b|for\s+each|which\b|due\b)/i.test(
      cleanedTail
    ) &&
    /\b(?:amortized|worst[\s-]?case|best[\s-]?case|average[\s-]?case|average|expected|total|auxiliary|per\s+\w+)\b/i.test(
      cleanedTail
    );

  if (isQualifierTail) {
    return `${first.normalized} ${cleanedTail}`.trim();
  }

  return first.normalized;
}

function startsWithBalancedBigO(expr: string): boolean {
  const matches = findBalancedBigOMatches(expr);
  return matches.length > 0 && matches[0].start === 0;
}

function validateDebugSection(
  rawObj: Record<string, unknown>,
  originalCode: string,
  allowMissingCorrectedCodeFallback: boolean
): NormalizeValidateResult<DebugAnalysisResult> {
  const src = isPlainObject(rawObj.debug) ? rawObj.debug : rawObj;

  const rawCorrected =
    typeof src.correctedCode === "string"
      ? src.correctedCode
      : typeof src.corrected_code === "string"
        ? src.corrected_code
        : "";

  const trimmedCorrected = rawCorrected.replace(/^\r?\n+|\s+$/g, "");
  const hasCorrectedCode = trimmedCorrected.trim().length > 0;

  if (hasCorrectedCode) {
    const codePlaceholders = containsTemplatePlaceholders(
      { correctedCode: trimmedCorrected },
      originalCode
    );
    if (codePlaceholders.length > 0) {
      return {
        ok: false,
        reason: `Debug correctedCode contains placeholder text (${codePlaceholders[0]}).`,
        isPlaceholderError: true,
      };
    }
  } else if (!allowMissingCorrectedCodeFallback) {
    return {
      ok: false,
      reason: "Debug response is missing correctedCode.",
      isPlaceholderError: false,
    };
  }

  const correctedCode = hasCorrectedCode ? trimmedCorrected : originalCode;
  if (!correctedCode.trim()) {
    return {
      ok: false,
      reason: "Debug correctedCode is empty.",
      isPlaceholderError: false,
    };
  }

  const explanation = String(src.explanation ?? src.summary ?? "").trim();
  if (explanation.length < 8) {
    return {
      ok: false,
      reason: "Debug explanation is missing or too short.",
      isPlaceholderError: false,
    };
  }

  const suggestions = coerceStringArray(src.suggestions);
  if (!allowMissingCorrectedCodeFallback && suggestions.length < 1) {
    return {
      ok: false,
      reason: "Debug suggestions must contain at least one actionable item.",
      isPlaceholderError: false,
    };
  }

  const textPlaceholders = containsTemplatePlaceholders(
    { explanation, suggestions },
    originalCode
  );
  if (textPlaceholders.length > 0) {
    return {
      ok: false,
      reason: `Debug response contains template placeholders (${textPlaceholders[0]}).`,
      isPlaceholderError: true,
    };
  }

  return {
    ok: true,
    data: {
      correctedCode,
      explanation,
      suggestions,
    },
  };
}

function validateComplexitySection(
  rawObj: Record<string, unknown>,
  originalCode: string
): NormalizeValidateResult<ComplexityAnalysisResult> {
  const src = isPlainObject(rawObj.complexity) ? rawObj.complexity : rawObj;

  const rawTime = src.timeComplexity ?? src.time_complexity;
  const rawSpace = src.spaceComplexity ?? src.space_complexity;
  const timeComplexity = normalizeComplexityExpression(rawTime);
  const spaceComplexity = normalizeComplexityExpression(rawSpace);
  const analysis = String(src.analysis ?? src.explanation ?? "").trim();

  const placeholders = containsTemplatePlaceholders(
    {
      rawTime: typeof rawTime === "string" ? rawTime : "",
      rawSpace: typeof rawSpace === "string" ? rawSpace : "",
      timeComplexity,
      spaceComplexity,
      analysis,
    },
    originalCode
  );
  if (placeholders.length > 0) {
    return {
      ok: false,
      reason: `Complexity response contains template placeholders (${placeholders[0]}).`,
      isPlaceholderError: true,
    };
  }

  if (!startsWithBalancedBigO(timeComplexity)) {
    return {
      ok: false,
      reason: `Invalid timeComplexity expression: "${timeComplexity || String(rawTime ?? "")}".`,
      isPlaceholderError: false,
    };
  }

  if (!startsWithBalancedBigO(spaceComplexity)) {
    return {
      ok: false,
      reason: `Invalid spaceComplexity expression: "${spaceComplexity || String(rawSpace ?? "")}".`,
      isPlaceholderError: false,
    };
  }

  if (analysis.length < 8) {
    return {
      ok: false,
      reason: "Complexity analysis explanation is missing or too short.",
      isPlaceholderError: false,
    };
  }

  return {
    ok: true,
    data: {
      timeComplexity,
      spaceComplexity,
      analysis,
    },
  };
}

function validateConceptsSection(
  rawObj: Record<string, unknown>,
  originalCode: string
): NormalizeValidateResult<ConceptAnalysisResult> {
  const src = isPlainObject(rawObj.concepts) && !Array.isArray(rawObj.concepts)
    ? rawObj.concepts
    : rawObj;

  const concepts = coerceStringArray(src.concepts);
  const recommendations = coerceStringArray(
    src.recommendations ?? src.practice_problems ?? src.practiceProblems
  );

  const placeholders = containsTemplatePlaceholders(
    { concepts, recommendations },
    originalCode
  );
  if (placeholders.length > 0) {
    return {
      ok: false,
      reason: `Concepts response contains template placeholders (${placeholders[0]}).`,
      isPlaceholderError: true,
    };
  }

  if (concepts.length < 1) {
    return {
      ok: false,
      reason: "Concepts list must contain at least one concept.",
      isPlaceholderError: false,
    };
  }

  if (recommendations.length < 1) {
    return {
      ok: false,
      reason: "Recommendations list must contain at least one recommendation.",
      isPlaceholderError: false,
    };
  }

  return {
    ok: true,
    data: {
      concepts,
      recommendations,
    },
  };
}

export function normalizeAndValidateResult(
  analysisType: "debug",
  rawObj: unknown,
  originalCode: string,
  options?: NormalizeValidateOptions
): NormalizeValidateResult<DebugAnalysisResult>;
export function normalizeAndValidateResult(
  analysisType: "complexity",
  rawObj: unknown,
  originalCode: string,
  options?: NormalizeValidateOptions
): NormalizeValidateResult<ComplexityAnalysisResult>;
export function normalizeAndValidateResult(
  analysisType: "concepts",
  rawObj: unknown,
  originalCode: string,
  options?: NormalizeValidateOptions
): NormalizeValidateResult<ConceptAnalysisResult>;
export function normalizeAndValidateResult(
  analysisType: "all",
  rawObj: unknown,
  originalCode: string,
  options?: NormalizeValidateOptions
): NormalizeValidateResult<ComprehensiveAnalysisResult>;
export function normalizeAndValidateResult(
  analysisType: BrowserAiAnalysisType,
  rawObj: unknown,
  originalCode: string,
  options?: NormalizeValidateOptions
): NormalizeValidateResult<
  | DebugAnalysisResult
  | ComplexityAnalysisResult
  | ConceptAnalysisResult
  | ComprehensiveAnalysisResult
>;
export function normalizeAndValidateResult(
  analysisType: BrowserAiAnalysisType,
  rawObj: unknown,
  originalCode: string,
  options: NormalizeValidateOptions = {}
): NormalizeValidateResult<
  | DebugAnalysisResult
  | ComplexityAnalysisResult
  | ConceptAnalysisResult
  | ComprehensiveAnalysisResult
> {
  if (!isPlainObject(rawObj)) {
    return {
      ok: false,
      reason: "Analysis output is not a JSON object.",
      isPlaceholderError: false,
    };
  }

  const allowMissing = Boolean(options.allowMissingCorrectedCodeFallback);

  if (analysisType === "debug") {
    return validateDebugSection(rawObj, originalCode, allowMissing);
  }

  if (analysisType === "complexity") {
    return validateComplexitySection(rawObj, originalCode);
  }

  if (analysisType === "concepts") {
    return validateConceptsSection(rawObj, originalCode);
  }

  if (!isPlainObject(rawObj.debug)) {
    return {
      ok: false,
      reason: 'Comprehensive analysis is missing the "debug" object.',
      isPlaceholderError: false,
    };
  }
  if (!isPlainObject(rawObj.complexity)) {
    return {
      ok: false,
      reason: 'Comprehensive analysis is missing the "complexity" object.',
      isPlaceholderError: false,
    };
  }
  if (!isPlainObject(rawObj.concepts)) {
    return {
      ok: false,
      reason: 'Comprehensive analysis is missing the "concepts" object.',
      isPlaceholderError: false,
    };
  }

  const debugRes = validateDebugSection(rawObj.debug, originalCode, allowMissing);
  if (!debugRes.ok) return debugRes;

  const complexityRes = validateComplexitySection(rawObj.complexity, originalCode);
  if (!complexityRes.ok) return complexityRes;

  const conceptsRes = validateConceptsSection(rawObj.concepts, originalCode);
  if (!conceptsRes.ok) return conceptsRes;

  return {
    ok: true,
    data: {
      debug: debugRes.data,
      complexity: complexityRes.data,
      concepts: conceptsRes.data,
    },
  };
}
