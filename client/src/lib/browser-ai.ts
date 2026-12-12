import type {
  MLCEngineInterface,
  InitProgressReport,
  MLCEngineConfig,
  ChatOptions,
} from "@mlc-ai/web-llm";
import {
  type BrowserAiAnalysisType,
  type DebugAnalysisResult,
  type ComplexityAnalysisResult,
  type ConceptAnalysisResult,
  type ComprehensiveAnalysisResult,
  type WebGpuAdapterProfile,
  type WebGpuAdapterInfoLike,
  type BrowserAiModelTier,
  type BrowserAiPromptPayload,
  type NormalizeValidateResult,
  inspectAdapterProfile,
  buildModelCandidateLadder,
  truncateCodeForContext,
  buildAnalysisPrompts,
  extractAndRepairJson,
  normalizeAndValidateResult,
} from "./browser-ai-core";

export type {
  BrowserAiAnalysisType,
  DebugAnalysisResult,
  ComplexityAnalysisResult,
  ConceptAnalysisResult,
  ComprehensiveAnalysisResult,
  WebGpuAdapterProfile,
  BrowserAiModelTier,
  BrowserAiPromptPayload,
  NormalizeValidateResult,
};

export interface BrowserAiStatus {
  loaded: boolean;
  modelId: string | null;
  adapterLabel: string | null;
  contextWindowSize: number | null;
}

export interface BrowserAiTestingDependencies {
  requestAdapter?: (() => Promise<any | null>) | null;
  createEngine?:
    | ((
        modelId: string,
        engineConfig?: MLCEngineConfig,
        chatOpts?: ChatOptions
      ) => Promise<MLCEngineInterface>)
    | null;
  unloadTimeoutMs?: number;
}

const UNLOAD_TIMEOUT_MS = 3000;

let engineInstance: MLCEngineInterface | null = null;
let loadedModelId: string | null = null;
let loadedContextWindowSize: number | null = null;
let activeAdapterProfile: WebGpuAdapterProfile | null = null;
let modelTierIndex = 0;
let engineMutex: Promise<void> = Promise.resolve();
let testDeps: BrowserAiTestingDependencies | null = null;

class BrowserAiOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserAiOutputError";
  }
}

class BrowserAiDeviceExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserAiDeviceExhaustedError";
  }
}

export function setBrowserAiDependenciesForTesting(
  deps: BrowserAiTestingDependencies | null
): void {
  const prev = engineInstance as (MLCEngineInterface & { unload?: () => Promise<void> }) | null;
  if (prev && typeof prev.unload === "function") {
    Promise.resolve(prev.unload()).catch(() => undefined);
  }
  testDeps = deps;
  engineInstance = null;
  loadedModelId = null;
  loadedContextWindowSize = null;
  activeAdapterProfile = null;
  modelTierIndex = 0;
  engineMutex = Promise.resolve();
}

function enqueueEngineTask<T>(fn: () => Promise<T>): Promise<T> {
  const next = engineMutex.then(fn, fn);
  engineMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause;
    return cause
      ? `${err.name}: ${err.message} (${String(cause)})`
      : `${err.name}: ${err.message}`;
  }
  return String(err ?? "");
}

function isGrammarInitError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  if (
    name === "GrammarMatcherInitError" ||
    name === "InvalidResponseFormatError" ||
    name === "InvalidResponseFormatGrammarError"
  ) {
    return true;
  }
  const msg = getErrorMessage(err);
  return /GrammarMatcherInitError|grammar matcher|Cannot pass non-string to std::string|compileJSONSchema|InvalidResponseFormat/i.test(
    msg
  );
}

function isContextWindowExceededError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  if (name === "ContextWindowSizeExceededError") {
    return true;
  }
  const msg = getErrorMessage(err);
  return /ContextWindowSizeExceededError|exceed context window size|exceeds context window/i.test(
    msg
  );
}

