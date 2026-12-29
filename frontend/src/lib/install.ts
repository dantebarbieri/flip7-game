/** Browsers offer to install the app with an event. Keep it for when someone asks. */
interface InstallEvent extends Event {
  prompt: () => Promise<unknown>;
}

let offer: InstallEvent | undefined;
const listeners = new Set<() => void>();
const set = (next: InstallEvent | undefined) => {
  offer = next;
  listeners.forEach((tell) => tell());
};

window.addEventListener('beforeinstallprompt', (e) => {
  // No banner over the game.
  e.preventDefault();
  set(e as InstallEvent);
});
window.addEventListener('appinstalled', () => set(undefined));

export const install = {
  subscribe: (tell: () => void) => {
    listeners.add(tell);
    return () => void listeners.delete(tell);
  },
  offered: () => !!offer,
  ask: async () => {
    const asked = offer;
    // It works only once.
    set(undefined);
    await asked?.prompt();
  },
  /** Safari on a phone has no event, only its share menu. */
  byHand: () => (navigator as { standalone?: boolean }).standalone === false,
};
