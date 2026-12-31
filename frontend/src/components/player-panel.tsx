import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { Bot, Crown, Layers, WifiOff } from 'lucide-react';
import type { ActionCode, BotDescription, LineStatus } from '@/types';
import { LARGE_TEXT, type PanelLayout } from '@/lib/layout';
import type { PlacedCard, TablePlayer } from '@/lib/table-state';
import { isNumber } from '@/lib/table-state';
import { ACTION_STYLES } from '@/lib/cards';
import { STATUS } from '@/lib/line-status';
import GameCard from '@/components/game-card';
import { Burst, FrostOverlay, Rays } from '@/components/effects';
import { useStillness } from '@/hooks/use-reduced-motion';
import { cn } from '@/lib/utils';

const SLOTS = 7;

function StatusChip({ status, compact }: { status: LineStatus; compact?: boolean }) {
  if (status === 'active') return null;
  const { label, icon: Icon, className } = STATUS[status];
  return (
    <motion.span
      key={status}
      // Grows into place: any bigger and it would cover the score and the cards.
      initial={{ scale: 0.4, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 500, damping: 24 }}
      className={cn(
        'inline-flex items-center gap-1 rounded-full font-bold whitespace-nowrap',
        compact ? 'px-1.5 text-xs leading-4' : 'px-2 py-0.5 text-xs',
        className,
      )}
    >
      {!compact && <Icon className="size-3" aria-hidden />}
      {label}
    </motion.span>
  );
}

/** A card in its place. `layoutId` makes it fly in from wherever it was. */
function Placed({ placed, size, fill, player, index }: {
  placed: PlacedCard;
  size: number;
  /** Stretch to the slot instead of using the size's own width. */
  fill?: boolean;
  player: TablePlayer;
  index: number;
}) {
  const busted = player.status === 'busted';
  const seven = player.status === 'flipped_seven';
  const duplicate =
    busted && isNumber(placed.card) && player.cards.findLast((c) => isNumber(c.card))?.id === placed.id;
  // Knocked askew by a bust, each card a little differently.
  // A thin row has no room for much of that.
  const thin = size < 30;
  const tilt = busted ? (((placed.id * 37) % 15) - 7) * (thin ? 0.5 : 1) : 0;
  return (
    <motion.span
      layoutId={`card-${placed.id}`}
      // Fly only on a change of place, not whenever the panel itself moves.
      layoutDependency={index}
      className="block"
      style={{ zIndex: 1 }}
      animate={{ rotate: tilt, y: seven ? [0, Math.max(-14, size * -0.2), 0] : busted && !thin ? 2 : 0 }}
      transition={{
        layout: { type: 'spring', stiffness: 420, damping: 34 },
        rotate: { type: 'spring', stiffness: 300, damping: 12 },
        y: seven ? { duration: 0.45, delay: index * 0.07, repeat: 1 } : { duration: 0.2 },
      }}
    >
      <GameCard
        card={placed.card}
        size={size}
        motion={placed.motion}
        className="block"
        style={fill ? { width: '100%' } : undefined}
        dimmed={busted && !duplicate}
        mark={duplicate ? 'cracked' : undefined}
      />
    </motion.span>
  );
}

