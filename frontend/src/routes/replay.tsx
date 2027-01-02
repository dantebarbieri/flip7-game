import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, Play, Share2 } from 'lucide-react';
import type { ReplayInfo, SavedGame } from '@/types';
import GameTable from '@/components/game-table';
import ScoreTable from '@/components/score-table';
import ReviewDialog, { type ReviewOwner } from '@/components/review';
import { localRefs } from '@/lib/local-history';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { Select } from '@/components/ui/field';
import { useChoreography } from '@/hooks/use-choreography';
import { PACE } from '@/hooks/use-local-game';
import { useShare } from '@/hooks/use-share';
import { useStillness } from '@/hooks/use-reduced-motion';
import { useSettings } from '@/hooks/use-settings';
import { useTitle } from '@/hooks/use-title';
import { BRISK, STILL, scaleTempo } from '@/lib/choreography';
import { botsNamed } from '@/lib/bots';
import { engine } from '@/lib/engine';
import AccountHeader from '@/components/online/account-header';
import { accounts, gameToken, useIdentity } from '@/lib/accounts';
import { ServerError, api, asPlayer, replayRecord, replaySeats } from '@/lib/online';
import { findGame, type StoredGame } from '@/lib/games';

type Pace = keyof typeof PACE;
/** The bot in each seat, and the seats where one played for a person who left. */
interface Bots {
  bots?: (string | null)[];
  left?: number[];
}
interface Found extends Bots {
  ownSeat?: number;
  record: SavedGame;
  /** It is from the server. */
  online?: boolean;
}

interface PlayerProps extends Bots {
  record?: SavedGame;
  owner?: ReviewOwner;
  reviewing?: boolean;
  replay: ReplayInfo;
  warning?: string;
  /** Whose place at the table to take first. */
  seat?: number;
  heading?: ReactNode;
  back?: ReactNode;
  /** More buttons for the top. */
  actions?: ReactNode;
}

export const DOUBTFUL = 'Saved by a different version of the rules engine. It may not match what happened.';
export const isDoubtful = (replay: ReplayInfo) => replay.same_state === false || !replay.same_rules;

