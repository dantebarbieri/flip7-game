import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AccountHeader from '@/components/online/account-header';
import FindMatch from '@/components/online/find-match';
import PlayerName from '@/components/online/player-name';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { useTitle } from '@/hooks/use-title';
import { accounts, gameToken, useIdentity } from '@/lib/accounts';
import { api, asPlayer, lastName, parseCode, rememberName, rememberSession, type MyRoom } from '@/lib/online';

/** Tables where someone with an account still has a seat. */
function MyTables({ account }: { account: string }) {
  const [rooms, setRooms] = useState<MyRoom[]>([]);
  useEffect(() => {
    let gone = false;
    const look = async () => {
      const token = await gameToken();
      const found = token ? await api.myRooms(token) : [];
      if (!gone) setRooms(found);
    };
    const quietly = () => void look().catch(() => {});
    quietly();
    const timer = setInterval(quietly, 15_000);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [account]);
  if (!rooms.length) return null;
  return (
    <section aria-labelledby="my-tables" className="rounded-2xl border bg-card p-4 sm:p-5">
      <h2 id="my-tables" className="font-display text-xl">
        Your tables
      </h2>
      <ul className="mt-2 divide-y">
        {rooms.map((room) => (
          <li key={room.room_code} className="flex flex-wrap items-center justify-end gap-3 py-2.5">
            <div className="mr-auto min-w-0 flex-1 basis-40">
              <p className="truncate font-semibold">{room.names.join(', ')}</p>
              <p className="text-sm text-muted-foreground">
                {room.phase === 'lobby' ? 'Not started' : room.phase === 'game_over' ? 'Finished' : room.your_turn ? 'Your turn' : 'In progress'}
              </p>
            </div>
            <Button asChild size="sm">
              <Link to={`/rooms/${room.room_code}`}>Return</Link>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function OnlineRoute() {
  useTitle('Play online');
  const navigate = useNavigate();
  const { account } = useIdentity();
  const [name, setName] = useState(lastName);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const wanted = parseCode(code);

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      if (!account) rememberName(name.trim());
      const room = await asPlayer((token) => api.create(name.trim(), token));
      rememberSession(room.room_code, { token: room.session_token, account: account?.id ?? null });
      navigate(`/rooms/${room.room_code}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-xl px-4 pt-6 pb-12">
      <AccountHeader />
      <h1 className="font-display text-3xl leading-tight">Play online</h1>
      <p className="mt-2 mb-5 text-muted-foreground">Up to eight people, each on their own screen. Bots can fill the empty seats.</p>
      <div className="space-y-5">
        {account && <MyTables account={account.id} />}
        <section aria-labelledby="new-table" className="rounded-2xl border bg-card p-4 sm:p-5">
          <h2 id="new-table" className="font-display text-xl">
            With friends
          </h2>
          <div className="mt-3">
            <PlayerName value={name} onChange={setName} />
          </div>
          <Button className="mt-4 h-auto min-h-11 w-full font-display whitespace-normal" disabled={busy || (!account && !name.trim())} onClick={create}>
            Open a table
          </Button>
          {error && (
            <p role="alert" className="mt-2 text-sm font-semibold text-destructive">
              {error}
            </p>
          )}
          <form
            className="mt-5 border-t pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (wanted) navigate(`/rooms/${wanted}`);
            }}
          >
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold">Or join one with its code</span>
              <span className="flex gap-2">
                <Input value={code} autoCapitalize="characters" autoComplete="off" spellCheck={false} placeholder="ABC234" onChange={(e) => setCode(e.target.value)} />
                <Button type="submit" variant="secondary" className="h-10" disabled={!wanted}>
                  Join
                </Button>
              </span>
            </label>
          </form>
        </section>
        {accounts && <FindMatch />}
      </div>
    </main>
  );
}
