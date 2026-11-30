import { Moon, Sun, LogOut } from 'lucide-react';
import { useTheme } from '@/hooks/useTheme';
import { useAuth } from '@/hooks/useAuth';
import logo from '@/assets/logo.png';

export function Header() {
  const { isDark, toggleTheme } = useTheme();
  const { user, signOut } = useAuth();
  return (
    <header className="lms-header sticky top-0 z-50 backdrop-blur-xl">
      <div className="mx-auto max-w-[1760px] px-4 py-3 md:px-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3 sm:gap-4">
            <img 
              src={logo} 
              alt="DekhoCampus" 
              className="h-9 sm:h-10 w-auto"
            />
            <div className="hidden border-l border-border pl-4 sm:block">
              <p className="lms-wordmark">Lead workspace</p>
              <p className="text-xs font-semibold text-foreground">Team operations</p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {user && (
              <div className="flex items-center gap-2">
                <span className="lms-account hidden max-w-[230px] items-center gap-2 px-2 py-1.5 text-xs font-medium text-foreground md:flex">
                  <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/15 font-bold uppercase text-primary">{user.email?.charAt(0)}</span>
                  <span className="truncate">{user.email}</span>
                </span>
                <button
                  onClick={signOut}
                  className="flex h-10 items-center gap-1.5 rounded-xl border border-border bg-background px-3 text-sm font-medium text-muted-foreground transition-colors hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
                  title="Sign out"
                >
                  <LogOut className="h-4 w-4" />
                  <span className="hidden sm:inline">Logout</span>
                </button>
              </div>
            )}
            <button
              onClick={toggleTheme}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background transition-colors hover:bg-muted"
              aria-label="Toggle theme"
            >
              {isDark ? (
                <Sun className="h-4 w-4 sm:h-5 sm:w-5 text-warning" />
              ) : (
                <Moon className="h-4 w-4 sm:h-5 sm:w-5 text-muted-foreground" />
              )}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
