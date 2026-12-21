import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/contexts/theme-context";
import { CreateRoomModal } from "@/components/create-room-modal";
import {
  Code,
  Bug,
  TrendingUp,
  Settings,
  Swords,
  BookOpen,
  Terminal,
  Users,
} from "lucide-react";

import type { ViewType } from "@/pages/home-page";

interface SidebarProps {
  activeView: ViewType;
  onNavigate: (view: ViewType) => void;
}

export function Sidebar({ activeView, onNavigate }: SidebarProps) {
  const { setTheme } = useTheme();
  const [roomModalOpen, setRoomModalOpen] = useState(false);

  // Set default theme to dark if not set
  useEffect(() => {
    const savedTheme = localStorage.getItem("ui-theme");
    if (!savedTheme) {
      setTheme("dark");
    }
  }, [setTheme]);

  return (
    <aside className="h-full w-64 max-w-full overflow-y-auto bg-card border-r border-border flex flex-col transition-all duration-300 ease-in-out animate-slide-in flex-shrink-0">
      <div className="p-6 border-b border-border">
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 bg-primary rounded-lg flex items-center justify-center">
            <Code className="text-primary-foreground text-sm" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-foreground">CodeMentor AI</h1>
            <p className="text-xs text-muted-foreground">Debug & Learn</p>
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-4 space-y-2">
        <Button
          variant={activeView === "editor" ? "secondary" : "ghost"}
          className={`w-full justify-start space-x-3 nav-item animate-slide-in-up ${activeView === "editor" ? "bg-primary/10 text-primary hover:bg-primary/20" : "hover:bg-accent"}`}
          data-testid="nav-code-editor"
          style={{ animationDelay: "0.1s" }}
          onClick={() => onNavigate("editor")}
        >
          <Code className="w-4 h-4" />
          <span className="text-sm font-medium">Code Editor</span>
        </Button>

        <Button
          variant={activeView === "debug-history" ? "secondary" : "ghost"}
          className={`w-full justify-start space-x-3 nav-item animate-slide-in-up ${activeView === "debug-history" ? "bg-primary/10 text-primary hover:bg-primary/20" : "hover:bg-accent"}`}
          data-testid="nav-debug-history"
          style={{ animationDelay: "0.2s" }}
          onClick={() => onNavigate("debug-history")}
        >
          <Bug className="w-4 h-4" />
          <span className="text-sm font-medium">Debug History</span>
        </Button>

        <Button
          variant={activeView === "progress" ? "secondary" : "ghost"}
          className={`w-full justify-start space-x-3 nav-item animate-slide-in-up ${activeView === "progress" ? "bg-primary/10 text-primary hover:bg-primary/20" : "hover:bg-accent"}`}
          data-testid="nav-progress"
          style={{ animationDelay: "0.3s" }}
          onClick={() => onNavigate("progress")}
        >
          <TrendingUp className="w-4 h-4" />
          <span className="text-sm font-medium">Progress</span>
        </Button>

        <Button
          variant={activeView === "battle" ? "secondary" : "ghost"}
          className={`w-full justify-start space-x-3 nav-item animate-slide-in-up ${activeView === "battle" ? "bg-primary/10 text-primary hover:bg-primary/20" : "hover:bg-accent"}`}
          data-testid="nav-battle"
          style={{ animationDelay: "0.4s" }}
          onClick={() => onNavigate("battle")}
        >
          <Swords className="w-4 h-4 text-red-500" />
          <span className="text-sm font-medium">Battle Mode</span>
        </Button>

        <div className="pt-3 mt-2 border-t border-border/60 space-y-1.5">
          <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Challenges
          </p>
          <Link href="/bug-hunt">
            <Button
              variant="ghost"
              className="w-full justify-start space-x-3 hover:bg-accent"
              data-testid="nav-bug-hunt"
            >
              <Bug className="w-4 h-4 text-amber-400" />
              <span className="text-sm font-medium">Daily Bug Hunt</span>
            </Button>
          </Link>
          <Link href="/mistake-vault">
            <Button
              variant="ghost"
              className="w-full justify-start space-x-3 hover:bg-accent"
              data-testid="nav-mistake-vault"
            >
              <BookOpen className="w-4 h-4 text-purple-400" />
              <span className="text-sm font-medium">Mistake Vault</span>
            </Button>
          </Link>
          <Link href="/io-challenges">
            <Button
              variant="ghost"
              className="w-full justify-start space-x-3 hover:bg-accent"
              data-testid="nav-io-challenges"
            >
              <Terminal className="w-4 h-4 text-emerald-400" />
              <span className="text-sm font-medium">IO Challenges</span>
            </Button>
          </Link>
          <Button
            variant="ghost"
            className="w-full justify-start space-x-3 hover:bg-accent"
            onClick={() => setRoomModalOpen(true)}
            data-testid="nav-create-room"
          >
            <Users className="w-4 h-4 text-indigo-400" />
            <span className="text-sm font-medium">Private Mini-Room</span>
          </Button>
        </div>
      </nav>
      <CreateRoomModal open={roomModalOpen} onOpenChange={setRoomModalOpen} />

      {/* Settings */}
      <div className="p-4 border-t border-border">
        <Button
          variant={activeView === "settings" ? "secondary" : "ghost"}
          className={`w-full justify-start space-x-3 nav-item ${activeView === "settings" ? "bg-primary/10 text-primary hover:bg-primary/20" : "hover:bg-accent"}`}
          data-testid="nav-settings"
          onClick={() => onNavigate("settings")}
        >
          <Settings className="w-4 h-4" />
          <span className="text-sm font-medium">Settings</span>
        </Button>
      </div>
    </aside>
  );
}
