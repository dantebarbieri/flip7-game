import { useSyncExternalStore } from 'react';

const QUERY = '(min-width: 1024px)';

/** Room for players around the table instead of in a list. */
export function useIsWide(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(QUERY);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    () => window.matchMedia(QUERY).matches,
  );
}
