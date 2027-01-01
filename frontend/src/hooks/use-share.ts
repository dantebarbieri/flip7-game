import { useEffect, useState } from 'react';
import { ReplayShareError, replayLink, type ReplayLink } from '@danteb/accounts-client/replay-share';
import { SignedOut, accounts, useIdentity } from '@/lib/accounts';
import { ServerError, Unchecked, asPlayer } from '@/lib/online';

/** How long to wait before asking again whether a game can be shared. */
const RETRY = 10_000;

/** Asked as whoever is signed in. `undefined` if they cannot share the game. */
const linkTo = (localRef: string) =>
  asPlayer(async (token) => {
    if (!token) throw new SignedOut();
    try {
      return await replayLink({ game: 'flip7', localRef, token });
    } catch (error) {
      if (!(error instanceof ReplayShareError)) throw error;
      throw error.status === 503 ? new Unchecked() : new ServerError(error.status, error.message);
    }
  });

interface Shareable {
  link: ReplayLink;
  openShareDialog: typeof import('@danteb/accounts-client/share-dialog').openShareDialog;
}

/**
 * Opens the dialog that turns a finished game into a link anyone can open, and
 * resolves once it is closed. `undefined` for people who cannot share the game.
 */
export function useShare(localRef: string | undefined): ((opener?: HTMLElement) => Promise<void>) | undefined {
  const { account } = useIdentity();
  const [found, setFound] = useState<Shareable>();
  const [tries, setTries] = useState(0);
  const id = account?.id;

  useEffect(() => {
    if (!localRef || !id) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The dialog is there before the button, so that a tap opens it at once.
    Promise.all([linkTo(localRef), import('@danteb/accounts-client/share-dialog')]).then(
      ([link, { openShareDialog }]) => {
        if (!gone && link !== undefined) setFound({ link, openShareDialog });
      },
      () => {
        // Without an answer there is no telling whether the button would work.
        if (!gone) timer = setTimeout(() => setTries((n) => n + 1), RETRY);
      },
    );
    return () => {
      gone = true;
      clearTimeout(timer);
      setFound(undefined);
    };
  }, [localRef, id, tries]);

  if (!found || !localRef || !account || !accounts) return undefined;
  const client = accounts;
  return async (opener) => {
    let link: ReplayLink | undefined = found.link;
    await found.openShareDialog({
      game: 'flip7',
      localRef,
      title: 'Flip 7 replay',
      getToken: (force) => client.getToken('game', force),
      guest: account.kind === 'guest',
      link: found.link,
      onChange: (now) => (link = now),
      opener,
    });
    // The button stays until now, to have the focus back.
    if (link === undefined) document.getElementById('page')?.focus({ preventScroll: true });
    setFound((now) => (now === found ? (link === undefined ? undefined : { ...found, link }) : now));
  };
}
