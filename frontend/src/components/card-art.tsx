import type { CSSProperties, ReactElement } from 'react';
import type { ActionCode, NumberCode } from '@/types';
import { INK, PAPER } from '@/lib/cards';

/*
 * Original artwork, one drawing per number and per action. Everything is drawn
 * in a 100 by 100 box and only uses flat shapes, so it stays crisp at any size.
 *
 * Moving parts are marked with `part`. They hold still until the card asks for
 * its motion; see card-motion.css, where every motion starts and ends at rest.
 */

const GOLD = '#f7c548';
const RED = '#e2443b';

/** A part that moves around the pivot `x`, `y`. `order` staggers equal parts. */
const part = (name: string, x = 50, y = 50, order = 0, extra: Record<string, string> = {}) => ({
  className: `a-${name}`,
  style: { transformOrigin: `${x}px ${y}px`, '--order': order, ...extra } as CSSProperties,
});

const around = (count: number, radius: number) =>
  Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * 2 * Math.PI - Math.PI / 2;
    return [50 + radius * Math.cos(angle), 50 + radius * Math.sin(angle), (i / count) * 360] as const;
  });

function Eclipse() {
  return (
    <g>
      <g {...part('flare')}>
        {around(12, 43).map(([, , turn], i) => (
          <path key={i} d={i % 2 ? 'M47 16 50 5 53 16Z' : 'M46 16 50 -2 54 16Z'} fill={GOLD} transform={`rotate(${turn} 50 50)`} />
        ))}
      </g>
      <circle cx="50" cy="50" r="33" fill={GOLD} />
      <circle cx="50" cy="50" r="33" fill="none" stroke={PAPER} strokeWidth="3" />
      <circle cx="51" cy="51" r="27" fill="#15172a" {...part('moon')} />
    </g>
  );
}

function Candle() {
  return (
    <g>
      <ellipse cx="50" cy="88" rx="27" ry="7" fill={GOLD} />
      <path d="M23 88v4c0 4 12 7 27 7s27-3 27-7v-4Z" fill="#d39a22" />
      <path d="M39 42h22v45a11 4 0 0 1-22 0Z" fill={PAPER} />
      <path d="M39 42h22v13c0 5-6 5-6 0v-3c0-3-4-3-4 0v14c0 5-6 5-6 0V54c0-4-6-3-6 1Z" fill="#e8dcc0" />
      <path d="M50 42v-9" stroke={INK} strokeWidth="3" strokeLinecap="round" />
      <g {...part('flame', 50, 38)}>
        <path d="M50 1c12 14 14 20 14 25a14 14 0 0 1-28 0c0-5 2-11 14-25Z" fill="#ff9d2e" />
        <path d="M50 16c6 8 7 10 7 13a7 7 0 0 1-14 0c0-3 1-5 7-13Z" fill="#fff0b8" {...part('flame-core', 50, 36)} />
      </g>
    </g>
  );
}

function Cherries() {
  return (
    <g>
      <g {...part('cherry-left', 62, 12)}>
        <path d="M29 66C30 40 44 22 62 12" fill="none" stroke="#7fc46a" strokeWidth="4.5" strokeLinecap="round" />
        <circle cx="28" cy="75" r="21" fill={RED} />
        <path d="M16 72a13 13 0 0 1 9-11" fill="none" stroke={PAPER} strokeWidth="4" strokeLinecap="round" />
      </g>
      <g {...part('cherry-right', 62, 12)}>
        <path d="M71 70C74 46 70 26 62 12" fill="none" stroke="#7fc46a" strokeWidth="4.5" strokeLinecap="round" />
        <circle cx="71" cy="78" r="21" fill="#c92b34" />
        <path d="M59 75a13 13 0 0 1 9-11" fill="none" stroke={PAPER} strokeWidth="4" strokeLinecap="round" />
      </g>
      <path d="M62 12C40 2 24 8 16 22c18 6 36 4 46-10Z" fill="#7fc46a" />
      <path d="M60 13C44 11 32 14 20 21" fill="none" stroke="#3c7f3f" strokeWidth="2" strokeLinecap="round" />
    </g>
  );
}

