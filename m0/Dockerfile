# Build the release binary, then ship only the binary in a slim runtime image.
FROM rust:1-slim-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
# Build the dependency graph first so source edits do not recompile every crate.
RUN mkdir -p src && printf 'fn main() {}' > src/main.rs && printf '' > src/lib.rs \
    && cargo build --release --locked
COPY src ./src
COPY web ./web
RUN touch src/main.rs src/lib.rs && cargo build --release --locked

FROM debian:bookworm-slim AS runtime
RUN useradd --create-home --uid 10001 wave
WORKDIR /app
COPY --from=build /app/target/release/commonwave-m0 /usr/local/bin/commonwave
# Hosting platforms set PORT; BIND must leave loopback to accept their traffic.
ENV BIND=0.0.0.0 \
    PORT=3000
USER wave
EXPOSE 3000
CMD ["commonwave"]
