import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { GameView, WhatIf, WhatIfStep } from '@/types';
import GameCard from '@/components/game-card';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { useStillness } from '@/hooks/use-reduced-motion';
import { useSettings } from '@/hooks/use-settings';
import { cardName } from '@/lib/cards';
import { comparison, ending } from '@/lib/what-if';
import { cn } from '@/lib/utils';

/** Between one card and the next. */
const EACH = 750;

const percent = ({ odds }: WhatIfStep) => odds && Math.round((100 * odds.busts) / odds.cards);

/** One person's cards, turned over one at a time the first time around. */
function Run({ whatIf, seen, onSeen }: { whatIf: WhatIf; seen: boolean; onSeen: () => void }) {
  const still = useStillness();
  const { settings } = useSettings();
  const { steps, status } = whatIf;
  const [shown, setShown] = useState(seen || still || settings.speed === 'instant' ? steps.length : 1);
  const done = shown >= steps.length;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) {
      onSeen();
      end.current?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const timer = setTimeout(() => setShown(shown + 1), EACH);
    return () => clearTimeout(timer);
    // `onSeen` is new on every render and only notes something down.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, done]);

  const last = steps[shown - 1]!;
  const verdict = `${ending(whatIf)}${status === 'flipped_seven' ? '!' : '.'}`;
  return (
    <div>
      <ol className="flex flex-wrap gap-x-1.5 gap-y-2">
        {steps.slice(0, shown).map((step, i) => {
          const bust = status === 'busted' && i === steps.length - 1;
          const chance = percent(step);
          return (
            <li key={i} className="w-14 text-center text-xs leading-4 font-semibold tabular-nums">
              <motion.div initial={still || seen ? false : { rotateY: 90, y: -8 }} animate={{ rotateY: 0, y: 0 }} transition={{ duration: 0.25 }}>
                <GameCard card={step.card} size={48} className="mx-auto block" mark={bust ? 'cracked' : step.saved ? 'canceled' : undefined} />
              </motion.div>
              {chance !== undefined && (
                <span className="block text-muted-foreground">
                  {chance}% bust
                </span>
              )}
              <span className={cn('block', bust && 'text-destructive')}>{bust ? 'Bust' : `${step.total} pts`}</span>
            </li>
          );
        })}
      </ol>
      {/* Keeps its height, so the sheet does not grow at the end. */}
      <div ref={end} className={cn('mt-3 min-h-11', !done && 'invisible')}>
        <p className={cn('font-display text-lg leading-tight', status === 'busted' && 'text-destructive')}>{verdict}</p>
        <p className="mt-0.5 text-sm font-semibold">{comparison(whatIf)}</p>
      </div>
      <p className="sr-only" role="status">
        {done ? `${verdict} ${comparison(whatIf)}` : cardName(last.card)}
      </p>
    </div>
  );
}

/** Beside "Next round". */
export function WhatIfButton({ onOpen }: { onOpen: () => void }) {
  return (
    <Button
      size="lg"
      variant="secondary"
      className="h-auto min-h-13 min-w-0 flex-col gap-0 rounded-xl px-2 font-display text-lg leading-tight whitespace-normal"
      onClick={onOpen}
    >
      What if?
      <span className="font-sans text-xs font-semibold">The next cards</span>
    </Button>
  );
}

/** What everyone who stayed would have drawn. */
export function WhatIfDialog({ open, onClose, view, found, me }: {
  open: boolean;
  onClose: () => void;
  view: GameView;
  found: WhatIf[];
  /** Shown at once. The others wait to be asked for. */
  me?: number;
}) {
  const [asked, setAsked] = useState<number[]>([]);
  const seen = useRef(new Set<number>());
  useEffect(() => {
    setAsked([]);
    seen.current.clear();
  }, [view.round_number]);

  const only = found.length === 1;
  return (
    <Dialog open={open} onOpenChange={onClose} title="What if?" description="The next cards in the deck, if you had kept going after everyone else finished.">
      <div className="space-y-5">
        {found.map((whatIf) => {
          const { player } = whatIf;
          const name = view.names[player]!;
          return (
            <section key={player} aria-label={name}>
              {(!only || name !== 'You') && <h3 className="mb-2 font-bold wrap-anywhere">{name}</h3>}
              {only || player === me || asked.includes(player) ? (
                <Run whatIf={whatIf} seen={seen.current.has(player)} onSeen={() => seen.current.add(player)} />
              ) : (
                <Button variant="secondary" className="h-11 w-full" onClick={() => setAsked([...asked, player])}>
                  Turn over the cards
                </Button>
              )}
            </section>
          );
        })}
        <p className="text-xs text-muted-foreground">
          {found[0]?.steps[0]?.odds && 'The percentage is the chance to bust just before each card. '}
          {view.action_needed.type === 'GameOver'
            ? 'This changes nothing about the result.'
            : view.rules_name === 'Reshuffle'
              ? 'All cards are shuffled again before the next round, so this gives nothing away.'
              : 'These cards open the next round, before anyone has a choice to make, so this gives nothing away.'}
        </p>
      </div>
    </Dialog>
  );
}
