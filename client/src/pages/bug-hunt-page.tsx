import { lazy, Suspense, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { FlexCardModal } from "@/components/flex-card-modal";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StreakBadges } from "@/components/streak-heatmap";
import {
  ArrowLeft,
  Bug,
  CheckCircle2,
  Clock,
  Lightbulb,
  Loader2,
  Play,
  RotateCcw,
  Share2,
  Snowflake,
  XCircle,
} from "lucide-react";

const MonacoEditor = lazy(() =>
  import("@/components/monaco-editor").then((m) => ({ default: m.MonacoEditor }))
);

const SPRINT_SECONDS = 180;
const LANG_STORAGE_KEY = "codementor:bug-hunt-lang";

const LANGUAGE_META: Record<string, { label: string; filename: string }> = {
  python: { label: "Python", filename: "main.py" },
  javascript: { label: "JavaScript", filename: "main.js" },
  typescript: { label: "TypeScript", filename: "main.ts" },
  java: { label: "Java", filename: "Main.java" },
  cpp: { label: "C++", filename: "main.cpp" },
  c: { label: "C", filename: "main.c" },
};

const DEFAULT_LANGUAGE_ORDER = ["python", "javascript", "typescript", "java", "cpp", "c"];

interface BugHuntVariant {
  buggyCode: string;
  solutionHint: string;
}

interface BugHuntTodayResponse {
  hunt: {
    id: string;
    title: string;
    language: string;
    buggyCode: string;
    expectedOutput: string;
    solutionHint: string;
    variantsJson?: Record<string, BugHuntVariant>;
    activeDate: string;
    difficulty: string;
  };
  availableLanguages?: string[];
  solvedToday: boolean;
  attemptsToday: number;
  bestTimeSec: number | null;
}

interface SubmitResult {
  passed: boolean;
  output: string;
  error: string;
  expectedOutput: string;
  exitCode: number;
  executionTime: number;
  freezeGranted: boolean;
  currentStreak?: number;
  freezeCount?: number;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function BugHuntPage() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [flexOpen, setFlexOpen] = useState(false);
  const [selectedLanguage, setSelectedLanguage] = useState<string>(() => {
    try {
      return localStorage.getItem(LANG_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  });
  const [code, setCode] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(SPRINT_SECONDS);
  const [timerActive, setTimerActive] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [result, setResult] = useState<SubmitResult | null>(null);

  const { data, isLoading, isError } = useQuery<BugHuntTodayResponse>({
    queryKey: ["/api/bug-hunts/today"],
    staleTime: 0,
  });

  const availableLanguages =
    data?.availableLanguages && data.availableLanguages.length > 0
      ? DEFAULT_LANGUAGE_ORDER.filter((l) => data.availableLanguages!.includes(l)).concat(
          data.availableLanguages.filter((l) => !DEFAULT_LANGUAGE_ORDER.includes(l))
        )
      : DEFAULT_LANGUAGE_ORDER;

  const getVariant = (hunt: BugHuntTodayResponse["hunt"], lang: string): BugHuntVariant => {
    const v = hunt.variantsJson?.[lang];
    if (v?.buggyCode) return v;
    return { buggyCode: hunt.buggyCode, solutionHint: hunt.solutionHint };
  };

  useEffect(() => {
    if (!data?.hunt) return;
    const validLang =
      selectedLanguage && (data.hunt.variantsJson?.[selectedLanguage] || selectedLanguage === data.hunt.language)
        ? selectedLanguage
        : data.hunt.language;
    if (validLang !== selectedLanguage) {
      setSelectedLanguage(validLang);
    }
    setCode((prev) => prev || getVariant(data.hunt, validLang).buggyCode);
  }, [data?.hunt, selectedLanguage]);

  const handleLanguageChange = (nextLang: string) => {
    if (!data?.hunt) return;
    setSelectedLanguage(nextLang);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, nextLang);
    } catch {}
    setCode(getVariant(data.hunt, nextLang).buggyCode);
    setResult(null);
    setShowHint(false);
  };

