import { useEffect, useState } from 'react';
import { Link, Outlet } from 'react-router-dom';
import { Moon, Sun, Waves } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MotionProvider } from '@/hooks/use-reduced-motion';

export default function App() {
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [still, setStill] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  return (
    <MotionProvider force={still}>
      <header className="flex h-11 items-center gap-1 border-b bg-card px-3">
        <Link to="/gallery" className="font-display text-lg">
          Flip 7
        </Link>
        <span className="ml-2 truncate text-xs text-muted-foreground">Unofficial fan project</span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-pressed={still}
          aria-label="Reduce motion"
          onClick={() => setStill(!still)}
        >
          <Waves className={still ? 'opacity-30' : undefined} />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={dark ? 'Use light theme' : 'Use dark theme'} onClick={() => setDark(!dark)}>
          {dark ? <Sun /> : <Moon />}
        </Button>
      </header>
      <Outlet />
    </MotionProvider>
  );
}
