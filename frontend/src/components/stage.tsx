import { motion } from 'motion/react';
import type { StagedCard, TableState } from '@/lib/table-state';
import { cardName } from '@/lib/cards';
import { Lifebuoy } from '@/components/card-art';
import GameCard from '@/components/game-card';
import { useStillness } from '@/hooks/use-reduced-motion';
import { cn } from '@/lib/utils';

const VERDICT: Partial<Record<StagedCard['outcome'], { text: string; className: string }>> = {
  close: { text: 'Phew!', className: 'bg-good text-background' },
  bust: { text: 'Bust!', className: 'bg-destructive text-background' },
  save: { text: 'Saved!', className: 'bg-[#ff8f7a] text-[#4a0b16]' },
};

/** The card everybody is watching. */
function FlippingCard({ staged, size }: { staged: StagedCard; size: number }) {
  const still = useStillness();
  const { faceUp, outcome, tension } = staged;
  const trembling = !faceUp && tension > 0 && !still;
  return (
    <motion.div
      className="flip-stage relative"
      style={{ width: size }}
      animate={faceUp && outcome === 'bust' ? { x: [0, -12, 11, -8, 5, 0], transition: { delay: 0.28, duration: 0.4 } } : { x: 0 }}
    >
      {/* Tension: the card rises off the table and starts to shake. */}
      <motion.div
        animate={
          trembling
            ? { rotate: [0, -1.5 * tension, 1.5 * tension, 0], scale: 1 + 0.05 * tension, y: -4 * tension }
            : { rotate: 0, scale: 1, y: 0 }
        }
        transition={trembling ? { rotate: { duration: 0.16, repeat: Infinity }, default: { duration: 0.35 } } : { duration: 0.2 }}
      >
        <motion.div
          className="flip-card"
          initial={{ rotateY: still ? 0 : 180 }}
          animate={{ rotateY: faceUp ? 0 : 180 }}
          transition={{ duration: still ? 0 : 0.3, ease: [0.3, 0, 0.2, 1.3] }}
        >
          <div className="flip-side">
            <GameCard
              card={staged.card}
              size={size}
              decorative={!faceUp}
              // A new card on the turn: the motion must not start behind the back.
              key={faceUp ? 'up' : 'down'}
              motion={faceUp ? staged.motion : undefined}
              mark={faceUp && outcome === 'bust' ? 'cracked' : faceUp && outcome === 'save' ? 'canceled' : undefined}
            />
          </div>
          <div className="flip-side flip-side-back" aria-hidden>
            <GameCard size={size} decorative />
          </div>
        </motion.div>
      </motion.div>
      {faceUp && outcome === 'save' && (
        <motion.svg
          viewBox="0 0 100 100"
          aria-hidden
          className="absolute top-1/2 left-1/2 w-[120%] -translate-x-1/2 -translate-y-1/2 drop-shadow-lg"
          initial={{ scale: 2.4, opacity: 0, rotate: -90 }}
          animate={{ scale: 1, opacity: 1, rotate: 0 }}
          transition={{ delay: still ? 0 : 0.3, type: 'spring', stiffness: 260, damping: 16 }}
        >
          <Lifebuoy />
        </motion.svg>
      )}
    </motion.div>
  );
}

/** Takes the caption's place under the card, so it never covers anything. */
function Verdict({ outcome }: { outcome: StagedCard['outcome'] }) {
  const still = useStillness();
  const verdict = VERDICT[outcome];
  if (!verdict) return null;
  return (
    <motion.span
      className={cn('rounded-full px-3 font-display text-sm leading-6 whitespace-nowrap shadow-md', verdict.className)}
      initial={{ scale: 0 }}
      animate={{ scale: 1 }}
      transition={{ delay: still ? 0 : 0.28, type: 'spring', stiffness: 500, damping: 18 }}
    >
      {verdict.text}
    </motion.span>
  );
}

/** A deck whose thickness shows roughly how much is left. */
export function DeckPile({ count, size }: { count: number; size: number }) {
  const layers = Math.min(5, Math.ceil(count / 19));
  return (
    <div className="flex flex-col items-center gap-1">
      <div className="relative" style={{ width: size, aspectRatio: '100 / 140' }}>
        {count === 0 && <div className="absolute inset-0 rounded-[10%/7%] border-2 border-dashed border-input" />}
        {Array.from({ length: layers }, (_, i) => (
          <GameCard
            key={i}
            size={size}
            decorative
            className="absolute"
            style={{ left: -i * 1.5, top: -i * 2 }}
          />
        ))}
      </div>
      <span className="text-xs font-semibold text-muted-foreground tabular-nums">{count} left</span>
    </div>
  );
}

