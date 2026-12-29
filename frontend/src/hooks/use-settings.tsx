import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { RulesName } from '@/lib/rules';
import { MotionProvider } from '@/hooks/use-reduced-motion';

export type Theme = 'system' | 'light' | 'dark';
export type Speed = 'relaxed' | 'normal' | 'fast' | 'instant';

export const SPEEDS: { value: Speed; label: string }[] = [
  { value: 'relaxed', label: 'Relaxed' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Fast' },
  { value: 'instant', label: 'Instant' },
];

export interface Settings {
  theme: Theme;
  /** Hold everything still, whatever the system says. */
  still: boolean;
  /** Pace of bot turns and replays. */
  speed: Speed;
  /** Show bust chances in new games. */
  odds: boolean;
  /** Rules of new games on this device. */
  rules: RulesName;
}

const KEY = 'flip7:settings';
const DEFAULTS: Settings = { theme: 'system', still: false, speed: 'normal', odds: true, rules: 'Standard' };

function load(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) };
  } catch {
    return DEFAULTS;
  }
}

const Context = createContext<{ settings: Settings; change: (part: Partial<Settings>) => void }>({
  settings: DEFAULTS,
  change: () => {},
});

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState(load);
  const { theme, still } = settings;

  useEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () =>
      document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && system.matches));
    apply();
    system.addEventListener('change', apply);
    return () => system.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.classList.toggle('still', still);
  }, [still]);

  const value = useMemo(
    () => ({
      settings,
      change: (part: Partial<Settings>) =>
        setSettings((old) => {
          const next = { ...old, ...part };
          try {
            localStorage.setItem(KEY, JSON.stringify(next));
          } catch {
            // Still applies to this visit.
          }
          return next;
        }),
    }),
    [settings],
  );
  return (
    <Context.Provider value={value}>
      <MotionProvider force={still}>{children}</MotionProvider>
    </Context.Provider>
  );
}

export function useSettings() {
  return useContext(Context);
}
