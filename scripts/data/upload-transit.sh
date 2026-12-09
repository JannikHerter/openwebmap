#!/usr/bin/env bash
# Sends a finished MOTIS import (data/transit/build/data, from `import-transit.sh build`) to
# a serving box that refreshes its timetables from uploads (TRANSIT_REFRESH=upload,
# docs/hosting.md#updating-data). The daily GitHub Actions run
# (.github/workflows/transit-import.yml) uses it; any other machine with the key can too.
#
#   scripts/data/upload-transit.sh <user@host> <key> <known_hosts>
#
# The key is meant to be restricted on the box to rsync into data/transit/upload only
# (restrict,command="rrsync -wo …"): paths here are relative to that directory. It sends
# data/ first, then manifest.sha256 (every file's SHA-256). The manifest arriving is what
# makes the box swap the upload in (owm-transit-upload.path), after checking every file
# against it; a cut transfer leaves no new manifest, so nothing happens.
#
# Environment: UPLOAD_SOURCE (written to the upload's .built-by, e.g. the CI run's URL);
# for tests UPLOAD_SSH (the ssh command, default ssh)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[[ $# == 3 ]] || { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 1; }
TARGET=$1 KEY=$2 KNOWN_HOSTS=$3
B="$ROOT/data/transit/build/data"
[[ -f $B/.import-done ]] || { echo "no finished import in $B (import-transit.sh build)" >&2; exit 1; }

echo "${UPLOAD_SOURCE:-$(hostname)} $(date -Is)" >"$B/.built-by"
manifest="$ROOT/data/transit/build/manifest.sha256"
(cd "$B" && find . -type f -print0 | sort -z | xargs -0 sha256sum) >"$manifest"
echo "==> $(wc -l <"$manifest") files, $(du -sh "$B" | cut -f1), import of $(cat "$B/.import-done")"

ssh_cmd="${UPLOAD_SSH:-ssh} -i $(printf '%q' "$KEY") -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes"
ssh_cmd+=" -o UserKnownHostsFile=$(printf '%q' "$KNOWN_HOSTS") -o ServerAliveInterval=30"
# (the box's copy from yesterday is the basis: only changed blocks travel)
rsync -a --delete --delay-updates --info=stats1 -e "$ssh_cmd" "$B/" "$TARGET:data/"
rsync -a -e "$ssh_cmd" "$manifest" "$TARGET:manifest.sha256"
echo "==> uploaded to $TARGET"
