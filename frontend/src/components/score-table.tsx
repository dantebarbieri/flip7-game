import { Crown } from 'lucide-react';
import type { RoundResult } from '@/types';
import { cn } from '@/lib/utils';

/** Every round's scores, best player first. */
export default function ScoreTable({ names, rounds, winners = [] }: { names: string[]; rounds: RoundResult[]; winners?: number[] }) {
  const totals = rounds.at(-1)?.totals ?? names.map(() => 0);
  const order = names.map((_, i) => i).sort((a, b) => totals[b]! - totals[a]!);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm tabular-nums">
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            <th scope="col" className="sticky left-0 bg-card py-1.5 pr-3 text-left">
              Player
            </th>
            {rounds.map((round) => (
              <th key={round.round_number} scope="col" className="px-1.5 text-right font-semibold">
                R{round.round_number}
              </th>
            ))}
            <th scope="col" className="sticky right-0 bg-card pl-3 text-right">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {order.map((seat) => (
            <tr key={seat} className="border-b last:border-0">
              <th scope="row" className="sticky left-0 bg-card py-2 pr-3 text-left font-bold whitespace-nowrap">
                {names[seat]}
                {winners.includes(seat) && <Crown className="ml-1 inline size-3.5" aria-label="Winner" />}
              </th>
              {rounds.map((round) => {
                const bust = round.busted.includes(seat);
                return (
                  <td key={round.round_number} className={cn('px-1.5 text-right', bust && 'text-destructive')}>
                    {bust ? 'Bust' : round.round_scores[seat]}
                    {round.flipped_seven === seat && <span title="Flip 7">*</span>}
                  </td>
                );
              })}
              <td className="sticky right-0 bg-card pl-3 text-right font-display">{totals[seat]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rounds.some((round) => round.flipped_seven !== null) && <p className="mt-2 text-xs text-muted-foreground">* Flip 7</p>}
    </div>
  );
}
