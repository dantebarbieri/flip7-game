import { engine } from '@/lib/engine';
import { findGame, fromFile, listGames, nameSeats, newGame, progressOf, removeGame, storeGame, toFile, type StoredGame } from '@/lib/games';
import { loadTestEngine } from '@/test-engine';

beforeAll(loadTestEngine);
beforeEach(() => localStorage.clear());

const seats = nameSeats([
  { name: '', bot: null },
  { name: '', bot: 'Racer' },
  { name: '', bot: 'Racer' },
]);

/** Let a bot play `game` for `turns` decisions, or to the end. */
function advance(game: StoredGame, turns = Infinity): StoredGame {
  const { id } = engine.load(game.record, false);
  let view = engine.view(id, false);
  for (let i = 0; i < turns && view.action_needed.type !== 'GameOver'; i++) {
    view = engine.applyAction(id, engine.botAction(id, 'Accountant'), false).view;
  }
  const played = { ...game, ...progressOf(view), record: engine.save(id) };
  engine.freeGame(id);
  return played;
}

test('seats get distinct names', () => {
  expect(seats.map((s) => s.name)).toEqual(['You', 'Mia', 'Leo']);
  expect(nameSeats([{ name: 'Sam', bot: null }, { name: 'sam', bot: null }, { name: ' ', bot: null }]).map((s) => s.name)).toEqual(['Sam', 'sam 2', 'Player 3']);
});

test('bots choose their names last, and keep them', () => {
  const bot = { name: '', bot: 'Racer' };
  const names = (seats: Parameters<typeof nameSeats>[0]) => nameSeats(seats).map((s) => s.name);
  expect(names([bot, bot, { name: 'mia', bot: null }, { name: 'LEO ', bot: null }])).toEqual(['Zoe', 'Max', 'mia', 'LEO']);
  expect(names([{ name: 'Max', bot: null }, { name: 'Mia', bot: 'Racer' }, bot])).toEqual(['Max', 'Mia', 'Leo']);
  // A rematch has the names of the last game, unless it was from before bots had any.
  expect(nameSeats(seats)).toEqual(seats);
  expect(names([{ name: 'You', bot: null }, { name: 'Racer', bot: 'Racer' }, { name: 'Racer 2', bot: 'Racer' }])).toEqual(['You', 'Mia', 'Leo']);
  expect(names([{ name: 'Maximiliana-J', bot: null }, { name: 'Maximiliana-J 2', bot: null }])).toEqual(['Maximiliana-J', 'Maximiliana-J 2']);
});

test('a game is stored as a seed and a log, and comes back the same', () => {
  const game = advance(newGame(seats, true, 'Standard', 11), 40);
  expect(storeGame(game)).toBe(true);
  expect(Object.keys(findGame(game.id)!.record).sort()).toEqual(['actions', 'names', 'rules_name', 'rules_rev', 'seed', 'state_hash']);
  const loaded = engine.load(findGame(game.id)!.record, true);
  expect(loaded).toMatchObject({ same_rules: true, same_state: true });
  expect(loaded.view.players.map((p) => p.total)).toEqual(game.totals);
  removeGame(game.id);
  expect(listGames()).toEqual([]);
});

test('an exported file imports as a new game with its bots', () => {
  const game = advance(newGame(seats, true, 'Standard', 12));
  expect(game.winners).toHaveLength(1);
  const { game: copy, warning } = fromFile(toFile(game));
  expect(warning).toBeUndefined();
  expect(copy).toMatchObject({ seats, winners: game.winners, totals: game.totals, record: game.record });
  expect(copy.id).not.toBe(game.id);
});

test('an import warns when the rules or the result do not match', () => {
  const file = JSON.parse(toFile(advance(newGame(seats, false, 'Standard', 13), 10)));
  expect(fromFile(JSON.stringify({ ...file, record: { ...file.record, rules_rev: 99 } })).warning).toMatch(/different version of the rules engine/);
  expect(fromFile(JSON.stringify({ ...file, record: { ...file.record, state_hash: 'x' } })).warning).toMatch(/does not play back the way it was saved/);
});

test('an import refuses what it cannot play', () => {
  const file = JSON.parse(toFile(advance(newGame(seats, false, 'Standard', 14), 10)));
  const broken = (part: object) => () => fromFile(JSON.stringify({ ...file, record: { ...file.record, ...part } }));
  expect(() => fromFile('hello')).toThrow('not a Flip 7 game file');
  expect(() => fromFile('null')).toThrow('not a Flip 7 game file');
  expect(() => fromFile('{"format":"other"}')).toThrow('not a Flip 7 game file');
  expect(() => fromFile(JSON.stringify({ ...file, version: 2 }))).toThrow('different version of the app');
  expect(broken({ actions: [{ type: 'ChooseTarget', target: 7 }] })).toThrow('cannot be played back');
  expect(broken({ seed: 2 ** 60 })).toThrow('damaged');
  expect(broken({ names: ['A'] })).toThrow('not enough players');
  expect(broken({ rules_name: 'Other' })).toThrow('unknown rules');
});

test('old finished games make room, unfinished ones never do', () => {
  const open = newGame(seats, false, 'Standard', 1);
  storeGame({ ...open, updated: 0 });
  for (let i = 0; i < 45; i++) storeGame({ ...open, id: `done-${i}`, winners: [0], updated: 100 + i });
  expect(listGames().filter((g) => g.winners.length)).toHaveLength(40);
  expect(findGame(open.id)).toBeDefined();
});
