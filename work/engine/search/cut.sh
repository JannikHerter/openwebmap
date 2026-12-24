# Cuts the search pack into three branches for review, from the work branch t3/moonshot-engine: cut.sh. Runs in the worktree
# engine-static-search and makes the branches anew each time (they are local, or pushed by hand afterwards).
#   t3/search-pack-formats  on #884 + #821: owm-store's linked blocks, the formats of the pack with their writers and tests
#   t3/search-pack-reader   on that: the search on a pack
#   t3/search-pack-writer   on that: tools/search-pack, which builds and measures packs, and tools/search-module (WASM in Node)
set -e
S=$(cd "$(dirname "$0")" && pwd); M=t3/moonshot-engine; P=engine/crates/owm-search
cd /home/jannikh/.t3/worktrees/openwebmap/engine-static-search
[ -z "$(git status --porcelain)" ] || { echo "not clean"; exit 1; }
by=$'\n\nCo-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>'
check() { (set +e; source "$S/../env.sh"; export CARGO_TARGET_DIR=$S/../target-search/review; cd engine; cargo fmt --all --check > /dev/null || echo "$1: not formatted"
  nice cargo test -j2 -p owm-store -p owm-search --all-features 2>&1 | grep -E "^(test result|error|warning)|panicked" -A4 | grep -vE "^--|^$|^ |^running|0 passed"; nice cargo clippy -j2 -p owm-store -p owm-search --all-features --all-targets 2>&1 | grep -E "^(warning|error)" -A5; true); }
git fetch -q origin
git checkout -q -B t3/search-pack-formats t3/search-two-indexes
git merge -q --no-edit origin/t3/engine-directories
git cherry-pick 8c8321463 > /dev/null
for p in store-limits store-limits-2; do git apply --index --3way $S/$p.patch 2> /dev/null; done; git commit -q --amend --no-edit
git checkout $M -- $P/Cargo.toml $P/tests/pack.rs $P/src/pack
git rm -q -f $P/src/pack/request.rs
sed -n '1,/^use std::cell/p' $P/src/pack/mod.rs | sed '$d' | grep -v "^pub mod request" > /tmp/mod.$$
cat >> /tmp/mod.$$ <<'R'
pub const VERSION: u16 = 4;

/// A way to write a word of the query: the word's number, how it is written, whether it may
/// go on.
type Form<'a> = (usize, &'a str, bool);
R
mv /tmp/mod.$$ $P/src/pack/mod.rs
sed -i 's/^pub mod model;$/pub mod model;\npub mod pack;/' $P/src/lib.rs
(cd engine && source "$S/../env.sh" && cargo update -q -p owm-search --offline 2>/dev/null || true)
git add $P engine/Cargo.lock; git commit -q -m "Search: the formats of a static index$by"
echo "== formats"; check formats
git checkout -q -B t3/search-pack-reader
git checkout $M -- $P
git add $P; git commit -q -m "Search: answers from a static index, read by byte ranges$by"
echo "== reader"; check reader; git diff --stat $M -- $P
git checkout -q -B t3/search-pack-writer
git checkout $M -- engine/tools/search-pack engine/tools/search-module
git show t3/engine-static-search:engine/Cargo.toml > engine/Cargo.toml
git add engine/tools engine/Cargo.toml; git commit -q -m "Search pack: built from the server's index, asked and measured$by"
echo "== writer"; (set +e; source "$S/../env.sh"; export CARGO_TARGET_DIR=$S/../target-search/review; cd engine/tools/search-pack; nice cargo test -j2 2>&1 | grep -E "^(test |error|warning)" -A4; nice cargo clippy -j2 --all-targets 2>&1 | tail -3)
for b in formats reader writer; do git log --oneline -1 t3/search-pack-$b; done
for r in "formats t3/search-pack-formats~2" "reader t3/search-pack-formats" "writer t3/search-pack-reader"; do set -- $r; echo "$1"; git diff --shortstat $2 t3/search-pack-$1 -- . ':!*.lock'; done
