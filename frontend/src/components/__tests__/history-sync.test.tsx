import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountState, AccountsClient } from '@danteb/accounts-client';
import { AccountsProvider } from '@danteb/accounts-react';
import HistoryNote from '@/components/history-note';
import HistoryPrompt, { useUnclaimed } from '@/components/history-prompt';
import HistorySync from '@/components/history-sync';
import type { StoredGame } from '@/lib/games';
import { flushReports, localRefs, reportGame, waitingFor } from '@/lib/local-history';

/** A stand-in for the accounts service, which only knows who is connected. */
const client = vi.hoisted(() => {
  let state = { status: 'idle', account: null, games: [], matchmaking: null } as AccountState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
    start: async () => {},
    set(change: Partial<AccountState>) {
      state = { ...state, ...change };
      listeners.forEach((listener) => listener());
    },
  };
});
vi.mock('@/lib/accounts', () => ({
  accounts: client,
  gameToken: async () => {
    const { account, status } = client.getState();
    return account && status === 'ready' ? account.id : null;
  },
}));

const person = (id: string, kind: 'full' | 'guest' = 'full') => ({ id, kind, name: id }) as AccountState['account'];
const ADA = person('ada');
const GRACE = person('grace');
const GUEST = person('guest', 'guest');

/** What reached the server, as "game by account". */
let sent: string[];
let answer: () => Response | Promise<Response>;

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const become = async (account: AccountState['account'], status: AccountState['status'] = 'ready') => {
  act(() => client.set({ account, status }));
  await settle();
};
const finish = async (id: string) => {
  const seats = [{ name: 'You', bot: null }, { name: 'Racer', bot: 'Racer' }];
  act(() => reportGame({ id, seats, winners: [0], created: 0, updated: 1, record: { seed: 1, rules_rev: 1, rules_name: 'Standard', actions: [] } } as unknown as StoredGame));
  await settle();
};
const question = () => screen.queryByText(/^Add .* to your history\?$/)?.textContent;
const press = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const Prompt = () => <HistoryPrompt unclaimed={useUnclaimed()} onAnswer={() => {}} />;
const note = () => screen.queryByText(/^This game is waiting to be added/);

beforeEach(() => {
  localStorage.clear();
  sent = [];
  answer = () => Response.json({});
  client.set({ status: 'connecting', account: null });
  vi.stubGlobal('fetch', async (_: string, { headers, body }: { headers: Record<string, string>; body: string }) => {
    sent.push(`${JSON.parse(body).client_game_id} by ${headers.Authorization!.replace('Bearer ', '')}`);
    return answer();
  });
  render(
    <AccountsProvider client={client as unknown as AccountsClient}>
      <HistorySync />
      <HistoryNote game="g1" />
      <Prompt />
    </AccountsProvider>,
  );
});
afterEach(() => vi.unstubAllGlobals());

test('keeps the server history reference with the submitting account and seat', async () => {
  await become(ADA);
  answer = () => Response.json({ local_ref: 'server-id' });
  await finish('g1');
  expect(localRefs()).toEqual([{ id: 'g1', owner: 'ada', ref: 'server-id', seat: 0 }]);
});

test('a full account is asked about a game that ended before anyone connected', async () => {
  await become(null, 'unavailable');
  await finish('g1');
  expect(waitingFor('g1')).toBeNull();
  expect(note()).toBeNull();
  await become(GUEST);
  expect(question()).toBeUndefined();
  await become(ADA);
  await become(ADA, 'unavailable');
  await become(ADA);
  expect(sent).toEqual([]);
  expect(waitingFor('g1')).toBeNull();
  expect(question()).toBe('Add this game to your history?');
  expect(screen.getByRole('button', { name: 'Add' })).toHaveAccessibleDescription('Add this game to your history?');
  await press('Add');
  expect(sent).toEqual(['g1 by ada']);
  expect(question()).toBeUndefined();
});

