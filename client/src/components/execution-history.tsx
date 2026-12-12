import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { 
  Play, 
  Trash2, 
  Clock, 
  CheckCircle, 
  XCircle, 
  Code, 
  Terminal,
  ArrowLeft,
  Activity,
  History
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";

interface ExecutionHistory {
  id: string;
  userId: string;
  code: string;
  language: string;
  stdin: string | null;
  output: string;
  error: string;
  exitCode: number;
  executionTime: number;
  memoryUsage?: number;
  success: boolean;
  createdAt: string;
}

interface ExecutionHistoryProps {
  onReplay: (code: string, language: string, stdin: string) => void;
}

export function ExecutionHistory({ onReplay }: ExecutionHistoryProps) {
  const [selectedHistory, setSelectedHistory] = useState<ExecutionHistory | null>(null);
  const queryClient = useQueryClient();

  const { data: history = [], isLoading, error } = useQuery<ExecutionHistory[]>({
    queryKey: ["/api/execution-history"],
    staleTime: 0,
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/execution-history");
      return await res.json();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/execution-history/${id}`);
    },
    onSuccess: (_, id) => {
      for (const key of ["/api/execution-history", "/api/progress", "/api/dashboard"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      if (selectedHistory?.id === id) setSelectedHistory(null);
    },
  });

  const handleReplay = (historyItem: ExecutionHistory) => {
    onReplay(historyItem.code, historyItem.language, historyItem.stdin ?? "");
  };

  const handleDelete = (id: string) => {
    if (confirm("Are you sure you want to delete this execution history?")) {
      deleteMutation.mutate(id);
    }
  };

  const getLanguageIcon = (language: string) => {
    const icons: Record<string, string> = {
      javascript: "JS", typescript: "TS", python: "Py", java: "Java", cpp: "C++", c: "C",
    };
    return icons[language] || "<>";
  };

  if (isLoading) {
    return (
      <div className="flex h-[80vh] items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-[80vh] items-center justify-center">
        <div className="text-center text-destructive bg-destructive/10 p-8 rounded-xl border border-destructive/20 backdrop-blur-sm">
          <Terminal className="w-12 h-12 mx-auto mb-4 opacity-80" />
          <h2 className="text-2xl font-bold mb-2">Failed to load history</h2>
          <p className="text-sm opacity-80">{error.message}</p>
        </div>
      </div>
    );
  }

  if (history.length === 0) {
    return (
      <div className="flex h-[80vh] items-center justify-center">
        <div className="text-center text-muted-foreground max-w-md p-8 rounded-2xl border border-border/50 bg-card/30 backdrop-blur-md shadow-2xl">
          <div className="w-20 h-20 bg-primary/10 rounded-full flex items-center justify-center mx-auto mb-6">
            <Activity className="w-10 h-10 text-primary" />
          </div>
          <h2 className="text-2xl font-bold text-foreground mb-3">No History Yet</h2>
          <p className="text-muted-foreground leading-relaxed">
            Your execution history is empty. Go write some code and run it, then come back here to review your past executions!
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col sm:pt-4 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex flex-wrap gap-2 items-center justify-between mb-3 sm:mb-6 px-2">
        <div>
          <h1 className="text-xl sm:text-3xl font-extrabold bg-clip-text text-transparent bg-gradient-to-r from-primary to-purple-400 flex items-center gap-3">
            <History className="w-6 h-6 sm:w-8 sm:h-8 text-primary" />
            Execution Timeline
          </h1>
          <p className="text-muted-foreground mt-1">Review and replay your past code executions</p>
        </div>
        <Badge variant="outline" className="px-3 py-1 text-sm font-medium bg-muted">
          {history.length} {history.length === 1 ? 'Run' : 'Runs'}
        </Badge>
      </div>

      <div className="flex flex-1 gap-6 min-h-0">
        {/* Left Column: List */}
        <div className={`${selectedHistory ? "hidden lg:flex" : "flex"} w-full lg:w-1/3 min-w-0 flex-col bg-card/40 backdrop-blur-xl border border-border/50 rounded-2xl shadow-xl overflow-hidden relative`}>
          <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-transparent opacity-50 pointer-events-none" />
          
          <div className="p-4 border-b border-border/50 bg-card/60 backdrop-blur-md z-10 flex-shrink-0">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Clock className="w-4 h-4 text-muted-foreground" />
              Recent Runs
            </h2>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto z-10">
            <div className="p-3 space-y-3">
              {history.map((item: ExecutionHistory, index: number) => (
                <button type="button"
                  key={item.id}
                  onClick={() => setSelectedHistory(item)}
                  className={`group relative block w-full text-left p-4 rounded-xl cursor-pointer transition-all duration-300 border ${
                    selectedHistory?.id === item.id 
                      ? 'bg-primary/10 border-primary/50 shadow-[0_0_15px_rgba(var(--primary),0.15)] scale-[1.02]' 
                      : 'bg-card/50 border-transparent hover:border-border hover:bg-card hover:scale-[1.01]'
                  }`}
                  style={{ animationDelay: `${index * 0.05}s` }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-3">
                      <div className="text-sm font-mono font-semibold text-primary bg-background w-10 h-10 rounded-lg flex items-center justify-center shadow-inner">
                        {getLanguageIcon(item.language)}
                      </div>
                      <div>
                        <div className="font-semibold text-sm capitalize flex items-center gap-2">
                          {item.language}
                          {item.success ? (
                            <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-rose-500" />
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                          <Clock className="w-3 h-3" />
                          {formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}
                        </div>
                      </div>
                    </div>
                  </div>
                  
                  <div className="text-xs font-mono bg-background/60 p-2 rounded-lg text-muted-foreground truncate border border-border/30 group-hover:border-border/60 transition-colors">
                    {item.code.split('\n')[0].substring(0, 50) || '// Empty code'}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Details */}
        <div className={`${selectedHistory ? "flex" : "hidden lg:flex"} min-w-0 flex-1 flex-col bg-card/40 backdrop-blur-xl border border-border/50 rounded-2xl shadow-xl overflow-hidden relative`}>
          {selectedHistory ? (
            <>
              <Button variant="ghost" size="sm" className="self-start lg:hidden" onClick={() => setSelectedHistory(null)}>
                <ArrowLeft /> All runs
              </Button>
              <div className="p-3 sm:p-5 border-b border-border/50 bg-card/60 backdrop-blur-md flex flex-wrap gap-3 items-center justify-between shrink-0 z-10">
                <div className="flex items-center gap-4">
                  <div className="text-lg font-mono font-semibold text-primary bg-background w-14 h-14 rounded-xl hidden sm:flex items-center justify-center shadow-inner">
                    {getLanguageIcon(selectedHistory.language)}
                  </div>
                  <div>
                    <h2 className="text-base sm:text-xl font-bold capitalize flex flex-wrap items-center gap-2">
                      {selectedHistory.language} Execution
                      {selectedHistory.success ? (
                        <Badge variant="outline" className="bg-emerald-500/10 text-emerald-500 border-emerald-500/20">Success</Badge>
                      ) : (
                        <Badge variant="outline" className="bg-rose-500/10 text-rose-500 border-rose-500/20">Failed</Badge>
                      )}
                    </h2>
                    <p className="text-sm text-muted-foreground mt-1">
                      {new Date(selectedHistory.createdAt).toLocaleString()}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    className="hover:bg-primary hover:text-primary-foreground hover:border-primary transition-all duration-300 shadow-sm"
                    onClick={() => handleReplay(selectedHistory)}
                  >
                    <Play className="w-4 h-4 mr-2" /> Replay Code
                  </Button>
                  <Button
                    variant="destructive"
                    className="shadow-sm opacity-90 hover:opacity-100"
                    onClick={() => handleDelete(selectedHistory.id)}
                  >
                    <Trash2 className="w-4 h-4 mr-2" /> Delete
                  </Button>
                </div>
              </div>

              {/* Details Content */}
              <div className="min-h-0 flex-1 overflow-auto z-10 p-3 sm:p-6">
                <div className="space-y-6 max-w-4xl mx-auto pb-6">
                  {/* Stats Grid */}
                  <div className="grid grid-cols-3 gap-1 sm:gap-4">
                    <div className="bg-background/50 border border-border/50 rounded-xl p-2 sm:p-4 flex flex-col gap-1 items-center [overflow-wrap:anywhere] text-center justify-center shadow-inner">
                      <span className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Exit Code</span>
                      <span className={`text-base sm:text-2xl font-bold ${selectedHistory.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {selectedHistory.exitCode}
                      </span>
                    </div>
                    <div className="bg-background/50 border border-border/50 rounded-xl p-2 sm:p-4 flex flex-col gap-1 items-center [overflow-wrap:anywhere] text-center justify-center shadow-inner">
                      <span className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Execution Time</span>
                      <span className="text-base sm:text-2xl font-bold text-blue-400">
                        {selectedHistory.executionTime}ms
                      </span>
                    </div>
                    <div className="bg-background/50 border border-border/50 rounded-xl p-2 sm:p-4 flex flex-col gap-1 items-center [overflow-wrap:anywhere] text-center justify-center shadow-inner">
                      <span className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Memory</span>
                      <span className="text-base sm:text-2xl font-bold text-amber-400">
                        {selectedHistory.memoryUsage || 'N/A'} <span className="text-sm">KB</span>
                      </span>
                    </div>
                  </div>

                  {/* Code Block */}
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
                      <Code className="w-4 h-4" /> Source Code
                    </h3>
                    <div className="rounded-xl overflow-hidden border border-border/50 shadow-lg relative group">
                      <pre className="p-4 bg-[#1e1e1e] text-gray-300 text-sm font-mono overflow-x-auto">
                        <code>{selectedHistory.code}</code>
                      </pre>
                    </div>
                  </div>

                  {/* Input Block (if exists) */}
                  {selectedHistory.stdin && (
                    <div className="space-y-2">
                      <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                        Standard Input
                      </h3>
                      <pre className="p-4 bg-background/50 border border-border/50 rounded-xl text-sm font-mono text-foreground whitespace-pre-wrap break-words shadow-inner">
                        {selectedHistory.stdin}
                      </pre>
                    </div>
                  )}

                  {/* Output Block */}
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                      Standard Output
                    </h3>
                    <pre className="p-4 bg-[#0d1117] border border-border/50 rounded-xl text-sm font-mono text-green-400 whitespace-pre-wrap break-words shadow-inner min-h-[100px]">
                      {selectedHistory.output || 'No output produced.'}
                    </pre>
                  </div>

                  {/* Error Block */}
                  {selectedHistory.error && (
                    <div className="space-y-2">
                      <h3 className="text-sm font-semibold text-rose-500 uppercase tracking-wider">
                        Standard Error
                      </h3>
                      <pre className="p-4 bg-rose-950/30 border border-rose-500/30 rounded-xl text-sm font-mono text-rose-200 whitespace-pre-wrap break-words shadow-inner overflow-x-auto">
                        {selectedHistory.error}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 opacity-60">
              <History className="w-24 h-24 mb-6 text-primary/30" />
              <h3 className="text-2xl font-bold mb-2">Select a Run</h3>
              <p className="text-center max-w-sm">
                Click on any execution item from the list on the left to view its detailed metrics, source code, and output.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
