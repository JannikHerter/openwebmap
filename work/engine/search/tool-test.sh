# The writer's own tests: a pack of the geocoder's small fixture against the server's answers. From the repo's root.
W=$(cd "$(dirname "$0")/.." && pwd); source "$W/env.sh"; export CARGO_TARGET_DIR=$W/target-search CARGO_BUILD_JOBS=1
(cd engine/tools/search-pack && nice cargo test 2>&1 | grep -vE "^\s*(Compiling|[0-9.]+ s )" | cut -c1-${WIDTH:-900} | tail -${LINES_:-25})
