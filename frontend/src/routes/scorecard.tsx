import { useEffect, useRef, useState } from 'react';
import { CardEntry } from '@/components/card-entry';
import { entryScore, cardLabels } from '@/lib/manual-scorecard';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Bomb, Crown, Plus, RotateCcw, Snowflake, Trash2, Undo2, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { Input } from '@/components/ui/field';
import { useTitle } from '@/hooks/use-title';
import {
  FLIP7_BONUS,
  MOST_PLAYERS,
  TARGET,
  deleteRound,
  emptyEntry,
  leaders,
  listManualGames,
  loadManualGame,
  newManualGame,
  removeManualGame,
  saveManualGame,
  setEntry,
  shownRounds,
  totals,
  type ManualEntry,
  type ManualGame,
  type SavedToAccount,
} from '@/lib/manual-scorecard';
import ScorecardAccount from '@/components/scorecard-account';
import { accountErrorMessage } from '@danteb/accounts-client';
import { accounts, useIdentity } from '@/lib/accounts';
import { deleteFromAccount } from '@/lib/scorecard-accounts';
import { cn } from '@/lib/utils';

const NAMES_KEY = 'flip7:manual-names';

/** Scorecards already given focus, so a page drawn again does not take it back. */
const arrived = new Set<string>();

let nextKey = 1;
const keyed = (name: string) => ({ name, key: nextKey++ });

function lastNames(): string[] {
  try {
    const names = JSON.parse(localStorage.getItem(NAMES_KEY) ?? '') as unknown;
    if (Array.isArray(names) && names.length >= 2 && names.every((n) => typeof n === 'string')) return names as string[];
  } catch {
    // Two blank players, below.
  }
  return ['', ''];
}

function start(names: string[], navigate: ReturnType<typeof useNavigate>) {
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify(names));
  } catch {
    // Only the names for next time are lost.
  }
  const game = newManualGame(names);
  saveManualGame(game);
  navigate(`/scorecard/${game.id}`);
}

