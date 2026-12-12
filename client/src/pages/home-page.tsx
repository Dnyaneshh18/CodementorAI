import { useState } from "react";
import { Menu } from "lucide-react";
import { Sidebar } from "@/components/sidebar";
import { CodeWorkspace } from "@/components/code-workspace";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

export type ViewType = 'editor' | 'debug-history' | 'progress' | 'settings' | 'battle';

export default function HomePage() {
  const [activeView, setActiveView] = useState<ViewType>('editor');
  const [isSidebarHidden, setIsSidebarHidden] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);

  const navigate = (view: ViewType) => {
    setActiveView(view);
    setMenuOpen(false);
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground lg:flex-row">
      {!isSidebarHidden && desktopSidebarOpen && (
        <div className="hidden shrink-0 lg:block">
          <Sidebar activeView={activeView} onNavigate={navigate} />
        </div>
      )}
      {!isSidebarHidden && (
        <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-2 lg:hidden">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open navigation"><Menu /></Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-64 max-w-full p-0" aria-describedby={undefined}>
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              <Sidebar activeView={activeView} onNavigate={navigate} />
            </SheetContent>
          </Sheet>
          <span className="font-semibold">CodeMentor AI</span>
        </header>
      )}
      <main className="flex min-h-0 min-w-0 flex-1">
        <CodeWorkspace
          activeView={activeView}
          onNavigate={navigate}
          onSidebarVisibilityChange={setIsSidebarHidden}
          desktopSidebarOpen={desktopSidebarOpen}
          onToggleDesktopSidebar={() => setDesktopSidebarOpen((open) => !open)}
        />
      </main>
    </div>
  );
}
