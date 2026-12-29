import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SettingsFields from '@/components/settings-fields';
import { SettingsProvider } from '@/hooks/use-settings';

beforeEach(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
});

test('installing is offered in the settings, once the browser allows it, and only once', async () => {
  render(
    <SettingsProvider>
      <SettingsFields />
    </SettingsProvider>,
  );
  expect(screen.queryByRole('button', { name: 'Install the app' })).toBeNull();
  const prompt = vi.fn(async () => {});
  const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
  act(() => void window.dispatchEvent(offer));
  // The browser must not put its own banner over the game.
  expect(offer.defaultPrevented).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Install the app' }));
  expect(prompt).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Install the app' })).toBeNull();
});
