import type { CardMotion } from '@/lib/card-motion';
import type { ActionCode, ActionNeeded, CardCode, DrawOdds, GameEvent, GameView, LineStatus, PlayerView } from '@/types';
import { kindOf } from '@/lib/cards';

/*
 * What is on screen, as opposed to what is true. The engine reports the table
 * after a decision plus the list of events that led there; this file plays the
 * events back one at a time so that they can be animated. It moves cards
 * around but decides nothing: every sequence ends on the engine's own view.
 */

/** A card with an identity, so that it can be followed from deck to line. */
export interface PlacedCard {
  id: number;
  card: CardCode;
  /** Its picture is moving, or was. Follows the card from the stage to its line. */
  motion?: CardMotion;
}

/** An action card at work: something crossing the table to its target. */
export interface Flight {
  card: ActionCode;
  target: number;
  ms: number;
}

export type Outcome = 'safe' | 'close' | 'bust' | 'save' | 'seven';

export interface StagedCard extends PlacedCard {
  player: number;
  faceUp: boolean;
  outcome: Outcome;
  /** How much is riding on it: 0 calm, 1 tense, 2 heart in mouth. */
  tension: 0 | 1 | 2;
  /** More cards to come for the same Flip Three. */
  stillToFlip: number;
}

export interface TablePlayer {
  name: string;
  cards: PlacedCard[];
  status: LineStatus;
  /** Worth of the line, from the engine. */
  score: PlayerView['score'];
  total: number;
  odds?: DrawOdds;
}

/** A card that was turned over a moment ago. */
export interface RecentCard extends PlacedCard {
  player: number;
  outcome: Outcome;
}

export const WHOLE_DECK = 94;
const RECENT = 6;

export interface TableState {
  players: TablePlayer[];
  /** The last few cards turned over, newest first. */
  recent: RecentCard[];
  staged: StagedCard | null;
  /** Drawn during a Flip Three, waiting to be played. */
  aside: (PlacedCard & { player: number })[];
  /** The latest one. A new object starts a new flight. */
  flight?: Flight;
  round: number;
  dealer: number;
  turn: number | null;
  /** `null` while cards are still moving. */
  needed: ActionNeeded | null;
  deckSize: number;
  discardSize: number;
  nextId: number;
}

export function isNumber(card: CardCode): boolean {
  return kindOf(card) === 'number';
}

const NO_SCORE: TablePlayer['score'] = { numbers: 0, multiplier: 1, plus: 0, bonus: 0, total: 0 };

/** Build the screen from scratch, for example on load. */
export function fromView(view: GameView): TableState {
  const empty: TableState = {
    players: view.names.map((name) => ({
      name,
      cards: [],
      status: 'active',
      score: NO_SCORE,
      total: 0,
    })),
    recent: [],
    staged: null,
    aside: [],
    round: view.round_number,
    dealer: view.dealer,
    turn: view.turn,
    needed: null,
    deckSize: view.deck_size,
    discardSize: view.discard_size,
    nextId: 1,
  };
  return settle(empty, view);
}

/** The table before a game's first card. */
export function beforeDeal(view: GameView): TableState {
  const state = fromView(view);
  return {
    ...state,
    needed: null,
    staged: null,
    aside: [],
    deckSize: WHOLE_DECK,
    discardSize: 0,
    players: state.players.map((p) => ({ ...p, cards: [], status: 'active', score: NO_SCORE, total: 0, odds: undefined })),
  };
}

/** Match the screen to the engine's view, keeping cards that are already there. */
export function settle(state: TableState, view: GameView): TableState {
  let nextId = state.nextId;
  const keep = <T extends PlacedCard>(cards: CardCode[], old: T[]): PlacedCard[] => {
    const pool = [...old];
    return cards.map((card) => {
      const at = pool.findIndex((c) => c.card === card);
      if (at < 0) return { id: nextId++, card };
      const { id, motion } = pool.splice(at, 1)[0]!;
      return { id, card, motion };
    });
  };
  const players = view.players.map((player, i) => ({
    name: view.names[i]!,
    cards: keep(player.cards, state.players[i]?.cards ?? []),
    status: player.status,
    score: player.score,
    total: player.total,
    odds: player.odds,
  }));
  const aside = view.stack.flatMap((frame) => {
    if (frame.type === 'deal') return [];
    const cards = frame.type === 'flip_three' ? frame.set_aside : frame.queue;
    const old = state.aside.filter((c) => c.player === frame.player);
    return keep(cards, old).map((c) => ({ ...c, player: frame.player }));
  });
  const needed = view.action_needed;
  let staged: StagedCard | null = null;
  if (needed.type === 'ChooseTarget') {
    const waiting = [state.staged, ...state.aside].find((c) => c?.card === needed.card);
    staged = {
      id: waiting?.id ?? nextId++,
      motion: waiting?.motion,
      card: needed.card,
      player: needed.player,
      faceUp: true,
      outcome: 'safe',
      tension: 0,
      stillToFlip: 0,
    };
  }
  return {
    players,
    recent: state.recent,
    staged,
    aside,
    flight: state.flight,
    round: view.round_number,
    dealer: view.dealer,
    turn: view.turn,
    needed,
    deckSize: view.deck_size,
    discardSize: view.discard_size,
    nextId,
  };
}

