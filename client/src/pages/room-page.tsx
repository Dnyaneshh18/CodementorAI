import { lazy, Suspense, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { FlexCardModal } from "@/components/flex-card-modal";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  Send,
  Share2,
  Trophy,
  Users,
} from "lucide-react";

const MonacoEditor = lazy(() =>
  import("@/components/monaco-editor").then((m) => ({ default: m.MonacoEditor }))
);

interface RoomDetailResponse {
  room: {
    id: string;
    code: string;
    hostUserId: string;
    problemId: string;
    durationMin: number;
    startsAt: string;
    endsAt: string;
  };
  problem: {
    id: string;
    title: string;
    difficulty: string;
    problem: string;
    startingCode: Record<string, string>;
  } | null;
  participants: Array<{
    id: string;
    userId: string;
    username: string;
    passed: boolean;
    bestTimeSec: number | null;
    submittedAt: string | null;
  }>;
  joined: boolean;
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return "00:00";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function RoomPage() {
  const { code = "" } = useParams<{ code: string }>();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [flexOpen, setFlexOpen] = useState(false);
  const [editorCode, setEditorCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [enteredAt] = useState(Date.now());

  const { data, isLoading, isError } = useQuery<RoomDetailResponse>({
    queryKey: ["/api/rooms", code.toUpperCase()],
    enabled: Boolean(code),
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/rooms/${encodeURIComponent(code.toUpperCase())}`);
      return await res.json();
    },
    refetchInterval: 7000, // Lightweight 7s polling (zero WebSocket cost)
  });

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (data?.problem && !editorCode) {
      setEditorCode(data.problem.startingCode?.javascript || "// Write your solution here\n");
    }
  }, [data?.problem, editorCode]);

  const joinMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/rooms/${encodeURIComponent(code.toUpperCase())}/join`, {});
      return await res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/rooms", code.toUpperCase()] });
    },
  });

  const submitMutation = useMutation({
    mutationFn: async () => {
      const timeSec = Math.max(1, Math.round((Date.now() - enteredAt) / 1000));
      const res = await apiRequest("POST", `/api/rooms/${encodeURIComponent(code.toUpperCase())}/submit`, {
        passed: editorCode.trim().length >= 20,
        timeSec,
      });
      return await res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/rooms", code.toUpperCase()] });
      void queryClient.invalidateQueries({ queryKey: ["/api/streaks/me"] });
    },
  });

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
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
        <p className="text-destructive">Mini-room &quot;{code.toUpperCase()}&quot; not found.</p>
        <Link href="/">
          <Button variant="outline">Back to Workspace</Button>
        </Link>
      </div>
    );
  }

  const remainingMs = new Date(data.room.endsAt).getTime() - nowMs;
  const winner = data.participants[0];
  const isWinner = Boolean(winner && winner.passed && winner.userId === user?.id);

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
            <Users className="w-5 h-5 text-indigo-400" />
            <h1 className="font-bold text-lg">Room</h1>
            <Badge className="font-mono text-sm tracking-widest bg-indigo-500/20 text-indigo-300 border-indigo-500/40">
              {data.room.code}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg border border-border font-mono text-sm">
            <Clock className="w-4 h-4 text-primary" />
            {remainingMs > 0 ? formatRemaining(remainingMs) : "Ended"}
          </div>
          <Button size="sm" variant="outline" onClick={() => void copyLink()} className="gap-1.5">
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? "Copied Link" : "Copy Share Link"}
          </Button>
          {!data.joined && (
            <Button
              size="sm"
              onClick={() => joinMutation.mutate()}
              disabled={joinMutation.isPending}
              data-testid="button-join-room"
            >
              Join Room
            </Button>
          )}
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left: Editor + Problem */}
        <div className="lg:col-span-2 flex flex-col gap-4">
          {data.problem && (
            <Card className="bg-card/60 border-border">
              <CardHeader className="pb-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-base">{data.problem.title}</CardTitle>
                  <Badge variant="secondary" className="capitalize text-[10px]">
                    {data.problem.difficulty}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground leading-relaxed">
                {data.problem.problem}
              </CardContent>
            </Card>
          )}

          <Card className="flex-1 flex flex-col overflow-hidden border-border min-h-[420px]">
            <CardHeader className="py-2.5 px-4 border-b border-border flex flex-row items-center justify-between">
              <span className="text-xs font-mono text-muted-foreground">Solution Editor (JavaScript)</span>
              <Button
                size="sm"
                className="gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
                onClick={() => submitMutation.mutate()}
                disabled={submitMutation.isPending || !editorCode.trim()}
                data-testid="button-submit-room"
              >
                {submitMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Submit Time
              </Button>
            </CardHeader>
            <div className="flex-1 min-h-[380px]">
              <Suspense fallback={<div className="p-4 text-xs text-muted-foreground">Loading editor...</div>}>
                <MonacoEditor code={editorCode} language="javascript" onChange={setEditorCode} />
              </Suspense>
            </div>
          </Card>
        </div>

        {/* Right: Auto-refreshing Leaderboard */}
        <Card className="bg-card/60 border-border h-fit">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <Trophy className="w-4 h-4 text-amber-400" />
              Leaderboard
            </CardTitle>
            <span className="text-[10px] text-muted-foreground">Auto-refreshes every 7s</span>
          </CardHeader>
          <CardContent className="space-y-2" data-testid="room-leaderboard">
            {data.participants.map((p, idx) => (
              <div
                key={p.id}
                className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-background/50 text-sm"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-mono text-muted-foreground w-5">#{idx + 1}</span>
                  <span className="font-medium truncate">{p.username}</span>
                </div>
                <div className="flex items-center gap-2">
                  {p.passed ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      <span className="font-mono text-xs text-emerald-300">{p.bestTimeSec}s</span>
                    </>
                  ) : (
                    <Badge variant="outline" className="text-[10px]">Solving</Badge>
                  )}
                </div>
              </div>
            ))}
            {isWinner && winner && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full mt-2 gap-1.5 border-indigo-500/40 text-indigo-300"
                  onClick={() => setFlexOpen(true)}
                  data-testid="button-flex-room-win"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share #1 Flex Card
                </Button>
                <FlexCardModal
                  open={flexOpen}
                  onOpenChange={setFlexOpen}
                  handle={user?.username || "coder"}
                  title={`Room #${data.room.code} Champion`}
                  statValue={`${winner.bestTimeSec ?? 0}s`}
                  statLabel={data.problem?.title || "Private Mini-Room"}
                  subtitle={`Ranked #1 out of ${data.participants.length} coders`}
                  accent="indigo"
                />
              </>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
