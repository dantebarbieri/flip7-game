import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameView, PlayerAction, Step } from '@/types';
import { BRISK, NORMAL, STILL, describe, scaleTempo, type Tempo } from '@/lib/choreography';
import { engine } from '@/lib/engine';
import { progressOf, storeGame, type StoredGame } from '@/lib/games';
import { beforeDeal } from '@/lib/table-state';
import { useChoreography } from '@/hooks/use-choreography';
import { useStillness } from '@/hooks/use-reduced-motion';
import type { Speed } from '@/hooks/use-settings';

/** Pause before a bot answers, and how fast its cards move. */
export const PACE: Record<Exclude<Speed, 'instant'>, { think: number; factor: number }> = {
  relaxed: { think: 800, factor: 1.4 },
  normal: { think: 350, factor: 1 },
  fast: { think: 60, factor: 0.4 },
};

/** Longest stretch of skipped bot turns before the page gets to breathe. */
const SLICE = 30;

/** A game that is open in the engine. */
export interface Session {
  id: number;
  view: GameView;
  /** The first deal, when the game is new. */
  deal?: Step;
}

export function openSession(game: StoredGame): Session {
  const { record } = game;
  if (record.actions.length > 0) return engine.load(record, game.odds);
  const { id, ...deal } = engine.createGame({ names: record.names, seed: record.seed, scripted: record.scripted, odds: game.odds });
  return { id, view: deal.view, deal };
}

export interface LogEntry {
  round: number;
  lines: string[];
}

function decider(view: GameView): number | undefined {
  const needed = view.action_needed;
  return needed.type === 'HitOrStay' || needed.type === 'ChooseTarget' ? needed.player : undefined;
}

/** Runs a stored game: takes people's decisions, plays the bots, saves every step. */
export function useLocalGame(session: Session, game: StoredGame, speed: Speed) {
  const still = useStillness();
  const table = useChoreography(session.view, NORMAL);
  const { play, finish, playing } = table;
  const { seats } = game;
  const [odds, setOdds] = useState(game.odds);
  const [view, setView] = useState(session.view);
  const [skipping, setSkipping] = useState(false);
  const [saved, setSaved] = useState(true);
  const [log, setLog] = useState<LogEntry[]>([]);
  const stored = useRef(game);

  const note = useCallback((step: Step) => {
    setLog((old) => {
      const next = [...old];
      for (const event of step.events) {
        const line = describe(event, step.view.names);
        if (event.type === 'round_started') next.push({ round: event.round_number, lines: [line] });
        else if (!next.length) next.push({ round: step.view.round_number, lines: [line] });
        else next[next.length - 1] = { ...next.at(-1)!, lines: [...next.at(-1)!.lines, line] };
      }
      return next;
    });
  }, []);

  /** Apply a decision and save, without showing anything yet. */
  const apply = useCallback(
    (action: PlayerAction): Step => {
      const step = engine.applyAction(session.id, action, odds);
      note(step);
      setView(step.view);
      return step;
    },
    [note, odds, session.id],
  );

  const save = useCallback(
    (view: GameView) => {
      stored.current = { ...stored.current, odds, updated: Date.now(), ...progressOf(view), record: engine.save(session.id) };
      setSaved(storeGame(stored.current));
    },
    [odds, session.id],
  );

  const tempoFor = useCallback(
    (seat: number | undefined): Tempo => {
      const { factor } = speed === 'instant' ? PACE.fast : PACE[speed];
      if (still) return scaleTempo(STILL, Math.min(1, factor));
      // A person's own cards keep their suspense at any speed.
      return seat === undefined || !seats[seat]!.bot ? NORMAL : scaleTempo(BRISK, factor);
    },
    [seats, speed, still],
  );

  // Deal the first cards of a new game.
  useEffect(() => {
    if (!session.deal) return;
    setLog([]);
    note(session.deal);
    play(session.deal, { from: beforeDeal(session.deal.view), tempo: scaleTempo(tempoFor(undefined), 0.7) });
    // Only when the session opens: a change of speed must not deal again.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const seat = decider(view);
  const bot = seat === undefined ? null : seats[seat]!.bot;

  const act = useCallback(
    (action: PlayerAction) => {
      if (skipping) return;
      const step = apply(action);
      save(step.view);
      play(step, { tempo: action.type === 'ContinueToNextRound' ? scaleTempo(tempoFor(undefined), 0.7) : tempoFor(seat) });
    },
    [apply, play, save, seat, skipping, tempoFor],
  );

  /** Play every bot turn at once, up to the next person's decision or the end of the round. */
  const skip = useCallback(() => {
    if (!skipping) setSkipping(true);
  }, [skipping]);

  useEffect(() => {
    if (!skipping) return;
    let timer: ReturnType<typeof setTimeout>;
    let current = view;
    const steps: Step[] = [];
    const run = () => {
      const start = performance.now();
      while (performance.now() - start < SLICE) {
        const player = decider(current);
        const name = player === undefined ? null : seats[player]!.bot;
        if (!name) {
          if (steps.length) save(current);
          finish(steps);
          setSkipping(false);
          return;
        }
        const step = apply(engine.botAction(session.id, name));
        steps.push(step);
        current = step.view;
      }
      timer = setTimeout(run);
    };
    run();
    return () => clearTimeout(timer);
    // `view` changes with every step taken here and must not start another run.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [skipping]);

  // The next bot turn.
  useEffect(() => {
    if (playing || skipping || !bot) return;
    if (speed === 'instant') {
      skip();
      return;
    }
    const timer = setTimeout(() => act(engine.botAction(session.id, bot)), PACE[speed].think);
    return () => clearTimeout(timer);
  }, [act, bot, playing, session.id, skip, skipping, speed, view]);

  const changeOdds = (on: boolean) => {
    setOdds(on);
    const next = engine.view(session.id, on);
    setView(next);
    if (!playing) table.reset(next);
    stored.current = { ...stored.current, odds: on };
    setSaved(storeGame(stored.current));
  };

  return {
    state: table.state,
    message: table.message,
    view,
    playing,
    skipping,
    /** False when the browser refused to store the game. */
    saved,
    log,
    odds,
    changeOdds,
    act,
    skip,
    stored,
  };
}
