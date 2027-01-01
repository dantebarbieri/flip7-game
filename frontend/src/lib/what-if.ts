import type { GameView, WhatIf } from '@/types';

/** "What if I had kept going?" in words. Every number comes from the engine. */

export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${(!teen && ['', 'st', 'nd', 'rd'][n % 10]) || 'th'}`;
}

/** How it would have ended. */
export function ending({ status, steps }: WhatIf): string {
  const last = ordinal(steps.length);
  if (status === 'active') return 'The rest stays hidden for now';
  if (status === 'busted') return `Bust on the ${last} card`;
  return status === 'flipped_seven' ? `Flip 7 on the ${last} card` : `Stopped by a Freeze after ${steps.length} ${steps.length === 1 ? 'card' : 'cards'}`;
}

/** What it would have been worth, next to what was banked. */
export function comparison({ status, banked, total, best, steps }: WhatIf): string {
  if (status === 'active') return total === banked ? `Still ${banked} points so far.` : `${total} points so far instead of ${banked}.`;
  if (status !== 'busted') return total === banked ? `Still ${banked} points.` : `${total} points instead of ${banked}.`;
  if (best === null) return `Staying on ${banked} was the best there was.`;
  return `Stopping after the ${ordinal(best + 1)} would have banked ${steps[best]!.total} instead of ${banked}.`;
}

/** The answers for `people`: bots do not wonder. */
export function whatIfs(view: GameView, people: number[]): WhatIf[] {
  return (view.what_ifs ?? []).filter(({ player }) => people.includes(player));
}
