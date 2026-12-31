# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) and other agents when
working in this repository. People will find most of it useful too.

## What this is

An unofficial browser version of the card game Flip 7: local and online play, nine
rated bots, a simulator, replays and an interactive rules page. Rust engine, thin
WebAssembly bridge, axum server, React frontend. `docs/design.md` explains the
decisions; read the part you are about to change.

## Commands

```bash
# WebAssembly. The frontend's lint, tests and build all need it. Repeat after any
# change to flip7-core or flip7-wasm.
cd flip7-wasm && wasm-pack build --target web --out-dir ../frontend/pkg

# Rust
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo test -p flip7-core <name>          # one test

# Frontend (pnpm only)
cd frontend && pnpm lint && pnpm test && pnpm build
pnpm e2e; pnpm e2e:online; pnpm e2e:accounts; pnpm e2e:site; pnpm e2e:share; pnpm a11y; pnpm layout   # after pnpm build
pnpm shots                               # look at docs/screenshots after a visual change

# Everything
bash scripts/check-american-spelling.sh  # looks at tracked files: git add first
cargo run --release -p flip7-server --bin flip7-calibrate -- --check
```

The browser tests start their own servers on ports 5184 and 3102 and refuse to
run if one is taken.

## Architecture

- **`flip7-core`**: `Rules` and `Strategy` traits, `Table` (the state machine),
  `InteractiveGame`, `Simulator`. Unfinished actions nest on an explicit stack of
  frames in `table.rs`, so a game can stop at any decision, be saved and carry on.
- **`flip7-wasm`**: JSON strings in and out, no logic of its own.
- **`flip7-server`**: `room.rs` has the rules of a table, `messages.rs` the
  protocol, `store.rs` the SQLite log, `queue.rs` matchmaking.
- **`frontend`**: `src/lib/choreography.ts` turns the engine's events into timed
  steps, `src/lib/table-state.ts` is what is on screen, `src/lib/layout.ts` decides
  sizes. Simulations run in a Web Worker.

## Rules to keep

- **Rules live in Rust.** The frontend never works out a score, a legal move or an
  outcome. A rule variant is a new `Rules` implementation, not a condition in the
  engine.
- **Views hold only public knowledge.** Bots and clients get what a person at the
  table can see. No seed, deck order or state hash leaves the server while a game
  is live; tests search the messages for them.
- **Online seeds are secret and random.** The Cargo feature `chosen-seed` lets
  `pnpm e2e:online` deal a known game. It is off by default. Never enable it in an
  image; CI checks.
- **A shared replay names nobody but the sharer.** `shared.rs` takes stored games apart
  field by field, so a new field needs a decision. Never copy a stored blob. The token
  of a link never gets into a log, and the service worker leaves `/shared/` alone.
- **A move that was not saved did not happen.** The server logs it before it tells
  anyone.
- **Never block a runtime worker.** Production may have just one. The database is
  reached only through `Store::with_conn`, and slow work goes through
  `blocking::run`. Do not hold a `DashMap` entry or iterator while doing either.
  Server tests use `flavor = "multi_thread", worker_threads = 1`.
- **Games are reproducible.** The generator is pinned (`chacha20`). Anything that
  changes how a seed plays out needs a new `RULES_REV`, or old games stop
  resuming and replaying.
- **Ratings belong to a build.** After a change to the rules, to a bot, or to the
  server's version, run `flip7-calibrate` and commit all three files it writes. Do
  not edit them, and do not change the order of `all_strategies()`: it decides the
  lineups. See `docs/calibration.md`.
- **Do not oversell the bots.** Difficulty labels come from the rating limits in
  `skill.rs`, and the text beside them from measured results.
- **Suspense must not give the odds away.** The length of a draw depends on how
  many numbers a player holds, never on the chance of a bust.
- **Everything is under `/flip7/`.** The host has other games on it. What the router
  does not handle starts with `BASE` from `lib/paths.ts`; storage starts with `flip7:`.
- **All motion has a still version**, and Hit, Stay, the deck and one's own line
  stay on screen at 390x660 with eight players.

## Style

- American spelling everywhere. Conventional Commits, lowercase after the colon,
  no period at the end.
- Comments are short and say why. Text in the app is plain and short.
- Artwork is original. Do not copy the look of the published game, and keep the
  "unofficial fan project" notice on every page with a footer.
- The repository is public: no private hostnames, local paths or secrets.
- Do not commit screenshots. The README has one picture, in `docs/images`.
