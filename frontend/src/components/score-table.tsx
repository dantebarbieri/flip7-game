import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Bot, ChevronLeft, ChevronRight, Crown } from 'lucide-react';
import type { LineStatus, RoundResult } from '@/types';
import { findBot } from '@/lib/bots';
import { STATUS } from '@/lib/line-status';
import { cn } from '@/lib/utils';

/** Every round is as wide, so that whole ones fit between the names and the totals. */
const ROUND = 44;

type Ending = Exclude<LineStatus, 'active'>;

function ending(round: RoundResult, seat: number): Ending | null {
  if (round.busted.includes(seat)) return 'busted';
  if (round.flipped_seven === seat) return 'flipped_seven';
  const status = round.statuses?.[seat];
  return status && status !== 'active' ? status : null;
}

function StatusDot({ status }: { status: Ending }) {
  const { icon: Icon, className } = STATUS[status];
  return (
    <span aria-hidden className={cn('inline-grid size-4 shrink-0 place-items-center rounded-full', className)}>
      <Icon className="size-2.5" strokeWidth={2.75} />
    </span>
  );
}

/** The running total after every round, over how the round went, best player first. Starts at the latest round when there are too many to fit. */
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

  /** Stay at the latest round when the phone is turned. */
  const latest = useRef(true);

  const measure = useCallback(() => {
    const { scrollLeft, clientWidth, scrollWidth } = box.current!;
    const before = scrollLeft > 2;
    const after = scrollLeft + clientWidth < scrollWidth - 2;
    latest.current = !after;
    setHidden((old) => (old.before === before && old.after === after ? old : { before, after }));
  }, []);
  // The name column takes what is left over: no round is ever cut in half.
  const align = useCallback(() => {
    const element = box.current!;
    const [name, total] = [element.querySelector('th'), element.querySelector<HTMLElement>('th:last-child')];
    if (!name || !total) return;
    name.style.minWidth = '';
    element.style.scrollPaddingLeft = '';
    if (element.scrollWidth <= element.clientWidth) return;
    const free = element.clientWidth - total.offsetWidth - name.offsetWidth;
    const width = name.offsetWidth + (free > ROUND ? free % ROUND : 0);
    name.style.minWidth = `${width}px`;
    element.style.scrollPaddingLeft = `${width}px`;
  }, []);
  useLayoutEffect(() => {
    align();
    box.current!.scrollLeft = box.current!.scrollWidth - box.current!.clientWidth;
    measure();
    // Not at once: a change of width here would call it again.
    let frame = 0;
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { current: end } = latest;
        align();
        if (end) box.current!.scrollLeft = box.current!.scrollWidth;
        measure();
      });
    });
    watch.observe(box.current!);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, [align, measure, rounds.length]);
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
        className="snap-x snap-proximity overflow-x-auto rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        {...(scrolls && { tabIndex: 0, role: 'region', 'aria-label': 'Scores by round, scrolls sideways' })}
      >
        <table className="w-full border-collapse text-sm tabular-nums">
          <thead>
            <tr className="border-b text-xs text-muted-foreground">
              <th scope="col" className={cn('sticky left-0 z-1 bg-card py-1.5 pr-3 text-left', hidden.before && 'more-before')}>
                Player
              </th>
              {rounds.map((round) => (
                <th key={round.round_number} scope="col" style={{ minWidth: ROUND }} className="snap-start px-0.5 text-right font-semibold">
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
              const bot = findBot(bots?.[seat]);
              return (
                <tr key={seat} className="border-b last:border-0">
                  <th scope="row" className={cn('sticky left-0 z-1 bg-card py-2 pr-3 text-left leading-tight font-bold sm:whitespace-nowrap', hidden.before && 'more-before')}>
                    {/* On a phone the rounds need room beside the names. */}
                    <span className="inline-block w-max max-w-[min(8.5rem,36vw)] align-middle wrap-anywhere sm:max-w-none">{names[seat]}</span>
                    {winners.includes(seat) && <Crown className="ml-1 inline size-3.5" aria-label="Winner" />}
                    {bot && (
                      <span className="block text-xs font-normal text-muted-foreground">
                        <Bot className="inline size-3 align-[-1px]" aria-label="Bot" /> {bot.name}
                        {bot.skill?.rating != null && `, ${bot.skill.rating}`}
                      </span>
                    )}
                  </th>
                  {rounds.map((round) => {
                    const status = ending(round, seat);
                    return (
                      <td key={round.round_number} className="px-0.5 py-1.5 text-right">
                        <span className="block font-bold">{round.totals[seat]}</span>
                        <span className="flex items-center justify-end gap-0.5 text-xs text-muted-foreground">
                          {status && (
                            <>
                              <StatusDot status={status} />
                              <span className="sr-only">{STATUS[status].label}, </span>
                            </>
                          )}
                          <span className="sr-only">this round: </span>
                          {round.round_scores[seat]}
                        </span>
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
      {rounds.length > 0 && (
        <div aria-hidden className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>
            <b>Running total</b>, with that round's points below
          </span>
          {(Object.keys(STATUS) as Ending[])
            .filter((status) => rounds.some((round) => names.some((_, seat) => ending(round, seat) === status)))
            .map((status) => (
              <span key={status} className="inline-flex items-center gap-1">
                <StatusDot status={status} />
                {STATUS[status].label}
              </span>
            ))}
        </div>
      )}
    </div>
  );
}
