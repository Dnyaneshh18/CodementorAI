import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Loader2, BarChart3, Lightbulb, Tags, AlertTriangle, Bot, Cpu, Copy, Check, Eye, BookmarkPlus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  isWebGpuSupported,
  isWebGpuAdapterReady,
  getBrowserAiStatus,
  initBrowserAi,
  runBrowserAiAnalysis,
  type BrowserAiAnalysisType,
  type BrowserAiStatus,
} from "@/lib/browser-ai";

interface AIAnalysisPanelProps {
  code: string;
  language: string;
}

interface DebugResult {
  correctedCode: string;
  explanation: string;
  suggestions: string[];
}

interface ComplexityResult {
  timeComplexity: string;
  spaceComplexity: string;
  analysis: string;
}

interface ConceptResult {
  concepts: string[];
  recommendations: string[];
}

function formatBrowserModelName(modelId: string | null): string | null {
  if (!modelId) return null;
  return modelId.replace(/-Instruct.*$/i, "");
}

function toSafeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : item != null ? String(item).trim() : ""))
    .filter((item) => item.length > 0);
}

interface PersistedAiPanelState {
  debugResult?: DebugResult | null;
  complexityResult?: ComplexityResult | null;
  conceptResult?: ConceptResult | null;
  useBrowserAi?: boolean;
}

