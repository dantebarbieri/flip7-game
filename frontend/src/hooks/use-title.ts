import { useEffect } from 'react';

const APP = 'Flip 7';

/** The name of the browser tab, while the caller is on screen. */
export function useTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} · ${APP}` : `${APP}: play online or against bots`;
  }, [title]);
}
