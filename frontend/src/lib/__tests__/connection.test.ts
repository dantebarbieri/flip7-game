import { SignedOut } from '@/lib/accounts';
import { Connection, socketUrl, type Status } from '@/lib/connection';
import type { ServerMessage } from '@/lib/online';

class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  tell(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const last = () => FakeSocket.all.at(-1)!;
let made: Connection | undefined;

function connect(account: string | null = null) {
  const heard: [Status, number?][] = [];
  const messages: string[] = [];
  const asked: boolean[] = [];
  made = new Connection(
    'ws://test/api/rooms/ABC234/ws',
    { token: 'secret-seat', account },
    async (fresh) => {
      asked.push(fresh);
      return fresh ? 'new-token' : 'token';
    },
    { message: (m) => messages.push(m.type), status: (status, why) => heard.push(why === undefined ? [status] : [status, why]) },
  );
  return { connection: made, heard, messages, asked };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  made?.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the seat is claimed in the first message and never in the address', () => {
  const { heard, connection } = connect();
  expect(connection.send({ type: 'Ping' })).toBe(false);
  last().open();
  expect(last().sent).toEqual([{ type: 'Join', session_token: 'secret-seat' }]);
  expect(last().url).not.toContain('secret');
  last().tell({ type: 'Welcome', member: 3 });
  expect(heard).toEqual([['open']]);
});

test('it comes back after a drop, waiting longer each time', async () => {
  const { heard } = connect();
  last().open();
  last().tell({ type: 'Welcome', member: 1 });
  last().close(1006);
  expect(heard.at(-1)).toEqual(['lost']);
  await vi.advanceTimersByTimeAsync(600);
  expect(FakeSocket.all).toHaveLength(2);
  for (let i = 0; i < 5; i++) {
    last().close(1006);
    await vi.advanceTimersByTimeAsync(11_000);
  }
  expect(FakeSocket.all).toHaveLength(7);
  last().close(1006);
  await vi.advanceTimersByTimeAsync(5000);
  expect(FakeSocket.all).toHaveLength(7);
  // The network is back: no need to sit out the wait.
  window.dispatchEvent(new Event('online'));
  expect(FakeSocket.all).toHaveLength(8);
});

test('a server that says nothing anymore is given up on', async () => {
  const { heard } = connect();
  last().open();
  last().tell({ type: 'Welcome', member: 1 });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(last().sent.at(-1)).toEqual({ type: 'Ping' });
  last().tell({ type: 'Pong' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(heard).toEqual([['open']]);
  await vi.advanceTimersByTimeAsync(18_000);
  expect(heard.at(-1)).toEqual(['lost']);
});

test.each([4401, 4403, 4404, 4409])('close code %i is final', async (code) => {
  const { heard } = connect();
  last().open();
  last().close(code);
  expect(heard).toEqual([['closed', code]]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(FakeSocket.all).toHaveLength(1);
});

test('someone who is signed out is told so at once, and accounts that do not answer are asked again', async () => {
  for (const [error, status] of [[new SignedOut(), ['closed', 4401]], [new Error('No answer'), ['lost']]] as const) {
    FakeSocket.all = [];
    const heard: [Status, number?][] = [];
    made = new Connection('ws://test/', { token: 'seat', account: 'account-1' }, () => Promise.reject(error), {
      message: () => {},
      status: (status, why) => heard.push(why === undefined ? [status] : [status, why]),
    });
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([status]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(FakeSocket.all.length > 1).toBe(status[0] === 'lost');
    made.stop();
  }
});

test('a server that cannot check the account is asked again for as long as it takes', async () => {
  const { heard, asked } = connect('account-1');
  for (let i = 0; i < 8; i++) {
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    last().close(1013);
    expect(heard.at(-1)).toEqual(['lost', 1013]);
    await vi.advanceTimersByTimeAsync(11_000);
  }
  expect(FakeSocket.all).toHaveLength(9);
  expect(asked).toEqual([false, ...Array(7).fill(true)]);
  last().open();
  last().tell({ type: 'Welcome', member: 1 });
  expect(heard.at(-1)).toEqual(['open']);
});

test('the socket is under the path of the game', () => {
  expect(socketUrl('ABC234')).toBe('ws://localhost:3000/flip7/api/rooms/ABC234/ws');
});

test('an account seat shows a token, and a fresh one after a refusal', async () => {
  const { heard, asked } = connect('account-1');
  last().open();
  await vi.advanceTimersByTimeAsync(0);
  expect(last().sent[1]).toEqual({ type: 'Hello', token: 'token' });
  for (let i = 0; i < 4; i++) {
    last().close(1008);
    await vi.advanceTimersByTimeAsync(11_000);
    if (i < 3) last().open();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(asked).toEqual([false, true, true, true]);
  expect(heard.at(-1)).toEqual(['closed', 1008]);
});
