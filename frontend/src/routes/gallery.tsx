import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { CardCode } from '@/types';
import GameCard, { CARD_WIDTH, type CardSize } from '@/components/game-card';
import LivelyCard from '@/components/lively-card';
import ScenePlayer, { type Scene } from '@/components/scene-player';
import { useTitle } from '@/hooks/use-title';
import { Button } from '@/components/ui/button';
import { ACTIONS, ACTION_STYLES, MODIFIERS, NUMBERS, NUMBER_STYLES } from '@/lib/cards';
import scenes from '@/fixtures/scenes.json';

const ALL_SCENES = scenes as unknown as Scene[];
const MOMENTS = ALL_SCENES.filter((scene) => scene.id !== 'table');
const SIZE_NOTES: Record<CardSize, string> = {
  xs: 'Opponents on a phone',
  sm: 'Opponents on a desktop',
  md: 'Your own line',
  ml: 'The stage on a crowded phone',
  lg: 'The stage on a phone',
  xl: 'The stage on a desktop',
};
const SIZE_SAMPLE: CardCode[] = ['0', '7', '12', '+10', 'x2', 'freeze', 'flip3', 'second'];

function Section({ id, title, intro, children }: { id: string; title: string; intro: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-4">
      <h2 id={`${id}-title`} className="font-display text-xl">
        {title}
      </h2>
      <p className="mt-1 mb-4 max-w-2xl text-muted-foreground">{intro}</p>
      {children}
    </section>
  );
}

function Labeled({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <figure className="flex w-[104px] flex-col items-center gap-2 text-center">
      {children}
      <figcaption className="text-xs leading-tight">
        <span className="block font-bold">{label}</span>
        {note && <span className="text-muted-foreground">{note}</span>}
      </figcaption>
    </figure>
  );
}

export default function GalleryRoute() {
  useTitle('Every card');
  const [moment, setMoment] = useState(MOMENTS[0]!.id);
  const [play, setPlay] = useState(0);
  const scene = MOMENTS.find((s) => s.id === moment)!;
  return (
    <main className="mx-auto max-w-6xl space-y-12 px-4 pt-4 pb-16">
      <h1 className="font-display text-3xl">Every card</h1>
      <Section
        id="numbers"
        title="Number cards"
        intro="Each number gets a thing that has the number in it. There are as many copies of a card as its value, so the 12 is everywhere and the 1 is one of a kind, as is the 0."
      >
        <div className="flex flex-wrap gap-x-4 gap-y-6">
          {NUMBERS.map((card) => (
            <Labeled key={card} label={NUMBER_STYLES[card].thing} note={NUMBER_STYLES[card].why}>
              <GameCard card={card} size="lg" />
            </Labeled>
          ))}
        </div>
      </Section>

      <Section
        id="specials"
        title="Modifiers, actions and the back"
        intro="Three outlines for three kinds of card: rounded numbers, ticket-stub modifiers and cut-corner actions. You can tell them apart in grayscale."
      >
        <div className="flex flex-wrap gap-x-4 gap-y-6">
          {MODIFIERS.map((card) => (
            <Labeled
              key={card}
              label={card === 'x2' ? 'Double' : `Bonus ${card}`}
              note={card === 'x2' ? 'doubles your numbers' : 'added after doubling'}
            >
              <GameCard card={card} size="lg" />
            </Labeled>
          ))}
          {ACTIONS.map((card) => (
            <Labeled key={card} label={ACTION_STYLES[card].name} note={ACTION_STYLES[card].rule}>
              <GameCard card={card} size="lg" />
            </Labeled>
          ))}
          <Labeled label="Back" note="seven petals, one marked">
            <GameCard size="lg" />
          </Labeled>
        </div>
      </Section>

      <Section
        id="sizes"
        title="Sizes"
        intro="Small cards are redrawn, not shrunk: the number takes over as the picture runs out of room."
      >
        <div className="space-y-4">
          {(Object.keys(CARD_WIDTH) as CardSize[]).map((size) => (
            <div key={size} className="grid items-center gap-2 sm:grid-cols-[170px_1fr]">
              <div className="text-sm">
                <span className="font-bold">{CARD_WIDTH[size]} px</span>
                <span className="block text-xs text-muted-foreground">{SIZE_NOTES[size]}</span>
              </div>
              <div className="flex flex-wrap gap-2 pb-2">
                {SIZE_SAMPLE.map((card) => (
                  <GameCard key={card} card={card} size={size} />
                ))}
                <GameCard size={size} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section id="states" title="States" intro="Every state changes shape or carries a mark as well as changing color.">
        <div className="flex flex-wrap gap-x-4 gap-y-6">
          <Labeled label="At rest">
            <GameCard card="9" size="lg" />
          </Labeled>
          <Labeled label="Highlighted" note="raised and ringed">
            <GameCard card="9" size="lg" highlighted />
          </Labeled>
          <Labeled label="Out of play" note="faded to gray">
            <GameCard card="9" size="lg" dimmed />
          </Labeled>
          <Labeled label="Duplicate" note="the card that busted you">
            <GameCard card="9" size="lg" mark="cracked" />
          </Labeled>
          <Labeled label="Canceled" note="by a Second Chance">
            <GameCard card="9" size="lg" mark="canceled" />
          </Labeled>
          <Labeled label="Face down">
            <GameCard size="lg" />
          </Labeled>
        </div>
      </Section>

      <Section
        id="motion"
        title="Pictures in motion"
        intro="Each card comes to life once when it is turned over, then holds still. Point at a card or tap it, or play them all."
      >
        <Button size="sm" className="mb-4" onClick={() => setPlay(play + 1)}>
          Play all
        </Button>
        <div className="flex flex-wrap gap-3">
          {[...NUMBERS, ...MODIFIERS, ...ACTIONS].map((card) => (
            <LivelyCard key={card} card={card} size="lg" play={play} />
          ))}
        </div>
      </Section>

      <Section
        id="moments"
        title="Moments"
        intro="Real hands from the rules engine. The more numbers you hold, the longer the card stays face down."
      >
        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Moment">
          {MOMENTS.map((s) => (
            <Button
              key={s.id}
              size="sm"
              variant={s.id === moment ? 'default' : 'outline'}
              aria-pressed={s.id === moment}
              onClick={() => setMoment(s.id)}
            >
              {s.title}
            </Button>
          ))}
        </div>
        <p className="mb-3 text-sm font-semibold">{scene.about}</p>
        <div className="h-[min(720px,100svh-1rem)] min-h-[18rem]">
          <ScenePlayer key={moment} scene={scene} />
        </div>
      </Section>

      <Section id="table" title="Full table" intro="Eight players, one round, played by the bots.">
        <Button asChild>
          <Link to="/gallery/table">Open the table</Link>
        </Button>
      </Section>
    </main>
  );
}
