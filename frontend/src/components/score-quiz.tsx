import { useId, useMemo, useState, type FormEvent } from 'react';
import type { CardCode } from '@/types';
import GameCard from '@/components/game-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { NUMBERS } from '@/lib/cards';
import { engine } from '@/lib/engine';

/** The rulebook's kind of trap first, then whatever comes up. */
const FIRST: CardCode[] = ['3', '11', '5', 'x2', '+10'];

function shuffled<T>(items: readonly T[]): T[] {
  const deck = [...items];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

function randomLine(): CardCode[] {
  const count = Math.random() < 0.2 ? 7 : 2 + Math.floor(Math.random() * 4);
  const plus = shuffled(['+2', '+4', '+6', '+8', '+10'] as const).slice(0, Math.floor(Math.random() * 3));
  const double: CardCode[] = Math.random() < 0.6 ? ['x2'] : [];
  // The seventh number ends the round, so it has to come last.
  const numbers = shuffled(NUMBERS).slice(0, count);
  return [...shuffled([...numbers.slice(0, -1), ...plus, ...double]), numbers.at(-1)!];
}

export default function ScoreQuiz() {
  const [line, setLine] = useState(FIRST);
  const [guess, setGuess] = useState('');
  const [checked, setChecked] = useState<number>();
  const field = useId();
  const { score } = useMemo(() => engine.explore(line), [line]);
  const right = checked === score.total;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (checked === undefined) {
      if (guess.trim() !== '') setChecked(Number(guess));
      return;
    }
    setLine(randomLine());
    setGuess('');
    setChecked(undefined);
  };

  return (
    <form onSubmit={submit} className="max-w-[640px] space-y-4 rounded-2xl border bg-card p-4">
      <div className="flex min-h-[84px] flex-wrap gap-1.5" role="group" aria-label="Line to score">
        {line.map((card, i) => (
          <GameCard key={i} card={card} size={56} />
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor={field} className="text-sm font-semibold">
          What is it worth?
          <Input
            id={field}
            className="mt-1 block w-28"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            value={guess}
            readOnly={checked !== undefined}
            onChange={(e) => setGuess(e.target.value.replace(/\D/g, '').slice(0, 3))}
          />
        </label>
        <Button type="submit" className="h-10">
          {checked === undefined ? 'Check' : 'Another'}
        </Button>
      </div>
      <div role="status" className="min-h-12">
        {checked !== undefined && (
          <>
            <p className="font-semibold">{right ? 'Right!' : `Not quite: it is ${score.total}.`}</p>
            <p className="text-sm text-muted-foreground">
              Numbers {score.numbers}
              {score.multiplier > 1 && `, doubled to ${score.numbers * score.multiplier}`}
              {score.plus > 0 && `, plus ${score.plus}`}
              {score.bonus > 0 && `, plus ${score.bonus} for Flip 7`}. Total {score.total}.
            </p>
          </>
        )}
      </div>
    </form>
  );
}
