import { Suspense, useState } from 'react';
import { Link, NavLink, Outlet, useMatch } from 'react-router-dom';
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
  return (
    <>
      {!playing && (
        <header className="flex h-12 items-center border-b bg-card px-3">
          <Link to="/" className="mr-auto rounded-md px-1 font-display text-lg whitespace-nowrap">
            Flip 7
          </Link>
          <nav className="flex" aria-label="Main">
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
      <Suspense fallback={<p className="p-8 text-center text-muted-foreground">Shuffling…</p>}>
        <Outlet />
      </Suspense>
    </>
  );
}
