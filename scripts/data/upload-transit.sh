#!/usr/bin/env bash
# Sends a finished MOTIS import (data/transit/build/data, from `import-transit.sh build`) to
# a serving box that refreshes its timetables from uploads (TRANSIT_REFRESH=upload,
# docs/hosting.md#updating-data). The daily GitHub Actions run
# (.github/workflows/transit-import.yml) uses it; any other machine with the key can too.
#
#   scripts/data/upload-transit.sh <user@host> <key> <known_hosts>
#
# The key is meant to be restricted on the box to rsync into data/transit/upload only
# (restrict,command="rrsync -wo -munge …"): paths here are relative to that directory. It sends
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
# (the box makes the same from its copy and compares the two byte for byte: same order, C locale)
(cd "$B" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0r sha256sum) >"$manifest"
echo "==> $(wc -l <"$manifest") files, $(du -sh "$B" | cut -f1), import of $(cat "$B/.import-done")"

ssh_cmd="${UPLOAD_SSH:-ssh} -i $(printf '%q' "$KEY") -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes"
ssh_cmd+=" -o UserKnownHostsFile=$(printf '%q' "$KNOWN_HOSTS") -o ServerAliveInterval=30"
# (compressed: the box deletes an upload once it is live, and all of it packed is smaller than
# the changed parts of an unpacked one, 0.40 against 0.86 GB. No --delay-updates: its temporary
# directory survives --delete and would fail the box's file list check; the manifest makes the
# upload complete, not the renames. --delete removes what a cut transfer left.)
rsync -az --delete --info=stats1 -e "$ssh_cmd" "$B/" "$TARGET:data/"
# into the directory, not onto the file name: rrsync before rsync 3.5.2 can't replace an
# existing destination file given by name (a manifest the box hasn't taken yet)
rsync -a -e "$ssh_cmd" "$manifest" "$TARGET:./"
echo "==> uploaded to $TARGET"
