import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bot, ClipboardList, Download, Play, Plus, Trash2, Upload, User, Users, X } from 'lucide-react';
import BotBadge from '@/components/bot-badge';
import BotSelect from '@/components/bot-select';
import GameCard from '@/components/game-card';
import { Button } from '@/components/ui/button';
import Dialog from '@/components/ui/dialog';
import { Choices, Input, Toggle } from '@/components/ui/field';
import { useTitle } from '@/hooks/use-title';
import { SPEEDS, useSettings, type Speed } from '@/hooks/use-settings';
import { USUAL_BOT, allBots, findBot, grade, strength } from '@/lib/bots';
import { RULES, rulesNote, type RulesName } from '@/lib/rules';
import { downloadGame, fromFile, listGames, nameSeats, newGame, removeGame, storeGame, type Imported, type Seat, type StoredGame } from '@/lib/games';

const SEATS_KEY = 'flip7:seats';
const MOST = 8;
const DEFAULT_SEATS: Seat[] = [
  { name: '', bot: null },
  { name: '', bot: 'Bully' },
  { name: '', bot: USUAL_BOT },
  { name: '', bot: 'Racer' },
];

function lastSeats(bots: string[]): Seat[] {
  try {
    const seats = JSON.parse(localStorage.getItem(SEATS_KEY) ?? '') as Seat[];
    const usable =
      Array.isArray(seats) &&
      seats.length >= 2 &&
      seats.length <= MOST &&
      seats.every((s) => typeof s.name === 'string' && (s.bot === null || bots.includes(s.bot)));
    return usable ? seats : DEFAULT_SEATS;
  } catch {
    return DEFAULT_SEATS;
  }
}

/** An array index is a poor key for a list that shrinks in the middle. */
let nextKey = 1;
const keyed = (seat: Seat) => ({ ...seat, key: nextKey++ });

