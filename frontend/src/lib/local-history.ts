import type { SavedGame } from '@/types';
import type { StoredGame } from '@/lib/games';
import { accounts, gameToken } from '@/lib/accounts';

/**
 * Finished games against bots, for the history of someone who is signed in.
 * They wait here until the server has them. It plays every one of them again to
 * check it.
 */

const KEY = 'flip7:to-report';
const MOST = 50;
const FIRST_WAIT = 30_000;
const LONGEST_WAIT = 3_600_000;

interface Submission {
  schema: 1;
  client_game_id: string;
  rules_rev: number;
  engine_build: string;
  started_at: string;
  ended_at: string;
  human_seat: number;
  record: {
    seed: SavedGame['seed'];
    /** Left out for the standard ones. */
    rules?: string;
    seats: { name: string; bot?: string }[];
    actions: SavedGame['actions'];
  };
}

interface Waiting {
  submission: Submission;
  /** Whose game it is. Nobody else signed in here may hand it in. */
  account: string;
  tries: number;
  next: number;
}

function load(): Waiting[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Waiting[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function store(list: Waiting[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MOST)));
  } catch {
    // Full or blocked: the game is not reported.
  }
}

/** `null` for a game that does not count: several people, or a stacked deck. */
export function submissionFor(game: StoredGame): Submission | null {
  const { record, seats } = game;
  const people = seats.flatMap((seat, i) => (seat.bot ? [] : [i]));
  if (people.length !== 1 || !game.winners.length || record.scripted) return null;
  return {
    schema: 1,
    client_game_id: game.id,
    rules_rev: record.rules_rev,
    engine_build: 'web',
    started_at: new Date(game.created).toISOString(),
    ended_at: new Date(game.updated).toISOString(),
    human_seat: people[0]!,
    record: {
      seed: record.seed,
      ...(record.rules_name !== 'Standard' && { rules: record.rules_name }),
      seats: seats.map(({ name, bot }) => (bot ? { name, bot } : { name })),
      actions: record.actions,
    },
  };
}

/** Hand in a game that just ended, if someone with an account played it. */
export function reportGame(game: StoredGame): void {
  const account = accounts?.getState().account;
  if (account?.kind !== 'full') return;
  const submission = submissionFor(game);
  const list = load();
  if (!submission || list.some((w) => w.submission.client_game_id === game.id)) return;
  store([...list, { submission, account: account.id, tries: 0, next: 0 }]);
  void flushReports();
}

async function send(submission: Submission): Promise<'done' | 'later'> {
  try {
    for (const fresh of [false, true]) {
      const token = await gameToken(fresh);
      if (!token) return 'later';
      const { ok, status } = await fetch('/api/history/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(submission),
      });
      // Recorded, or it never will be.
      if (ok || status === 409 || status === 413 || status === 422) return 'done';
      if (status !== 401) return 'later';
    }
  } catch {
    // Offline, or signed out meanwhile.
  }
  return 'later';
}

let flushing: Promise<void> | undefined;

/** Send whatever is due. */
export function flushReports(now = Date.now()): Promise<void> {
  flushing ??= (async () => {
    const account = accounts?.getState().account?.id;
    for (const due of load().filter((w) => w.account === account && w.next <= now)) {
      const id = due.submission.client_game_id;
      const result = await send(due.submission);
      const tries = due.tries + 1;
      const next = now + Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** due.tries);
      store(
        result === 'done'
          ? load().filter((w) => w.submission.client_game_id !== id)
          : load().map((w) => (w.submission.client_game_id === id ? { ...w, tries, next } : w)),
      );
    }
  })().finally(() => {
    flushing = undefined;
  });
  return flushing;
}