  useEffect(() => {
    if (!timerActive || secondsLeft <= 0 || result?.passed) return;
    const id = setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [timerActive, secondsLeft, result?.passed]);

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!data?.hunt) throw new Error("Bug hunt not loaded.");
      const timeTakenSec = Math.max(1, SPRINT_SECONDS - secondsLeft);
      const res = await apiRequest("POST", "/api/bug-hunts/submit", {
        bugHuntId: data.hunt.id,
        submittedCode: code,
        timeTakenSec,
        language: selectedLanguage || data.hunt.language,
      });
      return (await res.json()) as SubmitResult;
    },
    onSuccess: (res) => {
      setResult(res);
      if (res.passed) {
        setTimerActive(false);
        void queryClient.invalidateQueries({ queryKey: ["/api/streaks/me"] });
        void queryClient.invalidateQueries({ queryKey: ["/api/bug-hunts/today"] });
      }
    },
  });

  const handleReset = () => {
    if (!data?.hunt) return;
    const lang = selectedLanguage || data.hunt.language;
    setCode(getVariant(data.hunt, lang).buggyCode);
    setSecondsLeft(SPRINT_SECONDS);
    setTimerActive(false);
    setResult(null);
  };

  if (isLoading) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="min-h-dvh bg-background p-8 text-center space-y-4">
        <p className="text-destructive">Failed to load today's Bug Hunt.</p>
        <Link href="/">
          <Button variant="outline">Back to Workspace</Button>
        </Link>
      </div>
    );
  }

  const { hunt, solvedToday, bestTimeSec } = data;
  const activeLang =
    selectedLanguage && (hunt.variantsJson?.[selectedLanguage] || selectedLanguage === hunt.language)
      ? selectedLanguage
      : hunt.language;
  const activeVariant = getVariant(hunt, activeLang);
  const effectiveCode = code || activeVariant.buggyCode;
  const langMeta = LANGUAGE_META[activeLang] || { label: activeLang, filename: `main.${activeLang}` };
  const elapsedSec = SPRINT_SECONDS - secondsLeft;

  return (
    <div className="min-h-dvh bg-background text-foreground flex flex-col">
      <header className="border-b border-border bg-card/80 backdrop-blur px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/">
            <Button variant="ghost" size="sm" className="gap-1.5">
              <ArrowLeft className="w-4 h-4" />
              Workspace
            </Button>
          </Link>
          <div className="flex items-center gap-2">
            <Bug className="w-5 h-5 text-amber-400" />
            <h1 className="font-bold text-lg">Daily Bug Hunt</h1>
          </div>
          <Badge variant="outline" className="uppercase text-[11px]">
            {langMeta.label}
          </Badge>
          <Badge variant="secondary" className="capitalize text-[11px]">
            {hunt.difficulty}
          </Badge>
        </div>

        <div className="flex items-center gap-3">
          <StreakBadges compact />
          <div
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-mono text-sm font-bold ${
              secondsLeft <= 30
                ? "bg-destructive/15 border-destructive/40 text-destructive"
                : "bg-muted/60 border-border text-foreground"
            }`}
            data-testid="bug-hunt-timer"
          >
            <Clock className="w-4 h-4" />
            <span>{formatTimer(secondsLeft)}</span>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Brief + Status */}
        <div className="space-y-4">
          <Card className="bg-card/60 border-border">
            <CardHeader className="pb-2">
              <CardTitle className="text-lg">{hunt.title}</CardTitle>
              <p className="text-xs text-muted-foreground">
                Active date: {hunt.activeDate} • Resets daily at 12:00 AM IST
              </p>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <p className="text-muted-foreground">
                Pick any language, then find and fix the bug before the 3-minute sprint runs out. First daily pass awards{" "}
                <span className="text-sky-400 font-semibold">+1 Streak Freeze</span>.
              </p>

              <div className="p-3 rounded-lg bg-zinc-950 border border-border">
                <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">
                  Expected Output
                </p>
                <pre className="font-mono text-xs text-emerald-400 whitespace-pre-wrap" data-testid="bug-hunt-expected">
                  {hunt.expectedOutput}
                </pre>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowHint((h) => !h)}
                  className="gap-1.5"
                >
                  <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                  {showHint ? "Hide Hint" : "Show Hint"}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={handleReset} className="gap-1.5">
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Code
                </Button>
              </div>

              {showHint && (
                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  {activeVariant.solutionHint}
                </div>
              )}

              {solvedToday && (
                <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    Solved today{bestTimeSec !== null ? ` in ${bestTimeSec}s` : ""}!
                  </span>
                </div>
              )}
            </CardContent>
          </Card>

          {result && (
            <Card
              className={
                result.passed
                  ? "border-emerald-500/50 bg-emerald-500/10"
                  : "border-destructive/50 bg-destructive/10"
              }
              data-testid="bug-hunt-result"
            >
              <CardContent className="p-4 space-y-3 text-sm">
                <div className="flex items-center gap-2 font-semibold">
                  {result.passed ? (
                    <>
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                      <span className="text-emerald-300">Bug Fixed in {elapsedSec}s!</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-5 h-5 text-destructive" />
                      <span className="text-destructive">Output did not match yet</span>
                    </>
                  )}
                </div>

                {result.freezeGranted && (
                  <div className="flex items-center gap-2 text-xs text-sky-300 font-medium">
                    <Snowflake className="w-4 h-4" />
                    <span>+1 Streak Freeze earned!</span>
                  </div>
                )}

                <div className="p-2.5 rounded bg-zinc-950 border border-border font-mono text-xs space-y-1">
                  <div className="text-muted-foreground">Actual Output:</div>
                  <pre className="whitespace-pre-wrap text-foreground">{result.output || "(empty)"}</pre>
                  {result.error && (
                    <pre className="whitespace-pre-wrap text-destructive pt-1">{result.error}</pre>
                  )}
                </div>

                {result.passed && elapsedSec < 120 && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full gap-1.5 border-emerald-500/40 text-emerald-300"
                      onClick={() => setFlexOpen(true)}
                      data-testid="button-flex-bug-hunt"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      Share Flex Card
                    </Button>
                    <FlexCardModal
                      open={flexOpen}
                      onOpenChange={setFlexOpen}
                      handle={user?.username || "coder"}
                      title="Speed Bug Hunt Cleared"
                      statValue={`${elapsedSec}s`}
                      statLabel={hunt.title}
                      subtitle={`Fixed in ${langMeta.label} under 2 minutes!`}
                      accent="emerald"
                    />
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Right: Monaco Editor */}
        <Card className="lg:col-span-2 flex flex-col overflow-hidden border-border min-h-[460px]">
          <CardHeader className="py-3 px-4 border-b border-border flex flex-row flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-muted-foreground">
                {hunt.title} — {langMeta.filename}
              </span>
              <Select value={activeLang} onValueChange={handleLanguageChange}>
                <SelectTrigger className="w-36 h-8 text-xs" data-testid="select-bug-hunt-language">
                  <SelectValue placeholder="Language" />
                </SelectTrigger>
                <SelectContent>
                  {availableLanguages.map((lang) => (
                    <SelectItem key={lang} value={lang}>
                      {LANGUAGE_META[lang]?.label || lang}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              onClick={() => {
                setTimerActive(true);
                submitMutation.mutate();
              }}
              disabled={submitMutation.isPending || !code.trim()}
              className="gap-2 bg-emerald-600 hover:bg-emerald-500 text-white"
              data-testid="button-bug-hunt-submit"
            >
              {submitMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              {submitMutation.isPending ? "Running..." : "Run & Submit Fix"}
            </Button>
          </CardHeader>
          <div className="flex-1 min-h-[380px]">
            <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading editor...</div>}>
              <MonacoEditor
                key={activeLang}
                code={effectiveCode}
                language={activeLang}
                onChange={(val) => {
                  if (!timerActive && !result?.passed) setTimerActive(true);
                  setCode(val);
                }}
              />
            </Suspense>
          </div>
        </Card>
      </main>
    </div>
  );
}
