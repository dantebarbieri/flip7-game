import init, * as wasm from '../../pkg/flip7_wasm.js';
import type {
  BotDescription,
  CardCode,
  Exploration,
  GameEvent,
  GameStats,
  GameView,
  LineStatus,
  PlayerAction,
  ReplayInfo,
  SavedGame,
  ScoreBreakdown,
  Step,
} from '@/types';

/** The Rust engine, typed. Call {@link loadEngine} first. */

let loading: Promise<void> | undefined;

/** `source` is for tests, which have no server to fetch from. */
export function loadEngine(source?: BufferSource): Promise<void> {
  loading ??= init(source ? { module_or_path: source } : undefined).then(
    () => undefined,
    (error: unknown) => {
      // Let the next attempt start over.
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

function answer<T>(json: string): T {
  const value = JSON.parse(json) as T | { error: string };
  if (value && typeof value === 'object' && 'error' in value) throw new Error(value.error);
  return value as T;
}

export interface NewGame {
  names: string[];
  seed: SavedGame['seed'];
  rules?: string;
  scripted?: { top: CardCode[]; dealer: number };
  odds?: boolean;
}

export interface SimulationRange {
  strategies: string[];
  seed: number;
  from: number;
  count?: number;
}

export const engine = {
  review: (saved: SavedGame) => answer<SeatReview[]>(wasm.review_game(JSON.stringify(saved))),
  createGame: (config: NewGame) =>
    answer<{ id: number; action: null; events: GameEvent[]; view: GameView }>(wasm.create_game(JSON.stringify(config))),
  applyAction: (id: number, action: PlayerAction, odds: boolean) =>
    answer<Step>(wasm.apply_action(id, JSON.stringify(action), odds)),
  botAction: (id: number, bot: string) => answer<PlayerAction>(wasm.bot_action(id, bot)),
  view: (id: number, odds: boolean) => answer<GameView>(wasm.get_view(id, odds)),
  save: (id: number) => answer<SavedGame>(wasm.save_game(id)),
  load: (saved: SavedGame, odds: boolean) =>
    answer<{ id: number; view: GameView; same_rules: boolean; same_state: boolean | null }>(
      wasm.load_game(JSON.stringify(saved), odds),
    ),
  freeGame: (id: number) => wasm.free_game(id),
  openReplay: (saved: SavedGame) => answer<ReplayInfo>(wasm.open_replay(JSON.stringify(saved))),
  replayStep: (id: number, index: number) => answer<Step>(wasm.replay_step(id, index)),
  freeReplay: (id: number) => wasm.free_replay(id),
  /** Time the server allows for showing events. */
  eventsMs: (events: GameEvent[]) => answer<number>(wasm.events_ms(JSON.stringify(events))),
  simulate: (range: SimulationRange) => answer<GameStats[]>(wasm.simulate(JSON.stringify(range))),
  simulatedGame: (range: SimulationRange) => answer<SavedGame>(wasm.simulated_game(JSON.stringify(range))),
  winIntervals: (wins: number[], games: number) => answer<[number, number][]>(wasm.win_intervals(JSON.stringify(wins), games)),
  bots: () => answer<BotDescription[]>(wasm.get_strategies()),
  score: (line: { cards: CardCode[]; status: LineStatus }) => answer<ScoreBreakdown>(wasm.score_line(JSON.stringify(line))),
  explore: (cards: CardCode[]) => answer<Exploration>(wasm.explore_line(JSON.stringify(cards))),
};

export interface SeatReview {
  choices: {
    grade: 'Brilliant' | 'Great' | 'Best' | 'Close' | 'Inaccuracy' | 'Mistake' | 'Blunder';
    step: number;
    round: number;
    card: 'freeze' | 'second' | 'flip3' | null;
    points: number;
    risk: number;
    played: PlayerAction;
    grandmaster: PlayerAction | null;
    alternatives: [PlayerAction, number][];
    gap: number;
    clear: boolean;
  }[];
  hits: number;
  expected_busts: number;
  busts: number;
  estimate: [number, number, number] | null;
}

/** A seed that survives a trip through JSON. */
export function randomSeed(): number {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return (high! & 0x1fffff) * 2 ** 32 + low!;
}