/** Seven places for number cards. The empty ones show how far a Flip 7 is. */
function NumberSlots({ player, size, gap, shown = SLOTS }: {
  player: TablePlayer;
  size: number;
  gap: string;
  /** Empty places past this one are left out. */
  shown?: number;
}) {
  const numbers = player.cards.filter((c) => isNumber(c.card));
  const out = player.status !== 'active' && player.status !== 'flipped_seven';
  return (
    <div className={cn('grid grid-cols-7', gap)}>
      {Array.from({ length: SLOTS }, (_, i) => {
        const placed = numbers[i];
        return (
          <div key={i} className="relative" style={{ aspectRatio: '100 / 140' }}>
            {placed ? (
              // Without the key, a table sent again while a card flies would leave it there.
              <Placed key={placed.id} placed={placed} size={size} fill player={player} index={i} />
            ) : i < shown && (
              <div
                className={cn(
                  'absolute inset-0 flex items-center justify-center rounded-[10%/7%] border border-dashed border-input',
                  out && 'opacity-40',
                )}
                aria-hidden
              >
                {i === SLOTS - 1 && <span className="font-display text-xs text-muted-foreground">7</span>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Modifier and action cards, overlapping when there are many. */
function Extras({ player, size, room }: { player: TablePlayer; size: number; room: number }) {
  const extras = player.cards.filter((c) => !isNumber(c.card));
  const width = size;
  const step = extras.length > 1 ? Math.min(width + 3, (room - width) / (extras.length - 1)) : 0;
  return (
    <div className="flex">
      {extras.map((placed, i) => (
        <div key={placed.id} style={{ marginLeft: i ? step - width : 0 }}>
          <Placed placed={placed} size={size} player={player} index={i} />
        </div>
      ))}
    </div>
  );
}

/**
 * Numbers with the other cards beside them. When there are many, those take over
 * the empty places, and then all shrink a little, so that each can still be read.
 */
function Strip({ player, slot, gap, width }: { player: TablePlayer; slot: number; gap: number; width: number }) {
  const count = player.cards.length;
  const numbers = player.cards.filter((c) => isNumber(c.card)).length;
  const extras = count - numbers;
  const size = extras ? Math.min(slot, Math.max(18, Math.floor((width - (count - 1) * gap) / count))) : slot;
  const slots = SLOTS * (size + gap);
  const room = width - numbers * (size + gap);
  const taken = extras && Math.min(room, extras * size + (extras - 1) * gap);
  const left = Math.min(slots + 2, width - taken);
  return (
    <div className="relative" style={{ width, height: slot * 1.4 }}>
      <div style={{ width: slots - gap }}>
        <NumberSlots player={player} size={size} gap={gap > 2 ? 'gap-[4px]' : 'gap-[2px]'} shown={extras ? Math.floor((left + gap) / (size + gap)) : SLOTS} />
      </div>
      <div className="absolute top-0" style={{ left }}>
        <Extras player={player} size={size} room={taken} />
      </div>
    </div>
  );
}

interface PlayerPanelProps {
  player: TablePlayer;
  /** The bot in this seat, described where there is room. */
  bot?: BotDescription;
  layout: PanelLayout;
  /** How wide the panel is, and a card in a compact one. */
  width: number;
  slot: number;
  /** Size of the text, where 1 is usual. */
  text?: number;
  /** Save height on a short screen. Only for the `main` layout. */
  tight?: boolean;
  isDealer?: boolean;
  /** It is this player's turn, or cards are being turned for them. */
  isCurrent?: boolean;
  isLeader?: boolean;
  /** Lost their connection. */
  isAway?: boolean;
  /** An action card is looking for a target and this player is allowed. */
  targetFor?: ActionCode;
  onTarget?: () => void;
}

export default function PlayerPanel({
  player,
  bot,
  layout,
  width,
  slot,
  text = 1,
  tight,
  isDealer,
  isCurrent,
  isLeader,
  isAway,
  targetFor,
  onTarget,
}: PlayerPanelProps) {
  const still = useStillness();
  const { status } = player;
  const row = layout === 'row' || layout === 'slim';
  const pair = layout === 'pair';
  const line = layout === 'line' || pair;
  const main = layout === 'main';

  const badges = (
    <>
      {isAway && <WifiOff className="size-3 shrink-0 text-destructive" aria-label="Not connected" />}
      {isLeader && <Crown className="size-3 shrink-0 text-muted-foreground" aria-label="In the lead" />}
      {isDealer && <Layers className="size-3 shrink-0 text-muted-foreground" aria-label="Dealer" />}
    </>
  );
  const rating = bot?.skill?.rating;
  const small = row || pair || (main && width < 500);
  // A person whose seat a bot took over can have a name that needs all the room.
  // In older games the name says which bot it is.
  const spelled = !!bot && player.name.length <= 8 && !player.name.startsWith(bot.name);
  // In a tight row the badges go with the points: the name needs its line.
  const name = (
    <span className="flex max-w-full min-w-0 items-center gap-1">
      <span className={cn('truncate font-bold', row || pair ? 'text-xs leading-4' : 'text-base leading-5')}>{player.name}</span>
      {bot && small && <Bot className="size-3 shrink-0 text-muted-foreground" aria-label={`Bot, ${bot.name}`} />}
      {!row && badges}
      {bot && !small && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1 text-xs leading-4 font-semibold text-muted-foreground tabular-nums">
          {spelled ? <span aria-hidden>{bot.name}</span> : <Bot className="size-3" aria-hidden />}
          <span aria-hidden>{rating}</span>
          <span className="sr-only">
            Bot, {bot.name}
            {rating != null && `, rated ${rating}`}
          </span>
        </span>
      )}
    </span>
  );
  const total = (
    <span
      className={cn(
        'flex items-center gap-1 whitespace-nowrap tabular-nums',
        // Gray would be lost on frost and gold.
        status === 'frozen' || status === 'flipped_seven' ? 'text-foreground' : 'text-muted-foreground',
        row || pair ? 'text-xs leading-4' : 'text-sm leading-4',
      )}
    >
      <span>{player.total} pts</span>
      {row && badges}
    </span>
  );
  const score = (
    <motion.span
      // Each change gives a small kick, so a climbing score is noticed.
      key={player.score.total}
      initial={{ scale: row || pair ? 1.15 : 1.35 }}
      animate={{ scale: 1 }}
      transition={{ duration: 0.2 }}
      className={cn(
        'font-display tabular-nums',
        row || pair ? 'text-base leading-4.5' : main && !tight ? 'text-2xl leading-7' : 'text-xl leading-6',
        status === 'busted' && 'text-destructive',
      )}
      aria-label={`${player.score.total} this round`}
    >
      {player.score.total}
    </motion.span>
  );

  // Beside the name and the score.
  const large = text > LARGE_TEXT;
  const room = Math.max(60, Math.min(main ? 150 : 110, width - 26 * text - 130 * text));
  let body: ReactNode;
  if (row) {
    body = (
      <div className={cn('flex items-center gap-1.5', layout === 'slim' ? 'h-[34px]' : 'h-9')}>
        <div className="flex min-w-0 flex-1 flex-col items-start">
          {name}
          {total}
        </div>
        <Strip player={player} slot={slot} gap={2} width={Math.min(width - 158, 12 * (slot + 2))} />
        <div className="flex w-12.5 shrink-0 flex-col items-end">
          {score}
          <StatusChip status={status} compact />
        </div>
      </div>
    );
  } else if (line) {
    body = (
      <div className={pair ? undefined : 'space-y-1'}>
        {large ? (
          <>
            <div className="flex h-4.5 items-center justify-between gap-2">
              {name}
              {score}
            </div>
            <div className="flex h-4.5 items-center justify-between gap-2">
              {total}
              <StatusChip status={status} compact />
            </div>
          </>
        ) : (
          <div className={cn('flex items-center gap-2', pair ? 'h-4.5' : 'h-5')}>
            {name}
            {total}
            <span className="ml-auto flex shrink-0 items-center gap-2">
              <StatusChip status={status} compact />
              {score}
            </span>
          </div>
        )}
        <Strip player={player} slot={slot} gap={pair ? 2 : 4} width={width - (pair ? 18 : 26) * text} />
      </div>
    );
  } else {
    body = (
      <div className={tight ? 'space-y-1.5' : 'space-y-2'}>
        <div className={cn('flex items-center gap-2', main ? (tight ? 'h-9.5' : 'h-12') : 'h-8.75')}>
          <div className="flex min-w-0 flex-col items-start">
            {name}
            {total}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {!large && <Extras player={player} size={main ? (tight ? 27 : 34) : 25} room={room} />}
            <div className="flex min-w-11 flex-col items-end">
              {score}
              <StatusChip status={status} compact={!main || tight} />
            </div>
          </div>
        </div>
        {large && (
          <div className="h-[38px]">
            <Extras player={player} size={27} room={width - 26 * text} />
          </div>
        )}
        <NumberSlots player={player} size={main ? 60 : 46} gap={main ? 'gap-1 lg:gap-2' : 'gap-1'} />
      </div>
    );
  }

  const className = cn(
    'relative isolate block w-full rounded-xl border bg-card text-left text-card-foreground transition-[border-color,box-shadow] duration-200',
    layout === 'slim' ? 'rounded-lg px-2 py-0' : row ? 'px-2 py-[3px]' : pair ? 'px-2 py-px' : line ? 'px-3 py-1' : main ? (tight ? 'px-3 py-1.5' : 'px-3 py-2 lg:p-3') : 'p-3',
    isCurrent && 'border-ring shadow-[inset_4px_0_0_var(--ring)]',
    targetFor && 'target-pulse cursor-pointer border-ring ring-1 ring-ring outline-none hover:bg-muted focus-visible:ring-4 focus-visible:ring-ring/60',
  );
  const content = (
    <>
      {status === 'flipped_seven' && <Rays />}
      {status === 'frozen' && <FrostOverlay />}
      {body}
      {status === 'flipped_seven' && <Burst />}
      {/* Would cover the score in a row. The stage says what is being chosen. */}
      {targetFor && !row && !line && !tight && (
        <span className="absolute -top-2 right-2 z-10 rounded-full bg-ring px-2 text-xs leading-4 font-bold text-background">
          {ACTION_STYLES[targetFor].name}?
        </span>
      )}
    </>
  );
  const shake = status === 'busted' && !still ? { x: [0, -9, 8, -6, 4, 0] } : { x: 0 };

  if (targetFor) {
    return (
      <button
        type="button"
        className={className}
        onClick={onTarget}
        aria-label={`${ACTION_STYLES[targetFor].name}: choose ${player.name}${bot ? ` (${bot.name} bot)` : ''}, ${player.score.total} points this round, ${player.total} banked`}
      >
        {content}
      </button>
    );
  }
  return (
    <motion.section aria-current={isCurrent || undefined} className={className} initial={false} animate={shake} transition={{ duration: 0.4 }} aria-label={player.name}>
      {content}
    </motion.section>
  );
}