function isEngineUnloadedOrOomError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  if (
    name === "ModelNotLoadedError" ||
    name === "DeviceLostError" ||
    name === "EngineNotLoadedError" ||
    name === "BindingError"
  ) {
    return true;
  }
  const msg = getErrorMessage(err);
  return /model\s*not\s*loaded|not loaded before trying to complete|not loaded with a model|ModelNotLoadedError|DeviceLostError|EngineNotLoadedError|device\.lost|device was lost|device is lost|device lost|Instance is disposed|Buffer is destroyed|createBuffer|allocation|out-of-memory|insufficient memory|\bOOM\b|external\s+instance\s+reference|reference\s+no\s+longer\s+exists|instance\.dispose|please\s+initialize\s+again|cannot\s+pass\s+deleted\s+object|already\s+deleted|deleted\s+already|bindingerror|gpu\s*device.*lost/i.test(
    msg
  );
}

export function isWebGpuSupported(): boolean {
  if (testDeps?.requestAdapter) {
    return true;
  }
  return (
    typeof navigator !== "undefined" &&
    "gpu" in navigator &&
    Boolean((navigator as any).gpu)
  );
}

async function requestWebGpuAdapter(): Promise<any | null> {
  if (testDeps?.requestAdapter) {
    try {
      return (await testDeps.requestAdapter()) ?? null;
    } catch {
      return null;
    }
  }
  if (
    typeof navigator === "undefined" ||
    !("gpu" in navigator) ||
    !(navigator as any).gpu
  ) {
    return null;
  }
  const gpu = (navigator as any).gpu;
  const tryRequest = async (): Promise<any | null> => {
    try {
      return (
        (await gpu.requestAdapter({ powerPreference: "high-performance" })) ||
        (await gpu.requestAdapter()) ||
        null
      );
    } catch {
      return null;
    }
  };

  const firstAttempt = await tryRequest();
  if (firstAttempt) {
    return firstAttempt;
  }

  await new Promise<void>((resolve) => setTimeout(resolve, 250));
  return await tryRequest();
}

async function resolveAdapterInfo(
  adapter: any
): Promise<WebGpuAdapterInfoLike | undefined> {
  const directInfo = adapter?.info as WebGpuAdapterInfoLike | undefined;
  const hasDirectInfo = Boolean(
    directInfo &&
      (String(directInfo.vendor || "").trim() ||
        String(directInfo.architecture || "").trim() ||
        String(directInfo.device || "").trim() ||
        String(directInfo.description || "").trim())
  );

  if (hasDirectInfo) {
    return directInfo;
  }

  if (typeof adapter?.requestAdapterInfo === "function") {
    try {
      const legacyInfo = await adapter.requestAdapterInfo();
      if (legacyInfo && typeof legacyInfo === "object") {
        return legacyInfo as WebGpuAdapterInfoLike;
      }
    } catch {
      return directInfo;
    }
  }

  return directInfo;
}

export async function isWebGpuAdapterReady(): Promise<boolean> {
  const adapter = await requestWebGpuAdapter();
  if (!adapter) {
    if (!engineInstance) {
      activeAdapterProfile = null;
    }
    return false;
  }
  if (!engineInstance) {
    const resolvedInfo = await resolveAdapterInfo(adapter);
    activeAdapterProfile = inspectAdapterProfile(adapter, resolvedInfo);
  }
  return true;
}

export function isBrowserAiLoaded(): boolean {
  return engineInstance !== null;
}

export function getLoadedBrowserModel(): string | null {
  return loadedModelId;
}

export function getBrowserAiStatus(): BrowserAiStatus {
  return {
    loaded: engineInstance !== null,
    modelId: loadedModelId,
    adapterLabel: activeAdapterProfile?.adapterLabel ?? null,
    contextWindowSize: loadedContextWindowSize,
  };
}

async function resetBrowserAiEngine(): Promise<void> {
  const prev = engineInstance as (MLCEngineInterface & { unload?: () => Promise<void> }) | null;
  try {
    if (prev && typeof prev.unload === "function") {
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutMs = testDeps?.unloadTimeoutMs ?? UNLOAD_TIMEOUT_MS;
      const unloadPromise = Promise.resolve(prev.unload()).catch(() => undefined);
      const timeoutPromise = new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, timeoutMs);
      });
      try {
        await Promise.race([unloadPromise, timeoutPromise]);
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    }
  } finally {
    engineInstance = null;
    loadedModelId = null;
    loadedContextWindowSize = null;
  }
}

