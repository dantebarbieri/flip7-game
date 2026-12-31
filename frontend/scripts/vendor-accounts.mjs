#!/usr/bin/env node
// Builds the browser packages of the shared accounts service at the commit that
// ../Cargo.toml pins for the server, and puts them in `vendor/`, since they are
// not on npm. That way CI and the Docker build only need `pnpm install`.
//
// To update: change both revs there and run `node scripts/vendor-accounts.mjs`.
// If a version changed, change the file names in package.json and
// pnpm-workspace.yaml. Then run `pnpm install` and commit the tarballs with both
// lockfiles.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = 'https://github.com/dantebarbieri/game-accounts';
const cargo = readFileSync(resolve(import.meta.dirname, '../../Cargo.toml'), 'utf8');
const [REV, ...others] = new Set(Array.from(cargo.matchAll(/game-accounts", rev = "([0-9a-f]{40})"/g), (match) => match[1]));
if (!REV || others.length) throw new Error('Cargo.toml must pin game-accounts and game-ratings to one commit');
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
