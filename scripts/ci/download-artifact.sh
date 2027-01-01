#!/usr/bin/env bash
# Downloads an artifact of this workflow run and unpacks it, for the large ones of
# region-data.yml: a cut download goes on where it stopped, five tries with a pause in between, and
# only a file with GitHub's own checksum is unpacked. (actions/download-artifact begins from zero
# each time and gave up within 14 minutes: the graph of 2026-12-29, after 7 hours of building.)
#
#   scripts/ci/download-artifact.sh <name or pattern> <folder>
#
# A pattern (quoted, as in bash) takes every artifact it fits, one after the other into the same
# folder. Finding none is an error. Needs room for the archive beside its content, GH_TOKEN and the
# permission actions: read.
set -euo pipefail

pattern=$1 folder=$2
api="repos/$GITHUB_REPOSITORY/actions"
TRIES=5

retry() { # <command …>: for the short questions to GitHub's API
  local n out
  for n in 1 2 3; do
    # (only a good answer is printed: gh prints the server's error message there too)
    out="$(timeout 120 "$@")" && { printf '%s\n' "$out"; return 0; }
    [[ $n == 3 ]] || sleep $((n * 10))
  done
  return 1
}

download() { # <id> <bytes> <sha256> <file>
  local id=$1 bytes=$2 sum=$3 file=$4 try url have http code
  for ((try = 1; try <= TRIES; try++)); do
    [[ $try == 1 ]] || sleep $(((try - 1) * 30))
    # (a new address each time: they are only good for some minutes, enough to begin)
    url="$(curl -sS --max-time 60 -o /dev/null -w '%{redirect_url}' -H @- \
      "${GITHUB_API_URL:-https://api.github.com}/$api/artifacts/$id/zip" <<<"Authorization: Bearer $GH_TOKEN")" || url=""
    if [[ -n $url ]]; then
      # (slower than 100 kB/s for a minute: it hangs)
      code=0
      http="$(curl -sS --fail --connect-timeout 30 --speed-limit 100000 --speed-time 60 -C - -o "$file" -w '%{http_code}' "$url")" || code=$?
    fi
    have="$(stat -c %s "$file" 2>/dev/null || echo 0)"
    # the server doesn't go on in the middle: asking again would end the same way
    if [[ -n $url && $have -gt 0 && $have -lt $bytes && ($code == 33 || $http == 416) ]]; then
      echo "try $try of $TRIES: can't go on at $have bytes, downloading it again" >&2
      rm -f "$file"
      continue
    fi
    if ((have < bytes)); then
      echo "try $try of $TRIES: $have of $bytes bytes" >&2
    elif [[ $have == "$bytes" && $(sha256sum "$file" | cut -d' ' -f1) == "$sum" ]]; then
      return 0
    else
      echo "try $try of $TRIES: the file is damaged, downloading it again" >&2
      rm -f "$file"
    fi
  done
  return 1
}

# (the newest of each name: a job that ran again leaves the one before)
list="$(retry gh api --paginate "$api/runs/$GITHUB_RUN_ID/artifacts?per_page=100" \
  --jq '.artifacts[] | select(.expired | not) | [.id, .size_in_bytes, .name, .digest] | @tsv')" ||
  { echo "::error::GitHub doesn't list this run's artifacts" >&2; exit 1; }
found=0
mkdir -p "$folder"
while IFS=$'\t' read -r id bytes name digest; do
  # shellcheck disable=SC2053 # a pattern
  [[ $name == $pattern ]] || continue
  [[ $digest == sha256:* ]] || { echo "::error::$name has no checksum" >&2; exit 1; }
  found=1
  # beside the folder, so on the disk that has the room, and never taken for its content
  zip="${folder%/}.$id.zip"
  started=$SECONDS
  download "$id" "$bytes" "${digest#sha256:}" "$zip" ||
    { rm -f "$zip"; echo "::error::could not download $name, tried $TRIES times" >&2; exit 1; }
  echo "==> $name: $((bytes / 1000000)) MB in $((SECONDS - started)) s"
  python3 -I -m zipfile -e "$zip" "$folder"
  rm "$zip"
done < <(sort -t $'\t' -k3,3 -k1,1nr <<<"$list" | sort -t $'\t' -k3,3 -u -s)
[[ $found == 1 ]] || { echo "::error::this run has no artifact $pattern" >&2; exit 1; }
