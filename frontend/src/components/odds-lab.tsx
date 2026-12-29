import { useMemo, useState } from 'react';
import { RotateCcw, Undo2 } from 'lucide-react';
import type { CardCode } from '@/types';
import BustMeter from '@/components/bust-meter';
import GameCard from '@/components/game-card';
import { Button } from '@/components/ui/button';
import { MODIFIERS, NUMBERS, cardName } from '@/lib/cards';
import { engine } from '@/lib/engine';

const CHOICES: CardCode[] = [...NUMBERS, ...MODIFIERS, 'second'];
const COPIES: Partial<Record<CardCode, number>> = { '0': 1, second: 3 };
const copies = (card: CardCode) => COPIES[card] ?? (Number(card) > 0 && !card.startsWith('+') ? Number(card) : 1);
const percent = (share: number) => `${Math.round(100 * share)}%`;

/** Build a line card by card and watch the odds move. */
export default function OddsLab() {
  const [taken, setTaken] = useState<CardCode[]>(['12', '5']);
  const now = useMemo(() => engine.explore(taken), [taken]);
  const over = now.status !== 'active';
  const left = (card: CardCode) => copies(card) - taken.filter((c) => c === card).length;
  return (
    <div className="max-w-[640px] space-y-4 rounded-2xl border bg-card p-4">
      <div className="flex min-h-[84px] flex-wrap items-center gap-1.5" role="group" aria-label="Your line">
        {now.cards.map((card, i) => (
          <GameCard key={i} card={card} size={52} mark={now.status === 'busted' && i === now.cards.length - 1 ? 'cracked' : undefined} />
        ))}
        {!now.cards.length && <p className="text-sm text-muted-foreground">Tap a card below to take it.</p>}
        <div className="ml-auto text-right">
          <span className="block font-display text-3xl">{now.score.total}</span>
          <span className="text-xs text-muted-foreground">points</span>
        </div>
      </div>
      <div aria-live="polite" className="min-h-[104px]">
        {over ? (
          <p className="font-semibold">{now.status === 'busted' ? 'Bust! That was a duplicate. The line is worth nothing.' : 'Flip 7! The round ends here, with 15 bonus points.'}</p>
        ) : (
          <>
            <BustMeter odds={now.odds} />
            <dl className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(4.8rem,1fr))] gap-2 text-center text-xs text-muted-foreground">
              <div>
                <dd className="font-display text-lg text-foreground">{now.score.total}</dd>
                <dt>if you stay</dt>
              </div>
              <div>
                <dd className="font-display text-lg text-foreground">{now.hit_value.toFixed(1)}</dd>
                <dt>on average after one more card</dt>
              </div>
              <div>
                <dd className="font-display text-lg text-foreground">{percent(now.flip_three_bust)}</dd>
                <dt>bust on a Flip Three</dt>
              </div>
            </dl>
          </>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(46px,1fr))] gap-1.5">
        {CHOICES.map((card) => {
          const remaining = left(card);
          return (
            <button
              key={card}
              type="button"
              disabled={over || remaining === 0}
              onClick={() => setTaken([...taken, card])}
              aria-label={`Take ${cardName(card)}, ${remaining} left`}
              className="flex cursor-pointer flex-col items-center gap-0.5 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-default disabled:opacity-35"
            >
              <GameCard card={card} size={40} decorative />
              <span className="text-xs text-muted-foreground tabular-nums">{remaining} left</span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={!taken.length} onClick={() => setTaken(taken.slice(0, -1))}>
          <Undo2 /> Undo
        </Button>
        <Button variant="secondary" size="sm" disabled={!taken.length} onClick={() => setTaken([])}>
          <RotateCcw /> Empty
        </Button>
      </div>
    </div>
  );
}
