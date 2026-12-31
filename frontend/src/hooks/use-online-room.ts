import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameView, PlayerAction, RoundResult } from '@/types';
import { accountToken } from '@/lib/accounts';
import { Connection, UNCHECKED, socketUrl, type Status } from '@/lib/connection';
import { BRISK, NORMAL, STILL, extendLog, scaleTempo, type LogEntry, type Tempo } from '@/lib/choreography';
import { asSeenBy, type Clock, type ClientMessage, type OnlineStep, type RoomState, type ServerMessage, type Session } from '@/lib/online';
import { beforeDeal, fromView, type TableState } from '@/lib/table-state';
import { useChoreography } from '@/hooks/use-choreography';
import { useStillness } from '@/hooks/use-reduced-motion';
import { PACE } from '@/hooks/use-local-game';
import type { Speed } from '@/hooks/use-settings';

/** With this many steps waiting the page jumps ahead to the last one. */
const MOST_BEHIND = 3;

export interface OnlineGame {
  view: GameView;
  rounds: RoundResult[];
  log: LogEntry[];
  /** Seats that are ready for the next round. */
  ready: number[];
}

/** A clock that ends at a time rather than after one. */
export interface Deadline {
  at: number;
  limit: number;
}

const deadlineOf = (clock: Clock | null): Deadline | null =>
  clock && { at: performance.now() + clock.left_ms, limit: clock.limit_ms };

const EMPTY: GameView = {
  rules_name: '',
  target_score: 200,
  names: [],
  round_number: 1,
  dealer: 0,
  turn: null,
  action_needed: { type: 'HitOrStay', player: 0, can_stay: false },
  players: [],
  stack: [],
  deck_size: 94,
  discard_size: 0,
  action_count: 0,
};