function updatePlayer(state: TableState, index: number, change: (player: TablePlayer) => Partial<TablePlayer>): TableState {
  return {
    ...state,
    players: state.players.map((p, i) => (i === index ? { ...p, ...change(p) } : p)),
  };
}

/** The card and the score it makes arrive together. Old odds no longer apply. */
function land(state: TableState, index: number, card: PlacedCard, score: TablePlayer['score']): TableState {
  return updatePlayer({ ...state, staged: null }, index, (p) => ({
    cards: [...p.cards, { id: card.id, card: card.card, motion: card.motion }],
    score,
    odds: undefined,
  }));
}

/** Put a face-down card on the stage. `next` tells how it will turn out. */
export function stageCard(state: TableState, event: Extract<GameEvent, { type: 'drew' }>, next?: GameEvent, art = 0): TableState {
  const held = new Set(state.players[event.player]!.cards.map((c) => c.card).filter(isNumber)).size;
  const tension = held >= 5 ? 2 : held >= 3 ? 1 : 0;
  let outcome: Outcome = 'safe';
  if (next?.type === 'busted') outcome = 'bust';
  else if (next?.type === 'second_chance_used') outcome = 'save';
  else if (next?.type === 'flipped_seven') outcome = 'seven';
  else if (tension === 2 && isNumber(event.card)) outcome = 'close';
  return {
    ...state,
    needed: null,
    deckSize: state.deckSize - 1,
    nextId: state.nextId + 1,
    staged: { id: state.nextId, card: event.card, player: event.player, faceUp: false, outcome, tension, stillToFlip: event.still_to_flip, motion: art > 0 ? { ms: art } : undefined },
  };
}

/** Show the result of an event. A drawn card must already be on the stage. */
export function applyEvent(state: TableState, event: GameEvent): TableState {
  const staged = state.staged;
  switch (event.type) {
    case 'round_started':
      return {
        ...state,
        players: state.players.map((p) => ({ ...p, cards: [], status: 'active', score: NO_SCORE, odds: undefined })),
        staged: null,
        aside: [],
        recent: [],
        round: event.round_number,
        dealer: event.dealer,
        turn: null,
        needed: null,
      };
    case 'reshuffled':
      return { ...state, deckSize: event.cards, discardSize: 0 };
    case 'drew': {
      if (!staged) return state;
      const { id, card, player, outcome } = staged;
      const seen = { ...state, recent: [{ id, card, player, outcome }, ...state.recent].slice(0, RECENT) };
      // Without a score the card waits on the stage for the event that explains it.
      return event.score ? land(seen, event.player, staged, event.score) : seen;
    }
    case 'busted':
      return staged
        ? updatePlayer(land(state, event.player, staged, event.score), event.player, () => ({ status: 'busted' }))
        : state;
    case 'second_chance_used':
      return updatePlayer({ ...state, staged: null, discardSize: state.discardSize + 2 }, event.player, (p) => ({
        cards: p.cards.filter((c) => c.card !== 'second'),
        score: event.score,
        odds: undefined,
      }));
    case 'second_chance_given':
      return staged ? land(state, event.to, staged, event.score) : state;
    case 'set_aside':
      if (!staged) return state;
      return {
        ...state,
        staged: null,
        aside: [...state.aside, { id: staged.id, card: staged.card, motion: staged.motion, player: event.player }],
      };
    case 'played': {
      const queued = state.aside.find((c) => c.player === event.by && c.card === event.card);
      const card = staged?.card === event.card ? staged : queued;
      if (!card) return state;
      const landed = land(
        { ...state, needed: null, aside: state.aside.filter((c) => c.id !== card.id) },
        event.target,
        card,
        event.score,
      );
      return event.card === 'freeze' ? updatePlayer(landed, event.target, () => ({ status: 'frozen' })) : landed;
    }
    case 'discarded': {
      const queued = state.aside.find((c) => c.player === event.player && c.card === event.card);
      return {
        ...state,
        staged: queued ? staged : null,
        aside: state.aside.filter((c) => c !== queued),
        discardSize: state.discardSize + 1,
      };
    }
    case 'stayed':
      return updatePlayer({ ...state, needed: null }, event.player, () => ({ status: 'stayed' }));
    case 'flipped_seven':
      return updatePlayer(state, event.player, () => ({ status: 'flipped_seven', score: event.score }));
    case 'round_ended':
      return { ...state, players: state.players.map((p, i) => ({ ...p, total: event.result.totals[i]! })) };
    case 'game_ended':
      return state;
  }
}
