# Builds the pack tool (release); run in the repo's root. `build.sh all` with the pack writer
# (2 minutes), without it only what reads packs: target-search/ask/release/search-pack (seconds).
exec 9> /home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/engine/search/log/tool.lock; flock 9
W=$(cd "$(dirname "$0")/.." && pwd); source "$W/env.sh"; export CARGO_TARGET_DIR=$W/target-search
cd engine/tools/search-pack
if [ "$1" = all ]; then flags=(); else flags=(--no-default-features --target-dir "$W/target-search/ask"); fi
nice cargo build --release -j2 "${flags[@]}" 2>&1 | grep -E "^(error|warning)|-->|Finished"
exit "${PIPESTATUS[0]}"
