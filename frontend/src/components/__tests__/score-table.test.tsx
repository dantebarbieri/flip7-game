import { readFileSync } from 'node:fs';
import { render, screen, within } from '@testing-library/react';
import ScoreTable from '@/components/score-table';
import { loadEngine } from '@/lib/engine';
import type { RoundResult } from '@/types';

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  await loadEngine(readFileSync('pkg/flip7_wasm_bg.wasm'));
});

const rounds: RoundResult[] = Array.from({ length: 14 }, (_, i) => ({
  round_number: i + 1,
  round_scores: [10, 12],
  totals: [10 * (i + 1), 12 * (i + 1)],
  busted: [],
  flipped_seven: null,
}));

/** Lay the table out as if it were this wide in a box of 300. */
function layOut(scrollWidth: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth);
}
afterEach(() => vi.restoreAllMocks());

test('a long game opens at the latest rounds and says there are more', () => {
  layOut(800);
  render(<ScoreTable names={['You', 'Mia']} rounds={rounds} bots={[null, 'Racer']} />);
  const box = screen.getByRole('region', { name: /scrolls sideways/ });
  expect(box.scrollLeft).toBe(500);
  expect(box).toHaveAttribute('tabindex', '0');
  expect(screen.getByText('Swipe for earlier rounds')).toBeInTheDocument();
  expect(screen.getByRole('rowheader', { name: /^Mia ?Bot Racer, 1508$/ })).toBeInTheDocument();
});

test('a table that fits needs no hint', () => {
  layOut(300);
  render(<ScoreTable names={['You', 'Racer']} rounds={rounds} />);
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByText(/^Swipe/)).toBeNull();
});

test('each round shows the running total, the points and how it ended', () => {
  layOut(300);
  const ended: RoundResult[] = [
    { round_number: 1, round_scores: [30, 0], totals: [30, 0], busted: [1], flipped_seven: null, statuses: ['frozen', 'busted'] },
    { round_number: 2, round_scores: [12, 44], totals: [42, 44], busted: [], flipped_seven: 1, statuses: ['stayed', 'flipped_seven'] },
  ];
  render(<ScoreTable names={['You', 'Racer']} rounds={ended} />);
  const row = (name: string) => within(screen.getByRole('row', { name: new RegExp(`^${name}`) })).getAllByRole('cell').map((c) => c.textContent);
  expect(row('You')).toEqual(['30Frozen, this round: 30', '42Stayed, this round: 12', '42']);
  expect(row('Racer')).toEqual(['0Bust, this round: 0', '44Flip 7, this round: 44', '44']);
});

test('a server that sends no statuses still shows busts', () => {
  layOut(300);
  render(<ScoreTable names={['You', 'Racer']} rounds={[{ ...rounds[0]!, busted: [1] }]} />);
  expect(screen.getAllByText('Bust')).toHaveLength(1);
  expect(screen.queryByText('Stayed')).toBeNull();
});
