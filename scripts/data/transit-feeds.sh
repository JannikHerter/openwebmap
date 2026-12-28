# shellcheck shell=bash
# Public transport feeds for the region, sourced by import-transit.sh and refresh-transit.sh.
# The timetables are in transit-feeds.jsonl (transit-feeds.py says how to read it, and
# docs/data-sources/transit.md#feeds how to add one).
#
# TRANSIT_FEEDS          "id|url|licence|credit" of each timetable in use. The id becomes the
#                        MOTIS dataset tag (prefix of stop/trip ids in API responses, e.g.
#                        "de_de:05315:11201") and the file data/transit/feeds/<id>.gtfs.zip
# TRANSIT_RT_FEEDS       "id|url|gap[|adapter]" of each realtime feed (GTFS-RT). The transit service
#                        fetches them (one at a time per publisher, apps/transit/src/realtime.ts;
#                        gap: seconds between two requests, empty for its default) and MOTIS
#                        reads them from it every minute. TRANSIT_RT=0 when importing leaves
#                        realtime out.
# TRANSIT_PREPARE        "id|option|value": options of transit-prepare-feed.py for a feed
#                        (operators to leave out, the class of its trains)
# TRANSIT_KEEP           the ids of the countries' main files (`required`): of a trip in two files
#                        their copy stays (transit-motis/README.md#the-same-train-in-two-feeds)
TRANSIT_FEEDS=() TRANSIT_RT_FEEDS=() TRANSIT_PREPARE=() TRANSIT_KEEP=()
transit_feeds() {
  local lines kind rest
  lines="$(python3 -I "$(dirname "${BASH_SOURCE[0]}")/transit-feeds.py" shell)" || return 1
  while read -r kind rest; do
    case "$kind" in
      feed) TRANSIT_FEEDS+=("$rest") ;;
      rt) TRANSIT_RT_FEEDS+=("$rest") ;;
      prepare) TRANSIT_PREPARE+=("$rest") ;;
      keep) TRANSIT_KEEP+=("$rest") ;;
    esac
  done <<<"$lines"
}
transit_feeds || { echo "cannot read the list of public transport feeds" >&2; exit 1; }
unset -f transit_feeds

# Shared bikes, scooters and cars (GBFS), polled by the transit service (apps/transit) for rental
# legs: "id|url|licence|publisher" of each system in sharing-feeds.jsonl (sharing-feeds.py says
# how to read it). import-transit.sh writes them to data/transit/live/gbfs-feeds.json.
TRANSIT_GBFS_FEEDS=()
transit_sharing="$(python3 -I "$(dirname "${BASH_SOURCE[0]}")/sharing-feeds.py" shell)" ||
  { echo "cannot read the list of sharing systems" >&2; exit 1; }
# shellcheck disable=SC2034 # read by the scripts that source this file
[[ -z $transit_sharing ]] || mapfile -t TRANSIT_GBFS_FEEDS <<<"$transit_sharing"
unset transit_sharing