/** One table on the server, as seen from one seat or from behind them. */
export function useOnlineRoom(code: string, session: Session, speed: Speed) {
  const still = useStillness();
  const table = useChoreography(EMPTY, NORMAL);
  const { play, finish, reset, playing } = table;
  const [status, setStatus] = useState<Status>('connecting');
  const [unchecked, setUnchecked] = useState(false);
  const [ended, setEnded] = useState<{ why?: number; reason?: string }>();
  const [member, setMember] = useState<number>();
  const [room, setRoom] = useState<RoomState>();
  const [game, setGame] = useState<OnlineGame>();
  const [deadline, setDeadline] = useState<Deadline | null>(null);
  /** Something to tell this person, once. */
  const [notice, setNotice] = useState<{ text: string; bad: boolean }>();
  const [pending, setPending] = useState(false);
  const [queue, setQueue] = useState<OnlineStep[]>([]);
  const [attempt, setAttempt] = useState(0);
  const connection = useRef<Connection>(undefined);
  /** The connection's callbacks need these without waiting for a render. */
  const seat = useRef<number | undefined>(undefined);
  const who = useRef<number | undefined>(undefined);
  const count = useRef(-1);
  const waiting = useRef<ClientMessage>(undefined);
  const again = useRef<ReturnType<typeof setTimeout>>(undefined);
  const kicked = useRef<string>(undefined);

  const settle = useCallback(() => {
    clearTimeout(again.current);
    waiting.current = undefined;
    setPending(false);
  }, []);

  const receive = useCallback(
    (message: ServerMessage) => {
      switch (message.type) {
        case 'Welcome':
          who.current = message.member;
          setMember(message.member);
          return;
        case 'RoomState': {
          const { state } = message;
          const at = state.seats.findIndex((s) => s.member !== null && s.member === who.current);
          seat.current = at < 0 ? undefined : at;
          setRoom(state);
          if (state.phase === 'lobby') {
            count.current = -1;
            setGame(undefined);
            setDeadline(null);
            setQueue([]);
            settle();
          }
          return;
        }
        case 'Sync': {
          const view = asSeenBy(message.view, seat.current);
          count.current = view.action_count;
          setQueue([]);
          setGame((old) => ({ view, rounds: message.rounds, ready: message.ready, log: old?.log ?? [] }));
          setDeadline(deadlineOf(message.clock));
          reset(view);
          settle();
          return;
        }
        case 'Step': {
          const view = asSeenBy(message.view, seat.current);
          // A sync that overtook this step already covered it.
          if (message.action && view.action_count <= count.current) return;
          count.current = view.action_count;
          const step = { ...message, view };
          setGame((old) => {
            const kept = step.action ? old : undefined;
            const results = step.events.flatMap((e) => (e.type === 'round_ended' ? [e.result] : []));
            return { view, ready: [], rounds: [...(kept?.rounds ?? []), ...results], log: extendLog(kept?.log ?? [], step) };
          });
          setDeadline(deadlineOf(message.clock));
          setQueue((old) => (step.action ? [...old, step] : [step]));
          if (step.by === 'timeout' && step.seat === seat.current) {
            const did = step.action?.type;
            setNotice({
              text: `Your time ran out, so ${did === 'Stay' ? 'you stayed' : did === 'Hit' ? 'you took a card' : 'the card went to someone'}.`,
              bad: false,
            });
          }
          settle();
          return;
        }
        case 'Ready':
          setGame((old) => old && { ...old, ready: message.seats });
          return;
        case 'Clock':
          setDeadline(deadlineOf(message.clock));
          return;
        case 'Paused': {
          // Nothing was done. The server says when to ask again.
          const last = waiting.current;
          clearTimeout(again.current);
          if (last) again.current = setTimeout(() => connection.current?.send(last), message.retry_after_ms);
          return;
        }
        case 'Error':
          settle();
          // A click that crossed with someone's timeout says enough by itself.
          if (message.code !== 'stale_action') setNotice({ text: message.message, bad: true });
          return;
        case 'Kicked':
          kicked.current = message.reason;
          return;
        case 'Pong':
      }
    },
    [reset, settle],
  );

  useEffect(() => {
    setStatus('connecting');
    setEnded(undefined);
    kicked.current = undefined;
    const made = new Connection(socketUrl(code), session, accountToken, {
      message: receive,
      status: (next, why) => {
        setStatus(next);
        setUnchecked(why === UNCHECKED);
        if (next !== 'open') settle();
        if (next === 'closed') setEnded({ why, reason: kicked.current });
      },
    });
    connection.current = made;
    return () => {
      made.stop();
      clearTimeout(again.current);
    };
  }, [attempt, code, receive, session, settle]);

  // Show what happened, one step after another, and never fall far behind.
  useEffect(() => {
    if (playing || !queue.length) return;
    const first = queue[0]!;
    if (queue.length > MOST_BEHIND || speed === 'instant' || document.visibilityState === 'hidden') {
      setQueue([]);
      if (!first.action) reset(first.view);
      finish(first.action ? queue : queue.slice(1));
      return;
    }
    setQueue(queue.slice(1));
    const own = first.seat !== null && first.seat === seat.current;
    const factor = PACE[speed].factor * (queue.length > 1 ? 0.5 : 1);
    let tempo: Tempo = own && queue.length === 1 ? NORMAL : scaleTempo(BRISK, factor);
    if (still) tempo = scaleTempo(STILL, Math.min(1, factor));
    if (!first.action || first.action.type === 'ContinueToNextRound') tempo = scaleTempo(tempo, 0.7);
    const from: TableState | undefined = first.action ? undefined : beforeDeal(first.view);
    play(first, { tempo, from });
  }, [finish, play, playing, queue, reset, speed, still]);

  const send = useCallback((message: ClientMessage) => {
    setNotice(undefined);
    if (!connection.current?.send(message)) setNotice({ text: 'Not connected. Please try again in a moment.', bad: true });
  }, []);

  /** Send a decision, and hold further ones until there is an answer. */
  const decide = useCallback(
    (message: ClientMessage) => {
      if (waiting.current) return;
      setNotice(undefined);
      if (!connection.current?.send(message)) return;
      waiting.current = message;
      setPending(true);
    },
    [],
  );
  const act = useCallback((action: PlayerAction) => decide({ type: 'Action', index: count.current, action }), [decide]);
  const getReady = useCallback(() => send({ type: 'Ready', index: count.current }), [send]);

  const behind = playing || queue.length > 0;
  const mine = room?.seats.findIndex((s) => s.member !== null && s.member === member) ?? -1;
  return {
    status,
    /** The server cannot check the account right now. It is asked again. */
    unchecked,
    ended,
    /** Connect again after it ended, for example to take the seat back. */
    reconnect: useCallback(() => setAttempt((n) => n + 1), []),
    room,
    member,
    /** My seat, unless I am watching. */
    seat: mine < 0 ? undefined : mine,
    game,
    state: table.state.players.length || !game ? table.state : fromView(game.view),
    message: table.message,
    /** The page is still showing what the server already knows. */
    behind,
    deadline,
    notice,
    dismiss: useCallback(() => setNotice(undefined), []),
    /** Waiting for the server to answer a decision. */
    pending,
    send,
    act,
    getReady,
  };
}

export type OnlineRoom = ReturnType<typeof useOnlineRoom>;
