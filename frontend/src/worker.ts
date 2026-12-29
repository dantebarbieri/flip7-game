import { engine, loadEngine } from '@/lib/engine';
import type { GameStats } from '@/types';

export interface Batch {
  strategies: string[];
  seed: number;
  from: number;
  count: number;
}

export type BatchResult = { from: number; games: GameStats[]; ms: number } | { from: number; error: string };

/** Plays the batches it is given, one at a time. */
self.addEventListener('message', async ({ data }: MessageEvent<Batch>) => {
  let result: BatchResult;
  try {
    await loadEngine();
    const start = performance.now();
    const games = engine.simulate(data);
    result = { from: data.from, games, ms: performance.now() - start };
  } catch (error) {
    result = { from: data.from, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(result);
});
