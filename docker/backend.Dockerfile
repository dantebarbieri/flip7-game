# The game server and its `game-admin` tool.

FROM rust:1-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY flip7-core/ flip7-core/
COPY flip7-server/ flip7-server/
# The workspace needs all its members, but not what is in this one.
COPY flip7-wasm/Cargo.toml flip7-wasm/
RUN mkdir flip7-wasm/src && touch flip7-wasm/src/lib.rs

# Recorded with every game. Leave it at the default, the crate's version: the bots'
# ratings are only accepted for the build they were measured with.
ARG ENGINE_BUILD=""
RUN FLIP7_ENGINE_BUILD="$ENGINE_BUILD" cargo build --release --locked --package flip7-server

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o 65534 -g 65534 /data
COPY --from=build /app/target/release/flip7-server /app/target/release/game-admin /usr/local/bin/

ENV FLIP7_PORT=8080 \
    FLIP7_CORS_ORIGIN="" \
    FLIP7_BEHIND_PROXY=true \
    STATE_DIR=/data \
    RUST_LOG=flip7_server=info,tower_http=info

# Games in progress and replays of finished ones. The only place it writes to.
VOLUME /data
USER 65534:65534
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD timeout 3 bash -c 'cat < /dev/null > "/dev/tcp/127.0.0.1/${FLIP7_PORT:-8080}"' || exit 1

CMD ["flip7-server"]
