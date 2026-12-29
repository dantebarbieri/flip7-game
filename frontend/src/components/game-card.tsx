import { useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import type { ActionCode, CardCode, NumberCode } from '@/types';
import { ACTION_STYLES, INK, NUMBER_STYLES, PAPER, cardName, cardText, kindOf } from '@/lib/cards';
import { ACTION_ART, NUMBER_ART, part } from '@/components/card-art';
import { motionDelay, type CardMotion } from '@/lib/card-motion';
import { cn } from '@/lib/utils';

export type CardSize = 'xs' | 'sm' | 'md' | 'ml' | 'lg' | 'xl';

/** Card widths in pixels. Height is always 1.4 times the width. */
export const CARD_WIDTH: Record<CardSize, number> = { xs: 24, sm: 40, md: 60, ml: 84, lg: 104, xl: 156 };

/**
 * How much is drawn. Small cards trade the picture for a bigger number, so a
 * 24 px card is still readable at arm's length.
 */
type Detail = 'mini' | 'compact' | 'full';
const detailAt = (width: number): Detail => (width < 34 ? 'mini' : width < 80 ? 'compact' : 'full');

/* Each kind of card has its own outline, so color is never the only clue. */
const OUTLINE = {
  number: 'M10 0H90A10 10 0 0 1 100 10V130A10 10 0 0 1 90 140H10A10 10 0 0 1 0 130V10A10 10 0 0 1 10 0Z',
  modifier:
    'M10 0H90A10 10 0 0 1 100 10V60A10 10 0 0 0 100 80V130A10 10 0 0 1 90 140H10A10 10 0 0 1 0 130V80A10 10 0 0 0 0 60V10A10 10 0 0 1 10 0Z',
  action: 'M16 0H84L100 16V124L84 140H16L0 124V16Z',
};

function Words({ children, x, y, size, fill = PAPER, anchor = 'start', width }: {
  children: ReactNode;
  x: number;
  y: number;
  size: number;
  fill?: string;
  anchor?: 'start' | 'middle' | 'end';
  /** Squeeze to this width. */
  width?: number;
}) {
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fill={fill}
      textAnchor={anchor}
      textLength={width}
      lengthAdjust="spacingAndGlyphs"
      className="font-display"
    >
      {children}
    </text>
  );
}

function NumberFace({ card, detail }: { card: NumberCode; detail: Detail }) {
  const style = NUMBER_STYLES[card];
  const Art = NUMBER_ART[card];
  const wide = card.length > 1;
  if (detail === 'mini') {
    return (
      <>
        <path d={OUTLINE.number} fill={style.panel} />
        <Words x={50} y={74} size={74} anchor="middle" width={wide ? 86 : undefined}>
          {card}
        </Words>
        <svg x="26" y="86" width="48" height="48" viewBox="-4 -6 108 112">
          <Art />
        </svg>
      </>
    );
  }
  if (detail === 'compact') {
    return (
      <>
        <path d={OUTLINE.number} fill={PAPER} />
        <rect x="5" y="5" width="90" height="130" rx="6.5" fill={style.panel} />
        <Words x={11} y={54} size={54} width={wide ? 62 : undefined}>
          {card}
        </Words>
        <circle cx="60" cy="98" r="33" fill={style.glow} />
        <svg x="31" y="69" width="58" height="58" viewBox="-4 -6 108 112">
          <Art />
        </svg>
      </>
    );
  }
  return (
    <>
      <path d={OUTLINE.number} fill={PAPER} />
      <rect x="5" y="5" width="90" height="130" rx="6.5" fill={style.panel} />
      <circle cx="50" cy="81" r="37" fill={style.glow} />
      <circle cx="50" cy="81" r="41" fill="none" stroke={style.glow} strokeWidth="1.2" strokeDasharray="1.2 4" strokeLinecap="round" />
      <svg x="17" y="47" width="66" height="66" viewBox="-4 -6 108 112">
        <Art />
      </svg>
      <Words x={10} y={38} size={35} width={wide ? 41 : undefined}>
        {card}
      </Words>
      <g transform="rotate(180 50 70)">
        <Words x={10} y={26} size={19} width={wide ? 23 : undefined}>
          {card}
        </Words>
      </g>
    </>
  );
}

