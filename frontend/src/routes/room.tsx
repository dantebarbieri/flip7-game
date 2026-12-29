import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import AccountHeader from '@/components/online/account-header';
import Lobby from '@/components/online/lobby';
import OnlineTable from '@/components/online/online-table';
import PlayerName from '@/components/online/player-name';
import { Button } from '@/components/ui/button';
import { useOnlineRoom } from '@/hooks/use-online-room';
import { useTitle } from '@/hooks/use-title';
import { useSettings } from '@/hooks/use-settings';
import { gameToken, useIdentity } from '@/lib/accounts';
import { CLOSED, ServerError, api, lastName, rememberName, rememberSession, sessionFor, type RoomInfo, type Session } from '@/lib/online';

function Notice({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-md space-y-4 p-8 text-center">
      <h1 className="font-display text-xl">{title}</h1>
      {children && <p className="text-muted-foreground">{children}</p>}
      <div className="flex justify-center gap-2">
        {action}
        <Button asChild variant={action ? 'secondary' : 'default'}>
          <Link to="/online">Online tables</Link>
        </Button>
      </div>
    </main>
  );
}

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The way in for someone who has no seat in this browser. */
function Door({ code, onSeat }: { code: string; onSeat: (session: Session) => void }) {
  const { account, pending } = useIdentity();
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
        const { session_token } = await api[how](code, name, await gameToken());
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
      const token = await gameToken();
      // Someone with an account may have a seat here already, from another
      // device or from matchmaking.
      const mine = token ? await api.myRooms(token) : [];
      if (gone) return;
      if (mine.some((room) => room.room_code === code)) void enter('join', '');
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
  const { ended, room, status } = online;

  // The seat is gone, or the server started anew. Back to the door.
  const gone = ended?.why === CLOSED.gone;
  useEffect(() => {
    if (gone) onLost();
  }, [gone, onLost]);
  useEffect(() => {
    if (ended?.why === CLOSED.kicked) rememberSession(code, undefined);
  }, [code, ended]);

  if (ended && !gone) {
    if (ended.why === CLOSED.kicked) return <Notice title="You are no longer at this table">{ended.reason}</Notice>;
    if (ended.why === CLOSED.replaced) {
      return (
        <Notice title="Open somewhere else" action={<Button onClick={online.reconnect}>Play here</Button>}>
          This seat is in use in another window or on another device.
        </Notice>
      );
    }
    return (
      <Notice title="Your account is not connected" action={<Button onClick={online.reconnect}>Try again</Button>}>
        This seat belongs to an account. Sign in with that one to get back to it.
      </Notice>
    );
  }
  if (!room) {
    return (
      <p role="status" className="p-8 text-center text-muted-foreground">
        {status === 'lost' ? 'The server cannot be reached. Trying again…' : 'Taking your seat…'}
      </p>
    );
  }
  if (room.phase === 'lobby' || !online.game) return <Lobby online={online} />;
  return <OnlineTable online={online} />;
}

export default function RoomRoute() {
  const code = useParams().code!.toUpperCase();
  useTitle(`Table ${code}`);
  const [session, setSession] = useState(() => sessionFor(code));
  const lose = useCallback(() => {
    rememberSession(code, undefined);
    setSession(undefined);
  }, [code]);
  if (!session) return <Door key={code} code={code} onSeat={setSession} />;
  return <Seated key={`${code}-${session.token}`} code={code} session={session} onLost={lose} />;
}
