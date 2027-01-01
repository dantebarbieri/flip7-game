import type { HistoryDetail } from '@danteb/accounts-client';
import type { ManualEntry } from '@/lib/manual-scorecard';
import type { RoundResult } from '@/types';

/** A finished table game as Accounts keeps it. */
export type SavedSheet = NonNullable<HistoryDetail['manual']>;

/**
 * The same scorecard as a game on the table has. Whoever is not marked on the sheet may
 * have stayed, or been frozen without anyone writing it down, so they get no mark here.
 */
export function scorecardOf({ players, rounds }: SavedSheet): { names: string[]; rounds: RoundResult[]; winners: number[] } {
  const totals = players.map(() => 0);
  const results = rounds.map((round, r): RoundResult => {
    const scores = (round.scores ?? {}) as Record<string, number | null>;
    const entries = (round.entries ?? {}) as Record<string, Partial<ManualEntry> | undefined>;
    const round_scores = players.map((p) => scores[p.seatId] ?? 0);
    round_scores.forEach((score, i) => (totals[i]! += score));
    const flipped = players.findIndex((p) => entries[p.seatId]?.flip7 === true);
    return {
      round_number: r + 1,
      round_scores,
      totals: [...totals],
      busted: players.flatMap((p, i) => (entries[p.seatId]?.bust === true ? [i] : [])),
      flipped_seven: flipped < 0 ? null : flipped,
      // `active` has no mark.
      statuses: players.map((p) => (entries[p.seatId]?.frozen === true ? 'frozen' : 'active')),
    };
  });
  const top = Math.max(...totals);
  return { names: players.map((p) => p.name), rounds: results, winners: totals.flatMap((total, i) => (total === top ? [i] : [])) };
}
