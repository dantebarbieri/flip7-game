import { useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Dices, Pause, Play, Plus, Square, X } from 'lucide-react';
import BotSelect from '@/components/bot-select';
import { Button } from '@/components/ui/button';
import { useTitle } from '@/hooks/use-title';
import { USUAL_BOT } from '@/lib/bots';
import { Input, Select } from '@/components/ui/field';
import { engine, randomSeed } from '@/lib/engine';
import { simulation, type Snapshot } from '@/lib/simulation';
import { cn } from '@/lib/utils';

const MOST = 8;
const PAGE = 20;
const SIZES = [100, 1000, 5000, 20000];
const DEFAULT = ['Strategist', 'Accountant', 'Banker', 'Daredevil'];
const COLORS = ['#c4551a', '#1c69ad', '#2f7d3b', '#b02f6c', '#6a4fa0', '#a86a00', '#17798f', '#ab1f37'];

const percent = (share: number) => `${(100 * share).toFixed(1)}%`;

/** Give doubles a number, so that two Racers can be told apart. */
function labels(names: string[]): string[] {
  return names.map((name, i) => {
    if (names.indexOf(name) === names.lastIndexOf(name)) return name;
    return `${name} ${names.slice(0, i + 1).filter((n) => n === name).length}`;
  });
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** What the numbers do and do not show. */
function Verdict({ names, snapshot, intervals }: { names: string[]; snapshot: Snapshot; intervals: [number, number][] }) {
  const { wins, played } = snapshot;
  const order = names.map((_, i) => i).sort((a, b) => wins[b]! - wins[a]!);
  const [first, second] = [order[0]!, order[1]!];
  const last = order.at(-1)!;
  const apart = intervals[first]![0] > intervals[second]![1];
  const even = 1 / names.length;
  const lost = 1 - wins[first]! / played;
  return (
    <div className="space-y-2 rounded-xl bg-muted p-4 text-sm">
      <p>
        <strong>Skill:</strong>{' '}
        {apart
          ? `${names[first]} is ahead by more than chance explains. It wins ${(wins[first]! / played / even).toFixed(2)} times its even share.`
          : `${names[first]} and ${names[second]} are too close to call after ${played.toLocaleString('en-US')} games. Their ranges overlap.`}
      </p>
      <p>
        <strong>Luck:</strong> even {names[first]} lost {percent(lost)} of these games
        {wins[last]! > 0 && `, and ${names[last]}, in last place, still won ${percent(wins[last]! / played)}`}. One game says very little about who plays better.
      </p>
    </div>
  );
}

function Results({ snapshot }: { snapshot: Snapshot }) {
  const { setup, wins, scoreSums, played, rounds } = snapshot;
  const names = labels(setup!.strategies);
  const intervals = useMemo(() => engine.winIntervals(wins, played), [snapshot]);
  const even = 1 / names.length;
  const top = Math.min(1, Math.max(even, ...intervals.map(([, high]) => high)) * 1.08);
  const at = (share: number) => `${(100 * share) / top}%`;
  const order = names.map((_, i) => i).sort((a, b) => wins[b]! - wins[a]! || a - b);
  return (
    <section aria-labelledby="results" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id="results" className="font-display text-xl">
          Results
        </h2>
        <p className="text-sm text-muted-foreground">
          {played.toLocaleString('en-US')} games, {(rounds / played).toFixed(1)} rounds each
        </p>
      </div>
      <ul className="space-y-3">
        {order.map((i) => {
          const share = wins[i]! / played;
          const [low, high] = intervals[i]!;
          return (
            <li key={i}>
              <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="font-bold">{names[i]}</span>
                <span className="ml-auto font-display text-base">{percent(share)}</span>
                <span className="w-28 text-right text-xs text-muted-foreground tabular-nums">
                  {percent(low)} to {percent(high)}
                </span>
              </div>
              <div className="relative mt-1 h-5 rounded bg-muted" aria-hidden>
                <div className="h-full rounded" style={{ width: at(share), background: COLORS[i] }} />
                <div className="absolute inset-y-0 border-l-2 border-dashed border-foreground/70" style={{ left: at(even) }} />
                {/* The interval, as a whisker over the end of the bar. */}
                <div
                  className="absolute top-1/2 h-2.5 -translate-y-1/2 border-x-2 border-foreground"
                  style={{ left: at(low), width: at(high - low) }}
                >
                  <div className="absolute inset-x-0 top-1/2 -mt-px h-0.5 bg-foreground" />
                </div>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">Average final score {(scoreSums[i]! / played).toFixed(0)}</p>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        Bars show games won. The whisker is the 95% confidence interval: more games make it shorter. The dashed line is an even share, {percent(even)}. Seats rotate every game.
      </p>
      {played >= 20 && <Verdict names={names} snapshot={snapshot} intervals={intervals} />}
    </section>
  );
}

function Games({ snapshot }: { snapshot: Snapshot }) {
  const { setup, results } = snapshot;
  const [winner, setWinner] = useState('');
  const [page, setPage] = useState(0);
  const names = labels(setup!.strategies);
  const shown = useMemo(
    () => results.flatMap((game, index) => (game && (winner === '' || game.winners.includes(Number(winner))) ? [{ game, index }] : [])),
    [snapshot, winner],
  );
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const current = Math.min(page, pages - 1);
  return (
    <section aria-labelledby="games">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="games" className="mr-auto font-display text-xl">
          Games
        </h2>
        <label className="flex max-w-full min-w-0 items-center gap-2 text-sm">
          Won by
          <Select
            value={winner}
            onChange={(e) => {
              setWinner(e.target.value);
              setPage(0);
            }}
          >
            <option value="">anyone</option>
            {names.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <ul>
        {shown.slice(current * PAGE, (current + 1) * PAGE).map(({ game, index }) => (
          <li key={index} className="flex flex-wrap items-center gap-3 border-b py-2 text-sm">
            <span className="w-14 shrink-0 text-muted-foreground tabular-nums">#{index + 1}</span>
            <span className="min-w-0 flex-1 basis-28">
              <span className="block truncate font-semibold">{game.winners.map((w) => names[w]).join(', ') || 'Nobody'}</span>
              <span className="block text-xs text-muted-foreground tabular-nums">
                {game.final_scores.join(' · ')} in {game.rounds} rounds
              </span>
            </span>
            <Button asChild size="sm" variant="secondary">
              <Link
                to={`/replay?${new URLSearchParams({ bots: setup!.strategies.join(','), seed: String(setup!.seed), game: String(index) })}`}
                aria-label={`Watch game ${index + 1}`}
              >
                <Play /> Watch
              </Link>
            </Button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="text-sm text-muted-foreground">No games yet.</p>}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-sm">
        <Button size="sm" variant="secondary" disabled={current === 0} onClick={() => setPage(current - 1)}>
          Previous
        </Button>
        <span className="tabular-nums">
          {current + 1} of {pages}
        </span>
        <Button size="sm" variant="secondary" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
          Next
        </Button>
      </div>
    </section>
  );
}

export default function SimulatorRoute() {
  useTitle('Simulator');
  const snapshot = useSyncExternalStore(simulation.subscribe, simulation.get);
  const { status, setup, played } = snapshot;
  const [entrants, setEntrants] = useState(() => setup?.strategies ?? DEFAULT);
  const [games, setGames] = useState(setup?.games ?? 1000);
  const [seed, setSeed] = useState(() => String(setup?.seed ?? randomSeed() % 1_000_000));
  const active = status === 'running' || status === 'paused';
  const validSeed = /^\d+$/.test(seed) && Number.isSafeInteger(Number(seed) + games);
  const elapsed = simulation.elapsed();
  const left = played ? (elapsed / played) * ((setup?.games ?? 0) - played) : 0;

  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
      <h1 className="font-display text-3xl">Simulator</h1>
      <p className="mt-1 mb-5 max-w-2xl text-muted-foreground">
        Pit bots against each other and see how much of the game is skill. Any game can be watched afterward.{' '}
        <Link to="/bots" className="font-semibold text-foreground underline underline-offset-2">
          Meet the bots
        </Link>
      </p>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[20rem_1fr]">
        <section aria-label="Setup" className="space-y-4 rounded-2xl border bg-card p-4">
          <fieldset disabled={active} className="min-w-0 space-y-2">
            <legend className="mb-1.5 text-sm font-semibold">Players</legend>
            {entrants.map((name, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <BotSelect
                  grandmaster={entrants.length === 2}
                  aria-label={`Player ${i + 1}`}
                  className="flex-1 basis-32"
                  value={name}
                  onChange={(e) => setEntrants(entrants.map((old, at) => (at === i ? e.target.value : old)))}
                />
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={`Remove player ${i + 1}`}
                  disabled={entrants.length <= 2}
                  onClick={() => setEntrants(entrants.filter((_, at) => at !== i))}
                >
                  <X />
                </Button>
              </div>
            ))}
            <Button variant="secondary" size="sm" disabled={entrants.length >= MOST || entrants.includes('Grandmaster')} onClick={() => setEntrants([...entrants, USUAL_BOT])}>
              <Plus /> Add
            </Button>
            <p className="text-xs text-muted-foreground">Ratings are approximate, from tables of two to four. At bigger tables the order can change: try it.</p>
          </fieldset>
          <fieldset disabled={active} className="flex min-w-0 flex-wrap gap-2">
            <label className="flex-1 basis-28 text-sm font-semibold">
              Games
              <Select className="mt-1.5 w-full" value={games} onChange={(e) => setGames(Number(e.target.value))}>
                {SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size.toLocaleString('en-US')}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex-1 basis-40 text-sm font-semibold">
              Seed
              <span className="mt-1.5 flex gap-1">
                <Input inputMode="numeric" value={seed} aria-invalid={!validSeed} onChange={(e) => setSeed(e.target.value.trim())} />
                <Button variant="ghost" size="icon-lg" aria-label="New seed" onClick={() => setSeed(String(randomSeed() % 1_000_000))}>
                  <Dices />
                </Button>
              </span>
            </label>
          </fieldset>
          {!validSeed && <p className="text-sm font-semibold text-destructive">The seed must be a whole number.</p>}
          {active ? (
            <div className="flex gap-2">
              <Button className="h-11 flex-1" onClick={() => (status === 'running' ? simulation.pause() : simulation.resume())}>
                {status === 'running' ? <Pause /> : <Play />}
                {status === 'running' ? 'Pause' : 'Resume'}
              </Button>
              <Button className="h-11 flex-1" variant="secondary" onClick={() => simulation.stop()}>
                <Square /> Stop
              </Button>
            </div>
          ) : (
            <Button className="h-11 w-full font-display" disabled={!validSeed} onClick={() => simulation.start({ strategies: entrants, seed: Number(seed), games })}>
              <Play /> Run
            </Button>
          )}
          {setup && (
            <div>
              <div
                role="progressbar"
                aria-label="Games played"
                aria-valuemin={0}
                aria-valuemax={setup.games}
                aria-valuenow={played}
                className="h-2.5 overflow-hidden rounded-full bg-muted"
              >
                <div className={cn('h-full bg-ring', status === 'paused' && 'opacity-50')} style={{ width: `${(100 * played) / setup.games}%` }} />
              </div>
              <p className="mt-1.5 text-sm text-muted-foreground tabular-nums">
                {played.toLocaleString('en-US')} of {setup.games.toLocaleString('en-US')}
                {status === 'running' && played > 0 && `, about ${duration(left)} left`}
                {status === 'paused' && ', paused'}
                {status === 'stopped' && ', stopped'}
                {status === 'done' && ` in ${duration(elapsed)}`}
              </p>
            </div>
          )}
          {status === 'failed' && (
            <p role="alert" className="text-sm font-semibold text-destructive">
              {snapshot.error}
            </p>
          )}
        </section>
        {setup && played > 0 ? (
          <div className="space-y-10">
            <Results snapshot={snapshot} />
            <Games key={setup.seed} snapshot={snapshot} />
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed p-8 text-center text-muted-foreground">{setup ? 'Starting…' : 'Results appear here as the games are played.'}</p>
        )}
      </div>
    </main>
  );
}
