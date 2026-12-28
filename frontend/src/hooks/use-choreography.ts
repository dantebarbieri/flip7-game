import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameView, Step } from '@/types';
import { NONE, planStep, type Beat, type Tempo } from '@/lib/choreography';
import { fromView, settle, type TableState } from '@/lib/table-state';

/** Plays steps one after another and exposes what is on screen right now. */
export function useChoreography(initial: GameView, tempo: Tempo) {
  const [state, setState] = useState<TableState>(() => fromView(initial));
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const latest = useRef(state);
  const beats = useRef<Beat[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((next: TableState) => {
    latest.current = next;
    setState(next);
  }, []);

  const advance = useCallback(() => {
    const beat = beats.current.shift();
    if (!beat) {
      setPlaying(false);
      return;
    }
    show(beat.state);
    if (beat.say) setMessage(beat.say);
    timer.current = setTimeout(advance, beat.ms);
  }, [show]);

  const play = useCallback(
    (step: Step, options: { tempo?: Tempo; from?: TableState } = {}) => {
      clearTimeout(timer.current);
      // Never animate from a half-finished step.
      const from = options.from ?? beats.current.at(-1)?.state ?? latest.current;
      beats.current = planStep(from, step, options.tempo ?? tempo);
      setPlaying(true);
      advance();
    },
    [advance, tempo],
  );

  /** Jump past whatever is moving and past `steps`, straight to the result. */
  const finish = useCallback(
    (steps: Step[]) => {
      clearTimeout(timer.current);
      let state = beats.current.at(-1)?.state ?? latest.current;
      let said = '';
      for (const step of steps) {
        const plan = planStep(state, step, NONE);
        state = plan.at(-1)!.state;
        said = plan.findLast((beat) => beat.say)?.say ?? said;
      }
      beats.current = [];
      setPlaying(false);
      if (said) setMessage(said);
      show({ ...state, flight: undefined });
    },
    [show],
  );

  const reset = useCallback(
    (view: GameView) => {
      clearTimeout(timer.current);
      beats.current = [];
      setPlaying(false);
      setMessage('');
      show(settle({ ...fromView(view), nextId: latest.current.nextId + 100 }, view));
    },
    [show],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  return { state, message, playing, play, finish, reset };
}