function NewGame() {
  const navigate = useNavigate();
  const { settings, change } = useSettings();
  const [seats, setSeats] = useState(() => lastSeats(allBots().map((b) => b.name)).map(keyed));
  const people = seats.filter((s) => !s.bot).length;
  const eligible = seats.length === 2 && settings.rules === 'Standard';
  const incompatible = !eligible && seats.some(s => s.bot === 'Grandmaster');
  const names = nameSeats(seats).map((s) => s.name);
  const edit = (key: number, part: Partial<Seat>) => setSeats(seats.map((s) => (s.key === key ? { ...s, ...part } : s)));

  const start = () => {
    const plain = seats.map(({ name, bot }) => ({ name, bot }));
    try {
      localStorage.setItem(SEATS_KEY, JSON.stringify(plain));
    } catch {
      // The next visit starts from the usual table.
    }
    const game = newGame(nameSeats(plain), settings.odds, settings.rules);
    storeGame(game);
    navigate(`/play/${game.id}`, { state: { game } });
  };

  return (
    <section aria-labelledby="new-game" className="rounded-2xl border bg-card p-4 sm:p-5">
      <h2 id="new-game" className="font-display text-xl">
        New game
      </h2>
      <ol className="mt-3 space-y-2">
        {seats.map((seat, i) => {
          const bot = findBot(seat.bot);
          return (
            <li key={seat.key}>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="icon-lg"
                  aria-label={seat.bot ? `Seat ${i + 1} is a bot. Make it a person` : `Seat ${i + 1} is a person. Make it a bot`}
                  onClick={() => edit(seat.key, { bot: seat.bot ? null : USUAL_BOT, name: '' })}
                >
                  {seat.bot ? <Bot /> : <User />}
                </Button>
                {seat.bot ? (
                  <BotSelect grandmaster={eligible} rated={false} aria-label={`Bot in seat ${i + 1}, ${names[i]}`} className="flex-1 basis-32" value={seat.bot} onChange={(e) => edit(seat.key, { bot: e.target.value })} />
                ) : (
                  <Input
                    className="flex-1 basis-32"
                    aria-label={`Name of the person in seat ${i + 1}`}
                    placeholder={people === 1 ? 'You' : `Player ${i + 1}`}
                    value={seat.name}
                    maxLength={14}
                    autoComplete="off"
                    onChange={(e) => edit(seat.key, { name: e.target.value })}
                  />
                )}
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={`Remove seat ${i + 1}`}
                  disabled={seats.length <= 2}
                  onClick={() => setSeats(seats.filter((s) => s.key !== seat.key))}
                >
                  <X />
                </Button>
              </div>
              {bot && (
                // As tall as a thumb needs for the badge.
                <p className="mt-0.5 ml-12 text-xs text-muted-foreground any-pointer-coarse:min-h-11">
                  <span className="font-semibold">
                    <span className="text-sm text-foreground">{names[i]}</span>{' '}
                    <BotBadge name={names[i]!} bot={bot.name} className="relative align-[1px]" hit="-top-0.5 left-1/2 h-11 w-11 -translate-x-1/2" /> {grade(bot)}.
                  </span> {bot.summary} {strength(bot)}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={seats.length >= MOST} onClick={() => setSeats([...seats, keyed({ name: '', bot: USUAL_BOT })])}>
          <Plus /> Bot
        </Button>
        <Button variant="secondary" disabled={seats.length >= MOST} onClick={() => setSeats([...seats, keyed({ name: '', bot: null })])}>
          <Plus /> Person
        </Button>
        <span className="ml-auto self-center text-sm text-muted-foreground">{seats.length} of up to {MOST}</span>
      </div>
      <div className="mt-5 space-y-4">
        <div>
          <Choices<RulesName> label="Rules" value={settings.rules} options={RULES} onChange={(rules) => change({ rules })} />
          <p className="mt-1.5 text-sm text-muted-foreground">{rulesNote(settings.rules)}</p>
        </div>
        <Choices<Speed> label="Bot speed" value={settings.speed} options={SPEEDS} onChange={(speed) => change({ speed })} />
        <Toggle
          label="Bust odds"
          note="Counts the cards for you and shows the chance of a bust. All of it is public: this only saves you the counting."
          checked={settings.odds}
          onChange={(odds) => change({ odds })}
        />
      </div>
      {!eligible && <p className="mt-3 text-sm" role="status">Grandmaster requires two players and Standard rules.{incompatible && ' Change the bot or the table to deal.'}</p>}
      <Button size="lg" className="mt-5 h-13 w-full rounded-xl font-display text-lg" disabled={people === 0 || incompatible} onClick={start}>
        Deal
      </Button>
      {people === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">
          Add a person to play, or watch bots in the <Link to="/simulator" className="font-semibold underline">simulator</Link>.
        </p>
      )}
    </section>
  );
}

function GameRow({ game, onRemove }: { game: StoredGame; onRemove: () => void }) {
  const over = game.winners.length > 0;
  const names = game.seats.map((s) => s.name);
  const lead = Math.max(...game.totals);
  const leader = names[game.totals.indexOf(lead)];
  const when = new Date(game.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return (
    <li className="flex flex-wrap items-center justify-end gap-1 border-b py-2.5 last:border-0">
      <div className="mr-auto min-w-0 flex-1 basis-60">
        <p className="truncate font-semibold">{names.join(', ')}</p>
        <p className="text-sm text-muted-foreground">
          {over ? `${names[game.winners[0]!]} won with ${lead}` : lead > 0 ? `Round ${game.round}, ${leader} leads with ${lead}` : `Round ${game.round}`}
          {' · '}
          {game.record.rules_name !== 'Standard' && `${game.record.rules_name} · `}
          {when}
        </p>
      </div>
      <Button asChild size="sm" variant={over ? 'secondary' : 'default'}>
        <Link to={over ? `/replay/${game.id}` : `/play/${game.id}`}>
          <Play /> {over ? 'Watch' : 'Resume'}
        </Link>
      </Button>
      <Button variant="ghost" size="icon" aria-label={`Export the game with ${names.join(', ')}`} onClick={() => downloadGame(game)}>
        <Download />
      </Button>
      <Button variant="ghost" size="icon" aria-label={`Delete the game with ${names.join(', ')}`} onClick={onRemove}>
        <Trash2 />
      </Button>
    </li>
  );
}

function SavedGames() {
  const navigate = useNavigate();
  const [games, setGames] = useState(listGames);
  const [imported, setImported] = useState<Imported>();
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<StoredGame>();
  const file = useRef<HTMLInputElement>(null);

  const open = ({ game }: Imported) => {
    storeGame(game);
    navigate(game.winners.length ? `/replay/${game.id}` : `/play/${game.id}`, { state: { game } });
  };
  const read = async (chosen: File | undefined) => {
    if (!chosen) return;
    setError('');
    try {
      const result = fromFile(await chosen.text());
      if (result.warning) setImported(result);
      else open(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section aria-labelledby="saved-games" className="rounded-2xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-y-1">
        <h2 id="saved-games" className="mr-auto font-display text-xl">
          Your games
        </h2>
        <Button variant="secondary" size="sm" onClick={() => file.current?.click()}>
          <Upload /> Import
        </Button>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="Game file to import"
          onChange={(e) => {
            void read(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm font-semibold text-destructive">
          {error}
        </p>
      )}
      {games.length ? (
        <ul className="mt-2">
          {games.map((game) => (
            <GameRow key={game.id} game={game} onRemove={() => setRemoving(game)} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">Games are saved here as you play, in this browser only. Export one to keep it or move it.</p>
      )}
      <Dialog open={!!imported} onOpenChange={() => setImported(undefined)} title="Check this game" description={imported?.warning}>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => setImported(undefined)}>
            Cancel
          </Button>
          <Button onClick={() => open(imported!)}>Open anyway</Button>
        </div>
      </Dialog>
      <Dialog
        open={!!removing}
        onOpenChange={() => setRemoving(undefined)}
        title="Delete this game?"
        description={removing && `The game with ${removing.seats.map((s) => s.name).join(', ')} cannot be brought back.`}
      >
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => setRemoving(undefined)}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              removeGame(removing!.id);
              setGames(listGames());
              setRemoving(undefined);
            }}
          >
            Delete
          </Button>
        </div>
      </Dialog>
    </section>
  );
}

export default function HomeRoute() {
  useTitle();
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl leading-tight sm:text-4xl">One more card?</h1>
          <p className="mt-2 max-w-md text-muted-foreground">
            Collect different numbers. Stay and bank them, or push your luck: a duplicate costs you the round.{' '}
            <Link to="/rules" className="font-semibold text-foreground underline underline-offset-2">
              Learn to play
            </Link>
          </p>
        </div>
        <div className="hidden shrink-0 pr-6 md:flex" aria-hidden>
          {(['7', '9', '11'] as const).map((card, i) => (
            <div key={card} className="-ml-9 origin-bottom first:ml-0" style={{ rotate: `${(i - 1) * 12}deg`, translate: `0 ${i === 1 ? -8 : 0}px` }}>
              <GameCard card={card} size={92} decorative />
            </div>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <NewGame />
        <div className="space-y-5">
          <section aria-labelledby="online" className="flex flex-wrap items-center gap-4 rounded-2xl border bg-card p-4 sm:p-5">
            <div className="mr-auto">
              <h2 id="online" className="font-display text-xl">
                Play online
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">Open a table and send your friends the link.</p>
            </div>
            <Button asChild className="h-11">
              <Link to="/online">
                <Users /> Tables
              </Link>
            </Button>
          </section>
          <section aria-labelledby="table-game" className="flex flex-wrap items-center gap-4 rounded-2xl border bg-card p-4 sm:p-5">
            <div className="mr-auto">
              <h2 id="table-game" className="font-display text-xl">
                Score a table game
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">Playing with real cards? Keep the score here, even offline.</p>
            </div>
            <Button asChild className="h-11">
              <Link to="/scorecard">
                <ClipboardList /> Scorecard
              </Link>
            </Button>
          </section>
          <SavedGames />
        </div>
      </div>
      <p className="mt-8 text-sm text-muted-foreground">
        <Link to="/gallery" className="inline-flex items-center underline any-pointer-coarse:min-h-11">
          See every card
        </Link>
      </p>
    </main>
  );
}
