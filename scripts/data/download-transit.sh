#!/usr/bin/env bash
# Downloads the public transport timetables (GTFS) of the region (scripts/data/transit-feeds.jsonl)
# into data/transit/feeds/<id>.gtfs.zip. Then run scripts/data/import-transit.sh.
#
#   scripts/data/download-transit.sh          all feeds
#   scripts/data/download-transit.sh nl lu    only these feeds
#
# Several at once, at most two per server. A feed is only downloaded again when the server has a
# newer file, so running this daily is cheap (~1.1–1.3 GB for DE + NL + LU + CH: DELFI alone is
# ~590 MB, the Swiss feed 130–350 MB: in December 2026 the new year's first file had 130 MB, the
# old year's last 346 MB). A new file replaces the old one only if it is complete, hasn't
# expired and its trips haven't collapsed or gone on several days (then the old one is kept for a week
# at most); otherwise the old one is kept and the feed counts as failed. What failed, and whether somebody should look: `transit-feeds.py report`
# (docs/data-sources/transit.md#feeds; the environment is described in transit-feeds.py).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$ROOT/data/transit/feeds"
source "$ROOT/scripts/data/transit-lock.sh"
transit_lock "$ROOT/data/transit" 7200 || exit 1
python3 -I "$ROOT/scripts/data/transit-feeds.py" download "$@"
