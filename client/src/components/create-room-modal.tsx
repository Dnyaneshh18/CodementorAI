import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Users } from "lucide-react";

interface ProblemOption {
  id: string;
  title: string;
  difficulty: string;
}

export function CreateRoomModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [, setLocation] = useLocation();
  const [problemId, setProblemId] = useState("");
  const [durationMin, setDurationMin] = useState("30");

  const { data: problems = [] } = useQuery<ProblemOption[]>({
    queryKey: ["/api/rooms/problems"],
    enabled: open,
  });

  useEffect(() => {
    if (!problemId && problems.length > 0) {
      setProblemId(problems[0].id);
    }
  }, [problems, problemId]);

  const createMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/rooms", {
        problemId: problemId || undefined,
        durationMin: Number(durationMin),
      });
      return await res.json();
    },
    onSuccess: (data) => {
      onOpenChange(false);
      setLocation(data.sharePath);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="w-5 h-5 text-indigo-400" />
            Create Private Mini-Room
          </DialogTitle>
          <DialogDescription>
            Share a 6-character link with friends or classmates. Leaderboard auto-refreshes every 7 seconds.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">Problem</label>
            <Select value={problemId} onValueChange={setProblemId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a problem" />
              </SelectTrigger>
              <SelectContent>
                {problems.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.title} ({p.difficulty})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">Duration</label>
            <Select value={durationMin} onValueChange={setDurationMin}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="15">15 minutes</SelectItem>
                <SelectItem value="30">30 minutes</SelectItem>
                <SelectItem value="60">60 minutes</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            className="w-full"
            onClick={() => createMutation.mutate()}
            disabled={createMutation.isPending}
            data-testid="button-confirm-create-room"
          >
            {createMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Create Room & Get Link
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
