import { readFileSync } from 'node:fs';
import { loadEngine } from '@/lib/engine';
import { USUAL_BOT, allBots, findBot, grade, strength } from '@/lib/bots';

beforeAll(() => loadEngine(readFileSync('pkg/flip7_wasm_bg.wasm')));

test('bots come from weakest to strongest, each with a label', () => {
  const ratings = allBots().filter((bot) => bot.skill).map((bot) => bot.skill!.rating!);
  expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
  expect(ratings).toHaveLength(9);
  expect(allBots()).toHaveLength(10);
  expect(grade(findBot('Grandmaster')!)).toBe('Two-player specialist');
  expect(grade(findBot(USUAL_BOT)!)).toBe('Medium, 1500');
  expect(strength(findBot('Strategist')!)).toBe('Alone against a Banker, it wins 59 games in 100.');
  expect(strength(findBot(USUAL_BOT)!)).toBe('The yardstick for the others.');
});