async function createMlcEngine(
  modelId: string,
  engineConfig: MLCEngineConfig,
  chatOpts: ChatOptions
): Promise<MLCEngineInterface> {
  if (testDeps?.createEngine) {
    return await testDeps.createEngine(modelId, engineConfig, chatOpts);
  }
  const webllm = await import("@mlc-ai/web-llm");
  return await webllm.CreateMLCEngine(modelId, engineConfig, chatOpts);
}

async function initBrowserAiInternal(
  onProgress?: (report: { progress: number; text: string }) => void,
  forceReload = false
): Promise<MLCEngineInterface> {
  if (forceReload) {
    await resetBrowserAiEngine();
  }
  if (engineInstance) {
    return engineInstance;
  }

  const adapter = await requestWebGpuAdapter();
  if (!adapter) {
    activeAdapterProfile = null;
    throw new Error(
      "No active WebGPU GPU adapter found. Restart Chrome/Edge if WebGPU crashed, or switch off Browser AI to use Server AI."
    );
  }

  const resolvedInfo = await resolveAdapterInfo(adapter);
  const profile = inspectAdapterProfile(adapter, resolvedInfo);
  activeAdapterProfile = profile;

  const ladder = buildModelCandidateLadder(profile);
  if (modelTierIndex < 0 || modelTierIndex >= ladder.length) {
    modelTierIndex = 0;
  }

  while (modelTierIndex < ladder.length) {
    const tier = ladder[modelTierIndex];
    try {
      const engineConfig: MLCEngineConfig = {
        initProgressCallback: (report: InitProgressReport) => {
          onProgress?.({
            progress: Math.round((report.progress || 0) * 100),
            text: report.text || `Loading ${tier.label} in browser...`,
          });
        },
      };
      const chatOpts: ChatOptions = {
        context_window_size: tier.contextWindowSize,
      };
      const engine = await createMlcEngine(tier.modelId, engineConfig, chatOpts);
      engineInstance = engine;
      loadedModelId = tier.modelId;
      loadedContextWindowSize = tier.contextWindowSize;
      return engine;
    } catch (err) {
      await resetBrowserAiEngine();
      if (isEngineUnloadedOrOomError(err)) {
        if (modelTierIndex + 1 < ladder.length) {
          modelTierIndex++;
          const nextTier = ladder[modelTierIndex];
          onProgress?.({
            progress: 0,
            text: `GPU memory limit hit on ${tier.label}; switching to ${nextTier.label}...`,
          });
          continue;
        }
        modelTierIndex = 0;
        throw new BrowserAiDeviceExhaustedError(
          "Browser AI lost the WebGPU GPU device while loading the model. Please switch back to Server AI or restart Chrome/Edge to reset WebGPU."
        );
      }
      throw err;
    }
  }

  modelTierIndex = 0;
  throw new BrowserAiDeviceExhaustedError(
    "Browser AI could not initialize any WebGPU model tier. Please switch back to Server AI or restart Chrome/Edge."
  );
}

export async function initBrowserAi(
  onProgress?: (report: { progress: number; text: string }) => void,
  forceReload = false
): Promise<MLCEngineInterface> {
  return enqueueEngineTask(async () => {
    if (forceReload) {
      modelTierIndex = 0;
    }
    return initBrowserAiInternal(onProgress, forceReload);
  });
}

export async function unloadBrowserAi(): Promise<void> {
  return enqueueEngineTask(async () => {
    await resetBrowserAiEngine();
    modelTierIndex = 0;
    activeAdapterProfile = null;
  });
}

function computeCodeBudgetForAttempt(
  code: string,
  activeContextWindowSize: number,
  shrinkLevel: number
): { safeCode: string; truncated: boolean; promptContextWindowSize: number } {
  if (shrinkLevel === 0) {
    const { code: safeCode, truncated } = truncateCodeForContext(
      code,
      activeContextWindowSize
    );
    return {
      safeCode,
      truncated,
      promptContextWindowSize: activeContextWindowSize,
    };
  }

  const baseTruncated = truncateCodeForContext(code, 1024);
  let safeCode = baseTruncated.code;
  let truncated = baseTruncated.truncated;

  const targetLimit =
    activeContextWindowSize <= 1024
      ? shrinkLevel === 1
        ? 600
        : 300
      : shrinkLevel === 1
        ? 1000
        : 500;

  if (safeCode.length > targetLimit) {
    const candidate = safeCode.slice(0, targetLimit);
    const lastNewline = candidate.lastIndexOf("\n");
    safeCode =
      lastNewline >= Math.floor(targetLimit * 0.7)
        ? candidate.slice(0, lastNewline)
        : candidate;
    truncated = true;
  }

  return {
    safeCode,
    truncated,
    promptContextWindowSize: Math.min(activeContextWindowSize, 1024),
  };
}

