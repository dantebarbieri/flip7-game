import type { Batch } from '@/worker';
import { Simulation } from '@/lib/simulation';

/** A worker that waits to be told to answer. Entrant 0 wins the even games. */
class FakeWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror = null;
  pending?: Batch;
  ended = false;
  postMessage(batch: Batch) {
    this.pending = batch;
  }
  terminate() {
    this.ended = true;
  }
  answer() {
    const { from, count } = this.pending!;
    this.pending = undefined;
    const games = Array.from({ length: count }, (_, i) => ({ winners: [(from + i) % 2], final_scores: [200, 100], rounds: 8, truncated: false }));
    this.onmessage!({ data: { from, games, ms: count } } as MessageEvent);
  }
}

const setup = { strategies: ['A', 'B'], seed: 1, games: 301 };

function start() {
  const workers: FakeWorker[] = [];
  const simulation = new Simulation(() => {
    workers.push(new FakeWorker());
    return workers.at(-1)! as unknown as Worker;
  }, 2);
  simulation.start(setup);
  return { simulation, workers };
}

test('every game is played once and added up', () => {
  const { simulation, workers } = start();
  while (simulation.get().status === 'running') workers.toReversed().find((w) => w.pending)!.answer();
  const { status, played, wins, scoreSums, results, rounds } = simulation.get();
  expect({ status, played, wins, scoreSums, rounds }).toEqual({ status: 'done', played: 301, wins: [151, 150], scoreSums: [60200, 30100], rounds: 2408 });
  expect(results.every(Boolean)).toBe(true);
  expect(workers.every((w) => w.ended)).toBe(true);
});

test('pausing hands out nothing more, and resuming picks up again', () => {
  const { simulation, workers } = start();
  simulation.pause();
  for (const worker of workers) worker.answer();
  expect(simulation.get()).toMatchObject({ status: 'paused', played: 2 });
  expect(workers.some((w) => w.pending)).toBe(false);
  simulation.resume();
  expect(workers.every((w) => w.pending)).toBe(true);
});

test('stopping keeps what was finished', () => {
  const { simulation, workers } = start();
  workers[0]!.answer();
  simulation.stop();
  expect(simulation.get()).toMatchObject({ status: 'stopped', played: 1, wins: [1, 0] });
  expect(workers.every((w) => w.ended)).toBe(true);
});
