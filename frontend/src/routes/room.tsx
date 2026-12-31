import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import AccountHeader from '@/components/online/account-header';
import Lobby from '@/components/online/lobby';
import Notice from '@/components/online/notice';
import OnlineTable from '@/components/online/online-table';
import PlayerName from '@/components/online/player-name';
import { Button } from '@/components/ui/button';
import { useOnlineRoom } from '@/hooks/use-online-room';
import { useTitle } from '@/hooks/use-title';
import { useSettings } from '@/hooks/use-settings';
import { accounts, useIdentity } from '@/lib/accounts';
import { CLOSED, ServerError, api, asPlayer, lastName, rememberName, rememberSession, sessionFor, type RoomInfo, type Session } from '@/lib/online';

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether whoever is signed in has a seat at this table, wherever they took it. */
async function hasSeat(code: string): Promise<boolean> {
  const mine = await asPlayer(async (token) => (token ? api.myRooms(token) : []));
  return mine.some((room) => room.room_code === code);
}

/** The way in for someone who has no seat in this browser. */
function Door({ code, onSeat }: { code: string; onSeat: (session: Session) => void }) {
  const { account, down, pending } = useIdentity();
  const [info, setInfo] = useState<RoomInfo | null>();
  const [name, setName] = useState(lastName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const accountId = account?.id ?? null;

  const enter = useCallback(
    async (how: 'join' | 'spectate', name: string) => {
      setBusy(true);
      setError('');
      try {
        const { session_token } = await asPlayer((token) => api[how](code, name, token));
        const session = { token: session_token, account: accountId };
        rememberSession(code, session);
        onSeat(session);
      } catch (e) {
        setError(why(e));
        setBusy(false);
      }
    },
    [accountId, code, onSeat],
  );

  useEffect(() => {
    if (pending) return;
    let gone = false;
    setError('');
    (async () => {
      const found = await api.info(code);
      // Someone with an account may have a seat here already, from another
      // device or from matchmaking.
      const seated = await hasSeat(code);
      if (gone) return;
      if (seated) void enter('join', '');
      else setInfo(found);
    })().catch((e) => {
      if (gone) return;
      if (e instanceof ServerError && e.status === 404) setInfo(null);
      else setError(why(e));
    });
    return () => {
      gone = true;
    };
  }, [attempt, code, enter, pending]);

  if (info === null) {
    return <Notice title="There is no such table">It may have closed, or the code is wrong. Tables close when everyone has left.</Notice>;
  }
  if (!info) {
    if (error) {
      return (
        <Notice title="Not connected" action={<Button onClick={() => setAttempt(attempt + 1)}>Try again</Button>}>
          {error}
        </Notice>
      );
    }
    return <p className="p-8 text-center text-muted-foreground">Finding the table…</p>;
  }
  const open = info.phase === 'lobby';
  const stranger = accounts && !account && !pending && !down;
  const named = !!account || !!name.trim();
  const go = (how: 'join' | 'spectate') => {
    if (!account) rememberName(name.trim());
    void enter(how, name.trim());
  };
  return (
    <main className="mx-auto max-w-md px-4 pt-6 pb-12">
      <AccountHeader />
      <form
        className="space-y-4 rounded-2xl border bg-card p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (named && !busy) go(open ? 'join' : 'spectate');
        }}
      >
        <div>
          <h1 className="font-display text-xl">Table {code}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {open ? `${info.players} at the table, room for ${info.seats}.` : info.phase === 'in_game' ? 'The game is on. You can watch.' : 'The game has just ended.'}
          </p>
          {stranger && (
            <p className="mt-1 text-sm text-muted-foreground">
              Do you have a seat here already?{' '}
              <a href={accounts!.loginUrl()} className="inline-flex items-center font-semibold text-foreground underline underline-offset-2 any-pointer-coarse:min-h-11">
                Sign in to get back to it
              </a>
            </p>
          )}
        </div>
        <PlayerName value={name} onChange={setName} />
        <div className="flex flex-wrap gap-2">
          {open && (
            <Button type="submit" className="h-auto min-h-11 flex-auto font-display whitespace-normal" disabled={!named || busy}>
              Take a seat
            </Button>
          )}
          <Button type={open ? 'button' : 'submit'} variant={open ? 'secondary' : 'default'} className="h-11 flex-auto" disabled={!named || busy} onClick={open ? () => go('spectate') : undefined}>
            Watch
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm font-semibold text-destructive">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}

function Seated({ code, session, onLost }: { code: string; session: Session; onLost: () => void }) {
  const { settings } = useSettings();
  const online = useOnlineRoom(code, session, settings.speed);
  const { ended, reconnect, room, status, unchecked } = online;
  const { account, down } = useIdentity();

  // The seat is gone, or the server started anew. Back to the door.
  const gone = ended?.why === CLOSED.gone;
  useEffect(() => {
    if (gone) onLost();
  }, [gone, onLost]);
  useEffect(() => {
    if (ended?.why === CLOSED.kicked) rememberSession(code, undefined);
  }, [code, ended]);

  // Back at once when the owner of the seat signs in, in this tab or another.
  const shut = useRef(false);
  shut.current = !!ended && !gone && ended.why !== CLOSED.kicked && ended.why !== CLOSED.replaced;
  const mine = !!account && account.id === session.account;
  useEffect(() => {
    if (mine && shut.current) reconnect();
  }, [mine, reconnect]);

  if (ended && !gone) {
    if (ended.why === CLOSED.kicked) return <Notice title="You are no longer at this table">{ended.reason}</Notice>;
    if (ended.why === CLOSED.replaced) {
      return (
        <Notice title="Open somewhere else" action={<Button onClick={reconnect}>Play here</Button>}>
          This seat is in use in another window or on another device.
        </Notice>
      );
    }
    if (!account && accounts && !down) {
      return (
        <Notice
          title="Sign in to get back to your seat"
          action={
            <Button asChild>
              <a href={accounts.loginUrl()}>Sign in</a>
            </Button>
          }
        >
          It belongs to your account and is kept for you.
        </Notice>
      );
    }
    return (
      <>
        <Notice title="Your account is not connected" action={<Button onClick={reconnect}>Try again</Button>}>
          This seat belongs to {account && !mine ? 'another' : 'an'} account. Sign in with that one to get back to it.
        </Notice>
        <div className="mx-auto max-w-md px-4 pb-12">
          <AccountHeader />
        </div>
      </>
    );
  }
  if (!room) {
    return (
      <p role="status" className="p-8 text-center text-muted-foreground">
        {unchecked || (session.account && down) ? 'Your account cannot be checked right now, and this seat belongs to it. Trying again…' : status === 'lost' ? 'The server cannot be reached. Trying again…' : 'Taking your seat…'}
      </p>
    );
  }
  if (room.phase === 'lobby' || !online.game) return <Lobby online={online} />;
  return <OnlineTable online={online} />;
}

/**
 * Whether whoever is signed in has a seat at this table that is not the one saved
 * in this browser, such as one from another device.
 */
function useOtherSeat(code: string, session: Session | undefined): boolean {
  const id = useIdentity().account?.id;
  const [found, setFound] = useState<string>();
  const foreign = !!session && !!id && session.account !== id;
  useEffect(() => {
    if (!foreign) return;
    let gone = false;
    (async () => {
      if ((await hasSeat(code)) && !gone) setFound(id);
    })().catch(() => {});
    return () => {
      gone = true;
    };
  }, [code, foreign, id]);
  return foreign && found === id;
}

/** A seat that is lost sooner than this would only be lost again. */
const SETTLED = 10_000;

export default function RoomRoute() {
  const navigate = useNavigate();
  const code = useParams().code!.toUpperCase();
  useTitle(`Table ${code}`);
  const [session, setSession] = useState(() => sessionFor(code));
  const lose = useCallback(() => {
    // Another tab may have a new seat by now, and the party page will find it.
    if (!session?.party || sessionFor(code)?.token === session.token) rememberSession(code, undefined);
    if (session?.party && Date.now() - session.party.since > SETTLED) navigate(session.party.link, { replace: true });
    else setSession(undefined);
  }, [code, navigate, session]);
  const { account } = useIdentity();
  const other = useOtherSeat(code, session);
  const [kept, setKept] = useState(false);
  // The door leads them to the seat of their account. A saved seat of another
  // account is no use to them, and that account can always get it back.
  const change = useCallback(() => setSession(undefined), []);
  const useless = other && !!session?.account;
  useEffect(() => {
    if (useless) change();
  }, [change, useless]);
  if (session && other && !useless && !kept) {
    return (
      <Notice
        title="Which seat do you want?"
        action={
          <>
            <Button onClick={change}>Play as {account!.name}</Button>
            <Button variant="secondary" onClick={() => setKept(true)}>
              Keep the other seat
            </Button>
          </>
        }
      >
        Your account has a seat at this table. This browser has another one, taken without an account. If you change seats, the other one is given up here.
      </Notice>
    );
  }
  if (!session) return <Door key={code} code={code} onSeat={setSession} />;
  return <Seated key={`${code}-${session.token}`} code={code} session={session} onLost={lose} />;
}
