import { useState } from 'react';
import { Link } from 'react-router-dom';
import { engine } from '@/lib/engine';

const EFFORT = { trivial: 'No thought', low: 'Rule of thumb', medium: 'Calculates', high: 'Calculates hard' } as const;

export default function BotsRoute() {
  const [bots] = useState(() => engine.bots());
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12">
      <h1 className="font-display text-3xl">The bots</h1>
      <p className="mt-1 max-w-2xl text-muted-foreground">
        Roughly from weakest to strongest. None of them can see the deck. The stronger ones count cards: they remember everything that has been played and work out what is
        left, which anyone at the table could do.{' '}
        <Link to="/simulator" className="font-semibold text-foreground underline underline-offset-2">
          Put them to the test
        </Link>
      </p>
      <ul className="mt-6 grid gap-4 md:grid-cols-2">
        {bots.map((bot) => (
          <li key={bot.name} className="rounded-2xl border bg-card p-4">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-display text-lg">{bot.name}</h2>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold whitespace-nowrap">{EFFORT[bot.complexity]}</span>
            </div>
            <p className="mt-1 font-semibold">{bot.summary}</p>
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
