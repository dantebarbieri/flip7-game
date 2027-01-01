import { beforeAll, expect, it } from 'vitest';
import { loadTestEngine } from '@/test-engine';
import { parseCards } from '../card-entry';
beforeAll(loadTestEngine);
it('uses the engine bonus and multiplier and recognizes busts', () => {
  expect(parseCards('2 4 6 8 10 12 3 x2 +4')).toMatchObject({ points: 94, total: 109, flip7: true });
  expect(parseCards('4 8 11 4')).toMatchObject({ bust: true, total: 0 });
  expect(parseCards('12 +6 freeze')).toMatchObject({ cards:[12,16,20], frozen: true, total: 18 });
  expect(parseCards('4 4 5')).toBeNull();
  expect(parseCards('13')).toBeNull();
});
