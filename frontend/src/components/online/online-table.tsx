import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Film, Menu, RotateCcw, Share2 } from 'lucide-react';
import GameTable from '@/components/game-table';
import ScoreTable from '@/components/score-table';
import SettingsFields from '@/components/settings-fields';
import { WhatIfButton, WhatIfDialog } from '@/components/what-if';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import type { Deadline, OnlineRoom } from '@/hooks/use-online-room';
import { useShare } from '@/hooks/use-share';
import { useTitle } from '@/hooks/use-title';
import { replayFor } from '@/lib/online';
import { rulesNote } from '@/lib/rules';
import { whatIfs } from '@/lib/what-if';
import { cn } from '@/lib/utils';

/** Seconds left, once the cards have stopped moving. */
function useSeconds(deadline: Deadline | null): number | undefined {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!deadline) return;
    setNow(performance.now());
    const timer = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(timer);
  }, [deadline]);
  // It starts above the limit, to allow for the animation.
  return deadline ? Math.ceil(Math.max(0, Math.min(deadline.limit, deadline.at - now)) / 1000) : undefined;
}

function Countdown({ deadline, who, urgent }: { deadline: Deadline | null; who: string; urgent: boolean }) {
  const left = useSeconds(deadline);
  const hurry = urgent && left !== undefined && left <= 10;
  return (
    <span className={cn('flex min-w-0 text-sm', hurry ? 'font-bold text-destructive' : 'text-muted-foreground')}>
      <span className="truncate">{who}</span>
      {left !== undefined && (
        <span className="ml-1.5 shrink-0 font-semibold tabular-nums" aria-hidden>
          {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
        </span>
      )}
      {/* Said twice at most, not every second. */}
      {urgent && left !== undefined && (
        <span role="status" className="sr-only">
          {left <= 5 ? '5 seconds left' : left <= 15 ? '15 seconds left' : ''}
        </span>
      )}
    </span>
  );
}

/** A game on the server. */
export default function OnlineTable({ online }: { online: OnlineRoom }) {
  const { room, game, state, seat, behind, notice, dismiss, act, getReady, status } = online;
  // 'share' has a dialog of its own, and 'shared' is the scores after that.
  const [dialog, setDialog] = useState<'menu' | 'scores' | 'log' | 'what-if' | 'share' | 'shared' | null>(null);
  const view = game!.view;
  const seats = room!.seats;
  const me = seat ?? 0;
  const needed = view.action_needed;
  const over = needed.type === 'GameOver';
  const names = view.names;
  const bots = seats.map(({ player_type }) => (player_type.kind === 'Bot' ? player_type.strategy : null));
  const left = seats.flatMap((s, i) => (s.forfeited ? [i] : []));
  const connected = status === 'open';
  const replaced = seat !== undefined && seats[seat]!.player_type.kind === 'Bot';
  const away = seats.flatMap((s, i) => (s.player_type.kind === 'Human' && !s.connected ? [i] : []));
  const myTurn = !behind && connected && !online.pending && !replaced && 'player' in needed && needed.player === seat;
  const ready = seat !== undefined && game!.ready.includes(seat);

  // For those who stayed: their own cards, and those of the others who did.
  const people = seats.flatMap((s, i) => (s.player_type.kind === 'Human' ? [i] : []));
  const answers = behind || replaced ? [] : whatIfs(view, people);
  const found = answers.some(({ player }) => player === seat) ? answers : [];
  // The next round started meanwhile.
  if (dialog === 'what-if' && !found.length) setDialog(null);
  if ((dialog === 'share' || dialog === 'shared') && !over) setDialog(null);

  const replay = replayFor(room!, online.member);
  const share = useShare(over ? replay : undefined);
  const openShare = async () => {
    // The scores would keep the focus and every tap to themselves.
    setDialog('share');
    await share?.();
    setDialog((now) => (now === 'share' ? 'shared' : now));
  };

  // Leave the last card on the table for a moment before the result.
  useEffect(() => {
    if (!over || behind) return;
    const timer = setTimeout(() => setDialog((now) => (now === 'share' ? now : 'scores')), 900);
    return () => clearTimeout(timer);
  }, [over, behind]);

  useEffect(() => {
    if (!notice || notice.bad) return;
    const timer = setTimeout(dismiss, 6000);
    return () => clearTimeout(timer);
  }, [notice, dismiss]);

  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (dialog || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'h' && myTurn && needed.type === 'HitOrStay') act({ type: 'Hit' });
      else if (key === 's' && myTurn && needed.type === 'HitOrStay' && needed.can_stay) act({ type: 'Stay' });
      else if (key === 'n' && !behind && needed.type === 'RoundOver' && seat !== undefined && !ready) getReady();
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [act, behind, dialog, getReady, myTurn, needed, ready, seat]);

  const code = room!.room_code;
  useTitle(myTurn ? `Your turn · Table ${code}` : `Table ${code}`);

  let who = '';
  if (!connected) who = 'Reconnecting…';
  else if (behind) who = '';
  else if (needed.type === 'RoundOver') who = 'Next round in';
  else if (needed.type !== 'GameOver') who = needed.player === seat ? 'Your turn' : names[needed.player]!;
  if (connected && needed.type === 'RoundOver' && !online.deadline) who = '';

  const result = (
    <Button size="lg" className="h-13 w-full rounded-xl font-display text-lg" onClick={() => setDialog('scores')}>
      See the result
    </Button>
  );
  let footer: React.ReactNode;
  if (!behind && over) {
    footer = result;
  } else if (!behind && needed.type === 'RoundOver') {
    const best = Math.max(...view.players.map((p) => p.total));
    const leaders = names.filter((_, i) => view.players[i]!.total === best);
    const waitingFor = seats.flatMap((s, i) => (s.player_type.kind === 'Human' && s.connected && !game!.ready.includes(i) ? [names[i]!] : []));
    footer = (
      <div className="space-y-1.5 text-center">
        {seat !== undefined && !replaced && (
          <div className={cn('grid gap-2', found.length > 0 && 'grid-cols-2')}>
            <Button size="lg" className="h-auto min-h-13 rounded-xl px-2 font-display text-lg leading-tight whitespace-normal" disabled={ready || !connected} onClick={getReady}>
              {ready ? 'Ready' : 'Next round'}
            </Button>
            {found.length > 0 && <WhatIfButton onOpen={() => setDialog('what-if')} />}
          </div>
        )}
        <p className="flex min-h-11 items-center justify-center text-sm leading-tight font-semibold wrap-anywhere text-muted-foreground">
          {ready && waitingFor.length
            ? `Waiting for ${waitingFor.length > 2 ? `${waitingFor.length} others` : waitingFor.join(' and ')}`
            : leaders.length > 1
              ? `Tied for the lead with ${best}`
              : `${leaders[0]} ${leaders[0] === 'You' ? 'lead' : 'leads'} with ${best}`}
        </p>
      </div>
    );
  } else if (seat === undefined || replaced) {
    footer = (
      <p className="flex min-h-24 items-center justify-center text-center text-sm font-semibold text-muted-foreground">
        {replaced ? 'You were gone for too long. A bot is finishing the game for you.' : 'You are watching.'}
      </p>
    );
  }

  const host = seat !== undefined && room!.host === seat;
  const scores = dialog === 'scores' || dialog === 'shared';
  return (
    <main className="mx-auto flex h-(--table-height,100dvh) max-w-[1400px] overflow-clip flex-col gap-1.5 px-2 pt-[max(0.25rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:px-5">
      <h1 className="sr-only">Flip 7, online table {room!.room_code}</h1>
      <div className="relative flex min-h-11 shrink-0 flex-wrap items-center gap-1">
        {/* Over the round and the clock, where it hides no cards and no buttons. */}
        {notice && (
          <button
            type="button"
            role={notice.bad ? 'alert' : 'status'}
            className="absolute top-0 right-[48px] left-[48px] z-30 min-h-11 rounded-lg border border-ring bg-card px-3 py-0.5 text-sm leading-tight font-semibold shadow-lg"
            onClick={dismiss}
          >
            {notice.text}
          </button>
        )}
        <Button asChild variant="ghost" size="icon" aria-label="Leave the table. Your seat is kept">
          <Link to="/online">
            <ArrowLeft />
          </Link>
        </Button>
        <button type="button" className="h-11 shrink-0 rounded-md px-2 text-sm font-semibold hover:bg-muted" onClick={() => setDialog('scores')}>
          Round {state.round} <span className="text-muted-foreground max-[359px]:hidden">to {view.target_score}</span>
        </button>
        <div className="flex min-w-0 flex-1 basis-24 justify-end pr-1" role={connected ? undefined : 'status'}>
          <Countdown deadline={connected && !behind ? online.deadline : null} who={who} urgent={myTurn} />
        </div>
        <Button variant="ghost" size="icon" aria-label="Menu" onClick={() => setDialog('menu')}>
          <Menu />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <GameTable
          state={state}
          me={me}
          bots={bots}
          left={left}
          away={away}
          message={online.message}
          showOdds={room!.odds}
          onAction={myTurn ? act : undefined}
          footer={footer}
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
        </div>
        <SettingsFields />
        <p className="mt-5 text-sm text-muted-foreground">
          Table {room!.room_code}. {room!.ledger === 'rated' ? 'This is a rated game: if you are gone for two minutes when it is your turn, you lose it.' : 'If you leave, your seat is kept, and your turns are played for you when time runs out.'}
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          {view.rules_name} rules. {rulesNote(view.rules_name)}
        </p>
        <p className="mt-3 hidden text-xs text-muted-foreground lg:block">Keys: H to hit, S to stay, N for the next round.</p>
      </Dialog>

      <Dialog open={dialog === 'log'} onOpenChange={() => setDialog(null)} title="What happened">
        {game!.log.length === 0 && <p className="text-sm text-muted-foreground">Nothing since you got here.</p>}
        {game!.log.toReversed().map((entry) => (
          <section key={entry.round} className="mb-4">
            <h3 className="mb-1 text-sm font-bold">Round {entry.round}</h3>
            <ol className="space-y-0.5 text-sm text-muted-foreground">
              {entry.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          </section>
        ))}
      </Dialog>

      <Dialog
        wide
        open={scores}
        onOpenChange={() => setDialog(null)}
        title={over && !behind ? `${needed.winners.map((w) => names[w]).join(' and ')} won!` : 'Scores'}
      >
        {scores &&
          (game!.rounds.length ? (
            <ScoreTable names={names} bots={bots} left={left} rounds={game!.rounds} winners={over ? needed.winners : []} />
          ) : (
            <p className="text-sm text-muted-foreground">No round has finished yet.</p>
          ))}
        {over && (
          <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))] gap-2">
            {host ? (
              <Button className="col-span-full h-11 font-display" disabled={!connected} onClick={() => online.send({ type: 'PlayAgain' })}>
                <RotateCcw /> Play again
              </Button>
            ) : (
              <p className="col-span-full py-2 text-center text-sm text-muted-foreground">{room!.seats[room!.host]!.name} can start another game.</p>
            )}
            {found.length > 0 && (
              <Button variant="secondary" className="col-span-full h-auto min-h-9 whitespace-normal" onClick={() => setDialog('what-if')}>
                What if you had kept going?
              </Button>
            )}
            {replay && (
              <Button variant="secondary" asChild>
                <Link to={`/replay/${replay}?review=${me}`}>Review decisions</Link>
              </Button>
            )}
            {replay && (
              <Button variant="secondary" asChild>
                <Link to={`/replay/${replay}`}>
                  <Film /> Watch replay
                </Link>
              </Button>
            )}
            {share && (
              <Button variant="secondary" autoFocus={dialog === 'shared'} onClick={() => void openShare()}>
                <Share2 /> Share replay
              </Button>
            )}
            <Button variant="secondary" asChild>
              <Link to="/online">Leave</Link>
            </Button>
          </div>
        )}
      </Dialog>
      <WhatIfDialog open={dialog === 'what-if' && found.length > 0} onClose={() => setDialog(null)} view={view} found={found} me={seat} />
    </main>
  );
}
