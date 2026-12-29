import { PANEL_HEIGHT, tableLayout } from '@/lib/layout';

test('a small table gets big opponent cards, a crowded one compact lines', () => {
  const phone = (opponents: number) => tableLayout(374, 790, opponents);
  expect(phone(1).opponents).toBe('tile');
  expect(phone(2).opponents).toBe('tile');
  expect(phone(4).opponents).toBe('line');
  expect(phone(7).opponents).toBe('row');
  expect(phone(2).stage).toBeGreaterThan(phone(7).stage);
});

test('eight players fit a phone with browser toolbars', () => {
  const layout = tableLayout(374, 606, 7);
  expect(layout.opponents).toBe('slim');
  expect(layout.tight).toBe(true);
  expect(layout.stage).toBeGreaterThanOrEqual(56);
  expect(7 * PANEL_HEIGHT.slim + layout.stage * 1.4).toBeLessThan(606 - 200);
});

test('wide screens put up to three opponents across the top', () => {
  expect(tableLayout(1360, 800, 2).arrangement).toBe('top');
  expect(tableLayout(1360, 800, 3).arrangement).toBe('top');
  expect(tableLayout(1360, 800, 4).arrangement).toBe('sides');
});

test('nothing gets smaller when there is more room', () => {
  for (let opponents = 1; opponents <= 7; opponents++) {
    let last = 0;
    for (const height of [500, 606, 700, 790, 900]) {
      const { opponents: panel, stage } = tableLayout(374, height, opponents);
      const rank = ['slim', 'row', 'line', 'tile'].indexOf(panel) * 1000 + stage;
      expect(rank).toBeGreaterThanOrEqual(last);
      last = rank;
    }
  }
});
