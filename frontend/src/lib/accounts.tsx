import { useEffect, useState, type ReactNode } from 'react';
import { AccountsClient, type AccountState } from '@danteb/accounts-client';
import { AccountsProvider, useAccount } from '@danteb/accounts-react';

/**
 * Accounts shared with the other games. All of this does nothing unless the app
 * was built with `VITE_ACCOUNTS_URL`; then everyone just types a name.
 */
const ORIGIN = import.meta.env.VITE_ACCOUNTS_URL as string | undefined;

/** The page that lists every game. */
export const ALL_GAMES = 'https://accounts.danteb.com/';

export const accounts: AccountsClient | null = ORIGIN ? new AccountsClient({ origin: ORIGIN }) : null;

export type Account = NonNullable<AccountState['account']>;

export function SharedAccounts({ children }: { children: ReactNode }) {
  return accounts ? <AccountsProvider client={accounts}>{children}</AccountsProvider> : children;
}

interface Identity {
  account: Account | null;
  /** Whether it is still being found out who this is. */
  pending: boolean;
}

/** Do not keep people waiting for an accounts service that does not answer. */
const PATIENCE = 4000;

const NOBODY: Identity = { account: null, pending: false };

// Decided once, so the order of hooks never changes.
export const useIdentity: (patience?: number) => Identity = accounts
  ? function useAccountIdentity(patience = PATIENCE) {
      const { account, status } = useAccount();
      const [patient, setPatient] = useState(true);
      useEffect(() => {
        const timer = setTimeout(() => setPatient(false), patience);
        return () => clearTimeout(timer);
      }, [patience]);
      return { account, pending: !account && patient && (status === 'idle' || status === 'connecting') };
    }
  : () => NOBODY;

/** Proves to the game server who is asking, or `null` for a nameless player. */
export async function gameToken(fresh = false): Promise<string | null> {
  if (!accounts?.getState().account) return null;
  return accounts.getToken('game', fresh);
}