/** The last few cards turned over and whose they were. */
function RecentCards({ state, stageWidth, room }: { state: TableState; stageWidth: number; room: number }) {
  const side = (room - stageWidth) / 2 - 12;
  const width = Math.floor(Math.min(64, (side - 8) / 2, Math.max(24, stageWidth * 0.36)));
  const rows = stageWidth >= 84 ? 2 : 1;
  return (
    <ul className="grid grid-cols-2 gap-x-2 gap-y-1" aria-label="Last cards">
      {state.recent.slice(0, rows * 2).map((recent, i) => (
        <li key={recent.id} className="flex flex-col items-center">
          <GameCard
            className={cn(i > 0 && 'opacity-70')}
            card={recent.card}
            size={width}
            mark={recent.outcome === 'bust' ? 'cracked' : recent.outcome === 'save' ? 'canceled' : undefined}
          />
          <span style={{ maxWidth: width + 8 }} className="truncate text-[10px] leading-4 font-semibold text-muted-foreground">
            {state.players[recent.player]!.name}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What everyone is waiting for, while no card is in the air. */
function waitingFor(state: TableState, me: number): string {
  const { needed, players } = state;
  if (!needed) return '';
  if (needed.type === 'RoundOver') return 'Round over';
  if (needed.type === 'GameOver') return 'Game over';
  return needed.player === me ? 'Hit or stay?' : `${players[needed.player]!.name} is thinking`;
}

interface StageProps {
  state: TableState;
  me: number;
  /** Width of the card on the stage. */
  width: number;
  /** Width there is for the whole row. */
  room: number;
}

export default function Stage({ state, me, width, room }: StageProps) {
  const { staged, aside, players } = state;
  const who = staged ? players[staged.player]!.name : undefined;
  let caption = '';
  if (staged && state.needed?.type === 'ChooseTarget') {
    caption = `${who} ${who === 'You' ? 'choose' : 'chooses'} who gets ${cardName(staged.card)}`;
  } else if (who) {
    caption = who === 'You' ? 'Your card' : `${who}’s card`;
    if (staged!.stillToFlip > 0) caption += `, ${staged!.stillToFlip} more to come`;
  }
  return (
    <div className="mx-auto grid w-full max-w-[760px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
      <div className="justify-self-center">
        <DeckPile count={state.deckSize} size={Math.round(width * 0.62)} />
      </div>
      <div data-stage className="flex flex-col items-center gap-1" style={{ width }}>
        <div className="relative flex items-center justify-center" style={{ width, height: width * 1.4 }}>
          {staged ? (
            <motion.div key={staged.id} layoutId={`card-${staged.id}`} layoutDependency="stage" transition={{ type: 'spring', stiffness: 420, damping: 34 }}>
              <FlippingCard staged={staged} size={width} />
            </motion.div>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-[10%/7%] border-2 border-dashed border-input p-1 text-center">
              <span
                className={cn('leading-tight text-balance', width < 84 ? 'text-[11px] font-bold' : 'font-display')}
                style={width < 84 ? undefined : { fontSize: Math.min(20, width / 8) }}
              >
                {waitingFor(state, me)}
              </span>
              {width >= 84 && <span className="text-xs font-semibold text-muted-foreground">Round {state.round}</span>}
            </div>
          )}
        </div>
        <span className="flex h-6 items-center text-xs font-semibold whitespace-nowrap text-muted-foreground">
          {staged?.faceUp && VERDICT[staged.outcome] ? <Verdict outcome={staged.outcome} /> : caption}
        </span>
      </div>
      <div className="flex flex-col items-center gap-1 justify-self-center text-center text-xs font-semibold text-muted-foreground">
        {aside.length > 0 ? (
          <>
            <div className="flex gap-1">
              {aside.map((card, i) => (
                <motion.div key={card.id} layoutId={`card-${card.id}`} layoutDependency={i}>
                  <GameCard card={card.card} size={Math.round(Math.min(48, width * 0.45))} />
                </motion.div>
              ))}
            </div>
            <span>Set aside by {players[aside[0]!.player]!.name}</span>
          </>
        ) : (
          <RecentCards state={state} stageWidth={width} room={room} />
        )}
      </div>
    </div>
  );
}
