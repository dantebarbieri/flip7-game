import { readFileSync } from 'node:fs';
import type { GameView } from '@/types';
import { BRISK, NORMAL, STILL, duration, planStep, scaleTempo } from '@/lib/choreography';
import { engine, loadEngine } from '@/lib/engine';
import { newGame } from '@/lib/games';
import { submissionFor } from '@/lib/local-history';
import { asSeenBy, parseCode, rememberSession, replayFor, replayRecord, sessionFor, type RoomState } from '@/lib/online';
import { beforeDeal, type TableState } from '@/lib/table-state';

beforeAll(() => loadEngine(readFileSync('pkg/flip7_wasm_bg.wasm')));

test('the server allows at least as much time as the cards take', () => {
  const tempos = { normal: NORMAL, relaxed: scaleTempo(BRISK, 1.4), still: STILL };
  let steps = 0;
  for (let game = 0; game < 25; game++) {
    const record = engine.simulatedGame({ strategies: ['Racer', 'Banker', 'Strategist', 'Accountant'], seed: 5, from: game, count: 1 });
    const replay = engine.openReplay(record);
    let state: TableState | undefined;
    for (let i = 0; i < replay.steps; i++) {
      const step = engine.replayStep(replay.id, i);
      const from = state ?? beforeDeal(step.view);
      for (const [name, tempo] of Object.entries(tempos)) {
        const plan = planStep(from, step, tempo);
        expect(duration(plan), `${name}, game ${game}, step ${i}`).toBeLessThanOrEqual(engine.eventsMs(step.events));
        state = plan.at(-1)!.state;
      }
      steps++;
    }
    engine.freeReplay(replay.id);
  }
  expect(steps).toBeGreaterThan(500);
});

test('a table code can be typed loosely or pasted as a link', () => {
  expect(parseCode(' abc 234 ')).toBe('ABC234');
  expect(parseCode('ABC-234')).toBe('ABC234');
  expect(parseCode('https://example.com/rooms/ABC234/')).toBe('ABC234');
  for (const wrong of ['', 'ABC23', 'ABC2345', 'ABC230', 'https://example.com/']) expect(parseCode(wrong)).toBeNull();
});

test('only my own name is "You"', () => {
  const view = { names: ['Ann', 'you', 'Ben'] } as GameView;
  expect(asSeenBy(view, 2).names).toEqual(['Ann', '"you"', 'You']);
  expect(asSeenBy(view, undefined)).toBe(view);
});

test('seats are remembered, the latest twenty of them', () => {
  localStorage.clear();
  for (let i = 0; i < 25; i++) rememberSession(`TABL${i}`, { token: `t${i}`, account: null });
  expect(sessionFor('TABL24')).toEqual({ token: 't24', account: null });
  expect(sessionFor('TABL4')).toBeUndefined();
  rememberSession('TABL24', undefined);
  expect(sessionFor('TABL24')).toBeUndefined();
  expect(sessionFor('TABL23')).toBeDefined();
});

test('a record from the server plays back, and one it cannot read is refused', () => {
  const { state_hash, ...history } = engine.simulatedGame({ strategies: ['Racer', 'Banker'], seed: 1, from: 0, count: 1 });
  const record = replayRecord({ replay_format: 1, state_hash: state_hash!, history });
  const replay = engine.openReplay(record);
  expect(replay.steps).toBeGreaterThan(10);
  engine.freeReplay(replay.id);
  expect(() => replayRecord({ replay_format: 2, state_hash: '', history })).toThrow(/newer version/);
});

test('a replay that is only for accounts is not offered to the others', () => {
  const room = { last_replay_ref: 'game' } as RoomState;
  expect(replayFor(room, 2)).toBe('game');
  expect(replayFor({ ...room, replay_for: [1] }, 1)).toBe('game');
  expect(replayFor({ ...room, replay_for: [1] }, 2)).toBeUndefined();
});

test('only finished games of one person against bots are handed in', () => {
  const alone = newGame([{ name: 'You', bot: null }, { name: 'Racer', bot: 'Racer' }], true, 'Standard', 1);
  expect(submissionFor(alone)).toBeNull();
  const won = { ...alone, winners: [0] };
  expect(submissionFor(won)).toMatchObject({ client_game_id: alone.id, human_seat: 0, record: { seed: 1, seats: [{ name: 'You' }, { bot: 'Racer' }] } });
  const together = newGame([{ name: 'Ann', bot: null }, { name: 'Ben', bot: null }], true, 'Standard', 1);
  expect(submissionFor({ ...together, winners: [0] })).toBeNull();
  expect(submissionFor({ ...won, record: { ...won.record, scripted: ['12'] as never } })).toBeNull();
});
