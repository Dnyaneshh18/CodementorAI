import { lazy, Suspense, useState, useEffect, useRef, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsMobile } from "@/hooks/use-mobile";
import { apiRequest } from "@/lib/queryClient";
import { AIAnalysisPanel } from "@/components/ai-analysis-panel";
import { InteractiveTerminal, type TerminalControls } from "@/components/interactive-terminal";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { RunResult } from "@/lib/terminal-session";
import { Bot, X, Play, Download, RefreshCw, PanelRightOpen, PanelRightClose, ChevronDown, ChevronUp, Menu } from "lucide-react";
import type { ViewType } from "@/pages/home-page";

const MonacoEditor = lazy(() => import("@/components/monaco-editor").then((module) => ({ default: module.MonacoEditor })));
const ExecutionHistory = lazy(() => import("@/components/execution-history").then((module) => ({ default: module.ExecutionHistory })));
const ProgressDashboard = lazy(() => import("@/components/progress-dashboard").then((module) => ({ default: module.ProgressDashboard })));
const BattleDashboard = lazy(() => import("@/components/battle-dashboard").then((module) => ({ default: module.BattleDashboard })));
const SettingsPanel = lazy(() => import("@/components/settings-panel").then((module) => ({ default: module.SettingsPanel })));

interface CodeWorkspaceProps {
  activeView: ViewType;
  onNavigate: (view: ViewType) => void;
  onSidebarVisibilityChange?: (hidden: boolean) => void;
  desktopSidebarOpen: boolean;
  onToggleDesktopSidebar: () => void;
}

