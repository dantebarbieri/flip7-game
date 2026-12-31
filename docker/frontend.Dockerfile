# The app, served by nginx, which also passes /api on to the game server.

FROM rust:1-bookworm AS wasm
RUN curl -fsSL https://rustwasm.github.io/wasm-pack/installer/init.sh | sh
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY flip7-core/ flip7-core/
COPY flip7-wasm/ flip7-wasm/
# The workspace needs all its members, but not what is in this one.
COPY flip7-server/Cargo.toml flip7-server/
RUN mkdir -p flip7-server/src/bin \
    && echo 'fn main() {}' | tee flip7-server/src/main.rs > flip7-server/src/bin/game-admin.rs
RUN cd flip7-wasm && wasm-pack build --release --target web --out-dir ../frontend/pkg

FROM node:24-alpine AS app
RUN npm install -g pnpm@12.28.0
WORKDIR /app
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
COPY frontend/vendor/ vendor/
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
COPY --from=wasm /app/frontend/pkg/ pkg/

# Set to anything, such as the address of the shared accounts service, to turn on
# signing in. The app itself looks for accounts on its own host, at /accounts.
ARG VITE_ACCOUNTS_URL=""
ENV VITE_ACCOUNTS_URL=$VITE_ACCOUNTS_URL
# Where the app will live, such as https://games.example/flip7, for link previews.
ARG PUBLIC_URL=""
ENV PUBLIC_URL=$PUBLIC_URL
RUN pnpm build

FROM nginx:1.30-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
RUN rm -rf /usr/share/nginx/html/*
COPY --from=app /app/dist/ /usr/share/nginx/html/
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget --quiet --spider http://127.0.0.1/ || exit 1
