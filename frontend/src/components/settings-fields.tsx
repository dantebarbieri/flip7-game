import { useSyncExternalStore } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Choices, Toggle } from '@/components/ui/field';
import { SPEEDS, useSettings, type Speed, type Theme } from '@/hooks/use-settings';
import { install } from '@/lib/install';

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'Device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function SettingsFields() {
  const { settings, change } = useSettings();
  const offered = useSyncExternalStore(install.subscribe, install.offered);
  return (
    <div className="space-y-5">
      <Choices<Speed> label="Bot speed" value={settings.speed} options={SPEEDS} onChange={(speed) => change({ speed })} />
      <Choices<Theme> label="Theme" value={settings.theme} options={THEMES} onChange={(theme) => change({ theme })} />
      <Toggle
        label="Hold everything still"
        note="No moving cards or suspense. Follows your device's reduced motion setting when off."
        checked={settings.still}
        onChange={(still) => change({ still })}
      />
      {offered && (
        <Button variant="secondary" className="w-full" onClick={() => void install.ask()}>
          <Download /> Install the app
        </Button>
      )}
      {install.byHand() && <p className="text-sm text-muted-foreground">To install the app, tap Share, then “Add to Home Screen”. It works offline, too.</p>}
    </div>
  );
}