export function CodeWorkspace({
  activeView,
  onNavigate,
  onSidebarVisibilityChange,
  desktopSidebarOpen,
  onToggleDesktopSidebar,
}: CodeWorkspaceProps) {
  // State for code editor and execution
  const [code, setCode] = useState("");
  const [language, setLanguage] = useState("cpp");
  const [executionResult, setExecutionResult] = useState<RunResult | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const terminal = useRef<TerminalControls>(null);
  const [savedInput, setSavedInput] = useState("");
  const queryClient = useQueryClient();
  const isCompact = useIsMobile(1024);
  const [desktopPanel, setDesktopPanel] = useState(true);
  const [mobilePanel, setMobilePanel] = useState(false);
  const isPanelOpen = isCompact ? mobilePanel : desktopPanel;
  const [consoleHeight, setConsoleHeight] = useState(300); // Default height in pixels
  const [isResizing, setIsResizing] = useState(false);
  const consoleRef = useRef<HTMLDivElement>(null);

  const COLLAPSED_CONSOLE_HEIGHT = 48;

  // Load template code when language changes
  const { data: templateData } = useQuery({
    queryKey: ["/api/template", language],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/template/${language}`);
      return await res.json();
    },
  });

  useEffect(() => {
    if (templateData?.template) setCode((current) => current || templateData.template);
  }, [templateData]);

  const refreshProgress = useCallback(() => {
    for (const key of ["/api/execution-history", "/api/progress", "/api/analytics", "/api/dashboard", "/api/user"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }, [queryClient]);

  useEffect(() => {
    if (activeView !== "editor") {
      setMobilePanel(false);
      setIsExecuting(false);
      setExecutionResult(null);
    }
  }, [activeView]);

  const handleRunCode = () => {
    if (!code.trim() || !terminal.current || isExecuting) return;
    setMobilePanel(false);
    if (consoleHeight < 150) setConsoleHeight(300);
    setExecutionResult(null);
    if (terminal.current.run({ code, language, stdin: savedInput })) {
      setIsExecuting(true);
      setSavedInput("");
    }
  };

  const handleLanguageChange = (newLanguage: string) => {
    setLanguage(newLanguage);
    setCode("");
    setSavedInput("");
    setIsExecuting(false);
    setExecutionResult(null);
  };

  const handleDownloadCode = () => {
    const extension = {
      javascript: 'js',
      python: 'py',
      java: 'java',
      cpp: 'cpp',
      c: 'c',
      typescript: 'ts'
    }[language] || 'txt';
    
    const blob = new Blob([code], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `code.${extension}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const togglePanel = () => {
    if (isCompact) setMobilePanel(!mobilePanel);
    else setDesktopPanel(!desktopPanel);
  };

  // Render different pages based on activeView
  if (activeView === 'debug-history') {
    return (
      <div className="min-w-0 flex-1 overflow-auto bg-background p-3 sm:p-6">
        <div className="h-full max-w-5xl mx-auto">
          <Suspense fallback={<div className="p-6 text-sm text-muted-foreground" role="status">Loading history…</div>}>
            <ExecutionHistory
              onReplay={(replayCode, replayLanguage, replayStdin) => {
                setCode(replayCode);
                setLanguage(replayLanguage);
                setSavedInput(replayStdin || "");
                setExecutionResult(null);
                onNavigate('editor');
              }}
            />
          </Suspense>
        </div>
      </div>
    );
  }

  if (activeView === 'progress') {
    return (
      <div className="min-w-0 flex-1 overflow-auto bg-background p-3 sm:p-6">
        <div className="max-w-5xl mx-auto">
          <Suspense fallback={<div className="p-6 text-sm text-muted-foreground" role="status">Loading progress…</div>}>
            <ProgressDashboard />
          </Suspense>
        </div>
      </div>
    );
  }

  if (activeView === 'battle') {
    return (
      <Suspense fallback={<div className="flex-1 p-6 text-sm text-muted-foreground" role="status">Loading Battle Mode…</div>}>
        <BattleDashboard onArenaStateChange={onSidebarVisibilityChange} />
      </Suspense>
    );
  }

  if (activeView === 'settings') {
    return (
      <div className="min-w-0 flex-1 overflow-auto bg-background p-3 sm:p-6">
        <Suspense fallback={<div className="p-6 text-sm text-muted-foreground" role="status">Loading settings…</div>}>
          <SettingsPanel />
        </Suspense>
      </div>
    );
  }

  // Default Editor View
  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Top Bar */}
      <header className="h-14 sm:h-16 bg-card border-b border-border flex items-center justify-between px-2 sm:px-6 shrink-0 gap-1">
        <div className="flex min-w-0 items-center gap-2 sm:gap-4">
          <Button
            variant="ghost"
            size="icon"
            className="hidden h-9 w-9 lg:inline-flex"
            onClick={onToggleDesktopSidebar}
            aria-label="Toggle navigation sidebar"
            aria-expanded={desktopSidebarOpen}
            title="Toggle navigation sidebar"
          >
            <Menu />
          </Button>
          <h1 className="hidden sm:block text-lg font-semibold">Workspace</h1>
          <Select value={language} onValueChange={handleLanguageChange}>
            <SelectTrigger className="w-[118px] px-2 sm:w-[180px] sm:px-3" aria-label="Language">
              <SelectValue placeholder="Select language" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="cpp">C++</SelectItem>
              <SelectItem value="c">C</SelectItem>
              <SelectItem value="python">Python</SelectItem>
              <SelectItem value="java">Java</SelectItem>
              <SelectItem value="javascript">JavaScript</SelectItem>
              <SelectItem value="typescript">TypeScript</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Button
            size="sm"
            onClick={handleRunCode}
            disabled={isExecuting || !code.trim()}
            className="h-10 gap-1 px-2 sm:gap-2 sm:px-3"
          >
            {isExecuting ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-4 h-4" />
            )}
            Run
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDownloadCode}
            title="Download code"
            className="h-10 w-10 sm:w-auto"
          >
            <Download className="w-4 h-4" />
            <span className="sr-only sm:not-sr-only">Download</span>
          </Button>
          <Button
            variant="outline"
            size="icon"
            onClick={togglePanel}
            aria-expanded={isPanelOpen}
            aria-label={isPanelOpen ? "Hide AI Panel" : "Show AI Panel"}
            title={isPanelOpen ? "Hide AI Panel" : "Show AI Panel"}
          >
            {isCompact ? (isPanelOpen ? <X /> : <Bot />) : (isPanelOpen ? <PanelRightClose /> : <PanelRightOpen />)}
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden relative">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Editor - Upper Half */}
          <div className="flex-1 min-h-0 relative">
            <Suspense fallback={<div className="h-full w-full animate-pulse rounded-md bg-card" role="status" aria-label="Loading code editor" />}>
              <MonacoEditor
                code={code}
                language={language}
                onChange={setCode}
                options={{
                  minimap: { enabled: !isCompact },
                  scrollBeyondLastLine: false,
                  fontSize: 14,
                  wordWrap: 'on',
                  automaticLayout: true
                }}
              />
            </Suspense>
          </div>

          {/* Console - Lower Half */}
          <div 
            ref={consoleRef}
            className={`flex flex-col border-t border-border bg-card w-full overflow-hidden flex-shrink-0 ${isResizing ? 'select-none' : ''}`}
            style={{ 
              height: `${consoleHeight}px`,
              minHeight: `${COLLAPSED_CONSOLE_HEIGHT}px`,
              maxHeight: isCompact ? '50%' : '80%',
              transition: isResizing ? 'none' : 'height 0.2s ease-out'
            }}
          >
            {/* Resize handle */}
            <div 
              className="h-2 w-full touch-none bg-transparent hover:bg-primary/20 cursor-row-resize transition-colors flex items-center justify-center group flex-shrink-0"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setIsResizing(true);
              }}
              onPointerMove={(e) => {
                if (!isResizing || !consoleRef.current) return;
                const bottom = consoleRef.current.getBoundingClientRect().bottom;
                setConsoleHeight(Math.max(COLLAPSED_CONSOLE_HEIGHT, bottom - e.clientY));
              }}
              onLostPointerCapture={() => setIsResizing(false)}
            >
              <div className="w-12 h-0.5 bg-muted-foreground/40 group-hover:bg-primary rounded-full" />
            </div>
            {/* Console Header */}
            <div className="h-10 bg-card border-b border-border flex items-center justify-between px-2 sm:px-4 flex-shrink-0">
              <span className="text-sm font-medium text-muted-foreground">Console</span>
              <div className="flex items-center space-x-2">
                {executionResult && (
                  <span className="text-xs text-muted-foreground" role="status">
                    {executionResult.exitCode === 0 ? '✓' : '✗'} 
                    {executionResult.executionTime}ms
                  </span>
                )}
                {isExecuting ? (
                  <>
                    <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={() => terminal.current?.endInput()}>
                      Send EOF
                    </Button>
                    <Button variant="destructive" size="sm" className="h-8 px-2 text-xs" onClick={() => terminal.current?.stop()}>
                      Stop
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost" size="sm" className="h-8 px-2 text-xs"
                    onClick={() => {
                      setExecutionResult(null);
                      setSavedInput("");
                      terminal.current?.clear();
                    }}
                  >
                    {savedInput ? "Clear saved input" : "Clear"}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9"
                  title={consoleHeight <= COLLAPSED_CONSOLE_HEIGHT + 4 ? "Expand Console" : "Collapse Console"}
                  onClick={() =>
                    setConsoleHeight(
                      consoleHeight <= COLLAPSED_CONSOLE_HEIGHT + 4 ? 300 : COLLAPSED_CONSOLE_HEIGHT
                    )
                  }
                >
                  {consoleHeight <= COLLAPSED_CONSOLE_HEIGHT + 4 ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </Button>
              </div>
            </div>
            
            {/* Interactive Terminal Output */}
            <div className="flex-1 bg-[hsl(240,10%,5%)] text-sm overflow-hidden">
              <InteractiveTerminal
                key={language}
                ref={terminal}
                onComplete={(result) => {
                  if (result) {
                    setIsExecuting(false);
                    setExecutionResult(result);
                  }
                  refreshProgress();
                }}
              />
            </div>
          </div>
        </div>

        {/* Overlay on narrow screens; keep analysis state when returning to the editor. */}
        <aside
          aria-label="AI analysis"
          className={`${isPanelOpen ? "block" : "hidden"} absolute inset-0 z-20 overflow-y-auto bg-card lg:static lg:w-[340px] lg:shrink-0 lg:border-l xl:w-96`}
        >
          <AIAnalysisPanel code={code} language={language} />
        </aside>
      </div>
    </div>
  );
}
