import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { House, Info } from 'lucide-react';
import { hideFromSearch } from '@danteb/accounts-client/replay-share';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { useTitle } from '@/hooks/use-title';
import { engine } from '@/lib/engine';
import { ServerError, api, replayRecord, replaySeats, type SharedReplay } from '@/lib/online';
import { BASE } from '@/lib/paths';
import { DOUBTFUL, Player, isDoubtful } from '@/routes/replay';
import type { ReplayInfo } from '@/types';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; replay: ReplayInfo; shared: SharedReplay }
  | { kind: 'stopped' }
  | { kind: 'unplayable'; data: boolean }
  | { kind: 'problem'; text: string };

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function load(token: string): Promise<State> {
  let shared: SharedReplay;
  try {
    shared = await api.shared(token);
  } catch (error) {
    const status = error instanceof ServerError ? error.status : 0;
    if (status === 404) return { kind: 'stopped' };
    return status === 422 ? { kind: 'unplayable', data: false } : { kind: 'problem', text: text(error) };
  }
  try {
    return { kind: 'ready', replay: engine.openReplay(replayRecord(shared)), shared };
  } catch {
    return { kind: 'unplayable', data: true };
  }
}

const TITLES = { loading: 'Shared replay', problem: 'Shared replay', stopped: 'This link does not work anymore', unplayable: 'This replay cannot be played here' };

/** A finished game that someone made public. Needs no account and asks for none. */
export default function SharedRoute() {
  useTitle('Shared replay');
  const { token = '' } = useParams();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [tries, setTries] = useState(0);
  const [about, setAbout] = useState(false);
  useEffect(hideFromSearch, []);

  useEffect(() => {
    let gone = false;
    let opened: ReplayInfo | undefined;
    void load(token).then((next) => {
      const replay = next.kind === 'ready' ? next.replay : undefined;
      if (!gone) {
        opened = replay;
        setState(next);
      } else if (replay) engine.freeReplay(replay.id);
    });
    return () => {
      gone = true;
      setState({ kind: 'loading' });
      if (opened) engine.freeReplay(opened.id);
    };
  }, [token, tries]);

  const data = (
    <a href={`${BASE}/api/shared/${encodeURIComponent(token)}`} rel="nofollow" className="inline-flex min-h-11 items-center underline underline-offset-4">
      Open the game as data (JSON)
    </a>
  );

  if (state.kind === 'ready') {
    const { replay, shared } = state;
    const by = shared.seats[shared.shared_by]!.name;
    return (
      <>
        <Player
          key={replay.id}
          replay={replay}
          record={replayRecord(shared)}
          {...replaySeats(shared)}
          seat={shared.shared_by}
          warning={isDoubtful(replay) ? DOUBTFUL : undefined}
          heading={<h1 className="shrink-0 text-center text-sm font-bold wrap-anywhere">A game shared by {by}</h1>}
          back={
            <Button asChild variant="ghost" size="icon" aria-label="Go to Flip 7">
              <Link to="/">
                <House />
              </Link>
            </Button>
          }
          actions={
            <Button variant="ghost" size="icon" aria-label="About this replay" onClick={() => setAbout(true)}>
              <Info />
            </Button>
          }
        />
        <Dialog open={about} onOpenChange={setAbout} title="About this replay" description={`${by} shared this finished game of Flip 7. The names of other people are hidden.`}>
          <p className="text-sm">Press play to watch it, or go through it one move at a time.</p>
          <p className="my-2 text-sm">{data}</p>
          <Button asChild className="w-full">
            <Link to="/">Play Flip 7</Link>
          </Button>
        </Dialog>
      </>
    );
  }
  return (
    <main className="mx-auto max-w-lg space-y-4 px-4 py-8 text-center">
      <h1 className="font-display text-xl">{TITLES[state.kind]}</h1>
      {state.kind === 'loading' && (
        <p role="status" className="text-muted-foreground">
          Finding the game…
        </p>
      )}
      {state.kind === 'stopped' && (
        <p role="alert" className="text-muted-foreground">
          Whoever shared this replay may have stopped sharing it, or part of the link is missing. Ask them for a new one.
        </p>
      )}
      {state.kind === 'unplayable' && (
        <p role="alert" className="text-muted-foreground">
          It was recorded by another version of the game. The link itself is fine.
        </p>
      )}
      {state.kind === 'unplayable' && state.data && <p>{data}</p>}
      {state.kind === 'problem' && (
        <p role="alert" className="text-muted-foreground">
          {state.text}
        </p>
      )}
      {state.kind !== 'loading' && (
        <div className="flex flex-wrap justify-center gap-2">
          {state.kind === 'problem' && <Button onClick={() => setTries((n) => n + 1)}>Try again</Button>}
          <Button asChild variant={state.kind === 'problem' ? 'secondary' : 'default'}>
            <Link to="/">Go to Flip 7</Link>
          </Button>
        </div>
      )}
    </main>
  );
}
