import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download, FastForward, Film, Menu, RotateCcw } from 'lucide-react';
import type { RoundResult } from '@/types';
import GameTable from '@/components/game-table';
import HistoryNote from '@/components/history-note';
import ScoreTable from '@/components/score-table';
import SettingsFields from '@/components/settings-fields';
import { WhatIfButton, WhatIfDialog } from '@/components/what-if';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { Toggle } from '@/components/ui/field';
import { openSession, useLocalGame, type Session } from '@/hooks/use-local-game';
import { useSettings } from '@/hooks/use-settings';
import { useTitle } from '@/hooks/use-title';
import { accounts } from '@/lib/accounts';
import { engine } from '@/lib/engine';
import { rulesNote, type RulesName } from '@/lib/rules';
import { cn } from '@/lib/utils';
import { whatIfs } from '@/lib/what-if';
import { downloadGame, findGame, nameSeats, newGame, storeGame, type StoredGame } from '@/lib/games';

function roundsOf(game: StoredGame): RoundResult[] {
  const replay = engine.openReplay(game.record);
  engine.freeReplay(replay.id);
  return replay.rounds.flatMap((round) => round.result ?? []);
}

function Table({ session, game }: { session: Session; game: StoredGame }) {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const local = useLocalGame(session, game, settings.speed);
  const { state, view, playing, skipping, act, skip } = local;
  const { seats } = game;
  const [dialog, setDialog] = useState<'menu' | 'scores' | 'log' | 'what-if' | null>(null);
  const needed = view.action_needed;
  const over = needed.type === 'GameOver';

  // With several people the table turns to whoever has to decide.
  const people = seats.flatMap((seat, i) => (seat.bot ? [] : [i]));
  const [me, setMe] = useState(people[0] ?? 0);
  const asked = !playing && state.needed && 'player' in state.needed ? state.needed.player : undefined;
  if (asked !== undefined && asked !== me && !seats[asked]!.bot) setMe(asked);

  // Leave the last card on the table for a moment before the result.
  useEffect(() => {
    if (!over || playing) return;
    const timer = setTimeout(() => setDialog('scores'), 900);
    return () => clearTimeout(timer);
  }, [over, playing]);

  const busy = playing || skipping || (asked !== undefined && !!seats[asked]!.bot);
  const peopleIn = people.some((seat) => view.players[seat]!.status === 'active');
  const waiting = busy && (needed.type === 'HitOrStay' || needed.type === 'ChooseTarget') && !!seats[needed.player]!.bot;
  const next = useCallback(() => act({ type: 'ContinueToNextRound' }), [act]);

  const found = busy ? [] : whatIfs(view, people);

  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (dialog || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const mine = !busy && state.needed?.type === 'HitOrStay' ? state.needed : undefined;
      if (key === 'h' && mine) act({ type: 'Hit' });
      else if (key === 's' && mine?.can_stay) act({ type: 'Stay' });
      else if (key === 'f' && waiting) skip();
      else if (key === 'n' && !busy && needed.type === 'RoundOver') next();
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [act, busy, dialog, needed.type, next, skip, state.needed, waiting]);

  const again = () => {
    const fresh = newGame(nameSeats(seats), local.odds, view.rules_name as RulesName);
    storeGame(fresh);
    navigate(`/play/${fresh.id}`, { replace: true, state: { game: fresh } });
  };

  const showSkip = waiting && settings.speed !== 'instant';
  let footer: React.ReactNode;
  if (!busy && needed.type === 'RoundOver') {
    const best = Math.max(...view.players.map((p) => p.total));
    const leaders = view.names.filter((_, i) => view.players[i]!.total === best);
    footer = (
      <div className="space-y-1.5 text-center">
        <div className={cn('grid gap-2', found.length > 0 && 'grid-cols-2')}>
          <Button size="lg" className="h-auto min-h-13 rounded-xl px-2 font-display text-lg leading-tight whitespace-normal" onClick={next}>
            Next round
          </Button>
          {found.length > 0 && <WhatIfButton onOpen={() => setDialog('what-if')} />}
        </div>
        <p className="flex min-h-11 items-center justify-center text-sm leading-tight font-semibold text-muted-foreground">
          {leaders.length > 1 ? `Tied for the lead with ${best}` : `${leaders[0]} ${leaders[0] === 'You' ? 'lead' : 'leads'} with ${best}`}
        </p>
      </div>
    );
  } else if (!busy && over) {
    footer = (
      <Button size="lg" className="h-13 w-full rounded-xl font-display text-lg" onClick={() => setDialog('scores')}>
        See the result
      </Button>
    );
  } else if (waiting && !peopleIn) {
    footer = (
      <Button size="lg" variant="secondary" className="h-13 w-full rounded-xl font-display text-lg" disabled={skipping} onClick={skip} aria-keyshortcuts="F">
        <FastForward /> Finish the round
      </Button>
    );
  }

  const file = { ...local.stored.current };
  return (
    <main className="mx-auto flex h-(--table-height,100dvh) max-w-[1400px] overflow-clip flex-col gap-1.5 px-2 pt-[max(0.25rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:px-5">
      <h1 className="sr-only">Flip 7 game</h1>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1">
        <Button asChild variant="ghost" size="icon" aria-label="Leave the table. The game is saved">
          <Link to="/">
            <ArrowLeft />
          </Link>
        </Button>
        <button type="button" className="h-11 shrink-0 rounded-md px-2 text-sm font-semibold hover:bg-muted" onClick={() => setDialog('scores')}>
          Round {state.round} <span className="text-muted-foreground max-[359px]:hidden">to {view.target_score}</span>
        </button>
        {!local.saved && (
          <span role="alert" className="flex-1 basis-24 text-xs leading-tight font-semibold text-destructive">
            Not saved: storage is full or blocked
          </span>
        )}
        <Button variant="ghost" size="icon" className="ml-auto" aria-label="Menu" onClick={() => setDialog('menu')}>
          <Menu />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <GameTable
          state={state}
          me={me}
          bots={seats.map((seat) => seat.bot)}
          message={local.message}
          showOdds={local.odds}
          onAction={busy ? undefined : act}
          footer={footer}
          aside={
            showSkip && (
              <Button variant="ghost" size="sm" className="h-11 w-full" disabled={skipping} onClick={skip} aria-keyshortcuts="F">
                <FastForward /> Skip to {people.length > 1 ? 'the next person' : 'my turn'}
              </Button>
            )
          }
        />
      </div>

      <Dialog open={dialog === 'menu'} onOpenChange={() => setDialog(null)} title="Menu">
        <div className="mb-5 grid grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))] gap-2">
          <Button variant="secondary" onClick={() => setDialog('scores')}>
            Scores
          </Button>
          <Button variant="secondary" onClick={() => setDialog('log')}>
            What happened
          </Button>
          <Button variant="secondary" onClick={() => downloadGame(file)}>
            <Download /> Export
          </Button>
          <Button variant="secondary" asChild>
            <Link to="/">Save and leave</Link>
          </Button>
        </div>
        <div className="space-y-5">
          <Toggle
            label="Bust odds"
            note="Counts the cards for you. Turning it off hides nothing you could not count yourself."
            checked={local.odds}
            onChange={local.changeOdds}
          />
          <SettingsFields />
        </div>
        <p className="mt-5 text-sm text-muted-foreground">
          {view.rules_name} rules. {rulesNote(view.rules_name)}
        </p>
        <p className="mt-5 hidden text-xs text-muted-foreground lg:block">Keys: H to hit, S to stay, F to skip ahead, N for the next round.</p>
      </Dialog>

      <Dialog open={dialog === 'log'} onOpenChange={() => setDialog(null)} title="What happened">
        {local.log.length === 0 && <p className="text-sm text-muted-foreground">Nothing since you opened this game.</p>}
        {local.log.toReversed().map((entry) => (
          <section key={entry.round} className="mb-4">
            <h3 className="mb-1 text-sm font-bold">Round {entry.round}</h3>
            <ol className="space-y-0.5 text-sm text-muted-foreground">
              {entry.lines.slice(1).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          </section>
        ))}
      </Dialog>

      <Dialog
        wide
        open={dialog === 'scores'}
        onOpenChange={() => setDialog(null)}
        title={over ? `${needed.winners.map((w) => view.names[w]).join(' and ')} won!` : 'Scores'}
      >
        {dialog === 'scores' && <Scores game={file} over={over} />}
        {over && (
          <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))] gap-2">
            <Button className="col-span-full h-11 font-display" onClick={again}>
              <RotateCcw /> Play again
            </Button>
            {found.length > 0 && (
              <Button variant="secondary" className="col-span-full h-auto min-h-9 whitespace-normal" onClick={() => setDialog('what-if')}>
                What if {people.length === 1 ? 'you had' : 'someone had'} kept going?
              </Button>
            )}
            <Button variant="secondary" asChild>
              <Link to={`/replay/${game.id}?review=${me}`} state={{ game: file }}>Review decisions</Link>
            </Button>
            <Button variant="secondary" asChild>
              <Link to={`/replay/${game.id}`} state={{ game: file }}>
                <Film /> Watch replay
              </Link>
            </Button>
            <Button variant="secondary" onClick={() => downloadGame(file)}>
              <Download /> Export
            </Button>
          </div>
        )}
        {over && accounts && <HistoryNote game={game.id} />}
      </Dialog>
      <WhatIfDialog open={dialog === 'what-if' && found.length > 0} onClose={() => setDialog(null)} view={view} found={found} />
    </main>
  );
}

