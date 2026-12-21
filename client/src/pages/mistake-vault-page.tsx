import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  RotateCcw,
  Trash2,
} from "lucide-react";

interface MistakeCard {
  id: string;
  language: string;
  brokenLine: string;
  rootCause: string;
  fixLine: string;
  topicTag: string;
  reviewCount: number;
  mastered: boolean;
  createdAt: string;
}

const QUIZ_SECONDS = 300;

function formatTimer(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

export default function MistakeVaultPage() {
  const queryClient = useQueryClient();
  const [unmasteredOnly, setUnmasteredOnly] = useState(false);
  const [quizMode, setQuizMode] = useState(false);
  const [quizIndex, setQuizIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(QUIZ_SECONDS);

  const { data: cards = [], isLoading } = useQuery<MistakeCard[]>({
    queryKey: ["/api/mistake-vault", unmasteredOnly],
    queryFn: async () => {
      const url = unmasteredOnly ? "/api/mistake-vault?unmastered=true" : "/api/mistake-vault";
      const res = await apiRequest("GET", url);
      return await res.json();
    },
  });

  useEffect(() => {
    if (!quizMode || secondsLeft <= 0) return;
    const id = setInterval(() => setSecondsLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [quizMode, secondsLeft]);

  const reviewMutation = useMutation({
    mutationFn: async ({ id, mastered }: { id: string; mastered?: boolean }) => {
      const res = await apiRequest("PATCH", `/api/mistake-vault/${id}/review`, { mastered });
      return await res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/mistake-vault"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/mistake-vault/${id}`);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/mistake-vault"] });
    },
  });

  const startQuiz = () => {
    setQuizIndex(0);
    setFlipped(false);
    setSecondsLeft(QUIZ_SECONDS);
    setQuizMode(true);
  };

  const activeCard = cards[quizIndex % Math.max(1, cards.length)];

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
            <BookOpen className="w-5 h-5 text-purple-400" />
            <h1 className="font-bold text-lg">Mistake Vault</h1>
          </div>
          <Badge variant="secondary" className="text-[11px]">
            {cards.length} {cards.length === 1 ? "card" : "cards"}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          {quizMode ? (
            <>
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg border border-border font-mono text-sm">
                <Clock className="w-4 h-4 text-primary" />
                {formatTimer(secondsLeft)}
              </div>
              <Button variant="outline" size="sm" onClick={() => setQuizMode(false)}>
                Exit Quiz
              </Button>
            </>
          ) : (
            <>
              <Button
                variant={unmasteredOnly ? "secondary" : "outline"}
                size="sm"
                onClick={() => setUnmasteredOnly((v) => !v)}
              >
                {unmasteredOnly ? "Showing Unmastered" : "Unmastered Only"}
              </Button>
              <Button
                size="sm"
                disabled={cards.length === 0}
                onClick={startQuiz}
                className="gap-1.5"
                data-testid="button-start-mistake-quiz"
              >
                <Layers className="w-4 h-4" />
                Quiz My Own Mistakes
              </Button>
            </>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6">
        {isLoading ? (
          <div className="flex justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        ) : cards.length === 0 ? (
          <Card className="border-dashed border-border">
            <CardContent className="py-16 text-center space-y-3">
              <BookOpen className="w-10 h-10 text-muted-foreground mx-auto" />
              <p className="font-semibold">No mistake flashcards saved yet</p>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Run <strong>Debug with AI</strong> in the Code Editor and click{" "}
                <strong>Save to Mistake Vault</strong> to turn any bug into a reviewable flashcard.
              </p>
              <Link href="/">
                <Button variant="outline" size="sm">Open Code Editor</Button>
              </Link>
            </CardContent>
          </Card>
        ) : quizMode && activeCard ? (
          <div className="max-w-2xl mx-auto space-y-6 pt-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Card {(quizIndex % cards.length) + 1} of {cards.length}
              </span>
              <span>Reviewed {activeCard.reviewCount}×</span>
            </div>

            <Card
              className="min-h-[280px] flex flex-col justify-between border-primary/40 bg-card/80 cursor-pointer transition-all hover:border-primary"
              onClick={() => setFlipped((f) => !f)}
              data-testid="mistake-quiz-card"
            >
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <div className="flex gap-2">
                  <Badge variant="outline" className="uppercase text-[10px]">
                    {activeCard.language}
                  </Badge>
                  <Badge variant="secondary" className="text-[10px]">
                    {activeCard.topicTag}
                  </Badge>
                </div>
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  {flipped ? "Back — Root Cause & Fix" : "Front — Broken Line (Click to Flip)"}
                </span>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col justify-center space-y-4">
                {!flipped ? (
                  <pre className="p-4 rounded-lg bg-zinc-950 border border-destructive/40 text-red-300 font-mono text-sm whitespace-pre-wrap">
                    {activeCard.brokenLine}
                  </pre>
                ) : (
                  <>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-muted-foreground uppercase">Root Cause</p>
                      <p className="text-sm text-foreground">{activeCard.rootCause}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-emerald-400 uppercase">1-Line Fix</p>
                      <pre className="p-3 rounded-lg bg-zinc-950 border border-emerald-500/40 text-emerald-300 font-mono text-sm whitespace-pre-wrap">
                        {activeCard.fixLine}
                      </pre>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <div className="flex flex-wrap justify-center gap-3">
              <Button variant="outline" onClick={() => setFlipped((f) => !f)} className="gap-1.5">
                <RotateCcw className="w-4 h-4" />
                Flip Card
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  reviewMutation.mutate({ id: activeCard.id, mastered: false });
                  setFlipped(false);
                  setQuizIndex((i) => i + 1);
                }}
              >
                Review Again
              </Button>
              <Button
                className="bg-emerald-600 hover:bg-emerald-500 text-white gap-1.5"
                onClick={() => {
                  reviewMutation.mutate({ id: activeCard.id, mastered: true });
                  setFlipped(false);
                  setQuizIndex((i) => i + 1);
                }}
              >
                <CheckCircle2 className="w-4 h-4" />
                Mark Mastered & Next
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {cards.map((card) => (
              <Card
                key={card.id}
                className={`border ${card.mastered ? "border-emerald-500/40 bg-emerald-500/5" : "border-border bg-card/60"}`}
                data-testid={`mistake-card-${card.id}`}
              >
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="uppercase text-[10px]">{card.language}</Badge>
                      <Badge variant="secondary" className="text-[10px]">{card.topicTag}</Badge>
                      {card.mastered && (
                        <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30 text-[10px]">
                          Mastered
                        </Badge>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      onClick={() => deleteMutation.mutate(card.id)}
                      aria-label="Delete mistake card"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <pre className="p-2.5 rounded bg-zinc-950 border border-destructive/30 text-red-300 font-mono whitespace-pre-wrap">
                    {card.brokenLine}
                  </pre>
                  <p className="text-muted-foreground">{card.rootCause}</p>
                  <pre className="p-2.5 rounded bg-zinc-950 border border-emerald-500/30 text-emerald-300 font-mono whitespace-pre-wrap">
                    {card.fixLine}
                  </pre>
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-muted-foreground">Reviewed {card.reviewCount}×</span>
                    <Button
                      size="sm"
                      variant={card.mastered ? "outline" : "secondary"}
                      className="h-7 text-xs gap-1"
                      onClick={() => reviewMutation.mutate({ id: card.id })}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {card.mastered ? "Mark Unmastered" : "Mark Mastered"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
