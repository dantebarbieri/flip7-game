import type { GameEvent, GameView, PlayerAction, RoundResult, SavedGame } from '@/types';
import { SignedOut, accountToken, gameToken } from '@/lib/accounts';
import { BASE } from '@/lib/paths';

/** Talking to the server. Shapes from `messages.rs` in flip7-server. */

export type SeatKind = { kind: 'Human' } | { kind: 'Bot'; strategy: string } | { kind: 'Empty' };

export interface SeatState {
  /** `null` for bots and empty seats. */
  member: number | null;
  name: string;
  player_type: SeatKind;
  connected: boolean;
  away_secs?: number;
  /** A bot plays on for someone who left a rated game. */
  forfeited?: boolean;
}

export interface RoomState {
  room_code: string;
  phase: 'lobby' | 'in_game' | 'game_over';
  host: number;
  seats: SeatState[];
  spectators: { member: number; name: string; connected: boolean }[];
  odds: boolean;
  turn_timer_secs: number | null;
  /** Name of the rule set. */
  rules: string;
  ledger?: 'rated' | 'casual';
  queue?: 'waiting' | 'starting' | 'playing';
  last_replay_ref?: string;
  /** Members who may see that replay. Left out when anyone may. */
  replay_for?: number[];
}

export interface Clock {
  left_ms: number;
  limit_ms: number;
}

export interface OnlineStep {
  /** `null` for the first deal. */
  action: PlayerAction | null;
  seat: number | null;
  by: 'player' | 'bot' | 'timeout' | 'table';
  events: GameEvent[];
  view: GameView;
  clock: Clock | null;
}

export type ServerMessage =
  | { type: 'Welcome'; member: number }
  | { type: 'RoomState'; state: RoomState }
  | { type: 'Sync'; view: GameView; rounds: RoundResult[]; clock: Clock | null; ready: number[] }
  | ({ type: 'Step' } & OnlineStep)
  | { type: 'Ready'; seats: number[] }
  | { type: 'Clock'; clock: Clock | null }
  | { type: 'Kicked'; reason: string }
  | { type: 'Error'; code: string; message: string }
  | { type: 'Paused'; retry_after_ms: number }
  | { type: 'Pong' };

export type ClientMessage =
  | { type: 'Join'; session_token: string }
  | { type: 'Hello'; token: string }
  | { type: 'ConfigureSlot'; slot: number; bot: string | null }
  | { type: 'SetOdds'; odds: boolean }
  | { type: 'SetRules'; rules: string }
  | { type: 'SetTurnTimer'; secs: number | null }
  | { type: 'KickPlayer'; slot: number }
  | { type: 'PromoteHost'; slot: number }
  | { type: 'StartGame' }
  | { type: 'Action'; index: number; action: PlayerAction }
  | { type: 'Ready'; index: number }
  | { type: 'PlayAgain' }
  | { type: 'TakeSlot'; slot: number }
  | { type: 'BecomeSpectator' }
  | { type: 'Leave' }
  | { type: 'Ping' };

/** Why the server closed a connection for good. */
export const CLOSED = { revoked: 4401, kicked: 4403, gone: 4404, replaced: 4409 } as const;