function ModifierFace({ card, detail }: { card: CardCode; detail: Detail }) {
  const double = card === 'x2';
  const [base, light, deep] = double ? ['#7b45c9', '#c9a5ff', '#2a0f52'] : ['#e9ac24', '#ffe08a', '#4a2c00'];
  const text = cardText(card);
  const mini = detail === 'mini';
  return (
    <>
      <path d={OUTLINE.modifier} fill={base} />
      {!mini && (
        <path
          d="M12 6H88A6 6 0 0 1 94 12V52A17 17 0 0 0 94 88V128A6 6 0 0 1 88 134H12A6 6 0 0 1 6 128V88A17 17 0 0 0 6 52V12A6 6 0 0 1 12 6Z"
          fill="none"
          stroke={deep}
          strokeOpacity=".55"
          strokeWidth="2"
          strokeDasharray="4 3"
        />
      )}
      {double ? (
        <>
          <circle cx="38" cy="70" r={mini ? 0 : 27} fill={light} fillOpacity=".45" {...part('double-left')} />
          <circle cx="62" cy="70" r={mini ? 0 : 27} fill={light} fillOpacity=".45" {...part('double-right')} />
        </>
      ) : (
        !mini && <circle cx="50" cy="70" r={detail === 'compact' ? 42 : 37} fill={light} {...part('coin', 50, 70)} />
      )}
      <g {...part('stamp', 50, 70)}>
      <Words
        x={50}
        y={mini ? 86 : 87}
        size={mini ? 46 : detail === 'compact' ? 52 : 48}
        fill={double ? PAPER : deep}
        anchor="middle"
        width={mini ? (text.length > 2 ? 74 : 62) : detail === 'compact' ? 76 : text.length > 2 ? 66 : 58}
      >
        {text}
      </Words>
      </g>
      {detail === 'full' && (
        <>
          <Words x={50} y={24} size={10} fill={double ? PAPER : deep} anchor="middle">
            {double ? 'DOUBLE' : 'BONUS'}
          </Words>
          <Words x={50} y={124} size={10} fill={double ? PAPER : deep} anchor="middle">
            {double ? 'NUMBERS' : 'POINTS'}
          </Words>
        </>
      )}
    </>
  );
}

function ActionFace({ card, detail }: { card: ActionCode; detail: Detail }) {
  const { color, deep, printed } = ACTION_STYLES[card];
  const Art = ACTION_ART[card];
  if (detail === 'mini') {
    return (
      <>
        <path d={OUTLINE.action} fill={deep} />
        <path d="M18 6H82L94 18V122L82 134H18L6 122V18Z" fill="none" stroke={color} strokeWidth="8" />
        <svg x="14" y="34" width="72" height="72" viewBox="0 0 100 100">
          <Art />
        </svg>
      </>
    );
  }
  return (
    <>
      <path d={OUTLINE.action} fill={deep} />
      <path d="M18 6H82L94 18V122L82 134H18L6 122V18Z" fill={color} />
      <g
        stroke={PAPER}
        strokeOpacity=".38"
        strokeWidth="5"
        style={{ clipPath: "path('M18 6H82L94 18V122L82 134H18L6 122V18Z')" }}
      >
        <path d="M6 44 44 6M6 66 66 6M6 88 88 6M6 110 94 22M14 124 94 44M32 128 94 66M54 128 94 88" />
      </g>
      <circle cx="50" cy="58" r="40" fill={deep} />
      <svg x="17" y="25" width="66" height="66" viewBox="0 0 100 100">
        <Art />
      </svg>
      <path d="M6 104H94V122L82 134H18L6 122Z" fill={deep} />
      <Words x={50} y={printed.length > 7 ? 124 : 125} size={printed.length > 7 ? 14 : 18} fill={color} anchor="middle" width={76}>
        {printed}
      </Words>
    </>
  );
}

