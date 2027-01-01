import { AccountsError, type AccountsClient, type ManualSheet } from '@danteb/accounts-client';
import type { ManualGame } from '@/lib/manual-scorecard';

type Client = Pick<AccountsClient, 'saveManualGame' | 'getManualGame' | 'deleteManualGame' | 'createClaimLinks' | 'revokeClaimLinks'>;

/** A network failure or a server error: worth trying again. Anything else is the answer. */
export function transient(error: unknown): boolean {
  if (!(error instanceof AccountsError)) return true;
  if (error.code === 'signed_out') return false;
  return error.status === undefined || error.status === 0 || error.status >= 500 || error.status === 408;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tries again after network and server errors, a few times, then gives up with the last error. */
export async function withRetry<T>(run: () => Promise<T>, delays = [500, 2000, 5000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= delays.length || !transient(error)) throw error;
      await wait(delays[attempt]!);
    }
  }
}

/** The sheet as Accounts stores it, without what this browser remembers about saving it. */
export function sheetForAccounts(game: ManualGame): ManualSheet {
  const { account: _, ...sheet } = game;
  return sheet as unknown as ManualSheet;
}

/** Saved for this account, and changed since. */
export function needsResave(game: ManualGame, accountId: string | undefined): boolean {
  const saved = game.account;
  return !!saved && !!accountId && saved.accountId === accountId && !!game.result && saved.syncedAt !== game.updatedAt;
}

export async function saveToAccount(client: Client, game: ManualGame, recorderSeat: string | null, accountId: string, delays?: number[]) {
  const { status, game: stored } = await withRetry(() => client.saveManualGame(sheetForAccounts(game), { recorderSeat }), delays);
  const account = { accountId, historyId: stored.id, recorderSeat: stored.recorder_seat ?? recorderSeat, syncedAt: game.updatedAt };
  return { status, stored, account };
}

export const deleteFromAccount = (client: Client, id: string, delays?: number[]) => withRetry(() => client.deleteManualGame(id), delays);
export const makeClaimLinks = (client: Client, id: string, delays?: number[]) => withRetry(() => client.createClaimLinks(id), delays);
export const revokeClaimLinks = (client: Client, id: string, delays?: number[]) => withRetry(() => client.revokeClaimLinks(id), delays);
export const seatStatus = (client: Client, id: string, delays?: number[]) => withRetry(() => client.getManualGame(id), delays);