export class ServerError extends Error {
  /** 0 when the server could not be reached. */
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The server has lost touch with accounts. That says nothing about who is signed in. */
export class Unchecked extends ServerError {
  constructor() {
    super(503, 'Your account cannot be checked right now. Please try again in a moment.');
  }
}

/** Ask the server for something. `body` makes it a POST. */
async function call<T>(path: string, token: string | null, body?: unknown, onHeaders?: (headers: Headers) => void): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(`${BASE}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ServerError(0, 'The server cannot be reached. Check your connection and try again.');
  }
  if (response.ok && response.headers.get('content-type')?.includes('json')) {
    onHeaders?.(response.headers);
    return (await response.json()) as T;
  }
  const { status } = response;
  // A proxy answers for a server that is down, or not there at all.
  if (response.ok || status === 502 || status === 504) throw new ServerError(0, 'The server is not answering. Please try again in a moment.');
  const text = await response.text().catch(() => '');
  if (status === 503) {
    if (text === 'accounts') throw new Unchecked();
    throw new ServerError(status, text === 'full' ? 'Every table is taken right now. Please try again later.' : 'The server is being updated. Please try again in a moment.');
  }
  throw new ServerError(status, text.length > 0 && text.length < 200 && !text.startsWith('<') ? text : `Something went wrong (${status}).`);
}

/** How long to wait before asking again when an account cannot be checked. */
const UNCHECKED_WAITS = [1000, 2000, 4000];

/**
 * Ask for something as whoever is signed in, or as nobody. A token that is refused
 * is replaced once, which fails when the session has ended: nobody goes on under
 * a name without having chosen to.
 */
export async function asPlayer<T>(ask: (token: string | null) => Promise<T>, token?: string | null): Promise<T> {
  let current = token === undefined ? await gameToken() : token;
  const waits = [...UNCHECKED_WAITS];
  for (let refused = false; ; ) {
    try {
      return await ask(current);
    } catch (error) {
      if (!current || !(error instanceof ServerError)) throw error;
      if (error instanceof Unchecked) {
        const wait = waits.shift();
        if (!wait) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait));
        // The key of the old one may be gone for good.
        current = await accountToken(true).catch((e: unknown) => {
          throw e instanceof SignedOut ? e : error;
        });
      } else {
        if (error.status !== 401 || refused) throw error;
        refused = true;
        current = await accountToken(true);
      }
    }
  }
}

export interface RoomInfo {
  room_code: string;
  phase: RoomState['phase'];
  players: number;
  seats: number;
}

export interface MyRoom {
  room_code: string;
  phase: RoomState['phase'];
  names: string[];
  your_turn: boolean;
}

export interface Meta {
  bots: string[];
  accounts?: { public_url: string; rated_pool: string; casual_pool: string; variant: string; rules_version: string };
}

export interface ReplayBundle {
  ownSeat?: number;
  replay_format: number;
  state_hash: string;
  /** `bot` also for one that took over a seat. */
  seats?: { name: string; bot?: string; forfeited?: boolean }[];
  history: SavedGame;
}

/** The public copy of a replay, from `shared.rs`. Names of other people are made up. */
export interface SharedReplay extends ReplayBundle {
  /** The seat of whoever made the link. */
  shared_by: number;
  seats: NonNullable<ReplayBundle['seats']>;
}

export const api = {
  create: (name: string, token: string | null) =>
    call<{ room_code: string; session_token: string }>('/rooms', token, { player_name: name }),
  info: (code: string) => call<RoomInfo>(`/rooms/${code}`, null),
  join: (code: string, name: string, token: string | null) =>
    call<{ session_token: string }>(`/rooms/${code}/join`, token, { player_name: name }),
  spectate: (code: string, name: string, token: string | null) =>
    call<{ session_token: string }>(`/rooms/${code}/spectate`, token, { player_name: name }),
  /** Where a party is. 404 while it has no table. */
  party: (id: string) => call<RoomInfo>(`/party/${encodeURIComponent(id)}`, null),
  joinParty: (id: string, name: string, token: string | null) =>
    call<{ room_code: string; session_token: string; created: boolean }>(`/party/${encodeURIComponent(id)}`, token, { player_name: name }),
  myRooms: (token: string) => call<MyRoom[]>('/me/rooms', token),
  meta: () => call<Meta>('/meta', null),
  shared: (token: string) => call<SharedReplay>(`/shared/${encodeURIComponent(token)}`, null),
  replay: async (ref: string, token: string | null) => {
    let ownSeat: number | undefined;
    const bundle = await call<ReplayBundle>(`/replays/${ref}`, token, undefined, (headers) => {
      const seat = headers.get('x-flip7-seat');
      if (seat != null) ownSeat = Number(seat);
    });
    return { ...bundle, ownSeat };
  },
};

/** The server's record of a finished game, as one this app can play back. */
export function replayRecord(bundle: ReplayBundle): SavedGame {
  if (bundle.replay_format !== 1 || !bundle.history) {
    throw new Error('It was recorded by a newer version of the app. Reload the page and try again.');
  }
  const { rules_rev, rules_name, seed, scripted, names, actions } = bundle.history;
  return { rules_rev, rules_name, seed, scripted, names, actions, state_hash: bundle.state_hash };
}

/** The bot in each seat, and the seats where one played for a person who left. */
export function replaySeats({ seats }: ReplayBundle): { bots?: (string | null)[]; left?: number[] } {
  return { bots: seats?.map((seat) => seat.bot ?? null), left: seats?.flatMap((seat, i) => (seat.forfeited ? [i] : [])) };
}

/** The last game's replay, if this member may see it: one with accounts in it is only for them. */
export function replayFor({ last_replay_ref, replay_for }: RoomState, member: number | undefined): string | undefined {
  return !replay_for || (member !== undefined && replay_for.includes(member)) ? last_replay_ref : undefined;
}

/** What people type, or paste, for a table: its code or its whole address. */
export function parseCode(text: string): string | null {
  const last = text.trim().replace(/\/+$/, '').split('/').at(-1)!.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z2-9]{6}$/.test(last) ? last : null;
}

/* Seats taken in this browser, so that closing the page does not lose one. */

export interface Session {
  token: string;
  /** Account the seat belongs to. */
  account: string | null;
  /** For a seat taken through a party link: the way back, and when it was taken. */
  party?: { link: string; since: number };
}

const SESSIONS = 'flip7:tables';
const NAME = 'flip7:name';
/** As on the server. */
export const LONGEST_NAME = 20;
const MOST_SESSIONS = 20;

function sessions(): [string, Session][] {
  try {
    const stored = JSON.parse(localStorage.getItem(SESSIONS) ?? '[]') as [string, Session][];
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

export function sessionFor(code: string): Session | undefined {
  return sessions().find(([c]) => c === code)?.[1];
}

/** `undefined` forgets it. */
export function rememberSession(code: string, session: Session | undefined): void {
  const others = sessions().filter(([c]) => c !== code);
  const all = session ? [[code, session] as const, ...others] : others;
  try {
    localStorage.setItem(SESSIONS, JSON.stringify(all.slice(0, MOST_SESSIONS)));
  } catch {
    // The seat lasts as long as the page.
  }
}

/** The name in a party link, `#name=Mom`, which anyone may have written. */
export function nameFromLink(hash: string): string {
  const name = new URLSearchParams(hash.replace(/^#/, '')).get('name') ?? '';
  return [...name.trim()].slice(0, LONGEST_NAME).join('').trim();
}

export function lastName(): string {
  try {
    return localStorage.getItem(NAME) ?? '';
  } catch {
    return '';
  }
}

export function rememberName(name: string): void {
  try {
    localStorage.setItem(NAME, name);
  } catch {
    // Typed again next time.
  }
}

/**
 * The table as seen from `me`: my name is "You", as in games on one device.
 * Someone who calls themselves that gets another name.
 */
export function asSeenBy<T extends { names: string[] }>(view: T, me: number | undefined): T {
  if (me === undefined) return view;
  const names = view.names.map((name, i) => (i === me ? 'You' : name.toLowerCase() === 'you' ? `"${name}"` : name));
  return { ...view, names };
}