export function CardBackFace() {
  return (
    <>
      <path d={OUTLINE.number} fill={PAPER} />
      <rect x="5" y="5" width="90" height="130" rx="6.5" fill="#2c2560" />
      <g fill="none" stroke="#5a4fa8" strokeWidth="1.6">
        <rect x="10" y="10" width="80" height="120" rx="4" />
        <circle cx="50" cy="70" r="36.5" />
        {Array.from({ length: 7 }, (_, i) => (
          <circle key={i} cx="50" cy="51.5" r="18" transform={`rotate(${(i * 360) / 7} 50 70)`} />
        ))}
      </g>
      <g fill="none" stroke="#5a4fa8" strokeWidth="1.6">
        <path d="M22 29.5H78M22 24.5H78M22 110.5H78M22 115.5H78" />
      </g>
      {Array.from({ length: 7 }, (_, i) => (
        <g key={i} transform={`rotate(${(i * 360) / 7} 50 70)`}>
          <path d="M50 42 56.5 57 50 65 43.5 57Z" fill={i === 0 ? '#ff7d5c' : '#f2b63d'} />
          <circle cx="50" cy="38" r="2.2" fill="#8fdcf5" />
        </g>
      ))}
      <g fill="#f2b63d">
        <path d="M17 14l3 5-3 5-3-5ZM83 14l3 5-3 5-3-5ZM17 116l3 5-3 5-3-5ZM83 116l3 5-3 5-3-5Z" />
      </g>
    </>
  );
}

/** Cracks or a strike drawn over a face, clear of the number. */
function Overlay({ mark }: { mark: 'cracked' | 'canceled' }) {
  if (mark === 'canceled') {
    return (
      <g>
        <path d="M14 126 86 14" stroke={INK} strokeWidth="15" strokeLinecap="round" />
        <path d="M14 126 86 14" stroke={PAPER} strokeWidth="8" strokeLinecap="round" />
      </g>
    );
  }
  return (
    <g fill="none" strokeLinejoin="bevel" strokeLinecap="round">
      {[
        { stroke: INK, strokeWidth: 9 },
        { stroke: PAPER, strokeWidth: 4 },
      ].map((line) => (
        <path key={line.stroke} {...line} d="M86 0 71 32 84 55 52 80 68 104 50 140M84 55 100 49M52 80 0 98M68 104 96 122" />
      ))}
    </g>
  );
}

interface GameCardProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** Omit for a face-down card. */
  card?: CardCode;
  /** A named size or a width in pixels. */
  size?: CardSize | number;
  /** `cracked`: the duplicate that busted. `canceled`: undone by a Second Chance. */
  mark?: 'cracked' | 'canceled';
  /** Out of play: faded and flat. */
  dimmed?: boolean;
  /** Picked out for attention with a raised, ringed look. */
  highlighted?: boolean;
  /** Hide from screen readers, when nearby text already names the card. */
  decorative?: boolean;
  /** Set the picture moving, once. Ignored when it is too small to see. */
  motion?: CardMotion;
}

/** Narrower cards than this have no picture worth animating. */
const MOTION_FROM = 40;

export default function GameCard({
  card,
  size = 'md',
  mark,
  dimmed,
  highlighted,
  decorative,
  motion,
  className,
  style,
  ...props
}: GameCardProps) {
  const width = typeof size === 'number' ? size : CARD_WIDTH[size];
  const detail = detailAt(width);
  const kind = card && kindOf(card);
  // Worked out once, so that a re-render does not restart or shift it.
  const [delay] = useState(() => (motion && card && width >= MOTION_FROM ? motionDelay(motion) : undefined));
  // Jumping to another moment takes the motion away from a card that had one.
  const moving = motion && delay !== undefined;
  let label = card ? cardName(card) : 'Face-down card';
  if (mark === 'cracked') label += ', duplicate';
  if (mark === 'canceled') label += ', canceled';
  return (
    <span
      className={cn('game-card', dimmed && 'game-card-dimmed', highlighted && 'game-card-highlighted', moving && 'art-play', className)}
      style={{ width, ...(moving && ({ '--art-ms': `${motion.ms}ms`, '--art-delay': `${delay}ms` } as CSSProperties)), ...style }}
      {...props}
    >
      <svg
        viewBox="0 0 100 140"
        className="block w-full select-none"
        {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
      >
        {!card && <CardBackFace />}
        {kind === 'number' && <NumberFace card={card as NumberCode} detail={detail} />}
        {kind === 'modifier' && <ModifierFace card={card as CardCode} detail={detail} />}
        {kind === 'action' && <ActionFace card={card as ActionCode} detail={detail} />}
        {mark && <Overlay mark={mark} />}
      </svg>
    </span>
  );
}
