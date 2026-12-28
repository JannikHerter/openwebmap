#!/usr/bin/env bash
# Cuts the search files of the offline regions (ADR 0014) out of a search index, several at once,
# away from the serving box: there the cuts read most of the live index, for hours, and push what
# the live search needs out of memory. .github/workflows/offline-search.yml runs it on a runner.
#
#   scripts/data/cut-offline-search.sh <index> <out> [<region> …]
#
# <out> gets <region>.search.sqlite per region (without Wikipedia's texts) and offline-search.json:
# the index they were cut from (its `built`) and each file's box, size and SHA-256. Files that are
# there already are checked and kept: a run that was stopped goes on where it was.
#
# Env: REGION_COUNTRIES ("be lu": the regions of these countries, default: all served ones),
#      GEOCODER_IMAGE (default: built from this checkout), CUT_JOBS (3: one region takes a core and
#      up to 1.3 GB).
set -euo pipefail
(($# >= 2)) || { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 1; }
scripts="$(cd "$(dirname "$0")" && pwd)"
[[ -s $1/meta.json ]] || { echo "no search index in $1" >&2; exit 1; }
index="$(realpath "$1")"
mkdir -p "$2"
out="$(realpath "$2")"
shift 2

# (as build-offline.sh: the regions of the countries we serve)
regions="$(
  # shellcheck source=regions.sh
  source "$scripts/regions.sh"
  awk -F'\t' -v served=" ${COUNTRY_CODES[*]} " -v asked=" $* " '
    /^#/ || !NF { next }
    asked !~ /^ *$/ && !index(asked, " " $1 " ") { next }
    { n = split($4, codes, ","); for (i = 1; i <= n; i++) if (index(served, " " codes[i] " ")) {
        print $1 "\t" $3; next } }' "$scripts/offline-regions.tsv"
)"
[[ -n $regions ]] || { echo "no offline region for ${*:-these countries}" >&2; exit 1; }
for id in "$@"; do
  grep -q "^$id"$'\t' <<<"$regions" || { echo "no such region: $id" >&2; exit 1; }
done

if [[ -z ${GEOCODER_IMAGE:-} ]]; then
  GEOCODER_IMAGE=openwebmap/geocoder:local
  docker build -q -t "$GEOCODER_IMAGE" -f "$scripts/../../infra/geocoder/Dockerfile" "$scripts/../.." >/dev/null
fi

cut_region() { # id box
  local file="$out/$1.search.sqlite" started=$SECONDS
  if [[ ! -s $file ]]; then
    docker run --rm --user "$(id -u):$(id -g)" -v "$index:/index:ro" -v "$out:/out" "$GEOCODER_IMAGE" \
      offline --index /index --bbox "$2" --region "$1" --out "/out/$1.search.sqlite.part" >/dev/null || {
      echo "$1: the cut failed" >&2
      return 1
    }
    python3 -I "$scripts/offline-virtual.py" check-search "$file.part" "$1" "$2" || return 1
    mv "$file.part" "$file"
  fi
  echo "    $1: $(stat -c %s "$file") bytes, $((SECONDS - started)) s"
}
export -f cut_region
export scripts index out GEOCODER_IMAGE

echo "==> $(wc -l <<<"$regions") region(s), ${CUT_JOBS:-3} at a time"
# (one that fails doesn't stop the others: all that is wrong shows in one run)
xargs -P "${CUT_JOBS:-3}" -d '\n' -I{} bash -c 'IFS=$'"'\t'"' read -r id box <<<"$1"; cut_region "$id" "$box"' _ {} <<<"$regions" ||
  { echo "not every region was cut" >&2; exit 1; }

python3 -I "$scripts/offline-search-files.py" list "$index/meta.json" "$out" "$regions"