function Scores({ game, over }: { game: StoredGame; over: boolean }) {
  const rounds = useMemo(() => roundsOf(game), [game.record]);
  if (!rounds.length) return <p className="text-sm text-muted-foreground">No round has finished yet.</p>;
  return <ScoreTable names={game.record.names} bots={game.seats.map((seat) => seat.bot)} rounds={rounds} winners={over ? game.winners : []} />;
}

export default function PlayRoute() {
  useTitle('Your game');
  const { id = '' } = useParams();
  const passed = (useLocation().state as { game?: StoredGame } | null)?.game;
  // The stored copy is newer than the one in the browser's history.
  const game = useMemo(() => findGame(id) ?? (passed?.id === id ? passed : undefined), [id]);
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!game) return;
    let opened: Session;
    try {
      opened = openSession(game);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setSession(opened);
    return () => {
      setSession(undefined);
      engine.freeGame(opened.id);
    };
  }, [game]);

  if (!game || error) {
    return (
      <main className="space-y-4 p-8 text-center">
        <h1 className="font-display text-xl">This game cannot be opened</h1>
        <p className="text-muted-foreground">{error || 'It is not saved in this browser.'}</p>
        <Button asChild>
          <Link to="/">Back</Link>
        </Button>
      </main>
    );
  }
  return session && <Table key={session.id} session={session} game={game} />;
}
