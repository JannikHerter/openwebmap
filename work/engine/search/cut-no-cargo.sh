# Cuts the search pack into three branches for review, from the work branch t3/moonshot-engine: cut.sh. Runs in the worktree
# engine-static-search and makes the branches anew each time (they are local, or pushed by hand afterwards).
#   t3/search-pack-formats  on #884 + #821: owm-store's linked blocks, the formats of the pack with their writers and tests
#   t3/search-pack-reader   on that: the search on a pack
#   t3/search-pack-writer   on that: tools/search-pack, which builds and measures packs, and tools/search-module (WASM in Node)
set -e
S=$(cd "$(dirname "$0")" && pwd); M=origin/t3/moonshot-engine; P=engine/crates/owm-search
cd "${CUT:?a clean worktree for the cut}"
[ -z "$(git status --porcelain)" ] || { echo "not clean"; exit 1; }
by=$'\n\nCo-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>'
[ -n "$FETCHED" ] || git fetch -q origin
# (the same content gives the same commits: a branch that hasn't changed isn't built again)
export GIT_AUTHOR_DATE='2026-12-24T22:00:00+01:00' GIT_COMMITTER_DATE='2026-12-24T22:00:00+01:00'
git checkout -q -B t3/search-pack-formats origin/t3/search-two-indexes
# (#821 as it was before it moved to a newer main: the same code, and main's changes stay out of the pull request's diff.
# Once #884 is on a newer main: DIRECTORIES=origin/t3/engine-directories)
git merge -q --no-edit -m "Merge #821, the smaller directories of packs" "${DIRECTORIES:-152a2d912}"
git cherry-pick 8c8321463 > /dev/null
for p in store-limits store-limits-2; do git apply --index --3way $S/$p.patch; done; git commit -q --amend --no-edit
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
# (no cargo here: the lock file is right as long as owm-search's dependencies stay as they are, CI runs with --locked)
git add $P engine/Cargo.lock; git commit -q -m "Search: the formats of a static index$by"
git checkout -q -B t3/search-pack-reader
git checkout $M -- $P
git add $P; git commit -q -m "Search: answers from a static index, read by byte ranges$by"
git diff --stat $M -- $P  # nothing
git checkout -q -B t3/search-pack-writer
git checkout $M -- engine/tools/search-pack engine/tools/search-module
sed -i 's|^members = \["crates/\*"\]$|&\n# (it needs the geocoder and its tantivy, and has its own lock file)\nexclude = ["tools/search-pack"]|' engine/Cargo.toml
git add engine/tools engine/Cargo.toml; git commit -q -m "Search pack: built from the server's index, asked and measured$by"
for b in formats reader writer; do git log --oneline -1 t3/search-pack-$b; done
for r in "formats t3/search-pack-formats~2" "reader t3/search-pack-formats" "writer t3/search-pack-reader"; do set -- $r; echo "$1"; git diff --shortstat $2 t3/search-pack-$1 -- . ':!*.lock'; done