function Balloons() {
  const balloon = (x: number, y: number, color: string, order: number) => (
    <g {...part('balloon', 50, 99, order)}>
      <path d={`M${x} ${y + 21}Q${(x + 50) / 2 + (x < 50 ? -4 : 4)} 78 50 99`} fill="none" stroke={PAPER} strokeWidth="2" />
      <path d={`M${x - 4} ${y + 25} ${x} ${y + 19} ${x + 4} ${y + 25}Z`} fill={color} />
      <ellipse cx={x} cy={y} rx="18" ry="21" fill={color} />
      <path d={`M${x - 10} ${y - 3}a11 13 0 0 1 6-10`} fill="none" stroke={PAPER} strokeWidth="3.5" strokeLinecap="round" />
    </g>
  );
  return (
    <g>
      {balloon(23, 39, '#4fc1c9', 0)}
      {balloon(77, 39, '#ff7f6b', 2)}
      {balloon(50, 23, GOLD, 1)}
    </g>
  );
}

function Clover() {
  return (
    <g>
      <path d="M50 52C54 72 60 86 72 98" fill="none" stroke="#1d5c2b" strokeWidth="6" strokeLinecap="round" />
      <g {...part('clover', 50, 48)}>
        {[0, 90, 180, 270].map((turn) => (
          <g key={turn} transform={`rotate(${turn + 45} 50 48)`}>
          <path d="M50 48C38 36 30 28 32 17c2-10 14-11 18-2 4-9 16-8 18 2 2 11-6 19-18 31Z" fill="#53b04c" stroke="#1d5c2b" strokeWidth="2.5" />
          <path d="M50 42V24" stroke="#d5efb8" strokeWidth="2.5" strokeLinecap="round" />
          </g>
        ))}
      </g>
    </g>
  );
}

function Starfish() {
  const points = Array.from({ length: 10 }, (_, i) => {
    const angle = (i / 10) * 2 * Math.PI - Math.PI / 2;
    const radius = i % 2 ? 15 : 38;
    return `${50 + radius * Math.cos(angle)},${53 + radius * Math.sin(angle)}`;
  }).join(' ');
  return (
    <g {...part('starfish', 50, 53)}>
      <polygon points={points} fill="#ff8d4a" stroke="#ff8d4a" strokeWidth="17" strokeLinejoin="round" />
      {around(5, 0).map(([, , turn], i) => (
        <g key={i} transform={`rotate(${turn} 50 53)`} fill="#ffd9a8">
          <circle cx="50" cy="19" r="2.6" />
          <circle cx="50" cy="27" r="3.2" />
          <circle cx="50" cy="36" r="3.6" />
        </g>
      ))}
      <g {...part('blink', 50, 51)} fill={INK}>
        <circle cx="44" cy="51" r="3.4" />
        <circle cx="56" cy="51" r="3.4" />
      </g>
      <path d="M44 58q6 6 12 0" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
    </g>
  );
}

function Honeycomb() {
  const cell = (x: number, y: number) =>
    Array.from({ length: 6 }, (_, i) => {
      const angle = (i / 6) * 2 * Math.PI;
      return `${x + 15.5 * Math.cos(angle)},${y + 15.5 * Math.sin(angle)}`;
    }).join(' ');
  return (
    <g>
      {around(6, 30).map(([x, y], i) => (
        <g key={i} {...part('cell', x, y, i)}>
          <polygon points={cell(x, y)} fill={i % 2 ? '#ffd766' : '#ffbf2e'} stroke="#6b3f00" strokeWidth="3.5" strokeLinejoin="round" />
          <path d={`M${x - 7} ${y + 2}a8 8 0 0 1 5-8`} fill="none" stroke={PAPER} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      ))}
      <g {...part('bee')}>
      <g transform="rotate(-20 50 50)">
        <g {...part('wings', 50, 47)}>
          <ellipse cx="45" cy="42" rx="5" ry="8" fill={PAPER} transform="rotate(-25 45 42)" />
          <ellipse cx="55" cy="42" rx="5" ry="8" fill={PAPER} transform="rotate(25 55 42)" />
        </g>
        <ellipse cx="50" cy="51" rx="10" ry="7" fill={GOLD} stroke={INK} strokeWidth="1.5" />
        <path d="M47 44.5v13M53 44.5v13" stroke={INK} strokeWidth="3" />
      </g>
      </g>
    </g>
  );
}

