import { ACTIONS, ACTION_STYLES, MODIFIERS, NUMBERS, NUMBER_STYLES, PAPER, cardName, kindOf } from '@/lib/cards';

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

test('there are 22 faces of three kinds', () => {
  expect([...NUMBERS, ...MODIFIERS, ...ACTIONS]).toHaveLength(22);
  expect(NUMBERS.every((c) => kindOf(c) === 'number')).toBe(true);
  expect(MODIFIERS.every((c) => kindOf(c) === 'modifier')).toBe(true);
  expect(ACTIONS.every((c) => kindOf(c) === 'action')).toBe(true);
});

test('names read well aloud', () => {
  expect(cardName('12')).toBe('12');
  expect(cardName('+4')).toBe('Plus 4');
  expect(cardName('x2')).toBe('Times two');
  expect(cardName('flip3')).toBe('Flip Three');
});

test('numbers stand out from their cards', () => {
  for (const card of NUMBERS) {
    expect(contrast(PAPER, NUMBER_STYLES[card].panel), card).toBeGreaterThanOrEqual(3.5);
  }
  for (const card of ACTIONS) {
    const { color, deep } = ACTION_STYLES[card];
    expect(contrast(color, deep), card).toBeGreaterThanOrEqual(4.5);
  }
});

test('every number has its own color and picture', () => {
  expect(new Set(NUMBERS.map((c) => NUMBER_STYLES[c].panel)).size).toBe(13);
  expect(new Set(NUMBERS.map((c) => NUMBER_STYLES[c].thing)).size).toBe(13);
});