function Setup() {
  const navigate = useNavigate();
  const [players, setPlayers] = useState(() => lastNames().map(keyed));
  const move = (i: number, by: number) => {
    const next = [...players];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setPlayers(next);
  };
  return (
    <section aria-labelledby="new-scorecard" className="rounded-2xl border bg-card p-4 sm:p-5">
      <h2 id="new-scorecard" className="font-display text-xl">
        Players
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">In the order you sit. Play with real cards and keep the score here.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start(
            players.map((p) => p.name.trim()),
            navigate,
          );
        }}
      >
        <ol className="mt-3 space-y-2">
          {players.map((p, i) => (
            <li key={p.key} className="flex items-center gap-1">
              <Input
                className="flex-1"
                aria-label={`Name of player ${i + 1}`}
                placeholder={`Player ${i + 1}`}
                value={p.name}
                maxLength={14}
                autoComplete="off"
                onChange={(e) => setPlayers(players.map((q) => (q.key === p.key ? { ...q, name: e.target.value } : q)))}
              />
              <Button type="button" variant="ghost" size="icon-lg" aria-label={`Move player ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                aria-label={`Move player ${i + 1} down`}
                disabled={i === players.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                aria-label={`Remove player ${i + 1}`}
                disabled={players.length <= 2}
                onClick={() => setPlayers(players.filter((q) => q.key !== p.key))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={players.length >= MOST_PLAYERS} onClick={() => setPlayers([...players, keyed('')])}>
            <Plus /> Player
          </Button>
          <span className="ml-auto self-center text-sm text-muted-foreground">{players.length} players</span>
        </div>
        <Button type="submit" size="lg" className="mt-5 h-13 w-full rounded-xl font-display text-lg">
          Start scoring
        </Button>
      </form>
    </section>
  );
}

function PastGames() {
  const navigate = useNavigate();
  const [games, setGames] = useState(listManualGames);
  const [removing, setRemoving] = useState<ManualGame>();
  const [deleteError, setDeleteError] = useState<string>();
  const [deletingThere, setDeletingThere] = useState(false);
  const { account } = useIdentity();
  const canDeleteThere = !!accounts && !!removing?.account && account?.kind === 'full' && account.id === removing.account.accountId;
  const close = () => {
    setRemoving(undefined);
    setDeleteError(undefined);
  };
  const remove = () => {
    removeManualGame(removing!.id);
    setGames(listManualGames());
    close();
  };
  // Only forgotten here once the account has let go of it too.
  const removeEverywhere = async () => {
    setDeletingThere(true);
    setDeleteError(undefined);
    try {
      await deleteFromAccount(accounts!, removing!.id);
      remove();
    } catch (e) {
      setDeleteError(accountErrorMessage(e));
    } finally {
      setDeletingThere(false);
    }
  };
  return (
    <section aria-labelledby="past-scorecards" className="rounded-2xl border bg-card p-4 sm:p-5">
      <h2 id="past-scorecards" className="font-display text-xl">
        Your scorecards
      </h2>
      {games.length ? (
        <ul className="mt-2">
          {games.map((g) => {
            const sum = totals(g);
            const names = g.players.map((p) => p.name);
            const name = (id: string) => g.players.find((p) => p.seatId === id)?.name;
            const lead = leaders(g);
            const when = new Date(g.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            const status = g.result
              ? `${name(g.result.winners[0]!)} won with ${g.result.totals[g.result.winners[0]!]}`
              : lead.length
                ? `Round ${g.rounds.length}, ${lead.map(name).join(' and ')} ${lead.length > 1 ? 'lead' : 'leads'} with ${sum[lead[0]!]}`
                : 'Not started';
            return (
              <li key={g.id} className="flex flex-wrap items-center justify-end gap-1 border-b py-2.5 last:border-0">
                <div className="mr-auto min-w-0 flex-1 basis-60">
                  <p className="truncate font-semibold">{names.join(', ')}</p>
                  <p className="text-sm text-muted-foreground">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground">Manual</span> {status} · {when}
                    {g.account && ' · Saved to an account'}
                  </p>
                </div>
                <Button asChild size="sm" variant={g.result ? 'secondary' : 'default'}>
                  <Link to={`/scorecard/${g.id}`}>{g.result ? 'Open' : 'Resume'}</Link>
                </Button>
                <Button variant="ghost" size="icon" aria-label={`New game with ${names.join(', ')}`} onClick={() => start(names, navigate)}>
                  <RotateCcw />
                </Button>
                <Button variant="ghost" size="icon" aria-label={`Delete the scorecard with ${names.join(', ')}`} onClick={() => setRemoving(g)}>
                  <Trash2 />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">Scorecards are saved in this browser as you go.</p>
      )}
      <Dialog
        open={!!removing}
        onOpenChange={() => close()}
        title="Delete this scorecard?"
        description={
          removing &&
          `The game with ${removing.players.map((p) => p.name).join(', ')} cannot be brought back.${canDeleteThere ? ' It is also saved to your account: delete it there too?' : ''}`
        }
      >
        {removing?.account && !canDeleteThere && (
          <p className="text-sm text-muted-foreground">It stays in the account it was saved to. Sign in to that account here to delete it there too.</p>
        )}
        {deleteError && (
          <p role="alert" className="text-sm text-destructive">
            {deleteError} The scorecard was not deleted.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => close()}>
            Keep it
          </Button>
          <Button variant={canDeleteThere ? 'secondary' : 'destructive'} disabled={deletingThere} onClick={() => remove()}>
            {canDeleteThere ? 'Only in this browser' : 'Delete'}
          </Button>
          {canDeleteThere && (
            <Button variant="destructive" disabled={deletingThere} onClick={() => void removeEverywhere()}>
              {deletingThere ? 'Deleting…' : 'Here and from my account'}
            </Button>
          )}
        </div>
      </Dialog>
    </section>
  );
}

function Cell({
  entry,
  label,
  onChange,
  inputRef,
  onEnter,
  preferred,
}: {
  preferred: boolean;
  entry: ManualEntry;
  label: string;
  onChange: (part: Partial<ManualEntry>) => void;
  inputRef: (el: HTMLInputElement | null) => void;
  onEnter: () => void;
}) {
  const mark = 'h-7 min-w-0 flex-1 rounded px-1 text-xs font-bold any-pointer-coarse:min-h-8';
  const [quick, setQuick] = useState(false);
  const detailed = !quick && (preferred || !!entry.cards);
  return (
    <div className="flex flex-col gap-1">
      <CardEntry
        label={label}
        detailed={detailed}
        toggle={() => setQuick(true)}
        inputRef={inputRef}
        value={entry.cards?.map(c=>cardLabels[c]).join(' ') ?? ''}
        advance={onEnter}
        save={({ total: _, ...part }) => {
          setQuick(false);
          onChange(part);
        }}
      />
      {detailed ? (
        <strong>
          {entryScore(entry) ?? '—'} {entry.bust ? 'Bust' : entry.flip7 ? 'Flip 7' : entry.frozen ? 'Frozen' : ''}
        </strong>
      ) : (
        <>
          <input
            ref={inputRef}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            enterKeyHint="next"
            aria-label={label}
            className={cn(
              'h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 text-right text-base tabular-nums outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
              entry.bust && 'font-semibold text-destructive',
            )}
            value={entry.bust ? '0' : (entry.points ?? '')}
            disabled={entry.bust}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
              onChange({ points: digits ? Number(digits) : null });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onEnter();
              }
            }}
          />
          <div className="flex gap-1">
            <button
              type="button"
              aria-pressed={entry.bust}
              aria-label={`${label}: bust`}
              title="Bust"
              className={cn(mark, 'grid place-items-center', entry.bust ? 'bg-destructive text-background' : 'bg-muted text-muted-foreground')}
              onClick={() => onChange({ bust: !entry.bust })}
            >
              <Bomb className="size-3.5" />
            </button>
            <button
              type="button"
              aria-pressed={entry.flip7}
              aria-label={`${label}: Flip 7, plus ${FLIP7_BONUS}`}
              className={cn(mark, entry.flip7 ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}
              onClick={() => onChange({ flip7: !entry.flip7 })}
            >
              {entry.flip7 ? `+${FLIP7_BONUS}` : 'F7'}
            </button>
            <button
              type="button"
              aria-pressed={!!entry.frozen}
              aria-label={`${label}: frozen`}
              title="Frozen"
              className={cn(mark, 'grid place-items-center', entry.frozen ? 'bg-frost text-background' : 'bg-muted text-muted-foreground')}
              onClick={() => onChange({ frozen: !entry.frozen })}
            >
              <Snowflake className="size-3.5" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Sheet({ initial }: { initial: ManualGame }) {
  const navigate = useNavigate();
  const [game, setGame] = useState(initial);
  const [past, setPast] = useState<ManualGame[]>([]);
  const [deleting, setDeleting] = useState<number>();
  const [showEnd, setShowEnd] = useState(false);
  const cells = useRef(new Map<string, HTMLInputElement>());
  const wasOver = useRef(!!initial.result);
  useTitle('Scorecard');

  const update = (next: ManualGame) => {
    setPast((p) => [...p.slice(-99), game]);
    setGame(next);
    saveManualGame(next);
    if (next.result && !wasOver.current) setShowEnd(true);
    wasOver.current = !!next.result;
  };
  const undo = () => {
    const prev = past.at(-1);
    if (!prev) return;
    setPast(past.slice(0, -1));
    const restored = { ...prev, account: game.account, updatedAt: new Date().toISOString() };
    setGame(restored);
    saveManualGame(restored);
    wasOver.current = !!restored.result;
  };

  const onSaved = (saved: SavedToAccount) =>
    setGame((g) => {
      const next = { ...g, account: saved };
      saveManualGame(next);
      return next;
    });

  const rows = shownRounds(game);
  const [preferred, setPreferred] = useState(() => localStorage.getItem('flip7:detailed') === '1');
  const sum = totals(game);
  const lead = new Set(leaders(game));
  const name = (id: string) => game.players.find((p) => p.seatId === id)?.name ?? '';
  const focus = (r: number, c: number) => {
    const el = cells.current.get(`${r}:${c}`);
    el?.focus();
    el?.select();
  };
  const next = (r: number, c: number) => {
    const n = game.players.length;
    for (let i = r * n + c + 1; i < (rows + 1) * n; i++) {
      const el = cells.current.get(`${Math.floor(i / n)}:${i % n}`);
      if (el && !el.disabled) return focus(Math.floor(i / n), i % n);
    }
    // The new round row appears once this one is complete.
    pending.current = [r + 1, 0];
    setTick((t) => t + 1);
  };
  const pending = useRef<[number, number]>(undefined);
  const [, setTick] = useState(0);
  useEffect(() => {
    const target = pending.current;
    if (target && cells.current.has(`${target[0]}:${target[1]}`)) {
      pending.current = undefined;
      focus(...target);
    }
  });

  useEffect(() => {
    if (initial.result || arrived.has(initial.id)) return;
    arrived.add(initial.id);
    // Not if someone has already started typing somewhere.
    requestAnimationFrame(() => document.activeElement?.tagName !== 'INPUT' && focus(shownRounds(initial) - 1, 0));
    // Only on arrival.
  }, []);

  const standings = [...game.players].sort((a, b) => sum[b.seatId]! - sum[a.seatId]!);
  const top = Math.max(...Object.values(sum));

  return (
    <main className="mx-auto max-w-5xl px-2 pt-4 pb-12 sm:px-4">
      <div className="mb-3 flex flex-wrap items-center gap-2 px-2 sm:px-0">
        <h1 className="mr-auto font-display text-2xl">
          Scorecard <span className="ml-1 rounded bg-muted px-1.5 py-0.5 align-middle font-sans text-xs font-semibold">Manual</span>
        </h1>
        <Button variant="secondary" size="sm" disabled={!past.length} onClick={undo}>
          <Undo2 /> Undo
        </Button>
        <Button asChild variant="ghost" size="sm">
          <Link to="/scorecard">All scorecards</Link>
        </Button>
      </div>
      <p className="mb-3 px-2 text-sm text-muted-foreground sm:px-0" aria-live="polite">
        {game.result
          ? `${name(game.result.winners[0]!)} wins with ${game.result.totals[game.result.winners[0]!]}.`
          : top >= TARGET
            ? `Tied at ${top}: play another round.`
            : lead.size
              ? `${[...lead].map(name).join(' and ')} ${lead.size > 1 ? 'lead' : 'leads'} with ${top}. First past ${TARGET} at the end of a round wins.`
              : `Type each player's points for the round. Enter moves on. First past ${TARGET} at the end of a round wins.`}
      </p>
      <label className="block py-2">
        <input
          type="checkbox"
          checked={preferred}
          onChange={(e) => {
            setPreferred(e.target.checked);
            localStorage.setItem('flip7:detailed', e.target.checked ? '1' : '0');
          }}
        />{' '}
        Detailed scoring by default
      </label>
      <div className="overflow-x-auto rounded-2xl border bg-card">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 w-10 bg-card p-2 text-left text-xs text-muted-foreground">
                #
              </th>
              {game.players.map((p) => (
                <th key={p.seatId} scope="col" className="min-w-28 p-2 text-left font-semibold">
                  <span className="flex items-center gap-1 truncate">
                    {lead.has(p.seatId) && <Crown className="size-4 shrink-0 text-amber-500" aria-label="Leader" />}
                    {p.name}
                  </span>
                </th>
              ))}
              <th className="w-10" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, r) => {
              const round = game.rounds[r];
              return (
                <tr key={r} className="border-t">
                  <th scope="row" className="sticky left-0 z-10 bg-card p-2 text-left text-xs text-muted-foreground tabular-nums">
                    {r + 1}
                  </th>
                  {game.players.map((p, c) => (
                    <td key={p.seatId} className="p-1.5 align-top">
                      <Cell
                        key={String(preferred)}
                        preferred={preferred}
                        entry={round?.entries[p.seatId] ?? emptyEntry()}
                        label={`Round ${r + 1}, ${p.name}`}
                        inputRef={(el) => {
                          if (el) cells.current.set(`${r}:${c}`, el);
                          else cells.current.delete(`${r}:${c}`);
                        }}
                        onEnter={() => next(r, c)}
                        onChange={(part) => update(setEntry(game, r, p.seatId, part))}
                      />
                    </td>
                  ))}
                  <td className="p-1 align-top">
                    {round && (
                      <Button variant="ghost" size="icon" aria-label={`Delete round ${r + 1}`} onClick={() => setDeleting(r)}>
                        <Trash2 />
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2">
              <th scope="row" className="sticky left-0 z-10 bg-card p-2 text-left text-xs">
                Total
              </th>
              {game.players.map((p) => (
                <td
                  key={p.seatId}
                  className={cn('p-2 text-right text-lg font-bold tabular-nums', lead.has(p.seatId) && 'text-amber-600 dark:text-amber-400')}
                >
                  {sum[p.seatId]}
                </td>
              ))}
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-2 px-2 text-xs text-muted-foreground sm:px-0">
        <Bomb className="inline size-3.5 align-text-bottom" aria-hidden /> Bust, no points.{' '}
        <Snowflake className="ml-2 inline size-3.5 align-text-bottom" aria-hidden /> Frozen, keeps the points. Marking it is optional.
      </p>
      {game.result && (
        <section aria-labelledby="standings" className="mt-4 rounded-2xl border bg-card p-4 sm:p-5">
          <h2 id="standings" className="font-display text-xl">
            Final standings
          </h2>
          <ol className="mt-2 space-y-1">
            {standings.map((p, i) => (
              <li key={p.seatId} className="flex items-center gap-2">
                <span className="w-6 text-muted-foreground tabular-nums">{i + 1}.</span>
                <span className="mr-auto font-semibold">{p.name}</span>
                <span className="font-bold tabular-nums">{sum[p.seatId]}</span>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-sm text-muted-foreground">Made a mistake? Fix any cell above and the result updates.</p>
          <Button
            className="mt-3"
            onClick={() =>
              start(
                game.players.map((p) => p.name),
                navigate,
              )
            }
          >
            <Users /> New game, same players
          </Button>
        </section>
      )}
      <ScorecardAccount game={game} onSaved={onSaved} />
      <Dialog
        open={showEnd && !!game.result}
        onOpenChange={setShowEnd}
        title={game.result ? `${name(game.result.winners[0]!)} wins!` : ''}
        description={game.result ? `With ${game.result.totals[game.result.winners[0]!]} points after ${game.rounds.length} rounds.` : undefined}
      >
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => setShowEnd(false)}>
            See the scorecard
          </Button>
          <Button
            onClick={() =>
              start(
                game.players.map((p) => p.name),
                navigate,
              )
            }
          >
            New game, same players
          </Button>
        </div>
      </Dialog>
      <Dialog
        open={deleting !== undefined}
        onOpenChange={() => setDeleting(undefined)}
        title={`Delete round ${(deleting ?? 0) + 1}?`}
        description="Undo brings it back."
      >
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => setDeleting(undefined)}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              update(deleteRound(game, deleting!));
              setDeleting(undefined);
            }}
          >
            Delete
          </Button>
        </div>
      </Dialog>
    </main>
  );
}

export default function ScorecardRoute() {
  const { id } = useParams();
  useTitle(id ? undefined : 'Scorecard');
  if (id) {
    const game = loadManualGame(id);
    if (!game) {
      return (
        <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
          <p>
            This scorecard is not in this browser.{' '}
            <Link to="/scorecard" className="font-semibold underline">
              See your scorecards
            </Link>
          </p>
        </main>
      );
    }
    return <Sheet key={id} initial={game} />;
  }
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
      <h1 className="font-display text-3xl">Score a table game</h1>
      <p className="mt-2 max-w-md text-muted-foreground">Playing with real cards? Keep the score here instead of on paper. It works offline.</p>
      <div className="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <Setup />
        <PastGames />
      </div>
    </main>
  );
}
