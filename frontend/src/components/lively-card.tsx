import { useState, type ComponentProps } from 'react';
import type { CardCode } from '@/types';
import type { CardMotion } from '@/lib/card-motion';
import { cardName } from '@/lib/cards';
import GameCard from '@/components/game-card';
import { useStillness } from '@/hooks/use-reduced-motion';

const MS = 1000;

/** A card that comes to life when pointed at, tapped or focused. */
export default function LivelyCard({ card, size, play }: {
  card: CardCode;
  size?: ComponentProps<typeof GameCard>['size'];
  /** Change it to play from outside. */
  play?: number;
}) {
  const still = useStillness();
  const [own, setOwn] = useState<CardMotion>();
  const [last, setLast] = useState(play);
  const [startedAt, setStartedAt] = useState(0);
  const start = () => {
    // A tap also focuses and points: once is enough.
    if (still || performance.now() - startedAt < MS) return;
    setStartedAt(performance.now());
    setOwn({ ms: MS });
  };
  if (play !== last) {
    setLast(play);
    if (!still) setOwn({ ms: MS });
  }
  if (still) return <GameCard card={card} size={size} />;
  return (
    <button
      type="button"
      className="cursor-pointer rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      aria-label={`${cardName(card)}: play its animation`}
      onPointerEnter={start}
      onFocus={start}
      onClick={start}
    >
      <Restarting card={card} size={size} motion={own} />
    </button>
  );
}

/** A new motion needs a new element, or the browser would not start over. */
function Restarting({ motion, ...props }: { card: CardCode; size?: ComponentProps<typeof GameCard>['size']; motion?: CardMotion }) {
  const [run, setRun] = useState({ motion, count: 0 });
  if (run.motion !== motion) setRun({ motion, count: run.count + 1 });
  return <GameCard key={run.count} {...props} motion={motion} decorative />;
}
