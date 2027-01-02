#!/bin/sh
# Builds the templates into target/wasm. The tests load these files, and tools/live publishes these files.
set -eu
cd "$(dirname "$0")/.."
# Panic messages carry source paths. Map them, so the public binary names no local directory and builds the same anywhere.
sep=$(printf '\037')
cargo_home=${CARGO_HOME:-$HOME/.cargo}
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$HOME=/home${sep}--remap-path-prefix=$cargo_home=/cargo${sep}--remap-path-prefix=$PWD=/src"
export CARGO_TARGET_DIR="$PWD/target/wasm"
cargo build --quiet --locked --release --target wasm32-unknown-unknown \
    -p firstcall_sponsor -p partner_chips -p hostile_partner -p request_card_companion
if strings -a target/wasm/wasm32-unknown-unknown/release/*.wasm | grep -F "$HOME"; then
    echo "a local path is still in a template binary" >&2
    exit 1
fi
