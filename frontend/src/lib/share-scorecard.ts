import { accounts } from '@/lib/accounts';

/** Opens the dialog with the links to a table game that is in the signed-in player's history. */
export async function shareScorecard(historyId: string, opener: HTMLElement) {
  const client = accounts!;
  const { openScorecardShareDialog } = await import('@danteb/accounts-client/scorecard-share');
  await openScorecardShareDialog({
    historyId,
    title: 'Flip 7 scorecard',
    request: (path, body, method = 'GET') => client.api(path, { method, ...(body && { body: JSON.stringify(body) }) }),
    opener,
  });
}
