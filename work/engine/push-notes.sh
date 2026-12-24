#!/bin/bash
# Puts this project's notes and scripts (no data, no question sets) on the branch t3/engine-notes. Safe to run again.
set -eu
B=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12
R=/home/jannikh/.t3/worktrees/openwebmap/engine-foundation
export GIT_INDEX_FILE=$(mktemp -u)
trap 'rm -f "$GIT_INDEX_FILE"' EXIT
cd "$B"
{ printf '%s\0' board/engine.md board/CONTRACT.md board/engine-search.md board/engine-route-bytes.md
  find work/engine/search work/engine/codec-size work/engine/route-bytes work/engine/env.sh work/engine/host-test.ts work/engine/push-notes.sh -type f \
   \( -name '*.sh' -o -name '*.mjs' -o -name '*.ts' -o -name '*.yml' -o -name '*.py' -o -name '*.patch' -o -name result.txt \) \
   -size -200k -not -path '*/node_modules/*' -not -path '*/dist*/*' -print0
} | while IFS= read -r -d '' f; do
  [ -f "$f" ] && printf '100644 %s\t%s\n' "$(git -C "$R" hash-object -w "$B/$f")" "$f"
done | git -C "$R" update-index --add --index-info
tree=$(git -C "$R" write-tree)
old=$(git -C "$R" rev-parse -q --verify refs/heads/t3/engine-notes || true)
new=$(git -C "$R" commit-tree "$tree" ${old:+-p "$old"} -m "Engine: notes and measuring scripts of Moonshot 1, copied from the PC

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>")
git -C "$R" update-ref refs/heads/t3/engine-notes "$new"
git -C "$R" push -q origin t3/engine-notes
git -C "$R" log -1 --stat --oneline t3/engine-notes | tail -1; echo "$new"
