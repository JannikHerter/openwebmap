#!/bin/bash
# builds the lab (2 cores) and runs it: run.sh <arguments>
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules
export CARGO_TARGET_DIR=$W/target CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
cd /home/jannikh/.t3/worktrees/openwebmap/t3-address-rules-from-s-38dac8bc1eb2f19b/engine
cargo build --release -p address-lab -j2 2>&1 | grep -E -A12 '^(warning|error)' | head -${LINES_MAX:-60}
[ ${PIPESTATUS[0]} = 0 ] || exit 1
exec $CARGO_TARGET_DIR/release/address-lab "$@"
