#!/usr/bin/env node
// Builds the browser packages of the shared accounts service at a pinned commit
// and puts them in `vendor/`, since they are not on npm. That way CI and the
// Docker build only need `pnpm install`.
//
// To update: change REV (and the crates' `rev` in ../Cargo.toml, which should be
// the same), run `node scripts/vendor-accounts.mjs`, then `pnpm install`, and
// commit the tarballs with the lockfile.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = 'https://github.com/dantebarbieri/game-accounts';
const REV = 'e91fe548766f71d3268abe55362815da2f8c5d5f';
const PACKAGES = ['client', 'react'];

const vendor = resolve(import.meta.dirname, '../vendor');
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: 'inherit' });

const work = mkdtempSync(join(tmpdir(), 'game-accounts-'));
try {
  run(work, 'git', 'init', '-q');
  run(work, 'git', 'fetch', '-q', '--depth', '1', REPO, REV);
  run(work, 'git', 'checkout', '-q', 'FETCH_HEAD');
  run(work, 'pnpm', 'install', '--frozen-lockfile');
  mkdirSync(vendor, { recursive: true });
  for (const file of readdirSync(vendor)) rmSync(join(vendor, file));
  for (const name of PACKAGES) {
    const dir = join(work, 'packages', name);
    run(dir, 'pnpm', 'build');
    run(dir, 'pnpm', 'pack', '--pack-destination', vendor);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
