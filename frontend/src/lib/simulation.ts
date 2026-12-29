import type { GameStats } from '@/types';
import type { Batch, BatchResult } from '@/worker';

export type Status = 'idle' | 'running' | 'paused' | 'stopped' | 'done' | 'failed';

export interface Setup {
  strategies: string[];
  seed: number;
  games: number;
}

export interface Snapshot {
  status: Status;
  setup?: Setup;
  /** Finished games. */
  played: number;
  wins: number[];
  scoreSums: number[];
  rounds: number;
  /** By game number; has holes while batches are out. */
  results: (GameStats | undefined)[];
  /** Time spent running, without pauses. */
  ms: number;
  error?: string;
}

const EMPTY: Snapshot = { status: 'idle', played: 0, wins: [], scoreSums: [], rounds: 0, results: [], ms: 0 };
/** Batches are sized to take about this long, so that pausing feels immediate. */
const BATCH_MS = 120;
const LARGEST_BATCH = 500;
const REFRESH_MS = 100;

type Player = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/**
 * Hands out games to a few workers and adds up the results. Lives outside of
 * React, so a run goes on while its games are being watched on another page.
 */
export class Simulation {
  private snapshot = EMPTY;
  private next = 0;
  private batch = 1;
  private runningSince = 0;
  private workers: { worker: Player; busy: boolean }[] = [];
  private listeners = new Set<() => void>();
  private refresh: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private spawn: () => Player,
    private size: number,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = () => this.snapshot;

  start(setup: Setup) {
    this.dismiss();
    const zeros = setup.strategies.map(() => 0);
    this.next = 0;
    this.batch = 1;
    this.runningSince = performance.now();
    this.snapshot = { ...EMPTY, status: 'running', setup, wins: zeros, scoreSums: [...zeros], results: [] };
    this.workers = Array.from({ length: Math.min(this.size, setup.games) }, () => {
      const slot = { worker: this.spawn(), busy: false };
      slot.worker.onmessage = ({ data }: MessageEvent<BatchResult>) => {
        slot.busy = false;
        this.receive(data);
        this.feed();
      };
      slot.worker.onerror = () => this.fail('The simulator could not start.');
      return slot;
    });
    this.feed();
    this.publish();
  }

  /** Batches already handed out still finish and count. */
  pause() {
    if (this.snapshot.status === 'running') this.settle('paused');
  }

  resume() {
    if (this.snapshot.status !== 'paused') return;
    this.runningSince = performance.now();
    this.snapshot = { ...this.snapshot, status: 'running' };
    this.feed();
    this.publish();
  }

  stop() {
    if (this.snapshot.status !== 'running' && this.snapshot.status !== 'paused') return;
    this.dismiss();
    this.settle('stopped');
  }

  private settle(status: Status, error?: string) {
    const ran = this.snapshot.status === 'running' ? performance.now() - this.runningSince : 0;
    this.snapshot = { ...this.snapshot, status, error, ms: this.snapshot.ms + ran };
    this.publish();
  }

  private fail(error: string) {
    this.dismiss();
    this.settle('failed', error);
  }

  private dismiss() {
    for (const { worker } of this.workers) worker.terminate();
    this.workers = [];
  }

  private feed() {
    const { status, setup } = this.snapshot;
    if (status !== 'running' || !setup) return;
    for (const slot of this.workers) {
      if (slot.busy || this.next >= setup.games) continue;
      const count = Math.min(this.batch, setup.games - this.next);
      const batch: Batch = { strategies: setup.strategies, seed: setup.seed, from: this.next, count };
      slot.busy = true;
      this.next += count;
      slot.worker.postMessage(batch);
    }
    if (this.snapshot.played >= setup.games) {
      this.dismiss();
      this.settle('done');
    }
  }

  private receive(result: BatchResult) {
    if ('error' in result) {
      this.fail(result.error);
      return;
    }
    // Changed in place and published as a new object: there may be thousands.
    const now = this.snapshot;
    result.games.forEach((game, i) => {
      now.results[result.from + i] = game;
      now.rounds += game.rounds;
      for (const winner of game.winners) now.wins[winner]!++;
      game.final_scores.forEach((score, entrant) => (now.scoreSums[entrant]! += score));
    });
    now.played += result.games.length;
    const each = result.ms / result.games.length;
    this.batch = Math.max(1, Math.min(LARGEST_BATCH, Math.round(BATCH_MS / Math.max(each, 0.01))));
    this.refresh ??= setTimeout(() => this.publish(), REFRESH_MS);
  }

  private publish() {
    clearTimeout(this.refresh);
    this.refresh = undefined;
    this.snapshot = { ...this.snapshot };
    for (const listener of this.listeners) listener();
  }

  /** Running time up to now. */
  elapsed(): number {
    const { status, ms } = this.snapshot;
    return ms + (status === 'running' ? performance.now() - this.runningSince : 0);
  }
}

/** Leave the page and the rest of the machine some room. */
const THREADS = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));

export const simulation = new Simulation(
  () => new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' }),
  THREADS,
);
