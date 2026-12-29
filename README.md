# Flip 7

A browser version of the press-your-luck card game Flip 7: alone against nine
bots, together on one device, or online with up to eight people. It also has
replays, an interactive rules page and a strategy simulator, and works offline
once loaded. See [docs/design.md](docs/design.md) for how it is built.

This is an unofficial fan project. Flip 7 is a trademark of USAopoly, Inc. (The
Op Games), which is not involved. All artwork here is original.

## Development

Needs Rust, [wasm-pack](https://rustwasm.github.io/wasm-pack/), Node 24 and pnpm.

```bash
(cd flip7-wasm && wasm-pack build --target web --out-dir ../frontend/pkg)
cd frontend && pnpm install && pnpm dev   # http://localhost:5184
```

For online play, start the server beside it. Vite passes `/api` on to port 3102.

```bash
FLIP7_PORT=3102 ADMIN_ADDR=127.0.0.1:9192 STATE_DIR=/tmp/flip7 cargo run -p flip7-server
```

Checks:

```bash
cargo fmt --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
cd frontend && pnpm lint && pnpm test && pnpm build
cargo build --release -p flip7-server && pnpm e2e:online   # two browsers, real server
```

`pnpm e2e` plays through the local app and needs `pnpm preview` running.

## Running it

`docker compose up -d --build` serves everything on http://localhost:8080.

| Variable | Default in the image | |
| --- | --- | --- |
| `FLIP7_PORT` | `8080` | |
| `STATE_DIR` | `/data` | Games and replays (SQLite). Must be writable by UID 65534. Without it nothing outlives the process |
| `FLIP7_BEHIND_PROXY` | `true` | Trust `X-Real-IP` for the limits per address |
| `FLIP7_CORS_ORIGIN` | empty | Another origin that may call the API |
| `ADMIN_ADDR` | `127.0.0.1:9090` | For `game-admin`. Keep it on loopback |
| `RUST_LOG` | `flip7_server=info,tower_http=info` | |
| `ACCOUNTS_INTERNAL_URL`, `ACCOUNTS_PUBLIC_URL`, `ACCOUNTS_GAME_ID`, `ACCOUNTS_CREDENTIAL_FILE` | unset | Optional shared accounts service |

Build arguments: `VITE_ACCOUNTS_URL` for the frontend (the same accounts service),
`ENGINE_BUILD` for the backend (recorded with each game).

`game-admin` in the backend image has the deploy gates: `quiesce [--ttl SECS]`,
`release`, `status`, `drain on|off`, `check-compat` and `export-replays <dir>`.
