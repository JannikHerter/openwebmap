#!/bin/bash
# test.sh: fmt, tests and clippy of both crates
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules
export CARGO_TARGET_DIR=$W/target CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
cd /home/jannikh/.t3/worktrees/openwebmap/t3-address-rules-from-s-38dac8bc1eb2f19b/engine
cargo fmt -p owm-address -p address-lab
cargo test --release -j2 -p owm-address -p address-lab 2>&1 | grep -E '^(error|test result|warning: unused)|FAILED|panicked|^  *(left|right)|^ *--> ' -A3
cargo clippy --release -j2 --all-targets -p owm-address -p address-lab 2>&1 | grep -E '^(warning|error)' -A8 | head -40
