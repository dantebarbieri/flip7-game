import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatch } from 'react-router-dom';
import { Settings } from 'lucide-react';
import HistoryPrompt, { useUnclaimed } from '@/components/history-prompt';
import SettingsFields from '@/components/settings-fields';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { ALL_GAMES, accounts, isShared } from '@/lib/accounts';
import { cn } from '@/lib/utils';

const LINKS = [
  { to: '/online', label: 'Online' },
  { to: '/rules', label: 'Rules' },
  { to: '/bots', label: 'Bots' },
  { to: '/simulator', label: 'Simulator' },
];

const LINK = 'inline-flex items-center justify-center rounded-md px-2.5 py-2 text-sm any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11 font-semibold text-muted-foreground hover:text-foreground max-[30rem]:px-1.5 sm:px-3';

export default function App() {
  const [open, setOpen] = useState(false);
  // The table needs every pixel of a phone, and has a bar of its own.
  const playing = [useMatch('/play/:id'), useMatch('/rooms/:code')].some(Boolean);
  // A new page starts at its top, for the keyboard and for screen readers too.
  const page = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    window.scrollTo(0, 0);
    page.current?.focus({ preventScroll: true });
  }, [pathname]);
  const shared = isShared(pathname);
  useEffect(() => {
    if (!shared) void accounts?.start();
  }, [shared]);
  const replay = shared || pathname.startsWith('/replay');
  const full = playing || replay || pathname === '/gallery/table';
  const unclaimed = useUnclaimed();
  // A table fills the screen by itself, or what the question leaves of it.
  const column = full && (!playing || !!unclaimed);
  return (
    <div className={cn(column && 'flex h-dvh flex-col')}>
      {!playing && (
        <a
          href="#page"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-[max(0.25rem,env(safe-area-inset-top))] focus:left-[max(0.25rem,env(safe-area-inset-left))]"
          onClick={(e) => {
            e.preventDefault();
            page.current?.focus();
          }}
        >
          Skip to the page
        </a>
      )}
      {!playing && (
        <header
          className={cn(
            'flex min-h-12 shrink-0 flex-wrap items-center border-b bg-card pt-[env(safe-area-inset-top)] pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]',
            // A table on a phone needs the height, and has a way back of its own.
            full && 'short:hidden',
            replay && 'max-sm:hidden',
          )}
        >
          <Link to="/" className="mr-auto inline-flex items-center rounded-md px-1 font-display text-lg whitespace-nowrap any-pointer-coarse:min-h-11">
            Flip 7
          </Link>
          {/* A row of its own on a phone, with the settings above it. */}
          <nav className="flex flex-wrap max-[30rem]:order-last max-[30rem]:w-full max-[30rem]:justify-between" aria-label="Main">
            {LINKS.map(({ to, label }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  cn(LINK, isActive && 'text-foreground underline decoration-ring decoration-[3px] underline-offset-[6px]')
                }
              >
                {label}
              </NavLink>
            ))}
            <a href={ALL_GAMES} className={LINK}>
              All games
            </a>
          </nav>
          <Button variant="ghost" size="icon" aria-label="Settings" onClick={() => setOpen(true)}>
            <Settings />
          </Button>
          <Dialog open={open} onOpenChange={setOpen} title="Settings">
            <SettingsFields />
          </Dialog>
        </header>
      )}
      {accounts && <HistoryPrompt unclaimed={unclaimed} onAnswer={() => page.current?.focus({ preventScroll: true })} />}
      <div
        ref={page}
        id="page"
        tabIndex={-1}
        className={cn('pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] outline-none', column && 'min-h-0 flex-1 overflow-y-auto', column && playing && '[--table-height:100%]')}
      >
        <Suspense fallback={<p className="p-8 text-center text-muted-foreground">Shuffling…</p>}>
          <Outlet />
          {!full && (
            <footer className="mx-auto max-w-5xl px-4 pb-[max(2rem,env(safe-area-inset-bottom))] text-sm text-muted-foreground">
              <strong>An unofficial fan project</strong> with original artwork. Flip 7 is a trademark of USAopoly, Inc. (The Op Games), which is not involved.
            </footer>
          )}
        </Suspense>
      </div>
    </div>
  );
}
