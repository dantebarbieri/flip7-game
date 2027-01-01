import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AccountsError } from '@danteb/accounts-client';
import { SavedScorecardRoute, SharedScorecardRoute } from '@/routes/saved-scorecard';
import { scorecardOf } from '@/lib/scorecard-view';
import { isShared } from '@/lib/accounts';

const mocks = vi.hoisted(() => ({
  identity: { account: null as null | { id: string; kind: string; name: string }, pending: false, down: false },
  client: { loginUrl: () => '/accounts/login', getHistoryEntry: vi.fn(), api: vi.fn(), start: vi.fn() },
  sharedScorecard: vi.fn(),
  openScorecardShareDialog: vi.fn(),
}));
vi.mock('@/lib/accounts', async (original) => ({ ...(await original<object>()), accounts: mocks.client, useIdentity: () => mocks.identity }));
vi.mock('@danteb/accounts-client/scorecard-share', () => ({ sharedScorecard: mocks.sharedScorecard, openScorecardShareDialog: mocks.openScorecardShareDialog }));

const manual = {
  players: [
    { seatId: 's1', name: 'Ada' },
    { seatId: 's2', name: 'Bo' },
  ],
  rounds: [
    { scores: { s1: 0, s2: 65 }, entries: { s1: { points: 30, bust: true, flip7: false }, s2: { points: 50, bust: false, flip7: true } } },
    { scores: { s1: 40, s2: 140 }, entries: { s1: { points: 40, bust: false, flip7: false, frozen: true } } },
  ],
};
const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="scorecard/history/:id" element={<SavedScorecardRoute />} />
        <Route path="scorecard/shared" element={<SharedScorecardRoute />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  mocks.identity.account = { id: 'ada', kind: 'full', name: 'ada' };
  vi.clearAllMocks();
});

it('turns a sheet into the scorecard of a game, and marks only what was written down', () => {
  const card = scorecardOf(manual);
  expect(card.winners).toEqual([1]);
  expect(card.rounds).toEqual([
    { round_number: 1, round_scores: [0, 65], totals: [0, 65], busted: [0], flipped_seven: 1, statuses: ['active', 'active'] },
    { round_number: 2, round_scores: [40, 140], totals: [40, 205], busted: [], flipped_seven: null, statuses: ['frozen', 'active'] },
  ]);
});

it('shows a game from the history and shares it', async () => {
  mocks.client.getHistoryEntry.mockResolvedValue({ manual, ended_at: '2026-12-01T19:00:00Z', recorded_by: { id: 'bo', name: 'bo' } });
  open('/scorecard/history/h1');
  expect(await screen.findByRole('rowheader', { name: /Bo/ })).toBeInTheDocument();
  expect(screen.getByText(/scored by bo/)).toBeInTheDocument();
  expect(screen.getByText('Frozen')).toBeInTheDocument();
  expect(screen.queryByText('Stayed')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Share' }));
  await waitFor(() => expect(mocks.openScorecardShareDialog).toHaveBeenCalled());
  const { historyId, request } = mocks.openScorecardShareDialog.mock.calls[0]![0];
  expect(historyId).toBe('h1');
  await request('/x', { kind: 'view' }, 'POST');
  expect(mocks.client.api).toHaveBeenCalledWith('/x', { method: 'POST', body: '{"kind":"view"}' });
});

it('asks for a sign-in, and says when a game is not theirs', async () => {
  mocks.identity.account = null;
  const { unmount } = open('/scorecard/history/h1');
  expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  expect(mocks.client.getHistoryEntry).not.toHaveBeenCalled();
  unmount();
  mocks.identity.account = { id: 'ada', kind: 'full', name: 'ada' };
  mocks.client.getHistoryEntry.mockRejectedValue(new AccountsError('not_found'));
  open('/scorecard/history/h1');
  expect(await screen.findByRole('alert')).toHaveTextContent('not in your history');
});

it('opens a shared scorecard without an account', async () => {
  expect(isShared('/scorecard/shared')).toBe(true);
  expect(isShared('/scorecard/abc')).toBe(false);
  mocks.sharedScorecard.mockResolvedValue({ game: 'flip7', ended_at: '2026-12-01T19:00:00Z', shared_by: { name: 'ada', seat_id: 's1' }, manual });
  const { unmount } = open('/scorecard/shared#secret');
  expect(await screen.findByRole('heading', { name: /A game shared by ada/ })).toBeInTheDocument();
  expect(mocks.sharedScorecard).toHaveBeenCalledWith('secret');
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  unmount();
  mocks.sharedScorecard.mockRejectedValue(new AccountsError('share_link_invalid'));
  open('/scorecard/shared#old');
  expect(await screen.findByRole('heading', { name: /does not work anymore/ })).toBeInTheDocument();
});
