import { Link } from 'react-router-dom';
import { useTitle } from '@/hooks/use-title';
import { allBots, grade, strength } from '@/lib/bots';

const EFFORT = { trivial: 'Does not think', low: 'Follows a rule of thumb', medium: 'Calculates', high: 'Calculates a lot' } as const;

export default function BotsRoute() {
  useTitle('Bots');
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
      <h1 className="font-display text-3xl">The bots</h1>
      <p className="mt-1 max-w-2xl text-muted-foreground">
        The rated bots are listed from weakest to strongest, followed by Grandmaster for two players. None can see the deck. The stronger ones count cards: they remember everything that has been played and work out what is
        left, which anyone at the table could do.{' '}
        <Link to="/simulator" className="font-semibold text-foreground underline underline-offset-2">
          Put them to the test
        </Link>
      </p>
      <section aria-labelledby="ratings" className="mt-5 max-w-3xl rounded-2xl border bg-card p-4 text-sm">
        <h2 id="ratings" className="font-display text-lg">
          What the ratings mean
        </h2>
        <p className="mt-1">
          The Banker is set at 1500, and the others are measured against it and each other in 320,000 games with the standard rules, at tables of two, three and four. They
          are approximate, and count every place at the table, not only who wins.
        </p>
        <p className="mt-2">
          Luck is a big part of this game, so <strong>the stronger bots are close</strong>: even the best takes only about 59 of 100 games from a Banker, where 50 would be
          even. “Hard” is a small step up from “Medium”, and no bot earned “Expert”. With five players or more, the order can change.
        </p>
      </section>
      <ul className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
        {allBots().map((bot) => (
          <li key={bot.name} className="rounded-2xl border bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2 className="min-w-0 font-display text-lg wrap-anywhere">{bot.name}</h2>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold whitespace-nowrap">{grade(bot)}</span>
            </div>
            <p className="mt-1 font-semibold">{bot.summary}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {strength(bot)} {EFFORT[bot.complexity]}.
            </p>
            <dl className="mt-3 space-y-2 text-sm">
              <div>
                <dt className="font-semibold">Hit or stay</dt>
                <dd className="text-muted-foreground">{bot.hit_or_stay}</dd>
              </div>
              <div>
                <dt className="font-semibold">Action cards</dt>
                <dd className="text-muted-foreground">{bot.targets}</dd>
              </div>
              <div>
                <dt className="font-semibold">Good at</dt>
                <dd className="text-muted-foreground">{bot.strengths.join('. ')}.</dd>
              </div>
              <div>
                <dt className="font-semibold">Bad at</dt>
                <dd className="text-muted-foreground">{bot.weaknesses.join('. ')}.</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </main>
  );
}
