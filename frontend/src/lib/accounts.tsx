import { useEffect, useState, type ReactNode } from 'react';
import { AccountsClient, AccountsError, type AccountState } from '@danteb/accounts-client';
import { AccountsProvider, useAccount } from '@danteb/accounts-react';
import { BASE } from '@/lib/paths';

/**
 * Accounts shared with the other games. All of this does nothing unless the app
 * was built with `VITE_ACCOUNTS_URL`: then everyone just types a name. Only
 * whether it is set counts, since accounts are always on the app's own host.
 */
const ENABLED = !!import.meta.env.VITE_ACCOUNTS_URL;

/** The page that lists every game, outside this app. */
export const ALL_GAMES = '/';
/** The page with everyone's finished games, in all games. */
export const HISTORY = '/accounts/history';

export const accounts: AccountsClient | null = ENABLED ? new AccountsClient({ game: 'flip7' }) : null;

export type Account = NonNullable<AccountState['account']>;

/**
 * Someone who follows a link to a shared replay or scorecard is not asked who they are, until
 * they go on to the game. Then `App` starts the client.
 */
export const isShared = (pathname: string) => pathname.startsWith('/shared/') || pathname === '/scorecard/shared';

export function SharedAccounts({ children }: { children: ReactNode }) {
  const [start] = useState(() => !isShared(location.pathname.slice(BASE.length)));
  return accounts ? (
    <AccountsProvider client={accounts} autoStart={start}>
      {children}
    </AccountsProvider>
  ) : (
    children
  );
}

interface Identity {
  account: Account | null;
  /** Whether it is still being found out who this is. */
  pending: boolean;
  /** Accounts do not answer. Nobody known is then not the same as signed out. */
  down: boolean;
}

/** Do not keep people waiting for an accounts service that does not answer. */
const PATIENCE = 4000;

const NOBODY: Identity = { account: null, pending: false, down: false };

// Decided once, so the order of hooks never changes.
export const useIdentity: (patience?: number) => Identity = accounts
  ? function useAccountIdentity(patience = PATIENCE) {
      const { account, status } = useAccount();
      const [patient, setPatient] = useState(true);
      useEffect(() => {
        const timer = setTimeout(() => setPatient(false), patience);
        return () => clearTimeout(timer);
      }, [patience]);
      return { account, pending: !account && patient && (status === 'idle' || status === 'connecting'), down: status === 'unavailable' };
    }
  : () => NOBODY;

/** Nobody is signed in, or not anymore. Trying again does not help. */
export class SignedOut extends Error {
  constructor() {
    super('You are not signed in anymore. Sign in again, or play under a name.');
  }
}

/** Proves to the game server who is asking, for what only an account can do. */
export async function accountToken(fresh = false): Promise<string> {
  if (!accounts) throw new SignedOut();
  try {
    return await accounts.getToken('game', fresh);
  } catch (error) {
    throw error instanceof AccountsError && error.code === 'signed_out' ? new SignedOut() : error;
  }
}

/** The same, or `null` for someone without an account. */
export async function gameToken(fresh = false): Promise<string | null> {
  return accounts?.getState().account ? accountToken(fresh) : null;
}