function Rainbow() {
  const bands = ['#e2443b', '#ff9440', '#ffd84d', '#63bd5b', '#3fa9d8', '#4a5fc4', '#8b52b5'];
  return (
    <g>
      {bands.map((color, i) => (
        <path key={color} d={`M${7 + i * 5} 78a${43 - i * 5} ${43 - i * 5} 0 0 1 ${86 - i * 10} 0`} fill="none" stroke={color} strokeWidth="5.4" {...part('band', 50, 80, 6 - i)} />
      ))}
      <g fill={PAPER}>
        <path {...part('cloud-left')} d="M2 88a10 10 0 0 1 9-13 13 13 0 0 1 24 1 9 9 0 0 1 5 17H8a6 6 0 0 1-6-5Z" />
        <path {...part('cloud-right')} d="M98 88a10 10 0 0 0-9-13 13 13 0 0 0-24 1 9 9 0 0 0-5 17h32a6 6 0 0 0 6-5Z" />
      </g>
    </g>
  );
}

function Octopus() {
  const arms = [
    'M34 52C20 56 8 50 6 38c-1-7 8-8 8-2',
    'M35 58C22 68 6 66 2 58',
    'M39 62C32 78 16 84 8 78',
    'M45 64C44 82 34 94 24 94',
  ];
  return (
    <g>
      <g fill="none" stroke="#ff7d6e" strokeWidth="8.5" strokeLinecap="round">
        {arms.map((d, i) => (
          <path key={d} d={d} {...part('arm', 46, 58, i)} />
        ))}
        <g transform="matrix(-1 0 0 1 100 0)">
          {arms.map((d, i) => (
            <path key={d} d={d} {...part('arm', 46, 58, i + 0.5)} />
          ))}
        </g>
      </g>
      <g {...part('octopus', 50, 70)}>
      <path d="M50 4c19 0 28 14 28 29 0 14-8 20-8 28 0 8-40 8-40 0 0-8-8-14-8-28C22 18 31 4 50 4Z" fill="#ff7d6e" />
      <circle cx="40" cy="38" r="8" fill={PAPER} />
      <circle cx="60" cy="38" r="8" fill={PAPER} />
      <circle cx="42" cy="39" r="4" fill={INK} />
      <circle cx="58" cy="39" r="4" fill={INK} />
      <path d="M44 52q6 5 12 0" fill="none" stroke={INK} strokeWidth="2.8" strokeLinecap="round" />
      <path d="M34 19a18 18 0 0 1 9-7" fill="none" stroke="#ffd0c7" strokeWidth="4" strokeLinecap="round" />
      </g>
    </g>
  );
}

