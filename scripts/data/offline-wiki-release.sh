#!/usr/bin/env bash
# Wikipedia's texts for the offline regions between two runs of .github/workflows/offline-search.yml:
# one file in the release offline-wiki-texts. Needs gh (GH_TOKEN, GH_REPO), jq, zstd and python3.
#
#   scripts/data/offline-wiki-release.sh get <cache>   the texts of the release and of the files
#                                                      <cache's folder>/parts (artifacts), merged
#   scripts/data/offline-wiki-release.sh put <cache>   into the release, as its only file (after a
#                                                      get: refused if the release has changed since)
set -euo pipefail
scripts="$(cd "$(dirname "$0")" && pwd)"
release=offline-wiki-texts
(($# == 2)) || { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 1; }
cache=$2

# its files, the newest first. Fails when GitHub doesn't answer: "no release" would lose all texts
assets() {
  local answer
  if answer="$(gh api "repos/$GH_REPO/releases/tags/$release" 2>&1)"; then
    jq -r '[.assets[] | select(.state == "uploaded" and (.name | endswith(".sqlite.zst")))]
      | sort_by(.created_at) | reverse | .[].name' <<<"$answer"
  elif [[ $answer == *"HTTP 404"* ]]; then
    return 4
  else
    echo "GitHub doesn't say what $release has: $answer" >&2
    return 1
  fi
}

case $1 in
  get)
    folder="$(dirname "$cache")"
    mkdir -p "$folder/parts/release"
    code=0
    names="$(assets)" || code=$?
    head -n 1 <<<"$names" >"$cache.from"
    if [[ $code == 4 ]]; then
      echo "::notice::no release $release yet: asks for all texts, which takes days"
    elif [[ $code != 0 ]]; then
      exit 1
    else
      [[ -n $names ]] || { echo "::error::$release has no file: put the newest one back (artifacts wiki-texts-… of the last run)"; exit 1; }
      gh release download "$release" --pattern "$(head -n 1 <<<"$names")" --dir "$folder/parts/release" --clobber
    fi
    parts=()
    for part in "$folder"/parts/*.zst "$folder"/parts/*/*.zst; do
      [[ -e $part ]] || continue
      zstd -dqf --rm "$part"
      parts+=("${part%.zst}")
    done
    ((${#parts[@]})) || exit 0
    python3 -I "$scripts/offline-search-files.py" merge "$cache" "${parts[@]}"
    rm -rf "$folder/parts"
    ;;
  put)
    code=0
    old="$(assets)" || code=$?
    [[ $code == 0 || $code == 4 ]] || exit 1
    # (the texts of a file that get didn't see would go with it)
    [[ $(head -n 1 <<<"$old") == "$(cat "$cache.from" 2>/dev/null)" ]] ||
      { echo "::error::$release has another file than before: its texts aren't in $cache. Run this again" >&2; exit 1; }
    # (a name of its own: the old file goes only once the new one is there)
    name="cache-$(date -u +%Y%m%dT%H%M%S).sqlite.zst"
    zstd -qf -T0 -10 "$cache" -o "$(dirname "$cache")/$name"
    if [[ $code == 4 ]]; then
      gh release create "$release" "$(dirname "$cache")/$name" --prerelease --latest=false \
        --title "Wikipedia texts for the offline regions" --notes-file "$scripts/offline-wiki-release-notes.md"
    else
      gh release upload "$release" "$(dirname "$cache")/$name"
    fi
    while read -r file; do
      [[ -z $file ]] || gh release delete-asset "$release" "$file" --yes
    done <<<"$old"
    ;;
  *) echo "unknown command: $1" >&2; exit 1 ;;
esac
