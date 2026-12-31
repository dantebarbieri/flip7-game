# Flip 7

[![CI](https://github.com/dantebarbieri/flip7-game/actions/workflows/ci.yml/badge.svg)](https://github.com/dantebarbieri/flip7-game/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A browser version of the press-your-luck card game Flip 7. Play against nine
bots, around one device, or online with up to eight people. A Rust engine, also
compiled to WebAssembly, deals the cards and keeps the rules.

> **This is an unofficial fan project.** Flip 7 is a trademark of USAopoly, Inc.
> (The Op Games), which is not involved. All artwork here is original.

![A game against three bots on a wide screen](docs/images/table.png)

## Features

- **Play** with any mix of people and bots, two to eight at a table. Games are
  saved as you go and can be exported.
- **Play online** by sharing a link. The server deals, and nobody can see the
  deck. Games survive a dropped connection and a restart of the server.
- **Bust odds** count the cards for you, if you want them to. Everything they use
  is public.
- **Nine bots** with measured ratings, from *Random* to *Strategist*. Luck is a
  big part of this game: the best of them beats a sensible player about 59 times
  in 100. See [how the bots are rated](docs/calibration.md).
- **Simulate** thousands of games between bots, with confidence intervals, and
  watch any of them.
- **Learn** on an interactive rules page, with hands to play and scores to add up.
- **Replay** any finished game move by move. Whoever played one online with an account
  can share it by a link, which shows no other person's name.
- **Install** it as an app. All but online play works offline.
- **Use it your way**: by touch, mouse or keyboard alone (Tab and Enter, or H to
  hit and S to stay), with announcements for screen readers, light and dark
  themes, and a setting that holds everything still.

## How it is built

```
flip7-core/     rules, bots, histories, simulator
flip7-wasm/     the engine for the browser, as JSON strings in and out
flip7-server/   axum server: tables over WebSocket, games in SQLite, bot ratings
frontend/       React, TypeScript, Tailwind CSS and Vite
docker/         images for the server and the app
docs/           design and calibration
```

All rules live in Rust. The frontend plays back the engine's events and decides
nothing. More in [docs/design.md](docs/design.md).

## Development

You need [Rust](https://rustup.rs/), [wasm-pack](https://rustwasm.github.io/wasm-pack/),
Node 24 and [pnpm](https://pnpm.io/).

```bash
(cd flip7-wasm && wasm-pack build --target web --out-dir ../frontend/pkg)
cd frontend && pnpm install && pnpm dev   # http://localhost:5184/flip7/
```

Build the WebAssembly module again after a change to `flip7-core` or `flip7-wasm`.

For online play, start the server beside it. Vite passes `/api` on to port 3102.

```bash
FLIP7_PORT=3102 ADMIN_ADDR=127.0.0.1:9192 STATE_DIR=/tmp/flip7 cargo run -p flip7-server
```

### Checks

```bash
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
bash scripts/check-american-spelling.sh
cd frontend && pnpm lint && pnpm test && pnpm build
```

The browser tests run against that build, in Chromium and WebKit
(`pnpm exec playwright install chromium webkit`). They start the servers they need
and stop if a port is taken.

| Command | |
| --- | --- |
| `pnpm e2e` | Local games, replays, the simulator, the rules page, offline |
| `pnpm e2e:online` | Two people against a real server that is killed mid-game |
| `pnpm e2e:accounts` | Sign-in and matchmaking, against a stand-in |
| `pnpm e2e:site` | The app beside other games, behind a proxy that removes `/flip7`: online with only names, the service worker, offline |
| `pnpm e2e:share` | A link to a replay: made, opened by someone without an account, and stopped |
| `pnpm a11y` | axe, a game by keyboard alone, large text, a slow processor |
| `pnpm motion` | Card animations frame by frame |
| `pnpm layout` | Measures every kind of page on phones: overlaps, cut text, small targets. `--all` for all sizes, notches and large text |
| `pnpm shots` | Screenshots, into the ignored folder `docs/screenshots` |

## Running it

`docker compose up -d --build` serves everything on http://localhost:8080/flip7/.

The app expects to live at `/flip7/`. A proxy in front of it may pass that on or
remove it, and has to set `X-Forwarded-For` to the visitor's address.

| Variable | Default in the image | |
| --- | --- | --- |
| `FLIP7_PORT` | `8080` | |
| `STATE_DIR` | `/data` | Games and replays (SQLite). Must be writable by UID 65534. Without it nothing outlives the process |
| `FLIP7_BEHIND_PROXY` | `true` | Trust `X-Real-IP` for the limits per address |
| `FLIP7_CORS_ORIGIN` | empty | Another origin that may call the API |
| `ADMIN_ADDR` | `127.0.0.1:9090` | For `game-admin`. Keep it on loopback |
| `RUST_LOG` | `flip7_server=info,tower_http=info` | |
| `ACCOUNTS_INTERNAL_URL`, `ACCOUNTS_PUBLIC_URL`, `ACCOUNTS_GAME_ID`, `ACCOUNTS_CREDENTIAL_FILE` | unset | See below |

Build arguments for the frontend image, both optional: `VITE_ACCOUNTS_URL`, which
turns on signing in when it is set to anything (the app always looks for accounts at
`/accounts` on its own host), and `PUBLIC_URL`, where the app will live, such as
`https://games.example/flip7`, so that link previews find their picture.

`game-admin` in the server image has the tools for safe updates:

| Command | |
| --- | --- |
| `quiesce [--ttl SECS]`, `release`, `status` | Pause every move for a moment, and carry on |
| `drain on\|off` | Stop or resume opening tables. Games in progress go on |
| `check-compat` | Run in the new image: would the games in progress still resume? |
| `export-replays <dir>` | Write out every stored replay |

### Accounts

Accounts are optional and come from the separate
[game-accounts](https://github.com/dantebarbieri/game-accounts) service. They add
sign-in, a history, seats that follow you to another device, and matchmaking with
rated games. Without the settings above, everyone plays under any name. With them, a
name is still enough for everything but matchmaking and a history.
`ACCOUNTS_PUBLIC_URL` is the address of the host alone, without a path.
A game with a bot in it is never rated.

The bots' accounts and ratings are in [`bots.json`](bots.json) and
[`calibration.json`](calibration.json); [docs/calibration.md](docs/calibration.md)
says how to import them.

The browser packages of that service are not on npm, so a build of them is in
`frontend/vendor`. To update, change both `rev`s in `Cargo.toml` and run
`frontend/scripts/vendor-accounts.mjs`. If a version changed, change the file names in
`package.json` and `pnpm-workspace.yaml`. Then run `pnpm install`.

## License

MIT, see [LICENSE](LICENSE). It covers the code and the artwork in this
repository, not the name or the rules of the game.
