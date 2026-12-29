import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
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
  render(<ScoreTable names={['You', 'Racer']} rounds={rounds} bots={[null, 'Racer']} />);
  const box = screen.getByRole('region', { name: /scrolls sideways/ });
  expect(box.scrollLeft).toBe(500);
  expect(box).toHaveAttribute('tabindex', '0');
  expect(screen.getByText('Swipe for earlier rounds')).toBeInTheDocument();
  expect(screen.getByRole('rowheader', { name: /Racer/ })).toHaveTextContent('Bot, 1508');
});

test('a table that fits needs no hint', () => {
  layOut(300);
  render(<ScoreTable names={['You', 'Racer']} rounds={rounds} />);
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByText(/^Swipe/)).toBeNull();
});
