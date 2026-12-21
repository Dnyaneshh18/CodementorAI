import { useAuth } from "@/hooks/use-auth";
import { useTheme } from "@/contexts/theme-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StreakBadges, StreakHeatmap } from "@/components/streak-heatmap";
import { LogOut, Moon, Settings, Sun, User } from "lucide-react";

export function SettingsPanel() {
  const { user, logoutMutation } = useAuth();
  const { theme, setTheme } = useTheme();

  const themes = [
    { value: "light", label: "Light", icon: Sun },
    { value: "dark", label: "Dark", icon: Moon },
  ] as const;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-3 border-b border-border pb-4">
        <div className="w-10 h-10 bg-primary/15 rounded-lg flex items-center justify-center">
          <Settings className="w-5 h-5 text-primary" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-foreground">Settings</h1>
          <p className="text-sm text-muted-foreground">Manage your appearance and account preferences</p>
        </div>
      </div>

      {/* Appearance */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Appearance</CardTitle>
          <CardDescription>Choose how CodeMentor AI looks on your screen</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3">
            {themes.map(({ value, label, icon: Icon }) => {
              const isActive = theme === value;
              return (
                <Button
                  key={value}
                  variant={isActive ? "secondary" : "outline"}
                  className={`justify-start h-11 ${isActive ? "border-primary bg-primary/10 text-primary hover:bg-primary/20" : ""}`}
                  onClick={() => setTheme(value)}
                  data-testid={`theme-${value}`}
                >
                  <Icon className="mr-2 h-4 w-4" />
                  <span>{label}</span>
                </Button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Account */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Account</CardTitle>
          <CardDescription>Your profile, progress level, and session controls</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center space-x-3 p-3 rounded-lg bg-muted/40 border border-border">
            <div className="w-10 h-10 bg-muted rounded-full flex items-center justify-center flex-shrink-0">
              <User className="text-muted-foreground w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate text-foreground" data-testid="text-username">
                {user?.username}
              </p>
              {user?.email && (
                <p className="text-xs text-muted-foreground truncate" data-testid="text-email">
                  {user.email}
                </p>
              )}
              <p className="text-xs text-muted-foreground mt-0.5">
                Level {user?.level} • {user?.xp} XP
              </p>
              <div className="mt-2">
                <StreakBadges />
              </div>
            </div>
          </div>

          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => logoutMutation.mutate()}
            disabled={logoutMutation.isPending}
            data-testid="button-logout"
          >
            <LogOut className="w-4 h-4 mr-2" />
            {logoutMutation.isPending ? "Signing out..." : "Sign Out"}
          </Button>
        </CardContent>
      </Card>

      <StreakHeatmap title="Your Contribution Activity" />
    </div>
  );
}
