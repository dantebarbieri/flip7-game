import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatch } from 'react-router-dom';
import { Settings } from 'lucide-react';
import SettingsFields from '@/components/settings-fields';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

const LINKS = [
  { to: '/online', label: 'Online' },
  { to: '/rules', label: 'Rules' },
  { to: '/bots', label: 'Bots' },
  { to: '/simulator', label: 'Simulator' },
];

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
  const full = playing || pathname.startsWith('/replay') || pathname === '/gallery/table';
  return (
    <>
      {!playing && (
        <a
          href="#page"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-1 focus:left-1"
          onClick={(e) => {
            e.preventDefault();
            page.current?.focus();
          }}
        >
          Skip to the page
        </a>
      )}
      {!playing && (
        <header className="flex min-h-12 flex-wrap items-center border-b bg-card px-3">
          <Link to="/" className="mr-auto rounded-md px-1 font-display text-lg whitespace-nowrap">
            Flip 7
          </Link>
          <nav className="flex flex-wrap" aria-label="Main">
            {LINKS.map(({ to, label }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  cn('rounded-md px-2.5 py-2 text-sm font-semibold text-muted-foreground hover:text-foreground sm:px-3', isActive && 'text-foreground underline decoration-ring decoration-[3px] underline-offset-[6px]')
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
          <Button variant="ghost" size="icon" aria-label="Settings" onClick={() => setOpen(true)}>
            <Settings />
          </Button>
          <Dialog open={open} onOpenChange={setOpen} title="Settings">
            <SettingsFields />
          </Dialog>
        </header>
      )}
      <div ref={page} id="page" tabIndex={-1} className="outline-none">
        <Suspense fallback={<p className="p-8 text-center text-muted-foreground">Shuffling…</p>}>
          <Outlet />
          {!full && (
            <footer className="mx-auto max-w-5xl px-4 pb-8 text-sm text-muted-foreground">
              <strong>An unofficial fan project</strong> with original artwork. Flip 7 is a trademark of USAopoly, Inc. (The Op Games), which is not involved.
            </footer>
          )}
        </Suspense>
      </div>
    </>
  );
}
