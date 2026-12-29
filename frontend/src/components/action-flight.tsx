import { useLayoutEffect, useState, type RefObject } from 'react';
import { motion } from 'motion/react';
import type { Flight } from '@/lib/table-state';
import { Lifebuoy, Snowflake } from '@/components/card-art';
import GameCard from '@/components/game-card';

interface Path {
  flight: Flight;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

/** An action card's effect on its way from the stage to its target's panel. */
export default function ActionFlight({ flight, table }: { flight: Flight; table: RefObject<HTMLElement | null> }) {
  const [path, setPath] = useState<Path>();

  useLayoutEffect(() => {
    const root = table.current;
    const from = root?.querySelector('[data-stage]')?.getBoundingClientRect();
    const to = root?.querySelector(`[data-seat="${flight.target}"]`)?.getBoundingClientRect();
    if (!root || !from || !to) return;
    const box = root.getBoundingClientRect();
    const x = from.x + from.width / 2 - box.x;
    const y = from.y + from.height / 2 - box.y;
    setPath({ flight, x, y, dx: to.x + to.width / 2 - box.x - x, dy: to.y + to.height / 2 - box.y - y });
    const end = setTimeout(() => setPath(undefined), flight.ms + 100);
    return () => clearTimeout(end);
  }, [flight, table]);

  if (path?.flight !== flight) return null;
  const { dx, dy } = path;
  const seconds = flight.ms / 1000;
  return (
    <div aria-hidden className="pointer-events-none absolute z-30" style={{ left: path.x, top: path.y }}>
      {flight.card === 'flip3' &&
        [-1, 0, 1].map((side) => (
          <motion.div
            key={side}
            className="absolute -mt-[31px] -ml-[22px]"
            initial={{ x: 0, y: 0, rotate: 0, scale: 0.7, opacity: 0 }}
            animate={{
              x: [0, dx * 0.55 + side * 44, dx + side * 30],
              y: [0, dy * 0.55 + Math.abs(side) * 8, dy],
              rotate: [0, side * 22, side * 12],
              scale: [0.7, 1.1, 0.8],
              opacity: [0, 1, 1, 0],
            }}
            transition={{ duration: seconds * 0.85, delay: (side + 1) * seconds * 0.07, ease: 'easeOut' }}
          >
            <GameCard size={44} decorative />
          </motion.div>
        ))}
      {flight.card !== 'flip3' && (
        <motion.svg
          viewBox="0 0 100 100"
          className="absolute -mt-8 -ml-8 size-16 drop-shadow-lg"
          initial={{ x: 0, y: 0, rotate: 0, scale: 0.5, opacity: 0 }}
          animate={{
            x: [0, dx / 2, dx],
            y: [0, dy / 2 - 30, dy],
            rotate: flight.card === 'second' ? 360 : 180,
            scale: [0.5, 1.2, flight.card === 'second' ? 0.8 : 1.8],
            opacity: [0, 1, 1, 0],
          }}
          transition={{ duration: seconds, ease: 'easeInOut' }}
        >
          {flight.card === 'second' ? <Lifebuoy /> : <Snowflake color="#8fdcf5" />}
        </motion.svg>
      )}
    </div>
  );
}
