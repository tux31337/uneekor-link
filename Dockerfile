FROM rust:1.100.1-bookworm@sha256:e8e9a26557403bec5a37ba8b0c3f57ec0992f984ade7dee820071ab418a86b85 AS builder
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --locked --release -p link-server

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN install -d -m 0700 -o 10001 -g 10001 /data
COPY --from=builder /src/target/release/link-server /usr/local/bin/link-server
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/link-server"]
