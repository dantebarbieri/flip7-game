import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Share2 } from 'lucide-react';
import { accountErrorMessage } from '@danteb/accounts-client';
import { hideFromSearch } from '@danteb/accounts-client/replay-share';
import { sharedScorecard } from '@danteb/accounts-client/scorecard-share';
import ScoreTable from '@/components/score-table';
import { cardLabels } from '@/lib/manual-scorecard';
import { Button } from '@/components/ui/button';
import { useTitle } from '@/hooks/use-title';
import { HISTORY, accounts, useIdentity } from '@/lib/accounts';
import { listManualGames } from '@/lib/manual-scorecard';
import { scorecardOf, type SavedSheet } from '@/lib/scorecard-view';
import { shareScorecard } from '@/lib/share-scorecard';

interface Card {
  sheet: SavedSheet;
  endedAt: string;
  by: string | null;
}
type State = { kind: 'loading' } | { kind: 'ready'; card: Card } | { kind: 'gone' } | { kind: 'problem'; text: string };

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** Loads a scorecard, again when `key` changes. Without a key it waits. */
function useCard(key: string | undefined, load: (key: string) => Promise<Card | null>, gone: string): [State, () => void] {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    setState({ kind: 'loading' });
    if (!key) return;
    let current = true;
    load(key).then(
      (card) => current && setState(card ? { kind: 'ready', card } : { kind: 'gone' }),
      (error: unknown) => current && setState(codeOf(error) === gone ? { kind: 'gone' } : { kind: 'problem', text: accountErrorMessage(error) }),
    );
    return () => {
      current = false;
    };
  }, [key, tries]);
  return [state, () => setTries((n) => n + 1)];
}

function Page({ state, title, gone, retry, children }: { state: State; title: string; gone: string; retry: () => void; children?: ReactNode }) {
  const card = state.kind === 'ready' ? state.card : undefined;
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
      <h1 className="font-display text-2xl wrap-anywhere">
        {title} <span className="ml-1 rounded bg-muted px-1.5 py-0.5 align-middle font-sans text-xs font-semibold">Manual</span>
      </h1>
      {state.kind === 'loading' && (
        <p role="status" className="mt-3 text-muted-foreground">
          Finding the game…
        </p>
      )}
      {state.kind === 'gone' && (
        <p role="alert" className="mt-3 text-muted-foreground">
          {gone}
        </p>
      )}
      {state.kind === 'problem' && (
        <p role="alert" className="mt-3 text-muted-foreground">
          {state.text}
        </p>
      )}
      {card && (
        <>
          <p className="mt-1 text-sm text-muted-foreground">
            Played with real cards on {new Date(card.endedAt).toLocaleDateString('en-US', { dateStyle: 'medium' })}
            {card.by && `, scored by ${card.by}`}.
          </p>
          <div className="mt-4 rounded-2xl border bg-card p-4 sm:p-5">
            <ScoreTable {...scorecardOf(card.sheet)} />
            {card.sheet.rounds.map((round, i) => {
              const lines = card.sheet.players.flatMap((p) => {
                const cards = (round.entries as Record<string, { cards?: unknown }>)?.[p.seatId]?.cards;
                return Array.isArray(cards) && cards.length && cards.every((c) => Number.isInteger(c) && cardLabels[c])
                  ? [
                      <p key={p.seatId}>
                        {p.name}: {cards.map(c=>cardLabels[c]).join(' ')}
                      </p>,
                    ]
                  : [];
              });
              return lines.length ? (
                <details key={i}>
                  <summary>Round {i + 1} cards</summary>
                  {lines}
                </details>
              ) : null;
            })}
          </div>
        </>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {state.kind === 'problem' && <Button onClick={retry}>Try again</Button>}
        {children}
      </div>
    </main>
  );
}

/** A table game in the signed-in player's history. */
export function SavedScorecardRoute() {
  useTitle('Scorecard');
  const { id = '' } = useParams();
  const { account, pending, down } = useIdentity();
  const load = async () => {
    const entry = await accounts!.getHistoryEntry(id);
    return entry.manual && { sheet: entry.manual, endedAt: entry.ended_at, by: entry.recorded_by?.name ?? null };
  };
  const [state, retry] = useCard(account ? `${account.id} ${id}` : undefined, load, 'not_found');
  const unknown: State = pending ? { kind: 'loading' } : { kind: 'problem', text: down ? 'Accounts is not answering.' : 'Sign in to see this game.' };
  // The sheet it was made from, if that was in this browser.
  const sheet = listManualGames().find((g) => g.account?.historyId === id && g.account.accountId === account?.id);
  return (
    <Page
      state={account ? state : unknown}
      title="Scorecard"
      gone="This game is not in your history. It may have been deleted, or added to another account."
      retry={account ? retry : () => void accounts?.start()}
    >
      {!account && !pending && !down && accounts && (
        <Button asChild>
          <a href={accounts.loginUrl()}>Sign in</a>
        </Button>
      )}
      {account && state.kind === 'ready' && (
        <Button onClick={(e) => void shareScorecard(id, e.currentTarget)}>
          <Share2 /> Share
        </Button>
      )}
      {sheet && (
        <Button asChild variant="secondary">
          <Link to={`/scorecard/${sheet.id}`}>Change the scores</Link>
        </Button>
      )}
      <Button asChild variant="secondary">
        <a href={HISTORY}>Your game history</a>
      </Button>
    </Page>
  );
}

/** A table game that someone made public. Needs no account and asks for none. */
export function SharedScorecardRoute() {
  useTitle('Shared scorecard');
  // After the #, so that it reaches no server on the way here.
  const token = useLocation().hash.slice(1);
  const [by, setBy] = useState<string>();
  useEffect(hideFromSearch, []);
  const [state, retry] = useCard(
    token || 'missing',
    async (key) => {
      const shared = await sharedScorecard(key);
      setBy(shared.shared_by.name);
      return shared.game === 'flip7' ? { sheet: shared.manual, endedAt: shared.ended_at, by: null } : null;
    },
    'share_link_invalid',
  );
  return (
    <Page
      state={state}
      title={state.kind === 'gone' ? 'This link does not work anymore' : by ? `A game shared by ${by}` : 'Shared scorecard'}
      gone="Whoever shared this scorecard may have stopped sharing it, or part of the link is missing. Ask them for a new one."
      retry={retry}
    >
      {state.kind === 'ready' && <p className="w-full text-sm text-muted-foreground">The names of other people are hidden.</p>}
      <Button asChild variant="secondary">
        <Link to="/">Go to Flip 7</Link>
      </Button>
    </Page>
  );
}
