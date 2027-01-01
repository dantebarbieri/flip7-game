import type { GameView, SavedGame } from '@/types';
import type { RulesName } from '@/lib/rules';
import { engine, randomSeed } from '@/lib/engine';

/** Games kept in this browser, and the files they are shared as. */

export interface Seat {
  name: string;
  /** Name of the bot, or `null` for a person. */
  bot: string | null;
}

export interface StoredGame {
  id: string;
  seats: Seat[];
  odds: boolean;
  created: number;
  updated: number;
  round: number;
  totals: number[];
  /** Empty until the game is over. */
  winners: number[];
  record: SavedGame;
}

const KEY = 'flip7:games';
const FORMAT = 'flip7-game';
const VERSION = 1;
const MOST_FINISHED = 40;
const LONGEST_NAME = 14;
/** What bots are called, whoever comes first. As in `room.rs` in flip7-server. */
const FRIENDLY_NAMES = ['Mia', 'Leo', 'Zoe', 'Max', 'Eva', 'Sam', 'Ivy', 'Kai', 'Ben', 'Ana', 'Theo', 'Nia', 'Finn', 'Lily', 'Omar', 'Ruby'];

export function listGames(): StoredGame[] {
  try {
    const games = JSON.parse(localStorage.getItem(KEY) ?? '[]') as StoredGame[];
    return Array.isArray(games) ? games.sort((a, b) => b.updated - a.updated) : [];
  } catch {
    return [];
  }
}

export function findGame(id: string): StoredGame | undefined {
  return listGames().find((game) => game.id === id);
}

/** Returns false when the browser would not store it (private mode, or full). */
export function storeGame(game: StoredGame): boolean {
  let finished = 0;
  const others = listGames().filter((g) => g.id !== game.id);
  const kept = [game, ...others].filter((g) => !g.winners.length || ++finished <= MOST_FINISHED);
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
}

export function removeGame(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(listGames().filter((g) => g.id !== id)));
  } catch {
    // Nothing was stored, so there is nothing to remove.
  }
}

/** What the list shows about a game. */
export function progressOf(view: GameView): Pick<StoredGame, 'round' | 'totals' | 'winners'> {
  const { action_needed: needed } = view;
  return {
    round: view.round_number,
    totals: view.players.map((p) => p.total),
    winners: needed.type === 'GameOver' ? needed.winners : [],
  };
}

export function newGame(seats: Seat[], odds: boolean, rules: RulesName = 'Standard', seed = randomSeed()): StoredGame {
  const game = engine.createGame({ names: seats.map((s) => s.name), seed, rules });
  const record = engine.save(game.id);
  engine.freeGame(game.id);
  const now = Date.now();
  return { id: crypto.randomUUID(), seats, odds, created: now, updated: now, ...progressOf(game.view), record };
}

/** Give every seat a name, keeping doubles apart. */
export function nameSeats(seats: Seat[]): Seat[] {
  const used = new Set<string>();
  const people = seats.filter((s) => !s.bot).length;
  const named = seats.map((seat, i) => {
    const typed = seat.name.trim().slice(0, LONGEST_NAME).trim();
    // In older games bots were called after their strategy.
    if (seat.bot && (!typed || `${typed} `.startsWith(`${seat.bot} `))) return { ...seat, name: '' };
    const base = typed || (people === 1 ? 'You' : `Player ${i + 1}`);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    used.add(name.toLowerCase());
    return { ...seat, name };
  });
  // Bots choose last, so that nobody has to share.
  const free = FRIENDLY_NAMES.filter((name) => !used.has(name.toLowerCase()));
  return named.map((seat) => (seat.name ? seat : { ...seat, name: free.shift()! }));
}

export function toFile(game: StoredGame): string {
  const { id: _, ...rest } = game;
  return JSON.stringify({ format: FORMAT, version: VERSION, ...rest }, null, 1);
}

export function downloadGame(game: StoredGame): void {
  const url = URL.createObjectURL(new Blob([toFile(game)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `flip7-${new Date(game.created).toISOString().slice(0, 10)}-round-${game.round}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface Imported {
  game: StoredGame;
  /** Reasons to doubt that it plays back as it was. */
  warning?: string;
}

/** Read a saved file. The engine replays it, so a broken file throws here. */
export function fromFile(text: string): Imported {
  let file: Partial<StoredGame> & { format?: string; version?: number };
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('This is not a Flip 7 game file.');
  }
  if (file?.format !== FORMAT || !file.record) throw new Error('This is not a Flip 7 game file.');
  if (file.version !== VERSION) throw new Error('This file was made by a different version of the app and cannot be read.');
  const { record } = file;
  if (!Number.isSafeInteger(record.seed) && !/^[0-9a-f]{64}$/.test(String(record.seed))) throw new Error('This file is damaged: its seed cannot be read.');
  if (!Array.isArray(record.names) || !record.names.every((name) => typeof name === 'string')) {
    throw new Error('This file is damaged: it has no player names.');
  }

  let loaded: ReturnType<typeof engine.load>;
  try {
    loaded = engine.load(record, false);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`This game cannot be played back: ${why}.`);
  }
  const bots = new Set(engine.bots().map((bot) => bot.name));
  const seats = record.names.map((name, i) => {
    const bot = file.seats?.[i]?.bot;
    if (bot === 'Grandmaster' && (record.names.length !== 2 || record.rules_name !== 'Standard')) throw new Error('Grandmaster requires two players and Standard rules.');
    return { name, bot: typeof bot === 'string' && bots.has(bot) ? bot : null };
  });
  const now = Date.now();
  const game: StoredGame = {
    id: crypto.randomUUID(),
    seats,
    odds: file.odds === true,
    created: Number(file.created) || now,
    updated: now,
    ...progressOf(loaded.view),
    record: engine.save(loaded.id),
  };
  engine.freeGame(loaded.id);
  let warning: string | undefined;
  if (loaded.same_state === false) {
    warning = 'This game does not play back the way it was saved. It was edited, or made by a different version of the rules engine.';
  } else if (!loaded.same_rules) {
    warning = 'This game was saved by a different version of the rules engine, so it may not play back exactly as it happened.';
  }
  return { game, warning };
}
