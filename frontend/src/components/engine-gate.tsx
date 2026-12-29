import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { loadEngine } from '@/lib/engine';

let loaded = false;

/** Renders its children once the rules engine is ready. */
export default function EngineGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(loaded);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (ready) return;
    let gone = false;
    loadEngine().then(
      () => {
        loaded = true;
        if (!gone) setReady(true);
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [ready, attempt]);

  if (ready) return children;
  if (!failed) return <p className="p-8 text-center text-muted-foreground">Shuffling…</p>;
  return (
    <div role="alert" className="space-y-4 p-8 text-center">
      <p>The game could not load. Check your connection and try again.</p>
      <Button
        onClick={() => {
          setFailed(false);
          setAttempt(attempt + 1);
        }}
      >
        Try again
      </Button>
    </div>
  );
}
