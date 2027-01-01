import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AccountsError } from '@danteb/accounts-client';
import ScorecardAccount, { RESAVE_DELAY } from '@/components/scorecard-account';
import { listManualGames, newManualGame, saveManualGame, setEntry, type ManualGame, type SavedToAccount } from '@/lib/manual-scorecard';
import { needsResave, sheetForAccounts, transient, withRetry } from '@/lib/scorecard-accounts';
import ScorecardRoute from '@/routes/scorecard';

const mocks = vi.hoisted(() => ({
  identity: { account: null as null | { id: string; kind: string; name: string }, pending: false, down: false },
  client: {
    loginUrl: vi.fn((op = 'login') => `/accounts/${op}`),
    saveManualGame: vi.fn(),
    getManualGame: vi.fn(),
    deleteManualGame: vi.fn(),
    createClaimLinks: vi.fn(),
    revokeClaimLinks: vi.fn(),
  },
  copyLink: vi.fn(async () => true),
}));
vi.mock('@/lib/accounts', () => ({ accounts: mocks.client, useIdentity: () => mocks.identity }));
vi.mock('@danteb/accounts-client/replay-share', () => ({ copyLink: mocks.copyLink, openShareSheet: vi.fn(), hasShareSheet: () => false }));

const { client, identity } = mocks;
const ADA = { id: 'ada', kind: 'full', name: 'ada' };

/** A finished game: Ada scores 200 in one round. */
function finished(): ManualGame {
  let g = newManualGame(['Ada', 'Bo'], new Date('2026-01-01T10:00:00Z'));
  g = setEntry(g, 0, 's1', { points: 200 }, new Date('2026-01-01T10:10:00Z'));
  return setEntry(g, 0, 's2', { points: 5 }, new Date('2026-01-01T10:11:00Z'));
}

const stored = (game: ManualGame, seat: string | null, statuses: Record<string, string> = {}) => ({
  id: 'h1',
  client_id: game.id,
  recorder_seat: seat,
  players: game.players.map((p) => ({ seat_id: p.seatId, name: p.name, status: statuses[p.seatId] ?? (p.seatId === seat ? 'recorder' : 'open') })),
});

function Harness({ initial }: { initial: ManualGame }) {
  const [game, setGame] = useState(initial);
  harness.set = setGame;
  harness.game = game;
  return <ScorecardAccount game={game} onSaved={(saved: SavedToAccount) => setGame((g) => ({ ...g, account: saved }))} />;
}
const harness: { set: (g: ManualGame) => void; game: ManualGame } = { set: () => {}, game: undefined as unknown as ManualGame };

beforeEach(() => {
  localStorage.clear();
  identity.account = null;
  identity.down = false;
  identity.pending = false;
  Object.values(client).forEach((f) => f.mockReset?.());
  client.loginUrl.mockImplementation((op = 'login') => `/accounts/${op}`);
});

