import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import type { ReplayInfo, SavedGame } from '@/types';
import GameTable from '@/components/game-table';
import ScoreTable from '@/components/score-table';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { Select } from '@/components/ui/field';
import { useChoreography } from '@/hooks/use-choreography';
import { PACE } from '@/hooks/use-local-game';
import { useStillness } from '@/hooks/use-reduced-motion';
import { useSettings } from '@/hooks/use-settings';
import { BRISK, STILL, scaleTempo } from '@/lib/choreography';
import { engine } from '@/lib/engine';
import { findGame, type StoredGame } from '@/lib/games';

type Pace = keyof typeof PACE;

function Player({ replay, warning }: { replay: ReplayInfo; warning?: string }) {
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
  const [me, setMe] = useState(0);
  const [scores, setScores] = useState(false);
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
    <div className="space-y-1.5">
      <input
        type="range"
        min={0}
        max={last}
        value={at}
        aria-label="Position in the game"
        aria-valuetext={`Move ${at} of ${last}, round ${round + 1}`}
        className="block h-6 w-full accent-(--ring)"
        onChange={(e) => {
          setAuto(false);
          jump(Number(e.target.value));
        }}
      />
      <div className="flex items-center gap-1.5">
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
          className="ml-auto text-sm"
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
        <Select aria-label="Speed" className="text-sm" value={pace} onChange={(e) => setPace(e.target.value as Pace)}>
          <option value="relaxed">Slow</option>
          <option value="normal">Normal</option>
          <option value="fast">Fast</option>
        </Select>
      </div>
      <p className="h-5 truncate text-center text-xs font-semibold text-muted-foreground tabular-nums">
        {over ? `${replay.winners.map((w) => replay.names[w]).join(' and ')} won` : `Move ${at} of ${last}`}
      </p>
    </div>
  );

  return (
    <main className="mx-auto flex h-[calc(100dvh-3rem)] max-w-[1400px] flex-col gap-1.5 px-2 pt-1 pb-2 lg:px-5">
      <h1 className="sr-only">Replay</h1>
      <div className="flex h-10 shrink-0 items-center gap-1">
        <Button variant="ghost" size="icon" aria-label="Back" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}>
          <ArrowLeft />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setScores(true)}>
          Scores
        </Button>
        <label className="ml-auto flex items-center gap-1.5 text-sm">
          Seat
          <Select className="h-9 text-sm" value={me} onChange={(e) => setMe(Number(e.target.value))}>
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
      <div className="min-h-0 flex-1">
        <GameTable state={table.state} me={me} message={table.message} footer={footer} />
      </div>
      <Dialog open={scores} onOpenChange={setScores} title="Final scores">
        <ScoreTable names={replay.names} rounds={replay.rounds.flatMap((r) => r.result ?? [])} winners={replay.winners} />
      </Dialog>
    </main>
  );
}

/** A stored game by ID, or a simulated one: `?bots=Racer,Banker&seed=7&game=3`. */
function findRecord(ref: string | undefined, params: URLSearchParams, passed?: StoredGame): SavedGame {
  if (ref) {
    const game = findGame(ref) ?? (passed?.id === ref ? passed : undefined);
    if (!game) throw new Error('It is not saved in this browser.');
    return game.record;
  }
  const strategies = params.get('bots')?.split(',') ?? [];
  const seed = Number(params.get('seed'));
  const from = Number(params.get('game') ?? 0);
  if (![seed, from, seed + from].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error('The link is not complete.');
  return engine.simulatedGame({ strategies, seed, from });
}

export default function ReplayRoute() {
  const { ref } = useParams();
  const [params] = useSearchParams();
  const passed = (useLocation().state as { game?: StoredGame } | null)?.game;
  const [replay, setReplay] = useState<ReplayInfo>();
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    let opened: ReplayInfo;
    try {
      opened = engine.openReplay(findRecord(ref, params, passed));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setReplay(opened);
    return () => {
      setReplay(undefined);
      engine.freeReplay(opened.id);
    };
  }, [ref, params]);

  if (error) {
    return (
      <main className="space-y-4 p-8 text-center">
        <h1 className="font-display text-xl">This replay cannot be opened</h1>
        <p className="text-muted-foreground">{error}</p>
        <Button asChild>
          <Link to="/">Back</Link>
        </Button>
      </main>
    );
  }
  if (!replay) return null;
  const doubtful = replay.same_state === false || !replay.same_rules;
  return (
    <Player
      key={replay.id}
      replay={replay}
      warning={doubtful ? 'Saved by a different version of the rules engine. It may not match what happened.' : undefined}
    />
  );
}
