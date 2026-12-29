import type { ActionCode, GameEvent, Step } from '@/types';
import { cardName } from '@/lib/cards';
import { WHOLE_DECK, applyEvent, settle, stageCard, type TableState } from '@/lib/table-state';

/** One thing to show, and for how long before moving on. */
export interface Beat {
  state: TableState;
  ms: number;
  /** For the live region. */
  say?: string;
}

export interface Tempo {
  /** Holding the card face down, by tension. This is the suspense. */
  hold: [number, number, number];
  /** Turning it over and letting it sink in. */
  reveal: number;
  /** Extra time for a bust, a save or a Flip 7. */
  impact: number;
  /** A card moving to its place. */
  land: number;
  /**
   * The picture on the card coming to life, from when it is turned over. Runs
   * alongside the rest and never holds it up. 0 for none.
   */
  art: number;
}

export const NORMAL: Tempo = { hold: [90, 320, 620], reveal: 430, impact: 650, land: 260, art: 900 };
/** Other people's cards: the same drama, less of it. */
export const BRISK: Tempo = { hold: [40, 160, 340], reveal: 360, impact: 480, land: 200, art: 750 };
/** Reduced motion: no suspense and nothing moves, but time to read. */
export const STILL: Tempo = { hold: [0, 0, 0], reveal: 450, impact: 550, land: 0, art: 0 };

/** For jumping to the outcome: nothing moves and nothing is held. */
export const NONE: Tempo = { hold: [0, 0, 0], reveal: 0, impact: 0, land: 0, art: 0 };

/** A motion shorter than this is only a twitch. */
const SHORTEST_ART = 380;

/** Everything takes `factor` times as long. */
export function scaleTempo(tempo: Tempo, factor: number): Tempo {
  return {
    hold: tempo.hold.map((ms) => ms * factor) as Tempo['hold'],
    reveal: tempo.reveal * factor,
    impact: tempo.impact * factor,
    land: tempo.land * factor,
    art: tempo.art * factor < SHORTEST_ART ? 0 : tempo.art * factor,
  };
}

/** An event in words, for the live region and the round log. */
export function describe(event: GameEvent, names: string[]): string {
  const who = (player: number) => names[player] ?? `Player ${player + 1}`;
  const does = (player: number, you: string, they: string) => `${who(player)} ${who(player) === 'You' ? you : they}`;
  switch (event.type) {
    case 'round_started':
      return `Round ${event.round_number}. ${does(event.dealer, 'deal', 'deals')}.`;
    case 'reshuffled':
      return `${event.cards === WHOLE_DECK ? 'All cards' : 'Discards'} shuffled: ${event.cards} cards.`;
    case 'drew':
      return `${who(event.player)}: ${cardName(event.card)}.`;
    case 'busted':
      return `${who(event.player)}: bust on a second ${event.number}.`;
    case 'second_chance_used':
      return `${who(event.player)}: saved by a Second Chance.`;
    case 'second_chance_given':
      return `${does(event.from, 'give', 'gives')} a Second Chance to ${who(event.to)}.`;
    case 'set_aside':
      return `${cardName(event.card)} set aside for later.`;
    case 'played':
      return `${does(event.by, 'play', 'plays')} ${cardName(event.card)} on ${event.by !== event.target ? who(event.target) : who(event.by) === 'You' ? 'yourself' : 'themselves'}.`;
    case 'discarded':
      return `${cardName(event.card)} discarded.`;
    case 'stayed':
      return `${does(event.player, 'stay', 'stays')}.`;
    case 'flipped_seven':
      return `${who(event.player)}: Flip 7!`;
    case 'round_ended':
      return 'The round is over.';
    case 'game_ended':
      return `${event.winners.map(who).join(' and ')} won the game.`;
  }
}

/** What happened in a round, in words. */
export interface LogEntry {
  round: number;
  lines: string[];
}

export function extendLog(log: LogEntry[], step: Pick<Step, 'events' | 'view'>): LogEntry[] {
  const next = [...log];
  for (const event of step.events) {
    const line = describe(event, step.view.names);
    if (event.type === 'round_started') next.push({ round: event.round_number, lines: [line] });
    else if (!next.length) next.push({ round: step.view.round_number, lines: [line] });
    else next[next.length - 1] = { ...next.at(-1)!, lines: [...next.at(-1)!.lines, line] };
  }
  return next;
}

/** Turn a decision and its consequences into beats. The last one is the engine's view. */
export function planStep(from: TableState, step: Pick<Step, 'events' | 'view'>, tempo: Tempo = NORMAL): Beat[] {
  const beats: Beat[] = [];
  let state = from;
  const show = (next: TableState, ms: number, say?: string) => {
    state = next;
    beats.push({ state, ms, say });
  };
  const fly = (next: TableState, card: ActionCode, target: number): TableState =>
    tempo.art > 0 ? { ...next, flight: { card, target, ms: Math.min(700, tempo.art) } } : next;
  step.events.forEach((event, i) => {
    const say = describe(event, step.view.names);
    if (event.type === 'drew') {
      const staged = stageCard(state, event, step.events[i + 1], tempo.art);
      const card = staged.staged!;
      if (tempo.hold[card.tension] > 0) show(staged, tempo.hold[card.tension]);
      const dramatic = card.outcome === 'bust' || card.outcome === 'save' || card.outcome === 'seven';
      show(
        { ...staged, staged: { ...card, faceUp: true } },
        tempo.reveal + (dramatic ? tempo.impact : card.outcome === 'close' ? tempo.impact / 2 : 0),
        say,
      );
      const landed = applyEvent(state, event);
      if (event.score) show(event.card === 'second' ? fly(landed, 'second', event.player) : landed, tempo.land);
      else state = landed;
      return;
    }
    const heavy = event.type === 'busted' || event.type === 'flipped_seven' || event.type === 'played';
    let next = applyEvent(state, event);
    if (event.type === 'played') next = fly(next, event.card, event.target);
    if (event.type === 'second_chance_given') next = fly(next, 'second', event.to);
    show(next, heavy ? tempo.impact : tempo.land, say);
  });
  show(settle(state, step.view), 0);
  return beats;
}

export function duration(beats: Beat[]): number {
  return beats.reduce((sum, beat) => sum + beat.ms, 0);
}
