import { LifeBuoy, TriangleAlert } from 'lucide-react';
import type { DrawOdds } from '@/types';
import { cn } from '@/lib/utils';

/** The odds helper. All numbers come from the engine. */
export default function BustMeter({ odds, className }: { odds: DrawOdds; className?: string }) {
  const covered = odds.saves > 0;
  const risky = covered ? odds.saves : odds.busts;
  const percent = odds.cards ? Math.round((100 * risky) / odds.cards) : 0;
  return (
    <div className={cn('@container text-xs', className)}>
      <div className="flex items-center justify-between gap-2 font-semibold">
        <span className="flex items-center gap-1">
          {covered ? <LifeBuoy className="size-3.5" aria-hidden /> : <TriangleAlert className="size-3.5" aria-hidden />}
          {covered ? `Duplicate ${percent}%, covered` : `Bust ${percent}%`}
        </span>
        <span className="text-right text-muted-foreground tabular-nums">
          {risky} of {odds.cards}<span className="@max-[21rem]:hidden"> cards</span>
          {odds.flip_sevens > 0 && `, ${odds.flip_sevens} for Flip 7`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={covered ? 'Chance of a duplicate' : 'Chance of busting'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="mt-1 h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full transition-[width] duration-300"
          style={{
            width: `${percent}%`,
            background: covered
              ? '#e2443b88'
              : 'repeating-linear-gradient(135deg, var(--destructive) 0 6px, color-mix(in srgb, var(--destructive) 70%, var(--card)) 6px 10px)',
          }}
        />
      </div>
    </div>
  );
}
