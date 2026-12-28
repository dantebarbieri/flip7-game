import { createContext, useContext, type ReactNode } from 'react';
import { MotionConfig, useReducedMotion as useSystemReducedMotion } from 'motion/react';

const Still = createContext(false);

/** Follows the system setting unless `force` asks for stillness. */
export function MotionProvider({ force, children }: { force: boolean; children: ReactNode }) {
  const still = Boolean(useSystemReducedMotion()) || force;
  return (
    <Still.Provider value={still}>
      <MotionConfig reducedMotion={still ? 'always' : 'never'}>{children}</MotionConfig>
    </Still.Provider>
  );
}

export function useStillness(): boolean {
  return useContext(Still);
}
