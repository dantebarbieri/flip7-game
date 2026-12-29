import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Crown } from 'lucide-react';
import type { RoundResult } from '@/types';
import { findBot } from '@/lib/bots';
import { cn } from '@/lib/utils';

/** Every round's scores, best player first. Starts at the latest round when there are too many to fit. */
export default function ScoreTable({ names, rounds, winners = [], bots }: {
  names: string[];
  rounds: RoundResult[];
  winners?: number[];
  /** The bot in each seat. */
  bots?: (string | null)[];
}) {
  const totals = rounds.at(-1)?.totals ?? names.map(() => 0);
  const order = names.map((_, i) => i).sort((a, b) => totals[b]! - totals[a]!);
  const box = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState({ before: false, after: false });

  const measure = useCallback(() => {
    const { scrollLeft, clientWidth, scrollWidth } = box.current!;
    const before = scrollLeft > 2;
    const after = scrollLeft + clientWidth < scrollWidth - 2;
    setHidden((old) => (old.before === before && old.after === after ? old : { before, after }));
  }, []);
  useLayoutEffect(() => {
    box.current!.scrollLeft = box.current!.scrollWidth - box.current!.clientWidth;
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, [measure, rounds.length]);
  const scrolls = hidden.before || hidden.after;

  return (
    <div>
      {scrolls && (
        <p className="mb-1 flex items-center text-xs font-semibold text-muted-foreground" aria-hidden>
          <ChevronLeft className={cn('size-4', !hidden.before && 'opacity-25')} />
          {hidden.before ? 'Swipe for earlier rounds' : 'Swipe for later rounds'}
          <ChevronRight className={cn('ml-auto size-4', !hidden.after && 'opacity-25')} />
        </p>
      )}
      <div
        ref={box}
        onScroll={measure}
        className="overflow-x-auto rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        {...(scrolls && { tabIndex: 0, role: 'region', 'aria-label': 'Scores by round, scrolls sideways' })}
      >
        <table className="w-full border-collapse text-sm tabular-nums">
          <thead>
            <tr className="border-b text-xs text-muted-foreground">
              <th scope="col" className={cn('sticky left-0 z-1 bg-card py-1.5 pr-3 text-left', hidden.before && 'more-before')}>
                Player
              </th>
              {rounds.map((round) => (
                <th key={round.round_number} scope="col" className="px-1.5 text-right font-semibold">
                  R{round.round_number}
                </th>
              ))}
              <th scope="col" className={cn('sticky right-0 z-1 bg-card pl-3 text-right', hidden.after && 'more-after')}>
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {order.map((seat) => {
              const rating = findBot(bots?.[seat])?.skill?.rating;
              return (
                <tr key={seat} className="border-b last:border-0">
                  <th scope="row" className={cn('sticky left-0 z-1 bg-card py-2 pr-3 text-left leading-tight font-bold whitespace-nowrap', hidden.before && 'more-before')}>
                    {names[seat]}
                    {winners.includes(seat) && <Crown className="ml-1 inline size-3.5" aria-label="Winner" />}
                    {rating != null && <span className="block text-[11px] font-normal text-muted-foreground">Bot, {rating}</span>}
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
                  <td className={cn('sticky right-0 z-1 bg-card pl-3 text-right font-display', hidden.after && 'more-after')}>{totals[seat]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rounds.some((round) => round.flipped_seven !== null) && <p className="mt-2 text-xs text-muted-foreground">* Flip 7</p>}
    </div>
  );
}
