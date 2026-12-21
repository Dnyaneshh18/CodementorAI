import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { InteractiveTerminal, type TerminalControls } from "@/components/interactive-terminal";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  Square,
  Terminal,
} from "lucide-react";

const MonacoEditor = lazy(() =>
  import("@/components/monaco-editor").then((m) => ({ default: m.MonacoEditor }))
);

interface IoSampleInteraction {
  role: "system" | "user" | "output";
  text: string;
}

interface IoChallenge {
  id: string;
  title: string;
  prompt: string;
  language: string;
  starterCode: string;
  sampleInteractionsJson: IoSampleInteraction[];
  timeLimitSec: number;
}

function formatTimer(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

export default function IoChallengesPage() {
  const queryClient = useQueryClient();
  const terminalRef = useRef<TerminalControls>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [code, setCode] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(300);
  const [timerActive, setTimerActive] = useState(false);
  const [completedBanner, setCompletedBanner] = useState(false);

  const { data: challenges = [], isLoading } = useQuery<IoChallenge[]>({
    queryKey: ["/api/io-challenges"],
  });

  useEffect(() => {
    if (!selectedId && challenges.length > 0) {
      setSelectedId(challenges[0].id);
    }
  }, [challenges, selectedId]);

  const active = challenges.find((c) => c.id === selectedId);

  useEffect(() => {
    if (!active) return;
    setCode(active.starterCode);
    setSecondsLeft(active.timeLimitSec || 300);
    setTimerActive(false);
    setCompletedBanner(false);
    setIsRunning(false);
  }, [active?.id]);

  useEffect(() => {
    if (!timerActive || secondsLeft <= 0 || completedBanner) return;
    const id = setInterval(() => setSecondsLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [timerActive, secondsLeft, completedBanner]);

  const completeMutation = useMutation({
    mutationFn: async () => {
      if (!active) throw new Error("No challenge selected");
      const res = await apiRequest("POST", `/api/io-challenges/${active.id}/complete`, {});
      return await res.json();
    },
    onSuccess: () => {
      setCompletedBanner(true);
      setTimerActive(false);
      void queryClient.invalidateQueries({ queryKey: ["/api/streaks/me"] });
    },
  });

  const handleRun = () => {
    if (!active || !code.trim() || !terminalRef.current || isRunning) return;
    setTimerActive(true);
    if (terminalRef.current.run({ code, language: active.language, stdin: "" })) {
      setIsRunning(true);
    }
  };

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
            <Terminal className="w-5 h-5 text-emerald-400" />
            <h1 className="font-bold text-lg">Live IO Challenges</h1>
          </div>
          {active && (
            <Badge variant="outline" className="uppercase text-[11px]">
              {active.language}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg border font-mono text-sm font-bold ${
              secondsLeft <= 30
                ? "bg-destructive/15 border-destructive/40 text-destructive"
                : "bg-muted/60 border-border"
            }`}
          >
            <Clock className="w-4 h-4" />
            {formatTimer(secondsLeft)}
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => completeMutation.mutate()}
            disabled={!active || completeMutation.isPending}
            className="gap-1.5 border-emerald-500/40 text-emerald-300"
            data-testid="button-io-complete"
          >
            <CheckCircle2 className="w-4 h-4" />
            Mark Completed
          </Button>
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto space-y-4">
        {isLoading ? (
          <div className="flex justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : !active ? (
          <Card>
            <CardContent className="p-8 text-center text-muted-foreground">No IO challenges seeded.</CardContent>
          </Card>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {challenges.map((c) => (
                <Button
                  key={c.id}
                  size="sm"
                  variant={c.id === active.id ? "secondary" : "outline"}
                  onClick={() => setSelectedId(c.id)}
                  className={c.id === active.id ? "border-primary bg-primary/15 text-primary" : ""}
                >
                  {c.title}
                </Button>
              ))}
            </div>

            {completedBanner && (
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 text-sm flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" />
                Challenge logged to your streak activity heatmap!
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 min-h-[600px]">
              {/* Left: Prompt & Sample Interaction Guide */}
              <Card className="bg-card/60 border-border flex flex-col">
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{active.title}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 text-sm flex-1">
                  <p className="text-muted-foreground leading-relaxed">{active.prompt}</p>
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Sample CLI Interaction
                    </h3>
                    <div className="rounded-lg bg-zinc-950 border border-border p-3 space-y-1.5 font-mono text-xs">
                      {active.sampleInteractionsJson.map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.role === "user"
                              ? "text-cyan-300 pl-2 border-l-2 border-cyan-500"
                              : line.role === "system"
                                ? "text-amber-300"
                                : "text-emerald-300"
                          }
                        >
                          <span className="opacity-60 mr-1.5">
                            {line.role === "user" ? ">" : line.role === "system" ? "#" : "$"}
                          </span>
                          {line.text}
                        </div>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Click <strong>Run Interactive</strong>, then type directly inside the terminal below whenever your program pauses on <code className="font-mono">input()</code>.
                  </p>
                </CardContent>
              </Card>

              {/* Right: Editor + Live xterm.js Terminal */}
              <div className="lg:col-span-2 flex flex-col gap-4 min-h-[600px]">
                <Card className="flex-1 flex flex-col overflow-hidden border-border min-h-[300px]">
                  <CardHeader className="py-2.5 px-4 border-b border-border flex flex-row items-center justify-between gap-2">
                    <span className="text-xs font-mono text-muted-foreground">
                      Interactive Editor ({active.language})
                    </span>
                    <div className="flex items-center gap-2">
                      {isRunning ? (
                        <>
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => terminalRef.current?.endInput()}>
                            Send EOF
                          </Button>
                          <Button size="sm" variant="destructive" className="h-7 text-xs gap-1" onClick={() => terminalRef.current?.stop()}>
                            <Square className="w-3 h-3" />
                            Stop
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          onClick={handleRun}
                          className="h-7 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
                          data-testid="button-io-run"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Run Interactive
                        </Button>
                      )}
                    </div>
                  </CardHeader>
                  <div className="flex-1 min-h-[260px]">
                    <Suspense fallback={<div className="p-4 text-xs text-muted-foreground">Loading editor...</div>}>
                      <MonacoEditor code={code} language={active.language} onChange={setCode} />
                    </Suspense>
                  </div>
                </Card>

                <Card className="h-64 flex flex-col overflow-hidden border-border bg-[#0d0d12]">
                  <div className="px-3 py-1.5 border-b border-border bg-card/80 text-[11px] font-mono text-muted-foreground flex justify-between">
                    <span>xterm.js Live Terminal</span>
                    <span>{isRunning ? "Running — click terminal to type" : "Idle"}</span>
                  </div>
                  <div className="flex-1 min-h-0">
                    <InteractiveTerminal
                      key={active.id}
                      ref={terminalRef}
                      onComplete={() => setIsRunning(false)}
                    />
                  </div>
                </Card>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
