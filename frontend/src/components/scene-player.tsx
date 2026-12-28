import { useEffect, useState } from 'react';
import { Pause, Play, RotateCcw, StepForward } from 'lucide-react';
import type { GameView, Step } from '@/types';
import { BRISK, NORMAL, STILL } from '@/lib/choreography';
import GameTable from '@/components/game-table';
import { Button } from '@/components/ui/button';
import { useChoreography } from '@/hooks/use-choreography';
import { useStillness } from '@/hooks/use-reduced-motion';

export interface Scene {
  id: string;
  title: string;
  about: string;
  start: GameView;
  steps: Step[];
}

/** Plays a recorded scene on a real table. */
export default function ScenePlayer({ scene, start = 0, tall }: { scene: Scene; start?: number; tall?: boolean }) {
  const still = useStillness();
  const tempo = still ? STILL : scene.steps.length > 5 ? BRISK : NORMAL;
  const before = (at: number) => (at === 0 ? scene.start : scene.steps[at - 1]!.view);
  const [next, setNext] = useState(start);
  const [auto, setAuto] = useState(false);
  const table = useChoreography(before(start), tempo);
  const done = next >= scene.steps.length;

  const step = () => {
    table.play(scene.steps[next]!);
    setNext(next + 1);
  };

  useEffect(() => {
    if (!auto || table.playing) return;
    if (done) {
      setAuto(false);
      return;
    }
    const wait = setTimeout(step, 350);
    return () => clearTimeout(wait);
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => setAuto(!auto)} disabled={done && !auto}>
          {auto ? <Pause /> : <Play />}
          {auto ? 'Pause' : 'Play'}
        </Button>
        <Button size="sm" variant="secondary" onClick={step} disabled={done || auto || table.playing}>
          <StepForward />
          Step
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setAuto(false);
            setNext(0);
            table.reset(scene.start);
          }}
        >
          <RotateCcw />
          Restart
        </Button>
        <span className="ml-auto text-xs font-semibold text-muted-foreground tabular-nums">
          {next} / {scene.steps.length}
        </span>
      </div>
      <GameTable state={table.state} me={0} message={table.message} showOdds tall={tall} />
    </div>
  );
}