test('games that are not added are forgotten, but not those of another account', async () => {
  await become(GRACE);
  await become(null, 'unavailable');
  await finish('g1');
  await become(GUEST);
  await become(null, 'unavailable');
  await finish('g2');
  await finish('g3');
  await become(ADA);
  expect(question()).toBe('Add 2 finished games to your history?');
  await press("Don't add");
  expect(question()).toBeUndefined();
  expect(waitingFor('g2')).toBeUndefined();
  expect(waitingFor('g3')).toBeUndefined();
  expect(waitingFor('g1')).toBe('grace');
  expect(sent).toEqual([]);
});

test('a connected guest has no history', async () => {
  await become(GUEST);
  await finish('g1');
  expect(waitingFor('g1')).toBeUndefined();
});

test('a game that ends while the connection has expired is sent when it is back', async () => {
  await become(ADA);
  await become(ADA, 'unavailable');
  await finish('g1');
  expect(sent).toEqual([]);
  expect(note()).toBeVisible();
  await become(ADA, 'connecting');
  expect(note()).not.toBeVisible();
  await become(ADA);
  expect(question()).toBeUndefined();
  expect(sent).toEqual(['g1 by ada']);
  expect(waitingFor('g1')).toBeUndefined();
  expect(note()).not.toBeVisible();
});

test('a game belongs to whoever was connected last, and nobody else sends it', async () => {
  await become(ADA);
  await become(null, 'unavailable');
  await finish('g1');
  expect(note()).toBeVisible();
  await become(GRACE);
  expect(question()).toBeUndefined();
  expect(sent).toEqual([]);
  await become(GRACE, 'unavailable');
  expect(note()).not.toBeVisible();
  await become(ADA);
  expect(sent).toEqual(['g1 by ada']);
});

test('a guest who connects makes the next game nobody’s', async () => {
  await become(ADA);
  await become(GUEST);
  await become(null, 'unavailable');
  await finish('g1');
  expect(waitingFor('g1')).toBeNull();
  await become(ADA);
  expect(question()).toBeDefined();
  expect(sent).toEqual([]);
});

test('after signing out nobody is assumed to be the next player', async () => {
  await become(ADA);
  await become(null);
  await finish('g1');
  expect(waitingFor('g1')).toBeNull();
  expect(note()).toBeNull();
  await become(ADA);
  expect(question()).toBe('Add this game to your history?');
  expect(sent).toEqual([]);
});

test('a game that waits for someone who turns out to be signed out says what to do', async () => {
  await become(ADA);
  await become(null, 'unavailable');
  await finish('g1');
  await become(null);
  expect(note()).toBeVisible();
  expect(note()).toHaveTextContent('It will be sent when you sign in.');
  await become(ADA);
  expect(sent).toEqual(['g1 by ada']);
});

test('a failed game is tried again when the account connects, not with every change', async () => {
  answer = () => new Response('', { status: 503 });
  await become(ADA);
  await finish('g1');
  await become({ ...ADA!, name: 'Ada L.' });
  await act(() => flushReports());
  expect(sent).toHaveLength(1);
  await become(ADA, 'unavailable');
  await become(ADA);
  expect(sent).toHaveLength(2);
});

test('an account that connects while games are being sent gets another round', async () => {
  let fail = (_: Response) => {};
  answer = () => new Promise((resolve) => (fail = resolve));
  await become(ADA);
  await finish('g1');
  await become(ADA, 'unavailable');
  await finish('g2');
  await become(ADA);
  expect(sent).toEqual(['g1 by ada']);
  answer = () => Response.json({});
  fail(new Response('', { status: 503 }));
  await settle();
  expect(sent).toEqual(['g1 by ada', 'g1 by ada', 'g2 by ada']);
});

test('games stop going out when someone else signs in halfway', async () => {
  let done = (_: Response) => {};
  await become(ADA);
  await become(ADA, 'unavailable');
  await finish('g1');
  await finish('g2');
  answer = () => new Promise((resolve) => (done = resolve));
  await become(ADA);
  await become(GRACE);
  answer = () => Response.json({});
  done(Response.json({}));
  await settle();
  expect(sent).toEqual(['g1 by ada']);
  expect(waitingFor('g2')).toBe('ada');
});
