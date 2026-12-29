import { Bomb, Hand, Snowflake, Sparkles } from 'lucide-react';
import type { LineStatus } from '@/types';

/** How a finished line is named and drawn, at the table and on the scorecard. */
export const STATUS: Record<Exclude<LineStatus, 'active'>, { label: string; icon: typeof Hand; className: string }> = {
  stayed: { label: 'Stayed', icon: Hand, className: 'bg-good text-background' },
  frozen: { label: 'Frozen', icon: Snowflake, className: 'bg-frost text-background' },
  busted: { label: 'Bust', icon: Bomb, className: 'bg-destructive text-background' },
  flipped_seven: { label: 'Flip 7', icon: Sparkles, className: 'bg-accent text-accent-foreground' },
};