function readPersistedAiPanel(key: string): PersistedAiPanelState {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function AIAnalysisPanel({ code, language }: AIAnalysisPanelProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const panelStorageKey = `codementor:ai-panel:v1:${user?.id || "anon"}`;

  const [debugResult, setDebugResult] = useState<DebugResult | null>(
    () => readPersistedAiPanel(panelStorageKey).debugResult ?? null
  );
  const [complexityResult, setComplexityResult] = useState<ComplexityResult | null>(
    () => readPersistedAiPanel(panelStorageKey).complexityResult ?? null
  );
  const [conceptResult, setConceptResult] = useState<ConceptResult | null>(
    () => readPersistedAiPanel(panelStorageKey).conceptResult ?? null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [useBrowserAi, setUseBrowserAi] = useState(
    () => Boolean(readPersistedAiPanel(panelStorageKey).useBrowserAi)
  );

  useEffect(() => {
    try {
      sessionStorage.setItem(
        panelStorageKey,
        JSON.stringify({ debugResult, complexityResult, conceptResult, useBrowserAi })
      );
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [panelStorageKey, debugResult, complexityResult, conceptResult, useBrowserAi]);
  const [isBrowserPreparing, setIsBrowserPreparing] = useState(false);
  const [browserProgress, setBrowserProgress] = useState<{ progress: number; text: string } | null>(null);
  const [webGpuAdapterReady, setWebGpuAdapterReady] = useState<boolean>(isWebGpuSupported());
  const [browserAiStatus, setBrowserAiStatus] = useState<BrowserAiStatus>(() => getBrowserAiStatus());
  const [copiedCorrectedCode, setCopiedCorrectedCode] = useState(false);
  const [isCorrectedCodeOpen, setIsCorrectedCodeOpen] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshBrowserAiStatus = () => {
    setBrowserAiStatus(getBrowserAiStatus());
  };

  useEffect(() => {
    let active = true;
    if (!isWebGpuSupported()) {
      setWebGpuAdapterReady(false);
      refreshBrowserAiStatus();
      return;
    }
    isWebGpuAdapterReady().then((ready) => {
      if (!active) return;
      setWebGpuAdapterReady(ready);
      if (!ready) setUseBrowserAi(false);
      refreshBrowserAiStatus();
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  async function runAnalysisRequest(analysisType: BrowserAiAnalysisType) {
    setErrorMessage(null);
    if (useBrowserAi) {
      const result = await runBrowserAiAnalysis(code, language, analysisType, (report) => {
        setBrowserProgress(report);
        refreshBrowserAiStatus();
      });
      setBrowserProgress(null);
      refreshBrowserAiStatus();
      return result;
    }

    const res = await apiRequest("POST", "/api/analyze", {
      code,
      language,
      analysisType,
    });
    void queryClient.invalidateQueries({ queryKey: ["/api/progress"] });
    return await res.json();
  }

  const debugMutation = useMutation({
    mutationFn: async () => {
      const result = await runAnalysisRequest("debug");
      return result?.debug ?? null;
    },
    onSuccess: (data) => {
      if (data && typeof data === "object") {
        setDebugResult(data as DebugResult);
      }
      refreshBrowserAiStatus();
    },
    onError: (err: Error) => {
      setBrowserProgress(null);
      refreshBrowserAiStatus();
      setErrorMessage(err.message);
    },
  });

  const complexityMutation = useMutation({
    mutationFn: async () => {
      const result = await runAnalysisRequest("complexity");
      return result?.complexity ?? null;
    },
    onSuccess: (data) => {
      if (data && typeof data === "object") {
        setComplexityResult(data as ComplexityResult);
      }
      refreshBrowserAiStatus();
    },
    onError: (err: Error) => {
      setBrowserProgress(null);
      refreshBrowserAiStatus();
      setErrorMessage(err.message);
    },
  });

  const recommendationsMutation = useMutation({
    mutationFn: async () => {
      const result = await runAnalysisRequest("concepts");
      return result?.concepts ?? null;
    },
    onSuccess: (data) => {
      if (data && typeof data === "object") {
        setConceptResult(data as ConceptResult);
      }
      refreshBrowserAiStatus();
    },
    onError: (err: Error) => {
      setBrowserProgress(null);
      refreshBrowserAiStatus();
      setErrorMessage(err.message);
    },
  });

  // Comprehensive AI analysis mutation
  const comprehensiveAnalysisMutation = useMutation({
    mutationFn: async () => {
      return await runAnalysisRequest("all");
    },
    onSuccess: (data) => {
      if (data && typeof data === "object") {
        if (data.debug && typeof data.debug === "object") {
          setDebugResult(data.debug as DebugResult);
        }
        if (data.complexity && typeof data.complexity === "object") {
          setComplexityResult(data.complexity as ComplexityResult);
        }
        if (data.concepts && typeof data.concepts === "object") {
          setConceptResult(data.concepts as ConceptResult);
        }
      }
      refreshBrowserAiStatus();
    },
    onError: (err: Error) => {
      setBrowserProgress(null);
      refreshBrowserAiStatus();
      setErrorMessage(err.message);
    },
  });

  const isAnyPending =
    debugMutation.isPending ||
    complexityMutation.isPending ||
    recommendationsMutation.isPending ||
    comprehensiveAnalysisMutation.isPending;

  const handleDebug = () => {
    if (!code.trim() || isBrowserPreparing || (useBrowserAi ? isAnyPending : debugMutation.isPending)) return;
    debugMutation.mutate();
  };

  const handleAnalyzeComplexity = () => {
    if (!code.trim() || isBrowserPreparing || (useBrowserAi ? isAnyPending : complexityMutation.isPending)) return;
    complexityMutation.mutate();
  };

  const handleGetRecommendations = () => {
    if (!code.trim() || isBrowserPreparing || (useBrowserAi ? isAnyPending : recommendationsMutation.isPending)) return;
    recommendationsMutation.mutate();
  };

  const handleComprehensiveAnalysis = () => {
    if (!code.trim() || isBrowserPreparing || (useBrowserAi ? isAnyPending : comprehensiveAnalysisMutation.isPending)) return;
    comprehensiveAnalysisMutation.mutate();
  };

  const handleCopyCorrectedCode = async (text: string) => {
    if (!text || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCorrectedCode(true);
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = setTimeout(() => {
        setCopiedCorrectedCode(false);
        copyTimeoutRef.current = null;
      }, 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const loadedModelName = formatBrowserModelName(browserAiStatus.modelId);
  const browserAiStatusText =
    browserAiStatus.loaded && loadedModelName
      ? browserAiStatus.adapterLabel
        ? `${loadedModelName} · ${browserAiStatus.adapterLabel}`
        : loadedModelName
      : webGpuAdapterReady
        ? "WebGPU ready (1-time local cache)"
        : isWebGpuSupported()
          ? "No active GPU adapter (restart browser or use Server AI)"
          : "WebGPU unavailable (using server AI)";

  const safeTimeComplexity =
    complexityResult && typeof complexityResult.timeComplexity === "string" && complexityResult.timeComplexity.trim()
      ? complexityResult.timeComplexity
      : "N/A";
  const safeSpaceComplexity =
    complexityResult && typeof complexityResult.spaceComplexity === "string" && complexityResult.spaceComplexity.trim()
      ? complexityResult.spaceComplexity
      : "N/A";
  const safeComplexityAnalysis =
    complexityResult && typeof complexityResult.analysis === "string"
      ? complexityResult.analysis
      : "";

  const safeDebugExplanation =
    debugResult && typeof debugResult.explanation === "string" ? debugResult.explanation : "";
  const safeDebugCorrectedCode =
    debugResult && typeof debugResult.correctedCode === "string" ? debugResult.correctedCode : "";
  const safeDebugSuggestions = debugResult ? toSafeStringList(debugResult.suggestions) : [];

  const safeConcepts = conceptResult ? toSafeStringList(conceptResult.concepts) : [];
  const safeRecommendations = conceptResult ? toSafeStringList(conceptResult.recommendations) : [];

  const [savedToVault, setSavedToVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const saveVaultMutation = useMutation({
    mutationFn: async () => {
      setVaultError(null);
      const origLines = code.split(/\r?\n/);
      const fixLines = safeDebugCorrectedCode.split(/\r?\n/);
      let brokenLine = origLines.find((l) => l.trim().length > 0)?.trim() || "";
      let fixLine = fixLines.find((l) => l.trim().length > 0)?.trim() || "";
      for (let i = 0; i < Math.max(origLines.length, fixLines.length); i++) {
        const a = (origLines[i] ?? "").trim();
        const b = (fixLines[i] ?? "").trim();
        if (a !== b && (a || b)) {
          brokenLine = a || "(missing line)";
          fixLine = b || "(remove line)";
          break;
        }
      }

      const payload = {
        language: (language || "text").trim().slice(0, 40) || "text",
        brokenLine: (brokenLine || code.trim() || "(no code line)").slice(0, 1900),
        rootCause: (safeDebugExplanation.trim() || safeDebugSuggestions[0] || "Review debug notes").slice(0, 3900),
        fixLine: (fixLine || safeDebugCorrectedCode.trim() || safeDebugSuggestions[0] || "(review explanation)").slice(0, 1900),
        topicTag: (safeConcepts[0] || "debugging").trim().slice(0, 60) || "debugging",
      };

      const res = await apiRequest("POST", "/api/mistake-vault", payload);
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        throw new Error("Mistake Vault API unavailable — please restart the server (npm run dev).");
      }
      return await res.json();
    },
    onSuccess: () => {
      setSavedToVault(true);
      setVaultError(null);
      void queryClient.invalidateQueries({ queryKey: ["/api/mistake-vault"] });
      toast({
        title: "Saved to Mistake Vault",
        description: "Flashcard added. Open Mistake Vault anytime to quiz yourself.",
      });
      setTimeout(() => setSavedToVault(false), 3000);
    },
    onError: (err: any) => {
      const message = err?.message || "Failed to save flashcard to Mistake Vault.";
      setVaultError(message);
      toast({
        title: "Could not save to Mistake Vault",
        description: message,
        variant: "destructive",
      });
    },
  });

  return (
    <div className="w-full bg-card/50 p-4 xl:p-6 space-y-6 break-words">
      {/* Opt-in Client-Side WebGPU AI Toggle */}
      <div className="p-3 rounded-lg border border-border bg-background/60 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Cpu className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span className="text-xs font-semibold text-foreground truncate">
              Browser AI (Free / Unlimited)
            </span>
          </div>
          <Switch
            checked={useBrowserAi}
            disabled={!isWebGpuSupported() || isAnyPending || isBrowserPreparing}
            onCheckedChange={async (checked) => {
              if (isAnyPending || isBrowserPreparing) return;
              setErrorMessage(null);
              if (!checked) {
                setUseBrowserAi(false);
                refreshBrowserAiStatus();
                return;
              }
              const ready = await isWebGpuAdapterReady();
              setWebGpuAdapterReady(ready);
              refreshBrowserAiStatus();
              if (!ready) {
                setUseBrowserAi(false);
                setErrorMessage(
                  "Your browser currently has no active WebGPU GPU adapter. Exit Chrome/Edge completely (or check chrome://gpu / Hardware Acceleration) and reopen, or use Server AI."
                );
                return;
              }
              setUseBrowserAi(true);
              if (!getBrowserAiStatus().loaded) {
                setIsBrowserPreparing(true);
                setBrowserProgress({ progress: 0, text: "Preparing the local AI model…" });
                void initBrowserAi((report) => {
                  setBrowserProgress(report);
                  refreshBrowserAiStatus();
                })
                  .then(() => {
                    setBrowserProgress(null);
                    refreshBrowserAiStatus();
                  })
                  .catch((error: unknown) => {
                    setUseBrowserAi(false);
                    setErrorMessage(error instanceof Error ? error.message : "Could not load Browser AI.");
                    setBrowserProgress(null);
                    refreshBrowserAiStatus();
                  })
                  .finally(() => setIsBrowserPreparing(false));
              }
            }}
            data-testid="switch-browser-ai"
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="truncate" title={browserAiStatusText}>
            {browserAiStatusText}
          </span>
          {useBrowserAi && (
            <Badge variant="secondary" className="text-[10px] flex-shrink-0 bg-emerald-500/15 text-emerald-400 border-emerald-500/30">
              Local GPU
            </Badge>
          )}
        </div>
        {browserProgress && browserProgress.progress < 100 && (
          <div className="space-y-1 pt-1">
            <Progress value={browserProgress.progress} className="h-1.5" />
            <p className="text-[10px] text-muted-foreground truncate">
              {browserProgress.progress}% — {browserProgress.text}
            </p>
          </div>
        )}
      </div>

      {/* Action Buttons */}
      <div className="space-y-3">
        <Button
          onClick={handleDebug}
          disabled={isBrowserPreparing || (useBrowserAi ? isAnyPending : debugMutation.isPending) || !code.trim()}
          className="w-full flex items-center space-x-2 interactive-button ripple animate-glow"
          data-testid="button-debug"
        >
          {debugMutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <AlertTriangle className="w-4 h-4" />
          )}
          <span>{debugMutation.isPending ? "Debugging..." : "Debug with AI"}</span>
        </Button>

        <Button
          onClick={handleAnalyzeComplexity}
          disabled={isBrowserPreparing || (useBrowserAi ? isAnyPending : complexityMutation.isPending) || !code.trim()}
          className="w-full flex items-center space-x-2 interactive-button ripple"
          variant="outline"
          data-testid="button-complexity"
        >
          {complexityMutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <BarChart3 className="w-4 h-4" />
          )}
          <span>{complexityMutation.isPending ? "Analyzing..." : "Analyze Complexity"}</span>
        </Button>

        <Button
          onClick={handleGetRecommendations}
          disabled={isBrowserPreparing || (useBrowserAi ? isAnyPending : recommendationsMutation.isPending) || !code.trim()}
          className="w-full flex items-center space-x-2 interactive-button ripple"
          variant="outline"
          data-testid="button-recommendations"
        >
          {recommendationsMutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Lightbulb className="w-4 h-4" />
          )}
          <span>{recommendationsMutation.isPending ? "Getting..." : "Get Recommendations"}</span>
        </Button>

        <Button
          onClick={handleComprehensiveAnalysis}
          disabled={isBrowserPreparing || (useBrowserAi ? isAnyPending : comprehensiveAnalysisMutation.isPending) || !code.trim()}
          className="w-full flex items-center space-x-2 interactive-button ripple bg-gradient-to-r from-primary to-chart-2 hover:from-primary/80 hover:to-chart-2/80"
          data-testid="button-comprehensive-analysis"
        >
          {comprehensiveAnalysisMutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Bot className="w-4 h-4" />
          )}
          <span className="text-white font-medium">
            {comprehensiveAnalysisMutation.isPending ? "Analyzing..." : "Complete AI Analysis"}
          </span>
        </Button>

        {errorMessage && (
          <div className="p-3 rounded-md bg-destructive/10 border border-destructive/30 text-destructive text-xs space-y-2">
            <div>{errorMessage}</div>
            {useBrowserAi && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isAnyPending}
                className="w-full h-7 text-xs border-border text-foreground hover:bg-background/60"
                onClick={() => {
                  setUseBrowserAi(false);
                  setErrorMessage(null);
                  refreshBrowserAiStatus();
                }}
              >
                Switch back to Server AI
              </Button>
            )}
            {!useBrowserAi && webGpuAdapterReady && /429|quota|rate limit/i.test(errorMessage) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isAnyPending}
                className="w-full h-7 text-xs border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10"
                onClick={() => {
                  setUseBrowserAi(true);
                  setErrorMessage(null);
                  refreshBrowserAiStatus();
                }}
              >
                <Cpu className="w-3.5 h-3.5 mr-1.5" />
                Switch to Browser AI (Free / Unlimited)
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Complexity Analysis */}
      {complexityResult && (
        <Card className="ai-feedback-card floating-card animate-scale-in">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center space-x-2 text-sm">
              <BarChart3 className="w-4 h-4 text-primary" />
              <span>Complexity Analysis</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-sm text-muted-foreground">Time Complexity:</span>
                <Badge
                  variant={safeTimeComplexity.includes("2^") ? "destructive" : "default"}
                  className="font-mono"
                  data-testid="badge-time-complexity"
                >
                  {safeTimeComplexity}
                </Badge>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-sm text-muted-foreground">Space Complexity:</span>
                <Badge variant="secondary" className="font-mono" data-testid="badge-space-complexity">
                  {safeSpaceComplexity}
                </Badge>
              </div>
            </div>
            <div className="bg-muted/50 rounded-md p-3">
              <p className="text-xs text-muted-foreground" data-testid="text-complexity-analysis">
                {safeComplexityAnalysis}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Debug Results */}
      {debugResult && (
        <Card className="ai-feedback-card floating-card animate-scale-in">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center space-x-2 text-sm">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <span>Debug Analysis</span>
              </CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px] gap-1"
                disabled={saveVaultMutation.isPending}
                onClick={() => saveVaultMutation.mutate()}
                data-testid="button-save-mistake-vault"
              >
                {saveVaultMutation.isPending ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : savedToVault ? (
                  <Check className="w-3 h-3 text-emerald-400" />
                ) : (
                  <BookmarkPlus className="w-3 h-3" />
                )}
                <span>{savedToVault ? "Saved!" : "Save to Mistake Vault"}</span>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {vaultError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive" data-testid="text-vault-save-error">
                {vaultError}
              </div>
            )}
            <div className="bg-muted/50 rounded-md p-3">
              <p className="text-xs text-muted-foreground" data-testid="text-debug-explanation">
                {safeDebugExplanation}
              </p>
            </div>
            {safeDebugCorrectedCode.trim().length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-medium text-foreground">Corrected Code:</h4>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => setIsCorrectedCodeOpen(true)}
                      aria-label="View complete corrected code"
                      data-testid="button-view-corrected-code"
                    >
                      <Eye className="mr-1 h-3 w-3" />
                      <span>View</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => handleCopyCorrectedCode(safeDebugCorrectedCode)}
                    >
                      {copiedCorrectedCode ? (
                        <>
                          <Check className="mr-1 h-3 w-3 text-emerald-400" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="mr-1 h-3 w-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </Button>
                  </div>
                </div>
                <pre
                  className="max-h-60 overflow-auto whitespace-pre rounded-md border border-border/60 bg-background/80 p-2.5 font-mono text-[11px] text-foreground"
                  data-testid="text-debug-corrected-code"
                >
                  <code>{safeDebugCorrectedCode}</code>
                </pre>
                <Dialog open={isCorrectedCodeOpen} onOpenChange={setIsCorrectedCodeOpen}>
                  <DialogContent className="flex max-h-[85vh] max-w-5xl flex-col gap-4">
                    <DialogHeader className="pr-8">
                      <DialogTitle>Corrected Code</DialogTitle>
                      <DialogDescription>
                        Complete corrected source in {language}. Use the close button or press Escape to exit.
                      </DialogDescription>
                    </DialogHeader>
                    <pre
                      className="min-h-0 flex-1 overflow-auto rounded-md border border-border/60 bg-background/80 p-4 font-mono text-xs leading-relaxed text-foreground"
                      data-testid="dialog-corrected-code"
                    >
                      <code>{safeDebugCorrectedCode}</code>
                    </pre>
                    <div className="flex justify-end">
                      <Button type="button" variant="outline" onClick={() => handleCopyCorrectedCode(safeDebugCorrectedCode)}>
                        {copiedCorrectedCode ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
                        {copiedCorrectedCode ? "Copied" : "Copy code"}
                      </Button>
                    </div>
                  </DialogContent>
                </Dialog>
              </div>
            )}
            {safeDebugSuggestions.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-medium text-foreground">Suggestions:</h4>
                <div className="space-y-1">
                  {safeDebugSuggestions.map((suggestion, index) => (
                    <div key={index} className="text-xs text-muted-foreground p-2 bg-accent/50 rounded">
                      • {suggestion}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Concept Detection */}
      {conceptResult && (
        <div className="space-y-4">
          <Card className="ai-feedback-card floating-card animate-scale-in">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center space-x-2 text-sm">
                <Tags className="w-4 h-4 text-green-400" />
                <span>Concepts Detected</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2" data-testid="concepts-container">
                {safeConcepts.map((concept, index) => (
                  <Badge key={index} variant="outline" className="text-xs">
                    {concept}
                  </Badge>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="ai-feedback-card floating-card animate-scale-in">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center space-x-2 text-sm">
                <Lightbulb className="w-4 h-4 text-amber-400" />
                <span>Practice Recommendations</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-2" data-testid="recommendations-container">
                {safeRecommendations.map((rec, index) => (
                  <div key={index} className="text-xs text-muted-foreground p-2 bg-accent/50 rounded">
                    • {rec}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Empty State */}
      {!debugResult && !complexityResult && !conceptResult && (
        <Card className="ai-feedback-card">
          <CardContent className="pt-6">
            <div className="text-center space-y-3">
              <Bot className="w-12 h-12 text-muted-foreground mx-auto opacity-50" />
              <div>
                <h3 className="text-sm font-medium text-foreground">AI Analysis Ready</h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Write some code and use the buttons above to get AI-powered insights
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
