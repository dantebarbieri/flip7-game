import type { GameEvent, PlayerAction } from '@/types';
import { engine } from '@/lib/engine';
import { LESSONS, LESSON_NAMES, scripted } from '@/lib/lessons';
import { loadTestEngine } from '@/test-engine';

beforeAll(loadTestEngine);

const HIT: PlayerAction = { type: 'Hit' };
const STAY: PlayerAction = { type: 'Stay' };
const give = (target: number): PlayerAction => ({ type: 'ChooseTarget', target });

/** Play a lesson with the reader's `choices` and return what it says. */
function outcomeOf(id: string, ...choices: PlayerAction[]): string | undefined {
  const lesson = LESSONS.find((l) => l.id === id)!;
  const game = engine.createGame({ names: LESSON_NAMES, seed: 1, scripted: { top: lesson.deck, dealer: 2 } });
  for (const action of lesson.before) engine.applyAction(game.id, action, true);
  let view = engine.view(game.id, true);
  const events: GameEvent[] = [];
  for (;;) {
    const said = lesson.outcome(view, events, lesson.deck);
    if (said) {
      expect(choices).toHaveLength(0);
      return said;
    }
    const action = scripted(view) ?? choices.shift();
    if (!action) return undefined;
    const step = engine.applyAction(game.id, action, true);
    events.push(...step.events);
    view = step.view;
  }
}

test('pushing your luck banks or busts', () => {
  expect(outcomeOf('push', HIT, HIT, HIT, HIT, HIT)).toBeUndefined();
  expect(outcomeOf('push', HIT, HIT, HIT, HIT, HIT, HIT)).toMatch(/^Bust!/);
  expect(outcomeOf('push', HIT, HIT, HIT, HIT, HIT, STAY)).toBe('You bank 42. The next card was a 12: you got out just in time.');
  expect(outcomeOf('push', STAY)).toBe('You bank 8. The next card was a 3: you could have taken one more.');
});

test('the second chance saves', () => {
  expect(outcomeOf('second', HIT)).toMatch(/^Saved!/);
  expect(outcomeOf('second', STAY)).toMatch(/free try/);
});

test('a freeze can go to anyone', () => {
  expect(outcomeOf('freeze', HIT)).toBeUndefined();
  expect(outcomeOf('freeze', HIT, give(1))).toMatch(/^Mo banks 23/);
  expect(outcomeOf('freeze', HIT, give(2))).toMatch(/^Ada banks 16/);
  expect(outcomeOf('freeze', HIT, give(0))).toMatch(/^You bank 14/);
});

test('the nested flip three is the reader’s to aim', () => {
  expect(outcomeOf('flip3', HIT, give(0))).toBeUndefined();
  expect(outcomeOf('flip3', HIT, give(0), give(0))).toMatch(/still standing, with 46 points/);
  expect(outcomeOf('flip3', HIT, give(0), give(1))).toMatch(/^Mo already had a 12/);
  expect(outcomeOf('flip3', HIT, give(0), give(2))).toMatch(/^Ada got through all three/);
  expect(outcomeOf('flip3', HIT, give(1))).toMatch(/^Mo found the second Flip Three and played it on you/);
});

test('seven numbers win the round', () => {
  expect(outcomeOf('seven', HIT, HIT)).toMatch(/45 for the cards and 15 on top: 60 points/);
  expect(outcomeOf('seven', STAY)).toMatch(/You bank 35.*a 6/);
});