export function Player({ replay, record, owner, reviewing, bots, left, warning, seat = 0, heading, back, actions }: PlayerProps) {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const still = useStillness();
  const [pace, setPace] = useState<Pace>(settings.speed === 'instant' ? 'fast' : settings.speed);
  const tempo = useMemo(() => (still ? STILL : scaleTempo(BRISK, PACE[pace].factor)), [pace, still]);
  const [first] = useState(() => engine.replayStep(replay.id, 0).view);
  const table = useChoreography(first, tempo);
  const { play, reset, playing } = table;
  const [at, setAt] = useState(0);
  const [auto, setAuto] = useState(false);
  const [me, setMe] = useState(seat);
  const [scores, setScores] = useState(false);
  const [review, setReview] = useState<'summary' | 'insights' | null>(reviewing ? 'summary' : null);
  const canReview = record && replay.winners.length > 0 && !isDoubtful(replay);
  const last = replay.steps - 1;

  const jump = useCallback(
    (to: number) => {
      const target = Math.max(0, Math.min(last, to));
      setAt(target);
      reset(engine.replayStep(replay.id, target).view);
    },
    [last, replay.id, reset],
  );
  const step = useCallback(() => {
    if (at >= last) return;
    setAt(at + 1);
    play(engine.replayStep(replay.id, at + 1));
  }, [at, last, play, replay.id]);

  useEffect(() => {
    if (!auto || playing) return;
    if (at >= last) {
      setAuto(false);
      return;
    }
    const timer = setTimeout(step, PACE[pace].think);
    return () => clearTimeout(timer);
  }, [at, auto, last, pace, playing, step]);

  const round = replay.rounds.findLastIndex((r) => r.start <= at);
  const over = at === last && replay.winners.length > 0;
  const footer = (
    <div className="space-y-1">
      <input
        type="range"
        min={0}
        max={last}
        value={at}
        aria-label="Position in the game"
        aria-valuetext={`Move ${at} of ${last}, round ${round + 1}`}
        className="block h-6 w-full touch-pan-y accent-(--ring) any-pointer-coarse:h-11"
        onChange={(e) => {
          setAuto(false);
          jump(Number(e.target.value));
        }}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="icon-lg"
          variant="secondary"
          aria-label="Back one move"
          disabled={at === 0}
          onClick={() => {
            setAuto(false);
            jump(at - 1);
          }}
        >
          <ChevronLeft />
        </Button>
        <Button size="icon-lg" className="w-14" aria-label={auto ? 'Pause' : 'Play'} disabled={at === last} onClick={() => setAuto(!auto)}>
          {auto ? <Pause /> : <Play />}
        </Button>
        <Button
          size="icon-lg"
          variant="secondary"
          aria-label="Forward one move"
          disabled={at === last}
          onClick={() => {
            setAuto(false);
            step();
          }}
        >
          <ChevronRight />
        </Button>
        <Select
          aria-label="Round"
          className="ml-auto min-w-0 max-w-36 flex-1 basis-20"
          value={round}
          onChange={(e) => {
            setAuto(false);
            jump(replay.rounds[Number(e.target.value)]!.start);
          }}
        >
          {replay.rounds.map((_, i) => (
            <option key={i} value={i}>
              Round {i + 1}
            </option>
          ))}
        </Select>
      </div>
      <p className="h-5 truncate text-center text-xs font-semibold text-muted-foreground tabular-nums">
        {over ? `${replay.winners.map((w) => replay.names[w]).join(' and ')} won` : `Move ${at} of ${last}`}
      </p>
    </div>
  );

  return (
    <main className="mx-auto flex h-full max-w-[1400px] flex-col gap-1.5 px-2 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] max-sm:pt-[max(0.25rem,env(safe-area-inset-top))] short:pt-[max(0.25rem,env(safe-area-inset-top))] lg:px-5">
      {heading ?? <h1 className="sr-only">Replay</h1>}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1">
        {back ?? (
          <Button variant="ghost" size="icon" aria-label="Back" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}>
            <ArrowLeft />
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => setScores(true)}>
          Scores
        </Button>
        {actions}
        {canReview && (
          <Button variant="ghost" size="sm" onClick={() => { setAuto(false); setReview('summary'); }}>Review</Button>
        )}
        <Select aria-label="Speed" className="ml-auto shrink-0" value={pace} onChange={(e) => setPace(e.target.value as Pace)}>
          <option value="relaxed">Slow</option>
          <option value="normal">Normal</option>
          <option value="fast">Fast</option>
        </Select>
        <label className="flex min-w-0 flex-1 basis-16 items-center sm:flex-none gap-1.5 text-sm">
          <span className="max-sm:sr-only">Seat</span>
          <Select className="w-full" value={me} onChange={(e) => setMe(Number(e.target.value))}>
            {replay.names.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {warning && (
        <p role="alert" className="shrink-0 text-xs font-semibold text-destructive">
          {warning}
        </p>
      )}
      {/* Petals and shaking cards must not make the page scroll. */}
      <div className="min-h-[240px] flex-1 overflow-y-clip">
        <GameTable state={table.state} me={me} bots={bots} left={left} message={table.message} footer={footer} />
      </div>
      <Dialog wide open={scores} onOpenChange={setScores} title="Final scores">
        <ScoreTable names={replay.names} bots={bots} left={left} rounds={replay.rounds.flatMap((r) => r.result ?? [])} winners={replay.winners} />
      </Dialog>
      {canReview && review && (
        <ReviewDialog record={record} owner={owner} seat={me} bots={bots} left={left} onSeat={setMe}
          position={review === 'insights' ? at : undefined}
          onClose={() => setReview(null)} onJump={(step) => { setAuto(false); setReview('insights'); jump(step - 1); }} />
      )}
    </main>
  );
}

/** A game that was played online, or handed in by someone with an account. */
async function fetchRecord(ref: string): Promise<Found> {
  const token = await gameToken();
  try {
    const bundle = await asPlayer((token) => api.replay(ref, token), token);
    return { record: replayRecord(bundle), online: true, ownSeat: bundle.ownSeat, ...replaySeats(bundle) };
  } catch (error) {
    if (!(error instanceof ServerError)) throw error;
    if (error.status === 0) throw new Error('It is not saved in this browser, and the server cannot be reached.');
    if (error.status !== 404) throw error;
    throw new Error(
      accounts && !token
        ? 'It is not saved in this browser. If you played it with an account, sign in to see it.'
        : 'It is not saved in this browser, and the server has no finished game of yours by that name.',
    );
  }
}

/**
 * A game stored here or on the server by ID, or a simulated one:
 * `?bots=Racer,Banker&seed=7&game=3`.
 */
function findRecord(ref: string | undefined, params: URLSearchParams, passed?: StoredGame): Found | Promise<Found> {
  if (ref) {
    const game = findGame(ref) ?? (passed?.id === ref ? passed : undefined);
    return game ? { record: game.record, bots: game.seats.map((seat) => seat.bot) } : fetchRecord(ref);
  }
  const strategies = params.get('bots')?.split(',') ?? [];
  const seed = Number(params.get('seed'));
  const from = Number(params.get('game') ?? 0);
  if (![seed, from, seed + from].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error('The link is not complete.');
  const record = engine.simulatedGame({ strategies, seed, from });
  return { record, bots: botsNamed(record.names) };
}

export default function ReplayRoute() {
  useTitle('Replay');
  const { ref } = useParams();
  const [params] = useSearchParams();
  const passed = (useLocation().state as { game?: StoredGame } | null)?.game;
  const [replay, setReplay] = useState<ReplayInfo>();
  const [foundGame, setFoundGame] = useState<Found>();
  const [error, setError] = useState('');
  const [online, setOnline] = useState(false);
  const { account, pending } = useIdentity();
  const share = useShare(replay && online ? ref : undefined);

  useEffect(() => {
    if (pending) return;
    setError('');
    let gone = false;
    let opened: ReplayInfo | undefined;
    (async () => {
      const found = await findRecord(ref, params, passed);
      if (gone) return;
      opened = engine.openReplay(found.record);
      setFoundGame(found);
      setOnline(!!found.online);
      setReplay(opened);
    })().catch((e) => {
      if (!gone) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      gone = true;
      setReplay(undefined);
      if (opened) engine.freeReplay(opened.id);
    };
    // Signing in may be all it takes.
  }, [ref, params, account?.id, pending]);

  if (error) {
    return (
      <main className="space-y-4 p-8 text-center">
        <h1 className="font-display text-xl">This replay cannot be opened</h1>
        <p className="text-muted-foreground">{error}</p>
        <AccountHeader />
        <Button asChild>
          <Link to="/">Back</Link>
        </Button>
      </main>
    );
  }
  if (!replay || !foundGame) return <p className="p-8 text-center text-muted-foreground">Finding the game…</p>;
  const owner = account?.kind === 'full' && ref
    ? foundGame.online
      ? foundGame.ownSeat === undefined ? undefined : { owner: account.id, ref, seat: foundGame.ownSeat }
      : localRefs().find((item) => item.id === ref && item.owner === account.id)
    : undefined;
  const requested = params.has('review') ? Number(params.get('review')) : -1;
  return (
    <Player
      key={replay.id}
      replay={replay}
      bots={foundGame.bots}
      left={foundGame.left}
      record={foundGame.record}
      owner={owner}
      seat={replay.names[requested] !== undefined ? requested : owner?.seat ?? 0}
      reviewing={params.has('review')}
      warning={isDoubtful(replay) ? DOUBTFUL : undefined}
      actions={
        share && (
          <Button variant="ghost" size="sm" aria-label="Share replay" onClick={(e) => void share(e.currentTarget)}>
            <Share2 />
            <span className="max-sm:hidden">Share replay</span>
          </Button>
        )
      }
    />
  );
}
