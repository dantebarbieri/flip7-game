# Flip 7

A browser version of the press-your-luck card game Flip 7, with bots and a
strategy simulator. In development: local play against people and nine bots, saves,
replays, an interactive rules page and a simulator work. Online play does not exist
yet. See [docs/design.md](docs/design.md).

This is an unofficial fan project. Flip 7 is a trademark of USAopoly, Inc. (The
Op Games), which is not involved. All artwork here is original.

```bash
cargo test
(cd flip7-wasm && wasm-pack build --target web --out-dir ../frontend/pkg)
cd frontend && pnpm install && pnpm dev   # http://localhost:5184
```
