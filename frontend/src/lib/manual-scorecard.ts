/**
 * Scores for a game played with real cards. Nothing here is dealt by the engine:
 * people type what they counted, so a manual game has no replay.
 */

export const TARGET = 200;
export const FLIP7_BONUS = 15;
export const MOST_PLAYERS = 18;
const KEY = 'flip7:manual-games';

export interface ManualPlayer {
  seatId: string;
  name: string;
}

/** What one player did in one round. `points` is the card total before the bonus. */
export interface ManualEntry {
  cards?: number[];
  points: number | null;
  bust: boolean;
  flip7: boolean;
  /** Out through a Freeze, with the points kept. Optional: not everyone keeps track of it. */
  frozen?: boolean;
}

export interface ManualRound {
  /** The final score of each seat for the round, bonus included. */
  scores: Record<string, number>;
  entries: Record<string, ManualEntry>;
}

export interface ManualResult {
  totals: Record<string, number>;
  winners: string[];
}

export interface ManualGame {
  version: 1;
  kind: 'manual';
  game: 'flip7';
  id: string;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
  players: ManualPlayer[];
  rounds: ManualRound[];
  result: ManualResult | null;
  /** Set once the sheet is saved to an account. Older sheets do not have it. */
  account?: SavedToAccount;
}

export interface SavedToAccount {
  accountId: string;
  /** The game in that account's history. */
  historyId: string;
  recorderSeat: string | null;
  /** The sheet's `updatedAt` when it was last saved there. */
  syncedAt: string;
}

export const emptyEntry = (): ManualEntry => ({ points: null, bust: false, flip7: false });

// Public sheets keep numbers and discard free text. These IDs are append-only.
export const cardLabels = [...Array.from({ length: 13 }, (_, i) => String(i)), 'x2', '+2', '+4', '+6', '+8', '+10', 'second', 'freeze', 'flip3'];

const uuid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

export function newManualGame(names: string[], now = new Date()): ManualGame {
  const players = names.map((name, i) => ({ seatId: `s${i + 1}`, name: name.trim() || `Player ${i + 1}` }));
  const at = now.toISOString();
  return { version: 1, kind: 'manual', game: 'flip7', id: uuid(), startedAt: at, finishedAt: null, updatedAt: at, players, rounds: [], result: null };
}

/** The score an entry is worth, or null while nothing has been typed. */
export function entryScore(entry: ManualEntry | undefined): number | null {
  if (!entry) return null;
  if (entry.bust) return 0;
  if (entry.points === null) return entry.flip7 ? FLIP7_BONUS : null;
  return Math.max(0, Math.floor(entry.points)) + (entry.flip7 ? FLIP7_BONUS : 0);
}

export const roundComplete = (game: ManualGame, round: ManualRound) => game.players.every((p) => entryScore(round.entries[p.seatId]) !== null);

export function totals(game: ManualGame, upTo = game.rounds.length): Record<string, number> {
  const sum: Record<string, number> = Object.fromEntries(game.players.map((p) => [p.seatId, 0]));
  for (const round of game.rounds.slice(0, upTo)) for (const p of game.players) sum[p.seatId]! += round.scores[p.seatId] ?? 0;
  return sum;
}

export function leaders(game: ManualGame): string[] {
  const sum = totals(game);
  const top = Math.max(...Object.values(sum));
  return top > 0 ? game.players.filter((p) => sum[p.seatId] === top).map((p) => p.seatId) : [];
}

/**
 * The game ends after the first complete round in which someone has 200 or
 * more, as long as one player is alone at the top. A tie at the top plays on.
 */
export function findResult(game: ManualGame): { result: ManualResult; rounds: number } | null {
  for (let n = 1; n <= game.rounds.length; n++) {
    if (!roundComplete(game, game.rounds[n - 1]!)) return null;
    const sum = totals(game, n);
    const top = Math.max(...Object.values(sum));
    if (top < TARGET) continue;
    const winners = game.players.filter((p) => sum[p.seatId] === top).map((p) => p.seatId);
    if (winners.length === 1) return { result: { totals: sum, winners }, rounds: n };
  }
  return null;
}

/** Recomputes scores and the result after any change. */
export function settle(game: ManualGame, now = new Date()): ManualGame {
  const rounds = game.rounds.map((round) => ({
    ...round,
    scores: Object.fromEntries(game.players.map((p) => [p.seatId, entryScore(round.entries[p.seatId]) ?? 0])),
  }));
  const next = { ...game, rounds, updatedAt: now.toISOString() };
  const found = findResult(next);
  return {
    ...next,
    result: found?.result ?? null,
    finishedAt: found ? (game.finishedAt ?? now.toISOString()) : null,
  };
}

export function setEntry(game: ManualGame, round: number, seatId: string, part: Partial<ManualEntry>, now = new Date()): ManualGame {
  const rounds = [...game.rounds];
  while (rounds.length <= round) rounds.push({ scores: {}, entries: {} });
  const old = rounds[round]!.entries[seatId] ?? emptyEntry();
  const entry = { ...old, ...part };
  if (!part.cards) delete entry.cards;
  if (entry.points !== null) entry.points = Number.isFinite(entry.points) ? Math.max(0, Math.floor(entry.points)) : null;
  // A bust scores nothing, and cannot be a Flip 7.
  if (part.bust) entry.flip7 = false;
  if (part.flip7) entry.bust = false;
  // A line ends in one way only.
  if (part.frozen) entry.bust = entry.flip7 = false;
  if (part.bust || part.flip7) delete entry.frozen;
  if (!entry.frozen) delete entry.frozen;
  const entries = { ...rounds[round]!.entries, [seatId]: entry };
  // A Flip 7 ends the round at once, so only one player can have it.
  if (part.flip7) {
    for (const [seat, other] of Object.entries(entries)) {
      if (seat !== seatId && other.flip7) entries[seat] = { ...other, flip7: false, cards: undefined };
    }
  }
  rounds[round] = { ...rounds[round]!, entries };
  return settle({ ...game, rounds }, now);
}

export function deleteRound(game: ManualGame, round: number, now = new Date()): ManualGame {
  return settle({ ...game, rounds: game.rounds.filter((_, i) => i !== round) }, now);
}

/** Rounds after the last complete one, plus one blank to type into while the game is on. */
export function shownRounds(game: ManualGame): number {
  const filled = game.rounds.length;
  const last = game.rounds[filled - 1];
  return game.result || (last && !roundComplete(game, last)) ? Math.max(filled, 1) : filled + 1;
}

function isManualGame(value: unknown): value is ManualGame {
  const g = value as ManualGame;
  return !!g && g.version === 1 && g.kind === 'manual' && g.game === 'flip7' && typeof g.id === 'string' && Array.isArray(g.players) && Array.isArray(g.rounds);
}

export function listManualGames(): ManualGame[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(all) ? all.filter(isManualGame).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
  } catch {
    return [];
  }
}

const write = (games: ManualGame[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(games));
  } catch {
    // Full or blocked storage: the game lives on in memory until the page closes.
  }
};

export const loadManualGame = (id: string) => listManualGames().find((g) => g.id === id);
export const saveManualGame = (game: ManualGame) => write([game, ...listManualGames().filter((g) => g.id !== game.id)]);
export const removeManualGame = (id: string) => write(listManualGames().filter((g) => g.id !== id));
