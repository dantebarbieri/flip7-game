import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import AccountHeader from '@/components/online/account-header';
import Notice from '@/components/online/notice';
import PlayerName from '@/components/online/player-name';
import { Button } from '@/components/ui/button';
import { useTitle } from '@/hooks/use-title';
import { ALL_GAMES, accounts, gameToken, useIdentity } from '@/lib/accounts';
import { ServerError, api, asPlayer, lastName, nameFromLink, rememberName, rememberSession, sessionFor } from '@/lib/online';

/** People follow the link to play, with or without accounts. */
const PATIENCE = 2000;

const tooLate = () => new Promise<null>((resolve) => setTimeout(() => resolve(null), PATIENCE));

/** The code of the party's table, if it has one. */
async function tableOf(party: string): Promise<string | undefined> {
  try {
    return (await api.party(party)).room_code;
  } catch (e) {
    if (e instanceof ServerError && e.status === 404) return undefined;
    throw e;
  }
}

/** A link for a group: the first to follow it opens a table, the others join it. */
export default function PartyRoute() {
  const id = useParams().id!;
  useTitle('Join the party');
  const navigate = useNavigate();
  const { hash } = useLocation();
  const { account, pending } = useIdentity(PATIENCE);
  const [stage, setStage] = useState<'looking' | 'new' | 'naming' | 'joining'>('looking');
  const [name, setName] = useState('');
  const [failure, setFailure] = useState<{ why: string; watch?: string }>();
  const [attempt, setAttempt] = useState(0);

  const fail = useCallback((e: unknown, watch?: string) => setFailure({ why: e instanceof Error ? e.message : String(e), watch }), []);

  /** Take a seat, or watch the table with the code `watch`. */
  const enter = useCallback(
    async (name: string, watch?: string) => {
      setStage('joining');
      setFailure(undefined);
      setName(name);
      const who = accounts?.getState().account;
      if (!who) rememberName(name);
      const token = who ? await Promise.race([gameToken().catch(() => null), tooLate()]) : null;
      try {
        const seat = await asPlayer(async (token) => (watch ? { room_code: watch, ...(await api.spectate(watch, name, token)) } : api.joinParty(id, name, token)), token);
        // Whoever only watches should not find themselves in a seat later.
        const party = watch ? undefined : { link: `/party/${id}#name=${encodeURIComponent(name)}`, since: Date.now() };
        rememberSession(seat.room_code, { token: seat.session_token, account: (token && who?.id) || null, party });
        navigate(`/rooms/${seat.room_code}`, { replace: true });
      } catch (e) {
        const full = !watch && e instanceof ServerError && e.status === 400;
        fail(e, full ? await tableOf(id).catch(() => undefined) : undefined);
      }
    },
    [fail, id, navigate],
  );

  useEffect(() => {
    let gone = false;
    setStage('looking');
    setFailure(undefined);
    tableOf(id).then(
      (code) => {
        if (gone) return;
        if (code && sessionFor(code)) navigate(`/rooms/${code}`, { replace: true });
        else setStage('new');
      },
      (e) => !gone && fail(e),
    );
    return () => {
      gone = true;
    };
  }, [attempt, fail, id, navigate]);

  useEffect(() => {
    if (stage !== 'new' || pending) return;
    const known = accounts?.getState().account?.name || nameFromLink(hash) || lastName();
    if (known) void enter(known);
    else setStage('naming');
  }, [enter, hash, pending, stage]);

  if (failure) {
    const { why, watch } = failure;
    return (
      <Notice
        title="You are not at the table"
        action={
          <>
            {watch && <Button onClick={() => void enter(name, watch)}>Watch</Button>}
            <Button variant={watch ? 'secondary' : 'default'} onClick={() => setAttempt(attempt + 1)}>
              Try again
            </Button>
          </>
        }
        exit={<a href={ALL_GAMES}>All games</a>}
      >
        {why}
      </Notice>
    );
  }
  if (stage !== 'naming') {
    return (
      <p role="status" className="p-8 text-center text-muted-foreground">
        Finding your table…
      </p>
    );
  }
  const named = account?.name ?? name.trim();
  return (
    <main className="mx-auto max-w-md px-4 pt-6 pb-12">
      <AccountHeader />
      <form
        className="space-y-4 rounded-2xl border bg-card p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (named) void enter(named);
        }}
      >
        <h1 className="font-display text-xl">Join the party</h1>
        <PlayerName value={name} onChange={setName} />
        <Button type="submit" className="h-11 w-full font-display" disabled={!named}>
          Join
        </Button>
      </form>
    </main>
  );
}
