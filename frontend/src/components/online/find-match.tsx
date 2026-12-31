import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAccount } from '@danteb/accounts-react';
import { AccountsError, accountErrorMessage } from '@danteb/accounts-client';
import { Button } from '@/components/ui/button';
import { Choices } from '@/components/ui/field';
import { api, type Meta } from '@/lib/online';
import { BASE } from '@/lib/paths';

/** What accounts says about someone's place in the queue. */
interface Matchmaking {
  state: 'none' | 'queued' | 'reserved' | 'creating' | 'assigned' | 'playing';
  request_id?: string;
  url?: string;
  partition?: { game?: string; pool: string };
}

/** The path of a table in this app, as the router wants it, or `null` for any other address. */
export function tablePath(url: string): string | null {
  try {
    const { origin, pathname } = new URL(url, window.location.origin);
    if (origin !== window.location.origin || !pathname.startsWith(`${BASE}/`)) return null;
    const path = pathname.slice(BASE.length);
    return /^\/rooms\/[A-Z0-9]+$/.test(path) ? path : null;
  } catch {
    return null;
  }
}

type Pool = 'rated' | 'casual';

const NEEDS_SAVING = 'Rated games need a saved account, so that your rating is still yours next time.';

/** Accounts only says that something is not allowed, not why. */
function refusal(e: unknown, unsaved: boolean): string {
  if (!(e instanceof AccountsError) || e.code !== 'forbidden') return accountErrorMessage(e);
  return unsaved ? NEEDS_SAVING : 'This account may not look for opponents at the moment.';
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <section aria-labelledby="find-match" className="rounded-2xl border bg-card p-4 sm:p-5">
      <h2 id="find-match" className="font-display text-xl">
        Find opponents
      </h2>
      {children}
    </section>
  );
}

/** Look for opponents. That needs an account, if only a guest's. */
export default function FindMatch() {
  const { client, account, matchmaking, status } = useAccount();
  const navigate = useNavigate();
  const [setup, setSetup] = useState<Meta['accounts']>();
  const [pool, setPool] = useState<Pool>('casual');
  const [accepted, setAccepted] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const went = useRef<string>(undefined);

  useEffect(() => {
    api.meta().then((meta) => setSetup(meta.accounts), () => {});
  }, []);

  const now = (matchmaking ?? { state: 'none' }) as Matchmaking;
  const go = (url: string) => {
    const path = tablePath(url);
    if (path) navigate(path);
    else window.location.assign(url);
  };
  useEffect(() => {
    if (now.state !== 'assigned' || !now.url || went.current === now.url) return;
    went.current = now.url;
    go(now.url);
  });

  if (!setup) return null;
  if (!account) {
    if (status !== 'ready') return null;
    return (
      <Section>
        <p className="mt-2 text-sm text-muted-foreground">To be matched with other players, you need an account.</p>
        <Button asChild className="mt-3 h-auto min-h-11 w-full font-display whitespace-normal">
          <a href={client.loginUrl()}>Sign in</a>
        </Button>
      </Section>
    );
  }

  const unsaved = account.kind !== 'full';
  const run = async (request: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await request();
      await client.resync();
    } catch (e) {
      setError(refusal(e, unsaved && pool === 'rated'));
    }
    setBusy(false);
  };
  const enter = () => {
    const rated = pool === 'rated';
    const body = {
      game: 'flip7',
      variant: setup.variant,
      pool: rated ? setup.rated_pool : setup.casual_pool,
      rated,
      rules_version: setup.rules_version,
    };
    return run(() => client.api('/v1/matchmaking/queue', { method: 'POST', body: JSON.stringify(body) }));
  };
  const leave = () => run(() => client.api('/v1/matchmaking/queue', { method: 'DELETE' }));
  const accept = () =>
    run(async () => {
      await client.api(`/v1/matchmaking/requests/${now.request_id}/accept`, { method: 'POST' });
      setAccepted(now.request_id);
    });

  const waiting = (text: string, cancel?: string) => (
    <div className="mt-3 flex min-h-11 flex-wrap items-center justify-end gap-3">
      <p role="status" className="mr-auto flex-1 basis-40 text-sm">
        {text}
      </p>
      {cancel && (
        <Button variant="secondary" disabled={busy} onClick={leave}>
          {cancel}
        </Button>
      )}
    </div>
  );

  let body: React.ReactNode;
  if (now.state === 'none') {
    body = (
      <>
        <Choices<Pool>
          className="mt-3"
          label="Kind of game"
          value={pool}
          options={[
            { value: 'casual', label: 'Casual' },
            { value: 'rated', label: 'Rated' },
          ]}
          onChange={(next) => {
            setPool(next);
            setError('');
          }}
        />
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {pool === 'casual'
            ? 'Just for fun. Bust odds are shown.'
            : unsaved
              ? NEEDS_SAVING
              : 'Counts toward your rating. No bust odds, and leaving early loses the game.'}
        </p>
        {pool === 'rated' && unsaved ? (
          <Button asChild className="mt-3 h-auto min-h-11 w-full font-display whitespace-normal">
            <a href={client.loginUrl('upgrade')}>Save account</a>
          </Button>
        ) : (
          <Button className="mt-3 h-auto min-h-11 w-full font-display whitespace-normal" disabled={busy} onClick={enter}>
            Find opponents
          </Button>
        )}
      </>
    );
  } else if (now.state === 'queued') {
    const rated = now.partition?.pool === setup.rated_pool;
    body = waiting(`Looking for ${rated ? 'a rated' : 'a casual'} game. Four is best, but after a minute two will do.`, 'Cancel');
  } else if (now.state === 'reserved' && accepted === now.request_id) {
    body = waiting('Waiting for the others to accept.', 'Leave');
  } else if (now.state === 'reserved') {
    body = (
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <p role="status" className="mr-auto font-semibold">
          Opponents found!
        </p>
        <Button variant="secondary" disabled={busy} onClick={leave}>
          Decline
        </Button>
        <Button disabled={busy} onClick={accept}>
          Accept
        </Button>
      </div>
    );
  } else if (now.state === 'playing' && now.url) {
    const { url } = now;
    body = (
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        <p className="mr-auto flex-1 basis-40 text-sm">You are in the middle of a matched game.</p>
        <Button onClick={() => go(url)}>Back to it</Button>
      </div>
    );
  } else {
    body = waiting('Setting up your table.');
  }

  return (
    <Section>
      {body}
      {error && (
        <p role="alert" className="mt-2 text-sm font-semibold text-destructive">
          {error}
        </p>
      )}
    </Section>
  );
}
