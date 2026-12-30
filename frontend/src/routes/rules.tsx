import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import LessonTable from '@/components/lesson-table';
import LivelyCard from '@/components/lively-card';
import OddsLab from '@/components/odds-lab';
import ScoreQuiz from '@/components/score-quiz';
import { Button } from '@/components/ui/button';
import { useTitle } from '@/hooks/use-title';
import { ACTIONS, ACTION_STYLES, MODIFIERS, NUMBERS } from '@/lib/cards';
import { LESSONS } from '@/lib/lessons';

/** Questions the rulebook leaves open, or that sources answer differently. */
const RULINGS: [string, string][] = [
  ['Who is dealt to first?', 'The player to the dealer’s left. The dealer comes last, and the deal moves left every round.'],
  ['Can I stay without a card?', 'No. Any card in front of you will do, even a lone Second Chance.'],
  ['In what order are set-aside cards played?', 'In the order they were drawn, by the player who drew them. If that player busts, or anyone gets a Flip 7, they are discarded.'],
  ['What if I freeze myself with one?', 'Your other set-aside cards are still played. Only a bust cancels them.'],
  ['What if nobody is left to target?', 'The card is discarded.'],
  ['What about a second Second Chance?', 'You can hold only one. Give the spare at once to another player still in the round who has none, even in the middle of a Flip Three. If there is nobody, it is discarded.'],
  ['What happens when the deck runs out?', 'The discards are shuffled into a new one. Cards in front of players stay there, busted or not.'],
  ['Can we shuffle everything every round?', 'Yes, with the Reshuffle rules. Every round starts from all 94 cards, so counting them from one round to the next is no help. The published rules keep dealing from the same deck.'],
  ['What if the leaders tie at 200 or more?', 'Everyone plays another round, until one player is ahead.'],
];

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="font-display text-xl">
        {title}
      </h2>
      {intro && <p className="mt-1 mb-4 max-w-2xl text-muted-foreground">{intro}</p>}
      {children}
    </section>
  );
}

export default function RulesRoute() {
  useTitle('How to play');
  return (
    <main className="mx-auto max-w-3xl space-y-12 px-4 pt-6 pb-12">
      <div>
        <h1 className="font-display text-3xl">How to play</h1>
        <p className="mt-1 max-w-2xl text-muted-foreground">
          Be the first to 200 points. Each round you build a line of cards, and decide after every one whether to risk another. The hands below are real: play them.
        </p>
      </div>

      <Section id="cards" title="The cards" intro="There are as many copies of a number as its value: twelve 12s, but only one 1, and a single 0. High cards score more and bust more. Tap a card.">
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {NUMBERS.map((card) => (
              <LivelyCard key={card} card={card} size={64} />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap gap-1.5">
              {MODIFIERS.map((card) => (
                <LivelyCard key={card} card={card} size={48} />
              ))}
            </div>
            <p className="min-w-[min(12rem,100%)] flex-1 text-sm">Modifiers add points, and never bust you. ×2 doubles your numbers, before anything is added.</p>
          </div>
          <ul className="grid gap-3 sm:grid-cols-3">
            {ACTIONS.map((card) => (
              <li key={card} className="flex items-center gap-3 text-sm">
                <LivelyCard card={card} size={64} />
                <span>
                  <strong className="block">{ACTION_STYLES[card].name}</strong>
                  {ACTION_STYLES[card].rule}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Section>

      {LESSONS.slice(0, 1).map((lesson) => (
        <Section key={lesson.id} id={lesson.id} title={lesson.title} intro={lesson.intro}>
          <p className="mb-3 font-semibold">{lesson.task}</p>
          <LessonTable lesson={lesson} />
        </Section>
      ))}

      <Section id="odds" title="Feel the odds" intro="Take cards and see what the next one would do to you. The 12 you hold leaves eleven more in the deck; the 1 leaves none.">
        <OddsLab />
      </Section>

      {LESSONS.slice(1).map((lesson) => (
        <Section key={lesson.id} id={lesson.id} title={lesson.title} intro={lesson.intro}>
          <p className="mb-3 font-semibold">{lesson.task}</p>
          <LessonTable lesson={lesson} />
        </Section>
      ))}

      <Section id="score" title="Add it up" intro="Add the numbers, double them if you have the ×2, then add the + cards, and 15 for a Flip 7.">
        <ScoreQuiz />
      </Section>

      <Section id="winning" title="Winning" intro="When someone reaches 200, finish the round. The highest total wins, even if someone else got to 200 first.">
        <Button asChild className="h-11 font-display">
          <Link to="/">Play a game</Link>
        </Button>
      </Section>

      <Section id="rulings" title="Table rulings" intro="How this app settles what comes up at the table.">
        <dl className="space-y-3">
          {RULINGS.map(([question, answer]) => (
            <div key={question}>
              <dt className="font-semibold">{question}</dt>
              <dd className="text-muted-foreground">{answer}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </main>
  );
}
