import { useCallback, useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { GameEvent, GameView, PlayerAction } from '@/types';
import GameTable from '@/components/game-table';
import { Button } from '@/components/ui/button';
import { useChoreography } from '@/hooks/use-choreography';
import { useStillness } from '@/hooks/use-reduced-motion';
import { NORMAL, STILL } from '@/lib/choreography';
import { engine } from '@/lib/engine';
import { LESSON_NAMES, scripted, type Lesson } from '@/lib/lessons';

function openLesson(lesson: Lesson): { id: number; view: GameView } {
  const { id } = engine.createGame({ names: LESSON_NAMES, seed: 1, scripted: { top: lesson.deck, dealer: 2 } });
  for (const action of lesson.before) engine.applyAction(id, action, true);
  return { id, view: engine.view(id, true) };
}

function Hand({ lesson, opened, onRestart }: { lesson: Lesson; opened: { id: number; view: GameView }; onRestart: () => void }) {
  const still = useStillness();
  const { state, message, playing, play } = useChoreography(opened.view, still ? STILL : NORMAL);
  const [view, setView] = useState(opened.view);
  const [events, setEvents] = useState<GameEvent[]>([]);

  const act = useCallback(
    (action: PlayerAction) => {
      const step = engine.applyAction(opened.id, action, true);
      setView(step.view);
      setEvents((old) => [...old, ...step.events]);
      play(step);
    },
    [opened.id, play],
  );

  const outcome = playing ? undefined : lesson.outcome(view, events, lesson.deck);

  useEffect(() => {
    if (playing || outcome) return;
    const action = scripted(view);
    if (!action) return;
    const timer = setTimeout(() => act(action), 400);
    return () => clearTimeout(timer);
  }, [act, outcome, playing, view]);

  // The others may still have to finish the round for the result to be known.
  return (
    <GameTable
      state={state}
      me={0}
      message={message}
      showOdds
      onAction={playing ? undefined : act}
      footer={
        outcome && (
          <div role="status" className="space-y-2">
            <p className="rounded-xl bg-muted p-3 text-sm font-semibold">{outcome}</p>
            <Button variant="secondary" className="h-11 w-full" onClick={onRestart}>
              <RotateCcw /> Again
            </Button>
          </div>
        )
      }
    />
  );
}

/** A hand to play through, on a real table with a stacked deck. */
export default function LessonTable({ lesson }: { lesson: Lesson }) {
  const [opened, setOpened] = useState<{ id: number; view: GameView }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const game = openLesson(lesson);
    setOpened(game);
    return () => engine.freeGame(game.id);
  }, [attempt, lesson]);
  return (
    <div className="h-[min(620px,100svh-1rem)] min-h-[18rem] max-w-[640px] rounded-2xl border bg-background p-2 sm:p-3">
      {opened && <Hand key={opened.id} lesson={lesson} opened={opened} onRestart={() => setAttempt(attempt + 1)} />}
    </div>
  );
}
