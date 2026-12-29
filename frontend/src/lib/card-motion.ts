/** One run of a card's picture. Shared by every place the card appears in. */
export interface CardMotion {
  ms: number;
}

/** The face is edge-on for this long while the card turns over. */
const HIDDEN = 130;

const started = new WeakMap<CardMotion, number>();

/**
 * How long to wait before starting, negative to join part of the way through,
 * or `undefined` when it is over. A card moves from the stage to its line
 * halfway through its motion, and picks up there where it left off.
 */
export function motionDelay(motion: CardMotion, now = performance.now()): number | undefined {
  const start = started.get(motion) ?? now + HIDDEN;
  started.set(motion, start);
  const delay = Math.round(start - now);
  return delay + motion.ms > 0 ? delay : undefined;
}
