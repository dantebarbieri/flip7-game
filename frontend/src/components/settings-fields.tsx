import { Choices, Toggle } from '@/components/ui/field';
import { SPEEDS, useSettings, type Speed, type Theme } from '@/hooks/use-settings';

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'Device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function SettingsFields() {
  const { settings, change } = useSettings();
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
    </div>
  );
}
