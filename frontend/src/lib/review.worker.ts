import { engine, loadEngine } from './engine';
import type { SavedGame } from '@/types';

self.onmessage = async ({ data }: MessageEvent<SavedGame>) => {
  try {
    await loadEngine();
    self.postMessage(engine.review(data));
  } catch {
    self.postMessage(null);
  }
};