function Cat() {
  return (
    <g>
      <g {...part('ear', 74, 32)}>
        <path d="M58 22 84 6c4 14 6 27 5 42L66 46Z" fill="#2c2433" />
        <path d="M79 17 67 26 80 35Z" fill="#ff9d9d" />
      </g>
      <path d="M16 6 40 22h20c5 1 9 3 13 6 11 6 16 13 16 20-1 25-18 42-39 42S12 73 11 48C10 34 11 22 16 6Z" fill="#2c2433" />
      <path d="M79 25 67 26 80 35Z" fill="#ff9d9d" {...part('ear', 74, 32)} />
      <path d="M21 17 33 26 20 35Z" fill="#ff9d9d" />
      <g {...part('blink', 50, 50)}>
        <path d="M22 50c4-9 17-9 20 1-6 6-15 6-20-1ZM78 50c-4-9-17-9-20 1 6 6 15 6 20-1Z" fill="#ffdc5e" />
        <path d="M32 44.5v10M68 44.5v10" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      </g>
      <path d="M45 62h10l-5 6Z" fill="#ff9d9d" />
      <path d="M50 68v3m0 0c-3 6-11 5-12 0m12 0c3 6 11 5 12 0" fill="none" stroke={PAPER} strokeWidth="2.4" strokeLinecap="round" />
      <path {...part('whiskers', 50, 68)} d="M30 66 4 61M30 71 5 74M70 66l26-5M70 71l25 3" stroke={PAPER} strokeWidth="2" strokeLinecap="round" />
      <path d="M50 24v9M42 25l2 7M58 25l-2 7" stroke="#6d5a78" strokeWidth="3.4" strokeLinecap="round" />
    </g>
  );
}

function Pins() {
  const rows = [
    { y: 6, xs: [20, 40, 60, 80] },
    { y: 23, xs: [30, 50, 70] },
    { y: 40, xs: [40, 60] },
    { y: 57, xs: [50] },
  ];
  return (
    <g>
      {rows.flatMap(({ y, xs }) =>
        xs.map((x, i) => (
          <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
            <g
              {...part('pin', 0, 38, (57 - y) / 17, {
                '--push': `${(x - 50) * 0.8 + (i % 2 ? 5 : -5)}px`,
                '--tip': `${x < 50 || (x === 50 && i % 2 === 0) ? -80 : 80}deg`,
              })}
            >
            <path d="M0 0c5 0 6 4 5.5 8C5 13 4 15 6 20c3 7 4 12 1.5 21h-15C-10 32-9 27-6 20c2-5 1-7 .5-12C-6 4-5 0 0 0Z" fill={PAPER} stroke="#4b1f12" strokeWidth="1.8" />
            <path d="M-4.7 12.5h9.4M-5 16h10" stroke={RED} strokeWidth="2.2" />
            </g>
          </g>
        )),
      )}
    </g>
  );
}

function Rocket() {
  return (
    <g>
      <g fill={PAPER} {...part('stars')}>
        <circle cx="12" cy="22" r="2" />
        <circle cx="88" cy="38" r="2.4" />
        <circle cx="20" cy="66" r="1.6" />
        <circle cx="82" cy="12" r="1.6" />
      </g>
      <g transform="rotate(24 50 50)">
        <g {...part('rocket')}>
        <g {...part('exhaust', 50, 76)}>
          <path d="M41 76c-2 12 4 16 9 26 5-10 11-14 9-26Z" fill="#ff9d2e" />
          <path d="M45.5 76c-1 7 2 9 4.5 15 2.5-6 5.5-8 4.5-15Z" fill="#fff0b8" />
        </g>
        <path d="M34 50 20 70l4 10 14-9ZM66 50l14 20-4 10-14-9Z" fill={RED} />
        <path d="M50 -4c14 13 19 28 19 44 0 14-3 26-7 37H38c-4-11-7-23-7-37 0-16 5-31 19-44Z" fill={PAPER} />
        <path d="M50 -4c7 6.5 12 14 15 22H35c3-8 8-15.5 15-22Z" fill={RED} />
        <circle cx="50" cy="38" r="10" fill="#6257b5" />
        <circle cx="50" cy="38" r="6.5" fill="#8fdcf5" />
        <path d="M44.5 57v13M55.5 57v13" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
        </g>
      </g>
    </g>
  );
}

