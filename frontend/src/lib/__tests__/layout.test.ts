import { CONTROLS, PANEL_HEIGHT, tableLayout } from '@/lib/layout';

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

const own = (width: number) => 38 + 8 + ((width - 24 - 2 - 24) / 7) * 1.4 + 12 + 2;

test('three opponents fit the smallest phone in full', () => {
  // 320 x 568, less the bar at the top.
  const { opponents, stage, least } = tableLayout(304, 506, 3);
  expect(opponents).toBe('pair');
  expect(own(304) + CONTROLS + 3 * PANEL_HEIGHT.pair + stage * 1.4 + 28 + 3 * 8).toBeLessThanOrEqual(506);
  expect(least).toBeLessThan(506);
});

test('a phone on its side puts the opponents beside my line and the buttons', () => {
  for (const [width, height] of [[552, 258], [651, 313], [828, 328]] as const) {
    for (const opponents of [1, 3, 7]) {
      const layout = tableLayout(width, height, opponents);
      expect(layout.arrangement).toBe('split');
      expect(layout.least).toBeLessThanOrEqual(height);
      expect(own(layout.own) + 8 + CONTROLS).toBeLessThanOrEqual(height);
      expect(layout.panel).toBeLessThanOrEqual((width - 12) / 2);
    }
  }
});

test('with large text the table scrolls instead of overlapping', () => {
  expect(tableLayout(374, 790, 3, { text: 2 }).opponents).toBe('pair');
  expect(tableLayout(304, 506, 3, { text: 2 }).least).toBeGreaterThan(506);
  expect(tableLayout(374, 606, 3, { controls: 200 }).least).toBeGreaterThan(tableLayout(374, 606, 3).least);
});
