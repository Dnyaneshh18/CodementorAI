import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Flame, Share2, Snowflake, Trophy } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { FlexCardModal } from "@/components/flex-card-modal";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface StreakHeatmapPoint {
  date: string;
  count: number;
}

export interface StreakSummaryResponse {
  currentStreak: number;
  longestStreak: number;
  freezeCount: number;
  lastActiveDate: string | null;
  heatmap: StreakHeatmapPoint[];
}

function cellColor(count: number): string {
  if (count <= 0) return "bg-zinc-900 border-zinc-800";
  if (count === 1) return "bg-emerald-950 border-emerald-900";
  if (count <= 3) return "bg-emerald-700 border-emerald-600";
  if (count <= 5) return "bg-emerald-500 border-emerald-400";
  return "bg-emerald-300 border-emerald-200";
}

export function StreakBadges({ compact = false }: { compact?: boolean }) {
  const { data } = useQuery<StreakSummaryResponse>({
    queryKey: ["/api/streaks/me"],
    staleTime: 30_000,
  });

  if (!data) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="streak-badges">
      <Badge
        variant="secondary"
        className="bg-amber-500/15 text-amber-400 border border-amber-500/30 gap-1.5"
        data-testid="badge-current-streak"
      >
        <Flame className="w-3.5 h-3.5" />
        <span>{data.currentStreak}d Streak</span>
      </Badge>
      <Badge
        variant="secondary"
        className="bg-sky-500/15 text-sky-400 border border-sky-500/30 gap-1.5"
        data-testid="badge-freeze-count"
      >
        <Snowflake className="w-3.5 h-3.5" />
        <span>{data.freezeCount} {data.freezeCount === 1 ? "Freeze" : "Freezes"}</span>
      </Badge>
      {!compact && (
        <Badge
          variant="secondary"
          className="bg-purple-500/15 text-purple-300 border border-purple-500/30 gap-1.5"
          data-testid="badge-longest-streak"
        >
          <Trophy className="w-3.5 h-3.5" />
          <span>Best: {data.longestStreak}d</span>
        </Badge>
      )}
    </div>
  );
}

export function StreakHeatmap({ title = "Activity Heatmap" }: { title?: string }) {
  const { user } = useAuth();
  const [flexOpen, setFlexOpen] = useState(false);
  const { data, isLoading, isError } = useQuery<StreakSummaryResponse>({
    queryKey: ["/api/streaks/me"],
    staleTime: 30_000,
  });

  const { weeks, totalActivities } = useMemo(() => {
    const points = data?.heatmap ?? [];
    let total = 0;
    const cols: StreakHeatmapPoint[][] = [];
    for (let i = 0; i < points.length; i += 7) {
      const slice = points.slice(i, i + 7);
      for (const p of slice) total += p.count;
      cols.push(slice);
    }
    return { weeks: cols, totalActivities: total };
  }, [data?.heatmap]);

  if (isLoading) {
    return (
      <Card className="bg-card/40 border border-border/50">
        <CardContent className="p-6 text-sm text-muted-foreground">Loading activity heatmap...</CardContent>
      </Card>
    );
  }

  if (isError || !data) {
    return null;
  }

  return (
    <Card className="bg-card/40 backdrop-blur-xl border border-border/50 shadow-xl" data-testid="card-streak-heatmap">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Flame className="w-4 h-4 text-emerald-400" />
              {title}
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              {totalActivities} {totalActivities === 1 ? "activity" : "activities"} in the last 365 days
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StreakBadges />
            {Math.max(data.currentStreak, data.longestStreak) >= 7 && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs gap-1.5 border-amber-500/40 text-amber-300"
                onClick={() => setFlexOpen(true)}
                data-testid="button-flex-streak"
              >
                <Share2 className="w-3.5 h-3.5" />
                Share Flex Card
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <FlexCardModal
        open={flexOpen}
        onOpenChange={setFlexOpen}
        handle={user?.username || "coder"}
        title="7-Day Streak Milestone"
        statValue={`${Math.max(data.currentStreak, data.longestStreak)} DAYS`}
        statLabel="Coding Streak Achieved"
        subtitle={`${data.freezeCount} streak freezes earned • Keep it rolling!`}
        accent="amber"
      />
      <CardContent className="space-y-3">
        <div className="overflow-x-auto pb-2">
          <div className="inline-flex gap-[3px]" role="grid" aria-label="365-day contribution heatmap">
            {weeks.map((week, wi) => (
              <div key={wi} className="flex flex-col gap-[3px]">
                {week.map((day) => (
                  <Tooltip key={day.date}>
                    <TooltipTrigger asChild>
                      <div
                        className={`w-3 h-3 rounded-[2px] border transition-transform hover:scale-125 ${cellColor(day.count)}`}
                        data-date={day.date}
                        data-count={day.count}
                      />
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">
                      <span className="font-semibold">{day.count}</span>{" "}
                      {day.count === 1 ? "activity" : "activities"} on {day.date}
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-end gap-1.5 text-[11px] text-muted-foreground">
          <span>Less</span>
          {[0, 1, 2, 4, 6].map((level) => (
            <div key={level} className={`w-3 h-3 rounded-[2px] border ${cellColor(level)}`} />
          ))}
          <span>More</span>
        </div>
      </CardContent>
    </Card>
  );
}
