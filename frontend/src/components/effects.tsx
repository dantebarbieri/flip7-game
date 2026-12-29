import { motion } from 'motion/react';
import { Snowflake } from '@/components/card-art';
import { useStillness } from '@/hooks/use-reduced-motion';

const CRYSTALS = [
  'top-[-14px] left-[-10px] size-14',
  'right-[-8px] bottom-[-16px] size-16',
  'top-[-18px] right-[22%] size-10',
  'bottom-[-14px] left-[30%] size-9',
];

/** Frost spreading over a frozen player's panel, with crystals growing at the edges. */
export function FrostOverlay() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit] dark:opacity-40">
      <motion.div
        className="absolute inset-0"
        initial={{ opacity: 0, scale: 2.2 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.55, ease: 'easeOut' }}
        style={{
          background:
            'radial-gradient(ellipse at center, transparent 45%, color-mix(in srgb, #8fdcf5 60%, transparent)), linear-gradient(135deg, color-mix(in srgb, #8fdcf5 38%, transparent), transparent 40% 60%, color-mix(in srgb, #8fdcf5 38%, transparent))',
        }}
      />
      {CRYSTALS.map((place, i) => (
        <motion.svg
          key={place}
          viewBox="0 0 100 100"
          className={`absolute ${place}`}
          initial={{ scale: 0, rotate: -60, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 0.5 }}
          transition={{ duration: 0.4, delay: 0.1 + i * 0.07, ease: 'easeOut' }}
        >
          <Snowflake color="#8fdcf5" />
        </motion.svg>
      ))}
    </div>
  );
}

/** Slow golden rays behind a Flip 7. */
export function Rays() {
  const still = useStillness();
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit] dark:opacity-40">
      <div
        className="absolute top-1/2 left-1/2 -mt-[600px] -ml-[600px] size-[1200px]"
        style={{
          animation: still ? undefined : 'rays-turn 14s linear infinite',
          background:
            'repeating-conic-gradient(color-mix(in srgb, #ffc83d 55%, transparent) 0 12.857deg, color-mix(in srgb, #ffc83d 14%, transparent) 12.857deg 25.714deg)',
        }}
      />
    </div>
  );
}

const PETALS = Array.from({ length: 21 }, (_, i) => {
  const angle = (i / 21) * 2 * Math.PI;
  const reach = [150, 230, 190][i % 3]!;
  return {
    x: Math.cos(angle) * reach,
    y: Math.sin(angle) * reach * 0.7 - 30,
    turn: i * 47,
    color: ['#ffc83d', '#ff7d5c', '#8fdcf5', '#c9a5ff'][i % 4]!,
  };
});

/** Seven times three petals from the card back, thrown in the air once. */
export function Burst() {
  const still = useStillness();
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
      {!still &&
        PETALS.map((petal, i) => (
          <motion.svg
            key={i}
            viewBox="0 0 14 24"
            className="absolute h-5 w-3"
            initial={{ x: 0, y: 0, rotate: 0, opacity: 1, scale: 0.4 }}
            animate={{ x: petal.x, y: [0, petal.y, petal.y + 90], rotate: petal.turn, opacity: [1, 1, 0], scale: 1 }}
            transition={{ duration: 1.1, ease: 'easeOut' }}
          >
            <path d="M7 0 14 16 7 24 0 16Z" fill={petal.color} />
          </motion.svg>
        ))}
      <motion.span
        className="absolute rounded-full bg-[#1d1930] px-4 py-1.5 font-display text-lg whitespace-nowrap text-[#ffc83d] shadow-lg"
        initial={{ scale: 0, rotate: -12 }}
        // It covers the cards that did it, so it leaves. The panel says it too.
        animate={{ scale: [0, 1.25, 1], rotate: -4, opacity: [1, 1, 0] }}
        transition={{ duration: 0.45, delay: 0.1, opacity: { duration: 2, times: [0, 0.85, 1] } }}
      >
        FLIP 7! +15
      </motion.span>
    </div>
  );
}
