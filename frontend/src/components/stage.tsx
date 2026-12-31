import { motion } from 'motion/react';
import type { StagedCard, TableState } from '@/lib/table-state';
import { cardName } from '@/lib/cards';
import { Lifebuoy } from '@/components/card-art';
import GameCard from '@/components/game-card';
import { useStillness } from '@/hooks/use-reduced-motion';
import { LARGE_TEXT } from '@/lib/layout';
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
          data-face={faceUp ? 'up' : 'down'}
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
          className="pointer-events-none absolute top-1/2 left-1/2 w-[120%] -translate-x-1/2 -translate-y-1/2 drop-shadow-lg"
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
function RecentCards({ state, stageWidth, room, text }: { state: TableState; stageWidth: number; room: number; text: number }) {
  const side = (room - stageWidth) / 2 - 12;
  const width = Math.floor(Math.min(64, (side - 8) / 2, Math.max(24, stageWidth * 0.36)));
  const rows = 2 * (width * 1.4 + 16 * text) + 4 <= stageWidth * 1.4 + 4 ? 2 : 1;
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
          <span style={{ maxWidth: Math.min(96, (side - 8) / 2) }} className="truncate text-xs leading-4 font-semibold text-muted-foreground">
            {state.players[recent.player]!.name}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A name that may be cut short and words that may not. */
interface Phrase {
  name?: string;
  words: string;
}

/** What everyone is waiting for, while no card is in the air. */
function waitingFor(state: TableState, me: number): Phrase {
  const { needed, players } = state;
  if (!needed) return { words: '' };
  if (needed.type === 'RoundOver') return { words: 'Round over' };
  if (needed.type === 'GameOver') return { words: 'Game over' };
  return needed.player === me ? { words: 'Hit or stay?' } : { name: players[needed.player]!.name, words: 'is thinking' };
}

interface StageProps {
  state: TableState;
  me: number;
  /** Width of the card on the stage. */
  width: number;
  /** Width there is for the whole row. */
  room: number;
  /** Size of the text, where 1 is usual. */
  text?: number;
}

export default function Stage({ state, me, width, room, text = 1 }: StageProps) {
  const { staged, aside, players } = state;
  const who = staged ? players[staged.player]!.name : undefined;
  const waiting = waitingFor(state, me);
  // A small stage has no room for words: they go below it.
  const small = width < 84 * text;
  let caption: Phrase = small ? waiting : { words: '' };
  if (staged && state.needed?.type === 'ChooseTarget') {
    caption = { name: who, words: `${who === 'You' ? 'choose' : 'chooses'} who gets ${cardName(staged.card)}` };
  } else if (who) {
    const more = staged!.stillToFlip > 0 ? `, ${staged!.stillToFlip} more to come` : '';
    caption = who === 'You' ? { words: `Your card${more}` } : { name: `${who}’s`, words: `card${more}` };
  }
  return (
    <div className="mx-auto w-full max-w-[760px]">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
        <div className="justify-self-center">
          <DeckPile count={state.deckSize} size={Math.round(width * 0.62)} />
        </div>
        <div data-stage className="relative flex items-center justify-center" style={{ width, height: width * 1.4 }}>
          {staged ? (
            <motion.div key={staged.id} layoutId={`card-${staged.id}`} layoutDependency="stage" transition={{ type: 'spring', stiffness: 420, damping: 34 }}>
              <FlippingCard staged={staged} size={width} />
            </motion.div>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-[10%/7%] border-2 border-dashed border-input p-1 text-center">
              {!small && (
                <>
                  <span className="w-full font-display leading-tight text-balance" style={{ fontSize: Math.max(12, Math.min(20, width / 9)) }}>
                    {waiting.name && <span className="block truncate">{waiting.name}</span>}
                    {waiting.words}
                  </span>
                  <span className="text-xs font-semibold text-muted-foreground">Round {state.round}</span>
                </>
              )}
            </div>
          )}
        </div>
        <div className="flex w-full min-w-0 flex-col items-center gap-1 justify-self-center text-center text-xs font-semibold text-muted-foreground">
          {aside.length > 0 ? (
            <>
              <div className="flex gap-1">
                {aside.map((card, i) => (
                  <motion.div key={card.id} layoutId={`card-${card.id}`} layoutDependency={i}>
                    <GameCard card={card.card} size={Math.round(Math.min(48, width * 0.45))} />
                  </motion.div>
                ))}
              </div>
              <span className="w-full truncate leading-4">
                Set aside by <span className="block truncate">{players[aside[0]!.player]!.name}</span>
              </span>
            </>
          ) : (
            <RecentCards state={state} stageWidth={width} room={room} text={text} />
          )}
        </div>
      </div>
      {/* As wide as the table: names are long, and the card above is not. */}
      <p className={cn('mt-1 flex items-center justify-center gap-1 text-xs font-semibold text-muted-foreground', text > LARGE_TEXT ? 'h-10' : 'h-6')}>
        {staged?.faceUp && VERDICT[staged.outcome] ? (
          <Verdict outcome={staged.outcome} />
        ) : text > LARGE_TEXT ? (
          <span className="line-clamp-2 min-w-0 text-center leading-4 wrap-anywhere">
            {caption.name && <span className="inline-block max-w-[9ch] truncate align-bottom">{caption.name}</span>} {caption.words}
          </span>
        ) : (
          <>
            {caption.name && <span className="min-w-0 truncate">{caption.name}</span>}
            <span className="shrink-0">{caption.words}</span>
          </>
        )}
      </p>
    </div>
  );
}