describe('saving', () => {
  it('offers sign in when signed out, and saving the account to a guest', () => {
    const { unmount } = render(<ScorecardAccount game={finished()} onSaved={() => {}} />);
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/accounts/login');
    unmount();
    identity.account = { id: 'g', kind: 'guest', name: 'Guest' };
    render(<ScorecardAccount game={finished()} onSaved={() => {}} />);
    expect(screen.getByRole('link', { name: 'Save your account first' })).toHaveAttribute('href', '/accounts/upgrade');
    expect(client.saveManualGame).not.toHaveBeenCalled();
  });

  it('shows nothing for an unfinished game or while it is unknown who this is', () => {
    identity.account = ADA;
    const { container, unmount } = render(<ScorecardAccount game={newManualGame(['A', 'B'])} onSaved={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    identity.pending = true;
    const second = render(<ScorecardAccount game={finished()} onSaved={() => {}} />);
    expect(second.container).toBeEmptyDOMElement();
  });

  it('saves with the chosen seat, then saves again after an edit', async () => {
    identity.account = ADA;
    const game = finished();
    client.saveManualGame.mockImplementation(async (sheet: ManualGame, { recorderSeat }: { recorderSeat: string | null }) => ({ status: 'stored', game: stored(sheet, recorderSeat) }));
    render(<Harness initial={game} />);
    await userEvent.selectOptions(screen.getByRole('combobox'), 's1');
    await userEvent.click(screen.getByRole('button', { name: 'Save to my account' }));
    await screen.findByText('Saved to your account');
    expect(client.saveManualGame).toHaveBeenCalledWith(expect.objectContaining({ id: game.id, kind: 'manual' }), { recorderSeat: 's1' });
    expect(client.saveManualGame.mock.calls[0][0]).not.toHaveProperty('account');
    expect(harness.game.account).toMatchObject({ accountId: 'ada', historyId: 'h1', recorderSeat: 's1', syncedAt: game.updatedAt });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => harness.set(setEntry(harness.game, 0, 's2', { points: 6 }, new Date('2026-01-01T10:12:00Z'))));
      expect(screen.getByText('Saving changes…')).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(RESAVE_DELAY + 50));
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(client.saveManualGame).toHaveBeenCalledTimes(2));
    expect(client.saveManualGame.mock.calls[1][0].rounds[0].scores.s2).toBe(6);
    expect(client.saveManualGame.mock.calls[1][1]).toEqual({ recorderSeat: 's1' });
    await screen.findByText('Saved to your account');
  });

  it('shows why a save was refused and keeps the sheet', async () => {
    identity.account = ADA;
    client.saveManualGame.mockRejectedValue(new AccountsError('invalid_manual_name', undefined, 422));
    render(<Harness initial={finished()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save to my account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Player names must be 1 to 40 characters.');
    expect(client.saveManualGame).toHaveBeenCalledTimes(1);
    expect(harness.game.account).toBeUndefined();
  });
});

describe('links', () => {
  it('makes links, shows seats, copies and turns them off', async () => {
    identity.account = ADA;
    const game = { ...finished(), account: { accountId: 'ada', historyId: 'h1', recorderSeat: 's1', syncedAt: '' } };
    game.account.syncedAt = game.updatedAt;
    client.getManualGame.mockResolvedValueOnce(stored(game, 's1')).mockResolvedValueOnce(stored(game, 's1', { s2: 'link_pending' })).mockResolvedValue(stored(game, 's1'));
    client.createClaimLinks.mockResolvedValue({ links: [{ seat_id: 's2', name: 'Bo', url: 'https://games.danteb.com/accounts/manual/claim#t', expires_at: '' }] });
    client.revokeClaimLinks.mockResolvedValue({ revoked: 1 });
    render(<Harness initial={game} />);
    expect(await screen.findByText('No link yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send links to the other players' }));
    expect(client.createClaimLinks).toHaveBeenCalledWith(game.id);
    expect(await screen.findByRole('textbox', { name: 'Link for Bo' })).toHaveValue('https://games.danteb.com/accounts/manual/claim#t');
    expect(screen.getByText('Link sent')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copy the link for Bo' }));
    expect(mocks.copyLink).toHaveBeenCalledWith('https://games.danteb.com/accounts/manual/claim#t', expect.anything());
    await userEvent.click(screen.getByRole('button', { name: 'Turn off the links' }));
    expect(client.revokeClaimLinks).toHaveBeenCalledWith(game.id);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Link for Bo' })).not.toBeInTheDocument());
    expect(JSON.stringify(localStorage)).not.toContain('claim#t');
    expect(client.saveManualGame).not.toHaveBeenCalled();
  });
});

describe('deleting', () => {
  const routed = () =>
    render(
      <MemoryRouter initialEntries={['/scorecard']}>
        <Routes>
          <Route path="/scorecard/:id?" element={<ScorecardRoute />} />
        </Routes>
      </MemoryRouter>,
    );

  it('asks whether to delete it from the account too', async () => {
    identity.account = ADA;
    const game = { ...finished(), account: { accountId: 'ada', historyId: 'h1', recorderSeat: null, syncedAt: '' } };
    saveManualGame(game);
    client.deleteManualGame.mockRejectedValueOnce(new AccountsError('forbidden', undefined, 403)).mockResolvedValue({ deleted: true });
    routed();
    await userEvent.click(screen.getByRole('button', { name: 'Delete the scorecard with Ada, Bo' }));
    await userEvent.click(screen.getByRole('button', { name: 'Here and from my account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The scorecard was not deleted.');
    expect(listManualGames()).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Here and from my account' }));
    await waitFor(() => expect(listManualGames()).toHaveLength(0));
    expect(client.deleteManualGame).toHaveBeenLastCalledWith(game.id);
  });

  it('deletes only here when asked, or when signed out', async () => {
    saveManualGame({ ...finished(), account: { accountId: 'ada', historyId: 'h1', recorderSeat: null, syncedAt: '' } });
    routed();
    await userEvent.click(screen.getByRole('button', { name: 'Delete the scorecard with Ada, Bo' }));
    expect(screen.queryByRole('button', { name: 'Here and from my account' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(listManualGames()).toHaveLength(0);
    expect(client.deleteManualGame).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  it('retries network and server errors only', async () => {
    const run = vi.fn().mockRejectedValueOnce(new AccountsError('network')).mockRejectedValueOnce(new AccountsError('database_error', undefined, 503)).mockResolvedValue('ok');
    await expect(withRetry(run, [0, 0, 0])).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(3);
    expect(transient(new AccountsError('invalid_manual_game', undefined, 422))).toBe(false);
    expect(transient(new AccountsError('signed_out'))).toBe(false);
    const refused = vi.fn().mockRejectedValue(new AccountsError('seat_claimed', undefined, 409));
    await expect(withRetry(refused, [0, 0])).rejects.toThrow();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('knows when a saved sheet changed', () => {
    const game = finished();
    expect(needsResave(game, 'ada')).toBe(false);
    const saved = { ...game, account: { accountId: 'ada', historyId: 'h', recorderSeat: null, syncedAt: game.updatedAt } };
    expect(needsResave(saved, 'ada')).toBe(false);
    expect(needsResave({ ...saved, updatedAt: 'later' }, 'ada')).toBe(true);
    expect(needsResave({ ...saved, updatedAt: 'later' }, 'grace')).toBe(false);
    expect(sheetForAccounts(saved)).not.toHaveProperty('account');
  });
});