interface ExecuteAttemptOptions {
  strictRetryHint?: string;
  allowMissingCorrectedCodeFallback: boolean;
}

async function executeCompletionAttempt(
  code: string,
  language: string,
  mode: "debug",
  options: ExecuteAttemptOptions,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<DebugAnalysisResult>;
async function executeCompletionAttempt(
  code: string,
  language: string,
  mode: "complexity",
  options: ExecuteAttemptOptions,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<ComplexityAnalysisResult>;
async function executeCompletionAttempt(
  code: string,
  language: string,
  mode: "concepts",
  options: ExecuteAttemptOptions,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<ConceptAnalysisResult>;
async function executeCompletionAttempt(
  code: string,
  language: string,
  mode: "all",
  options: ExecuteAttemptOptions,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<ComprehensiveAnalysisResult>;
async function executeCompletionAttempt(
  code: string,
  language: string,
  mode: BrowserAiAnalysisType,
  options: ExecuteAttemptOptions,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<
  | DebugAnalysisResult
  | ComplexityAnalysisResult
  | ConceptAnalysisResult
  | ComprehensiveAnalysisResult
>;
async function executeCompletionAttempt(
  code: string,
  language: string,
  mode: BrowserAiAnalysisType,
  options: ExecuteAttemptOptions,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<
  | DebugAnalysisResult
  | ComplexityAnalysisResult
  | ConceptAnalysisResult
  | ComprehensiveAnalysisResult
> {
  let useGrammar = true;
  let shrinkLevel = 0;
  let iterations = 0;

  while (iterations++ < 12) {
    const engine = await initBrowserAiInternal(onProgress, false);
    const activeContextWindowSize = loadedContextWindowSize ?? 2048;

    const { safeCode, truncated, promptContextWindowSize } =
      computeCodeBudgetForAttempt(code, activeContextWindowSize, shrinkLevel);

    const promptPayload = buildAnalysisPrompts(safeCode, language, mode, {
      contextWindowSize: promptContextWindowSize,
      truncated,
      strictRetryHint: options.strictRetryHint,
    });

    let reply: any;
    try {
      reply = await engine.chat.completions.create({
        messages: [
          { role: "system", content: promptPayload.systemPrompt },
          { role: "user", content: promptPayload.userPrompt },
        ],
        temperature: options.strictRetryHint ? 0.15 : 0.2,
        max_tokens: promptPayload.maxTokens,
        response_format: useGrammar
          ? { type: "json_object", schema: promptPayload.schemaString }
          : undefined,
      });
    } catch (err) {
      if (useGrammar && isGrammarInitError(err)) {
        useGrammar = false;
        continue;
      }

      if (isContextWindowExceededError(err)) {
        if (shrinkLevel < 2) {
          shrinkLevel++;
          continue;
        }
        throw err;
      }

      if (isEngineUnloadedOrOomError(err)) {
        await resetBrowserAiEngine();
        const ladder = buildModelCandidateLadder(
          activeAdapterProfile ?? inspectAdapterProfile(null)
        );
        if (modelTierIndex + 1 < ladder.length) {
          modelTierIndex++;
          const nextTier = ladder[modelTierIndex];
          onProgress?.({
            progress: 0,
            text: `WebGPU device reset; switching to ${nextTier.label}...`,
          });
          await initBrowserAiInternal(onProgress, true);
          shrinkLevel = 0;
          continue;
        }
        modelTierIndex = 0;
        throw new BrowserAiDeviceExhaustedError(
          "Browser AI lost the WebGPU GPU device during analysis even on the lightest model tier. Please switch back to Server AI or restart Chrome/Edge to reset WebGPU."
        );
      }

      throw err;
    }

    const choice = reply?.choices?.[0];
    const finishReason = choice?.finish_reason;
    if (finishReason === "length") {
      throw new BrowserAiOutputError(
        `Browser AI response for ${mode} hit the token length limit before completing JSON.`
      );
    }

    const content = choice?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new BrowserAiOutputError("Browser AI returned an empty response.");
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = extractAndRepairJson(content);
    } catch (parseErr) {
      throw new BrowserAiOutputError(getErrorMessage(parseErr));
    }

    const validated = normalizeAndValidateResult(mode, parsed, code, {
      allowMissingCorrectedCodeFallback: options.allowMissingCorrectedCodeFallback,
    });
    if (!validated.ok) {
      throw new BrowserAiOutputError(validated.reason);
    }

    return validated.data;
  }

  throw new BrowserAiOutputError(
    `Browser AI exceeded retry limits while generating ${mode} analysis.`
  );
}

async function runSingleModeWithRetry(
  mode: "debug",
  code: string,
  language: string,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<DebugAnalysisResult>;
async function runSingleModeWithRetry(
  mode: "complexity",
  code: string,
  language: string,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<ComplexityAnalysisResult>;
async function runSingleModeWithRetry(
  mode: "concepts",
  code: string,
  language: string,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<ConceptAnalysisResult>;
async function runSingleModeWithRetry(
  mode: "debug" | "complexity" | "concepts",
  code: string,
  language: string,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<
  DebugAnalysisResult | ComplexityAnalysisResult | ConceptAnalysisResult
> {
  try {
    return await executeCompletionAttempt(
      code,
      language,
      mode,
      { allowMissingCorrectedCodeFallback: false },
      onProgress
    );
  } catch (firstErr) {
    if (
      !(firstErr instanceof BrowserAiOutputError) &&
      !isContextWindowExceededError(firstErr)
    ) {
      throw firstErr;
    }

    const strictRetryHint = `Previous output was invalid, truncated, or contained placeholder text (${firstErr.message}). Return ONLY a complete valid JSON object with concise, code-grounded values, proper JSON string escaping, and zero placeholder strings.`;

    try {
      return await executeCompletionAttempt(
        code,
        language,
        mode,
        {
          strictRetryHint,
          allowMissingCorrectedCodeFallback: true,
        },
        onProgress
      );
    } catch (retryErr) {
      if (retryErr instanceof BrowserAiDeviceExhaustedError) {
        throw retryErr;
      }
      const detail =
        retryErr instanceof Error ? retryErr.message : String(retryErr);
      throw new Error(
        `Browser AI could not produce a valid ${mode} analysis (${detail}). Please retry or switch to Server AI.`
      );
    }
  }
}

export async function runBrowserAiAnalysis(
  code: string,
  language: string,
  analysisType: BrowserAiAnalysisType,
  onProgress?: (report: { progress: number; text: string }) => void
): Promise<any> {
  return enqueueEngineTask(async () => {
    if (analysisType === "debug") {
      const debug = await runSingleModeWithRetry(
        "debug",
        code,
        language,
        onProgress
      );
      return { debug };
    }

    if (analysisType === "complexity") {
      const complexity = await runSingleModeWithRetry(
        "complexity",
        code,
        language,
        onProgress
      );
      return { complexity };
    }

    if (analysisType === "concepts") {
      const concepts = await runSingleModeWithRetry(
        "concepts",
        code,
        language,
        onProgress
      );
      return { concepts };
    }

    try {
      return await executeCompletionAttempt(
        code,
        language,
        "all",
        { allowMissingCorrectedCodeFallback: false },
        onProgress
      );
    } catch (allErr) {
      if (
        !(allErr instanceof BrowserAiOutputError) &&
        !isContextWindowExceededError(allErr)
      ) {
        throw allErr;
      }

      const debug = await runSingleModeWithRetry(
        "debug",
        code,
        language,
        onProgress
      );
      const complexity = await runSingleModeWithRetry(
        "complexity",
        code,
        language,
        onProgress
      );
      const concepts = await runSingleModeWithRetry(
        "concepts",
        code,
        language,
        onProgress
      );
      return { debug, complexity, concepts };
    }
  });
}
