import { SignedOut } from '@/lib/accounts';
import { CLOSED, type ClientMessage, type ServerMessage, type Session } from '@/lib/online';
import { BASE } from '@/lib/paths';

export type Status = 'connecting' | 'open' | 'lost' | 'closed';

export interface Handlers {
  message: (message: ServerMessage) => void;
  /** `why` is a close code, when the server ended it for good or cannot check the account. */
  status: (status: Status, why?: number) => void;
}

const FIRST_WAIT = 400;
const LONGEST_WAIT = 8000;
/** The server hangs up after 60 s without a sign of life. */
const PING_EVERY = 20_000;
const ANSWER_WITHIN = 8000;
/** Give up on a seat after being refused this often in a row. */
const MOST_REFUSALS = 4;
const POLICY = 1008;
/** The server cannot check the account right now. */
export const UNCHECKED = 1013;

const FINAL: number[] = Object.values(CLOSED);

/**
 * One seat's connection. Comes back by itself after a drop, a server restart or
 * a phone waking up; the server then sends everything that was missed.
 */
export class Connection {
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private pinging?: ReturnType<typeof setInterval>;
  private overdue?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private refusals = 0;
  private unchecked = false;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly session: Session,
    /** A token for the account; `fresh` when the last one was not accepted. */
    private readonly accountToken: (fresh: boolean) => Promise<string>,
    private readonly handlers: Handlers,
  ) {
    window.addEventListener('online', this.hurry);
    document.addEventListener('visibilitychange', this.hurry);
    this.dial();
  }

  /** Returns whether it was sent. */
  send(message: ClientMessage): boolean {
    if (this.stopped || this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  stop(): void {
    this.stopped = true;
    window.removeEventListener('online', this.hurry);
    document.removeEventListener('visibilitychange', this.hurry);
    this.drop()?.close();
  }

  /** Let go of the current socket, so that nothing it says counts anymore. */
  private drop(): WebSocket | undefined {
    clearTimeout(this.retry);
    clearInterval(this.pinging);
    clearTimeout(this.overdue);
    const socket = this.socket;
    this.socket = undefined;
    return socket;
  }

  /** Back online, or looking at the page again: do not sit out the wait. */
  private readonly hurry = () => {
    if (this.stopped || document.visibilityState === 'hidden') return;
    if (!this.socket) {
      this.failures = 0;
      this.dial();
    } else if (this.socket.readyState === WebSocket.OPEN) {
      this.ping();
    }
  };

  private readonly ping = () => {
    if (!this.send({ type: 'Ping' })) return;
    clearTimeout(this.overdue);
    // A connection can be dead long before the browser notices.
    this.overdue = setTimeout(() => {
      this.drop()?.close();
      this.again();
    }, ANSWER_WITHIN);
  };

  private dial(): void {
    clearTimeout(this.retry);
    const socket = new WebSocket(this.url);
    this.socket = socket;
    const current = () => this.socket === socket;
    socket.onopen = () => {
      socket.send(JSON.stringify({ type: 'Join', session_token: this.session.token } satisfies ClientMessage));
      if (!this.session.account) return;
      this.accountToken(this.refusals > 0 || this.unchecked).then(
        (token) => current() && this.send({ type: 'Hello', token }),
        (error: unknown) => {
          if (!current()) return;
          if (!(error instanceof SignedOut)) return socket.close();
          // Asking again would not help. The seat stays theirs.
          this.stop();
          this.handlers.status('closed', CLOSED.revoked);
        },
      );
    };
    socket.onmessage = ({ data }) => {
      if (!current()) return;
      clearTimeout(this.overdue);
      const message = JSON.parse(data as string) as ServerMessage;
      if (message.type === 'Welcome') {
        this.failures = 0;
        this.refusals = 0;
        this.unchecked = false;
        clearInterval(this.pinging);
        this.pinging = setInterval(this.ping, PING_EVERY);
        this.handlers.status('open');
      }
      this.handlers.message(message);
    };
    socket.onclose = ({ code }) => {
      if (!current()) return;
      this.drop();
      if (code === POLICY) this.refusals++;
      if (code === UNCHECKED) this.unchecked = true;
      if (FINAL.includes(code) || this.refusals >= MOST_REFUSALS) {
        this.stop();
        this.handlers.status('closed', code);
      } else {
        this.again(code === UNCHECKED ? code : undefined);
      }
    };
  }

  private again(why?: number): void {
    if (this.stopped) return;
    this.handlers.status('lost', why);
    // Not everyone at once after a restart.
    const wait = Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** this.failures++) * (0.7 + Math.random() * 0.6);
    this.retry = setTimeout(() => this.dial(), wait);
  }
}

export function socketUrl(code: string): string {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${BASE}/api/rooms/${code}/ws`;
}
