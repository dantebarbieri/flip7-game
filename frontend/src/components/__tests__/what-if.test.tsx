import { act, fireEvent, render, screen } from '@testing-library/react';
import { WhatIfDialog } from '@/components/what-if';
import { engine } from '@/lib/engine';
import { comparison, ending, ordinal, whatIfs } from '@/lib/what-if';
import { loadTestEngine } from '@/test-engine';
import type { CardCode, GameView } from '@/types';

beforeAll(loadTestEngine);
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => vi.useRealTimers());

/** You with a 5 and Dad with a 9 both stay, and `deck` comes next. */
function bothStay(deck: CardCode[], rules = 'Reshuffle'): GameView {
  const { id } = engine.createGame({ names: ['You', 'Dad'], seed: 1, rules, scripted: { top: ['5', '9', ...deck], dealer: 1 } });
  engine.applyAction(id, { type: 'Stay' }, true);
  return engine.applyAction(id, { type: 'Stay' }, true).view;
}

test('every ending is put in words, with the points from the engine', () => {
  const words = (...deck: CardCode[]) => {
    const [whatIf] = bothStay(deck).what_ifs!;
    return `${ending(whatIf!)}. ${comparison(whatIf!)}`;
  };
  expect(words('10', '+4', '5')).toBe('Bust on the 3rd card. Stopping after the 2nd would have banked 19 instead of 5.');
  expect(words('5')).toBe('Bust on the 1st card. Staying on 5 was the best there was.');
  expect(words('10', 'freeze')).toBe('Stopped by a Freeze after 2 cards. 15 points instead of 5.');
  expect(words('freeze')).toBe('Stopped by a Freeze after 1 card. Still 5 points.');
  expect(words('1', '2', '3', '4', '6', '7')).toBe('Flip 7 on the 6th card. 43 points instead of 5.');
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
});

test('bots do not wonder', () => {
  const view = bothStay(['10', '5']);
  expect(whatIfs(view, [0]).map((w) => w.player)).toEqual([0]);
  expect(whatIfs(view, [])).toEqual([]);
});

test('with a lasting deck, only the cards the next deal shows', () => {
  const [you] = bothStay(['10', '+4', '3'], 'Standard').what_ifs!;
  expect(you!.steps.map((s) => s.card)).toEqual(['10', '+4']);
  expect(`${ending(you!)}. ${comparison(you!)}`).toBe('The rest stays hidden for now. 19 points so far instead of 5.');
  const [early] = bothStay(['5', '3'], 'Standard').what_ifs!;
  expect(ending(early!)).toBe('Bust on the 1st card');
  expect(bothStay(['flip3', '3'], 'Standard').what_ifs![0]!.steps).toHaveLength(1);
});

test('my cards come one at a time, and the others wait to be asked for', () => {
  vi.useFakeTimers();
  const view = bothStay(['10', '+4', '5']);
  render(<WhatIfDialog open onClose={() => {}} view={view} found={whatIfs(view, [0, 1])} me={0} />);
  expect(screen.getAllByRole('button', { name: 'Turn over the cards' })).toHaveLength(1);
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByRole('status')).toHaveTextContent('10');
  for (let i = 0; i < 3; i++) act(() => void vi.advanceTimersByTime(800));
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByRole('img', { name: '5, duplicate' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Bust on the 3rd card.');
  fireEvent.click(screen.getByRole('button', { name: 'Turn over the cards' }));
  expect(screen.getByRole('region', { name: 'Dad' })).toHaveTextContent('19 pts');
});
