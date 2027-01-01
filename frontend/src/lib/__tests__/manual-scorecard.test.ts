import { beforeEach, describe, expect, it } from 'vitest';
import {
  deleteRound,
  entryScore,
  leaders,
  listManualGames,
  loadManualGame,
  newManualGame,
  removeManualGame,
  saveManualGame,
  setEntry,
  shownRounds,
  totals,
  type ManualGame,
} from '@/lib/manual-scorecard';

function play(game: ManualGame, ...rounds: number[][]): ManualGame {
  let g = game;
  const start = g.rounds.length;
  rounds.forEach((scores, r) => scores.forEach((points, i) => (g = setEntry(g, start + r, g.players[i]!.seatId, { points }))));
  return g;
}

describe('manual scorecard', () => {
  beforeEach(() => {
    for (const key of ['flip7:manual-games', 'flip7:manual-names']) localStorage.removeItem(key);
  });

  it('makes a versioned game with seat ids and default names', () => {
    const g = newManualGame(['Ann', ' ']);
    expect(g).toMatchObject({ version: 1, kind: 'manual', game: 'flip7', finishedAt: null, result: null, rounds: [] });
    expect(g.players).toEqual([{ seatId: 's1', name: 'Ann' }, { seatId: 's2', name: 'Player 2' }]);
  });

  it('scores busts, bonuses and never below zero', () => {
    expect(entryScore({ points: 30, bust: false, flip7: true })).toBe(45);
    expect(entryScore({ points: 30, bust: true, flip7: false })).toBe(0);
    expect(entryScore({ points: -5, bust: false, flip7: false })).toBe(0);
    expect(entryScore({ points: null, bust: false, flip7: false })).toBeNull();
  });

  it('bust and Flip 7 exclude each other', () => {
    let g = newManualGame(['A', 'B']);
    g = setEntry(g, 0, 's1', { points: 20, flip7: true });
    g = setEntry(g, 0, 's1', { bust: true });
    expect(g.rounds[0]!.entries.s1).toMatchObject({ bust: true, flip7: false });
    expect(g.rounds[0]!.scores.s1).toBe(0);
  });

  it('gives only one player the Flip 7 in a round', () => {
    let g = newManualGame(['A', 'B']);
    g = setEntry(g, 0, 's1', { points: 30, flip7: true });
    g = setEntry(g, 0, 's2', { points: 25, flip7: true });
    expect(g.rounds[0]!.entries.s1).toMatchObject({ points: 30, flip7: false });
    expect(g.rounds[0]!.scores).toMatchObject({ s1: 30, s2: 40 });
  });

  it('keeps totals and leaders', () => {
    const g = play(newManualGame(['A', 'B', 'C']), [10, 20, 20], [5, 0, 3]);
    expect(totals(g)).toEqual({ s1: 15, s2: 20, s3: 23 });
    expect(leaders(g)).toEqual(['s3']);
  });

  it('ends only when the round is complete', () => {
    let g = newManualGame(['A', 'B']);
    g = setEntry(g, 0, 's1', { points: 210 });
    expect(g.result).toBeNull();
    g = setEntry(g, 0, 's2', { points: 50 });
    expect(g.result?.winners).toEqual(['s1']);
    expect(g.finishedAt).not.toBeNull();
    expect(shownRounds(g)).toBe(1);
  });

  it('plays on through a tie at the top', () => {
    let g = play(newManualGame(['A', 'B']), [100, 100], [100, 100]);
    expect(g.result).toBeNull();
    expect(shownRounds(g)).toBe(3);
    g = play(g, [5, 0]);
    expect(g.result).toEqual({ totals: { s1: 205, s2: 200 }, winners: ['s1'] });
  });

  it('reopens when a correction or a deleted round undoes the end', () => {
    let g = play(newManualGame(['A', 'B']), [150, 0], [60, 0]);
    expect(g.result).not.toBeNull();
    g = setEntry(g, 1, 's1', { bust: true });
    expect(g.result).toBeNull();
    expect(g.finishedAt).toBeNull();
    g = play(g, [60, 0]);
    expect(g.result).not.toBeNull();
    g = deleteRound(g, 2);
    expect(g.result).toBeNull();
    expect(g.rounds).toHaveLength(2);
  });

  it('keeps a freeze only until the line ends another way, and never counts it', () => {
    let g = setEntry(newManualGame(['A', 'B']), 0, 's1', { points: 30 });
    g = setEntry(g, 0, 's1', { frozen: true });
    expect(g.rounds[0]!.entries.s1).toEqual({ points: 30, bust: false, flip7: false, frozen: true });
    expect(g.rounds[0]!.scores.s1).toBe(30);
    g = setEntry(g, 0, 's1', { bust: true });
    expect(g.rounds[0]!.entries.s1).not.toHaveProperty('frozen');
    g = setEntry(g, 0, 's1', { frozen: true });
    expect(g.rounds[0]!.scores.s1).toBe(30);
  });

  it('saves, lists and removes games', () => {
    const a = newManualGame(['A', 'B']);
    saveManualGame(a);
    saveManualGame(setEntry(a, 0, 's1', { points: 4 }));
    expect(listManualGames()).toHaveLength(1);
    expect(loadManualGame(a.id)?.rounds[0]!.scores.s1).toBe(4);
    removeManualGame(a.id);
    expect(listManualGames()).toEqual([]);
  });
});
