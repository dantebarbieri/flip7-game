import type { SavedGame } from '@/types';
import type { StoredGame } from '@/lib/games';
import { accounts, gameToken, type Account } from '@/lib/accounts';
import { BASE } from '@/lib/paths';

/**
 * Finished games against bots, for the history of someone with an account. They
 * wait here until that account is connected and the server has them. It plays
 * every one of them again to check it.
 */

const KEY = 'flip7:to-report';
const OWNER_KEY = 'flip7:history-owner';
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
  /**
   * Whose game it is. Nobody else signed in here may hand it in. `null` until
   * someone with a full account says it is theirs.
   */
  account: string | null;
  tries: number;
  next: number;
}

const listeners = new Set<() => void>();

/** Hear about games that start or stop waiting, in other tabs too. */
export function watchWaiting(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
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
  listeners.forEach((listener) => listener());
}

/** Whose history a game is waiting for: `null` for nobody's yet, `undefined` when it is not waiting. */
export function waitingFor(id: string): string | null | undefined {
  return load().find((w) => w.submission.client_game_id === id)?.account;
}

/** How many games are nobody's yet. */
export function unclaimedCount(): number {
  return load().filter((w) => w.account === null).length;
}

/** Add the unclaimed games to this account's history, and send them. */
export function claimGames(account: string): void {
  store(load().map((w) => ({ ...w, account: w.account ?? account })));
  void flushReports(true);
}

export function dropUnclaimed(): void {
  store(load().filter((w) => w.account !== null));
}

/** The full account that was last connected in this browser. */
function lastOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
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

/** Hand in a game that just ended, or keep it until an account connects. */
export function reportGame(game: StoredGame): void {
  if (!accounts) return;
  const { account, status } = accounts.getState();
  const full = account?.kind === 'full';
  // Guests have no history.
  if (account && !full && status === 'ready') return;
  const nobody = !account && status === 'ready';
  const submission = submissionFor(game);
  const list = load();
  if (!submission || list.some((w) => w.submission.client_game_id === game.id)) return;
  store([...list, { submission, account: full ? account.id : nobody ? null : lastOwner(), tries: 0, next: 0 }]);
  void flushReports();
}

/**
 * An account has connected, for the first time or again, or it is certain that
 * nobody is signed in (`null`). Sends its games. It is asked about unclaimed
 * ones: on a shared device they may be someone else's.
 */
export function accountConnected(account: Pick<Account, 'id' | 'kind'> | null): void {
  const full = account?.kind === 'full';
  try {
    if (full) localStorage.setItem(OWNER_KEY, account.id);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Blocked: then no game is waiting either.
  }
  if (full) void flushReports(true);
}

async function send({ submission, account }: Waiting): Promise<'done' | 'later'> {
  try {
    for (const fresh of [false, true]) {
      const token = await gameToken(fresh);
      // Someone else may have signed in meanwhile.
      if (!token || accounts?.getState().account?.id !== account) return 'later';
      const response = await fetch(`${BASE}/api/history/local`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(submission),
      });
      const { ok, status } = response;
      if (ok && account) {
        try {
          const { local_ref } = await response.json();
          if (typeof local_ref !== 'string') return 'done';
          const refs = localRefs().filter((item) => item.id !== submission.client_game_id);
          refs.unshift({ id: submission.client_game_id, owner: account, ref: local_ref, seat: submission.human_seat });
          localStorage.setItem('flip7:history-refs', JSON.stringify(refs.slice(0, MOST)));
        } catch { /* Review sync is optional. */ }
      }
      // Recorded, or it never will be.
      if (ok || status === 409 || status === 413 || status === 422) return 'done';
      if (status !== 401) return 'later';
    }
  } catch {
    // Offline, or signed out meanwhile.
  }
  return 'later';
}

export function localRefs(): { id: string; owner: string; ref: string; seat: number }[] {
  try {
    const refs = JSON.parse(localStorage.getItem('flip7:history-refs') ?? '[]');
    if (Array.isArray(refs)) return refs.filter((item) => item?.id);
  } catch { /* Storage is optional. */ }
  return [];
}

async function sendDue(all: boolean): Promise<void> {
  const now = Date.now();
  const account = accounts?.getState().account?.id;
  if (!account) return;
  for (const due of load().filter((w) => w.account === account && (all || w.next <= now))) {
    const id = due.submission.client_game_id;
    const result = await send(due);
    const tries = due.tries + 1;
    const next = now + Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** due.tries);
    store(
      result === 'done'
        ? load().filter((w) => w.submission.client_game_id !== id)
        : load().map((w) => (w.submission.client_game_id === id ? { ...w, tries, next } : w)),
    );
  }
}

let flushing: Promise<void> | undefined;
let asked: { all: boolean } | undefined;

/** Send whatever is due, or `all` of it. Asked while sending, it goes over the list once more. */
export function flushReports(all = false): Promise<void> {
  asked = { all: all || !!asked?.all };
  flushing ??= (async () => {
    try {
      while (asked) {
        const { all } = asked;
        asked = undefined;
        await sendDue(all);
      }
    } finally {
      flushing = undefined;
    }
  })();
  return flushing;
}
