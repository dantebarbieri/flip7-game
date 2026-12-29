import type { CardCode, GameEvent, GameView, PlayerAction } from '@/types';

/*
 * Hands for the rules page. Each is a real game on a stacked deck: the reader
 * is seat 0, and the other two follow a script simple enough to need no bot.
 */

const HIT: PlayerAction = { type: 'Hit' };
const STAY: PlayerAction = { type: 'Stay' };

export const LESSON_NAMES = ['You', 'Mo', 'Ada'];

export interface Lesson {
  id: string;
  title: string;
  /** What to know before starting. */
  intro: string;
  /** What to do. */
  task: string;
  /** Dealt from the left: You, Mo, Ada, then every draw. */
  deck: CardCode[];
  /** Played before the reader takes over. */
  before: PlayerAction[];
  /** What to say about the result, or nothing while the hand goes on. */
  outcome: (view: GameView, events: GameEvent[], deck: CardCode[]) => string | undefined;
}

const cards = (codes: string) => codes.split(' ') as CardCode[];
const mine = (view: GameView) => view.players[0]!;
const upNext = (view: GameView, deck: CardCode[]) => deck[94 - view.deck_size];

const NAMES: Partial<Record<CardCode, string>> = { freeze: 'a Freeze', flip3: 'a Flip Three', second: 'a Second Chance' };
const aCard = (card: CardCode) => NAMES[card] ?? `${card === '8' || card === '11' ? 'an' : 'a'} ${card}`;

export const LESSONS: Lesson[] = [
  {
    id: 'push',
    title: 'Push your luck',
    intro:
      'On your turn, hit to take a card or stay to bank what you have. Numbers are worth what they say, but a number you already hold busts you, and the round is worth nothing.',
    task: 'Mo and Ada will stay. Hit as often as you dare.',
    deck: cards('8 5 11 3 12 6 +4 9 12 2'),
    before: [],
    outcome: (view, _, deck) => {
      const me = mine(view);
      if (me.status === 'busted') return 'Bust! A second 12, and there are more 12s in the deck than anything else. All your points for the round are gone.';
      if (me.status !== 'stayed') return undefined;
      const next = upNext(view, deck)!;
      const bust = me.cards.includes(next);
      return `You bank ${me.score.total}. The next card was ${aCard(next)}: ${bust ? 'you got out just in time.' : 'you could have taken one more.'}`;
    },
  },
  {
    id: 'second',
    title: 'Get a second chance',
    intro: 'A Second Chance waits in front of you. The next duplicate you draw is discarded along with it, and you play on.',
    task: 'You hold a 9 and a Second Chance. Hit.',
    deck: cards('9 5 11 second 9 4'),
    before: [HIT, STAY, STAY],
    outcome: (view, events) =>
      events.some((e) => e.type === 'second_chance_used')
        ? 'Saved! The second 9 and the Second Chance are both gone. You still have your 9 points, but the next duplicate will bust you.'
        : mine(view).status === 'stayed'
          ? 'You stayed with a free try in hand. Go again and hit: with a Second Chance, a duplicate cannot hurt you.'
          : undefined,
  },
  {
    id: 'freeze',
    title: 'Freeze someone',
    intro: 'Whoever draws a Freeze gives it to any player still in the round, themselves included. That player banks their points and is out.',
    task: 'Hit, then choose who to freeze.',
    deck: cards('10 11 7 +4 12 9 freeze 6'),
    before: [HIT, HIT, HIT],
    outcome: (view, events) => {
      if (mine(view).status === 'stayed') return 'You stayed before finding it. Go again and hit.';
      const played = events.find((e) => e.type === 'played');
      if (!played || played.type !== 'played') return undefined;
      const { total } = view.players[played.target]!.score;
      if (played.target === 0) return `You bank ${total} and sit out. Not silly at all when your own next card looks dangerous.`;
      return `${LESSON_NAMES[played.target]} banks ${total} and is out. Frozen players keep their points, so a Freeze hurts most early, before a line gets going, or on a leader about to score more.`;
    },
  },
  {
    id: 'flip3',
    title: 'Flip Three inside Flip Three',
    intro:
      'Whoever gets a Flip Three must take three cards, one at a time. A Freeze or another Flip Three among them is set aside, and played by the same player once all three are out.',
    task: 'Hit, take the Flip Three yourself, then decide who gets the one you find inside.',
    deck: cards('10 11 7 +4 12 9 flip3 5 flip3 8 12 6 1 2'),
    before: [HIT, HIT, HIT],
    outcome: (view, events) => {
      if (mine(view).status === 'stayed') return 'You stayed before finding it. Go again and hit.';
      const played = events.filter((e) => e.type === 'played');
      const last = played.at(-1);
      // The second one is played once nothing is left waiting.
      if (!last || last.type !== 'played' || view.stack.length || view.discard_size + played.length === 0) return undefined;
      if (view.players.flatMap((p) => p.cards).filter((c) => c === 'flip3').length < 2) return undefined;
      const target = view.players[last.target]!;
      if (last.by !== 0) return `${LESSON_NAMES[last.by]} found the second Flip Three and played it on ${last.target === 0 ? 'you' : LESSON_NAMES[last.target]}. Go again and take the first one yourself.`;
      if (target.status === 'busted') return `${LESSON_NAMES[last.target]} already had a 12, and drew another. Bust! A Flip Three hurts most on a long line of high cards.`;
      return last.target === 0
        ? `Six cards in a row and still standing, with ${target.score.total} points. Lucky: each one could have busted you.`
        : `${LESSON_NAMES[last.target]} got through all three and now has ${target.score.total}. On a short line, a Flip Three can be a gift.`;
    },
  },
  {
    id: 'seven',
    title: 'Go for the Flip 7',
    intro: 'Seven different numbers end the round for everyone at once and earn you 15 extra points. Modifier and action cards do not count toward the seven.',
    task: 'You have five numbers and 35 points. Two more?',
    deck: cards('8 11 7 5 12 9 3 10 6 4 1'),
    before: [HIT, HIT, STAY, HIT, STAY, HIT, HIT],
    outcome: (view, _, deck) => {
      const me = mine(view);
      if (me.status === 'flipped_seven') return `Flip 7! ${me.score.numbers} for the cards and 15 on top: ${me.score.total} points, and nobody else gets another turn.`;
      if (me.status !== 'stayed') return undefined;
      return `You bank ${me.score.total}. A sensible choice, but the next card was ${aCard(upNext(view, deck)!)}. Go again and be reckless.`;
    },
  },
];

/** What the others do when it is their turn. */
export function scripted(view: GameView): PlayerAction | undefined {
  const needed = view.action_needed;
  if (needed.type === 'HitOrStay' && needed.player !== 0) return needed.can_stay ? STAY : HIT;
  if (needed.type === 'ChooseTarget' && needed.player !== 0) {
    return { type: 'ChooseTarget', target: needed.options.includes(0) ? 0 : needed.options[0]! };
  }
  return undefined;
}
