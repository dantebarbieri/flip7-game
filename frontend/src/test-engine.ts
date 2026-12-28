import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadEngine } from '@/lib/engine';

/** The real engine, for tests. Needs the WASM build in `pkg`. */
export function loadTestEngine(): Promise<void> {
  return loadEngine(readFileSync(path.resolve(import.meta.dirname, '../pkg/flip7_wasm_bg.wasm')));
}