function Clock() {
  return (
    <g {...part('ring', 50, 88)}>
      <path d="M22 90 30 78M78 90 70 78" stroke={GOLD} strokeWidth="7" strokeLinecap="round" />
      <path d="M10 26a15 15 0 0 1 24-14Z" fill={GOLD} {...part('bell', 28, 26)} />
      <path d="M90 26a15 15 0 0 0-24-14Z" fill={GOLD} {...part('bell', 72, 26, 1)} />
      <circle cx="50" cy="50" r="40" fill={GOLD} />
      <circle cx="50" cy="50" r="33" fill={PAPER} />
      {around(12, 0).map(([, , turn], i) => (
        <path key={i} d={i % 3 ? 'M50 21v4' : 'M50 21v7'} stroke={INK} strokeWidth={i % 3 ? 2.6 : 4.2} strokeLinecap="round" transform={`rotate(${turn} 50 50)`} />
      ))}
      <path d="M50 50V27" stroke={RED} strokeWidth="3.6" strokeLinecap="round" {...part('hand')} />
      <path d="M50 50V34" stroke={INK} strokeWidth="6" strokeLinecap="round" />
      <circle cx="50" cy="50" r="4.5" fill={INK} />
    </g>
  );
}

export { part };

export const NUMBER_ART: Record<NumberCode, () => ReactElement> = {
  '0': Eclipse,
  '1': Candle,
  '2': Cherries,
  '3': Balloons,
  '4': Clover,
  '5': Starfish,
  '6': Honeycomb,
  '7': Rainbow,
  '8': Octopus,
  '9': Cat,
  '10': Pins,
  '11': Rocket,
  '12': Clock,
};

/** Snow crystal. `color` lets it double as a small glyph. */
export function Snowflake({ color = PAPER }: { color?: string }) {
  return (
    <g fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" {...part('flake')}>
      {[0, 60, 120, 180, 240, 300].map((turn) => (
        <path key={turn} d="M50 50V6M37 14l13 12 13-12M40 31l10 9 10-9" transform={`rotate(${turn} 50 50)`} />
      ))}
    </g>
  );
}

/** Three cards going over, one after another. */
export function ThreeCards({ color = PAPER, edge = '#5a3000' }: { color?: string; edge?: string }) {
  return (
    <g stroke={edge} strokeWidth="4.5" strokeLinejoin="round">
      <g {...part('fan-left', 52, 92)}>
        <rect x="33" y="26" width="38" height="54" rx="6" fill={color} transform="rotate(-26 52 92)" />
      </g>
      <rect x="33" y="22" width="38" height="54" rx="6" fill={color} transform="rotate(0 52 92)" />
      <g {...part('fan-right', 52, 92)}>
        <rect x="33" y="26" width="38" height="54" rx="6" fill={color} transform="rotate(26 52 92)" />
        <path d="M45 50 52 41l7 9M52 42v21" fill="none" strokeWidth="6" strokeLinecap="round" transform="rotate(26 52 92)" />
      </g>
    </g>
  );
}

/** Lifebuoy. */
export function Lifebuoy({ color = PAPER, stripe = '#e2443b' }: { color?: string; stripe?: string }) {
  return (
    <g fill="none" {...part('lifebuoy')}>
      <circle cx="50" cy="50" r="31" stroke={color} strokeWidth="21" />
      {[45, 135, 225, 315].map((turn) => (
        <path key={turn} d="M39.5 20.8A31 31 0 0 1 60.5 20.8" stroke={stripe} strokeWidth="21" transform={`rotate(${turn} 50 50)`} />
      ))}
      <circle cx="50" cy="50" r="42" stroke={INK} strokeOpacity=".25" strokeWidth="2" />
      <circle cx="50" cy="50" r="20" stroke={INK} strokeOpacity=".25" strokeWidth="2" />
    </g>
  );
}

export const ACTION_ART: Record<ActionCode, (props: object) => ReactElement> = {
  freeze: Snowflake,
  flip3: ThreeCards,
  second: Lifebuoy,
};
