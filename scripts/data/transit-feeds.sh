# shellcheck shell=bash
# Public transport feeds for the region, sourced by import-transit.sh and refresh-transit.sh.
# The timetables are in transit-feeds.jsonl (transit-feeds.py says how to read it, and
# docs/data-sources/transit.md#feeds how to add one).
#
# TRANSIT_FEEDS          "id|url|licence|credit" of each timetable in use. The id becomes the
#                        MOTIS dataset tag (prefix of stop/trip ids in API responses, e.g.
#                        "de_de:05315:11201") and the file data/transit/feeds/<id>.gtfs.zip
# TRANSIT_RT_FEEDS       "id|url|gap" of each realtime feed (GTFS-RT). The transit service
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

# Shared bikes, scooters and cars (GBFS), polled by the transit service (apps/transit) for
# rental legs (import-transit.sh writes them to data/transit/live/gbfs-feeds.json):
#   id | auto-discovery URL | licence | publisher
# From Transitous' feed lists, only feeds with an open licence stated by the publisher:
# MobiData BW (Datenlizenz Deutschland – Namensnennung 2.0), nextbike and Donkey Republic
# (CC0), esel.ac (CC BY 4.0), JCDecaux Villo/Vel'OH (Licence Ouverte). Left out: Lime (own
# terms), Dott, Zeus and De Lijn's Blue-bike (no licence stated).
# shellcheck disable=SC2034 # read by the scripts that source this file
TRANSIT_GBFS_FEEDS=(
  "callabike|https://api.mobidata-bw.de/sharing/gbfs/v3/callabike/gbfs|DL-DE-BY-2.0|MobiData BW"
  "kvv-nextbike|https://api.mobidata-bw.de/sharing/gbfs/v3/nextbike_fg/gbfs|DL-DE-BY-2.0|MobiData BW"
  "frelofreiburg|https://api.mobidata-bw.de/sharing/gbfs/v3/nextbike_df/gbfs|DL-DE-BY-2.0|MobiData BW"
  "lastenvelofreiburg|https://api.mobidata-bw.de/sharing/gbfs/v3/lastenvelo_fr/gbfs|DL-DE-BY-2.0|MobiData BW"
  "einfachmobil|https://api.mobidata-bw.de/sharing/gbfs/v3/nextbike_eh/gbfs|DL-DE-BY-2.0|MobiData BW"
  "vrnnextbike|https://api.mobidata-bw.de/sharing/gbfs/v3/nextbike_vn/gbfs|DL-DE-BY-2.0|MobiData BW"
  "deer|https://api.mobidata-bw.de/sharing/gbfs/v3/deer/gbfs|DL-DE-BY-2.0|MobiData BW"
  "mikar|https://api.mobidata-bw.de/sharing/gbfs/v3/mikar/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtmobilstuttgart|https://api.mobidata-bw.de/sharing/gbfs/v3/stadtmobil_stuttgart/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtmobilkarlsruhe|https://api.mobidata-bw.de/sharing/gbfs/v3/stadtmobil_karlsruhe/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtmobilrheinneckar|https://api.mobidata-bw.de/sharing/gbfs/v3/stadtmobil_rhein-neckar/gbfs|DL-DE-BY-2.0|MobiData BW"
  "naturenergiesharing|https://api.mobidata-bw.de/sharing/gbfs/v3/naturenergie_sharing/gbfs|DL-DE-BY-2.0|MobiData BW"
  "teilautoneckar-alb|https://api.mobidata-bw.de/sharing/gbfs/v3/teilauto_neckar-alb/gbfs|DL-DE-BY-2.0|MobiData BW"
  "teilautobiberach|https://api.mobidata-bw.de/sharing/gbfs/v3/teilauto_biberach/gbfs|DL-DE-BY-2.0|MobiData BW"
  "teilautoschwäbischhall|https://api.mobidata-bw.de/sharing/gbfs/v3/teilauto_schwaebisch_hall/gbfs|DL-DE-BY-2.0|MobiData BW"
  "carsharingrenningen|https://api.mobidata-bw.de/sharing/gbfs/v3/oekostadt_renningen/gbfs|DL-DE-BY-2.0|MobiData BW"
  "diegrüneflotte|https://api.mobidata-bw.de/sharing/gbfs/v3/gruene-flotte_freiburg/gbfs|DL-DE-BY-2.0|MobiData BW"
  "swu2go|https://api.mobidata-bw.de/sharing/gbfs/v3/swu2go/gbfs|DL-DE-BY-2.0|MobiData BW"
  "conficars|https://api.mobidata-bw.de/sharing/gbfs/v3/conficars_ulm/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtwerktauberfranken|https://api.mobidata-bw.de/sharing/gbfs/v3/stadtwerk_tauberfranken/gbfs|DL-DE-BY-2.0|MobiData BW"
  "flinkster|https://api.mobidata-bw.de/sharing/gbfs/v3/flinkster_carsharing/gbfs|DL-DE-BY-2.0|MobiData BW"
  "fordcarsharingautohausalbert|https://api.mobidata-bw.de/sharing/gbfs/v3/ford_carsharing_autohausalbert/gbfs|DL-DE-BY-2.0|MobiData BW"
  "fordcarsharingautohausbaur|https://api.mobidata-bw.de/sharing/gbfs/v3/ford_carsharing_autohausbaur/gbfs|DL-DE-BY-2.0|MobiData BW"
  "einfachunterwegs|https://api.mobidata-bw.de/sharing/gbfs/v3/einfach_unterwegs/gbfs|DL-DE-BY-2.0|MobiData BW"
  "seefahrer|https://api.mobidata-bw.de/sharing/gbfs/v3/seefahrer_ecarsharing/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtwerkewertheim|https://api.mobidata-bw.de/sharing/gbfs/v3/stadtwerke_wertheim/gbfs|DL-DE-BY-2.0|MobiData BW"
  "hertlein|https://api.mobidata-bw.de/sharing/gbfs/v3/hertlein_carsharing/gbfs|DL-DE-BY-2.0|MobiData BW"
  "laratogo|https://api.mobidata-bw.de/sharing/gbfs/v3/lara_to_go/gbfs|DL-DE-BY-2.0|MobiData BW"
  "car-ship|https://api.mobidata-bw.de/sharing/gbfs/v3/car_ship/gbfs|DL-DE-BY-2.0|MobiData BW"
  "dottheidelberg|https://api.mobidata-bw.de/sharing/gbfs/v3/dott_heidelberg/gbfs|DL-DE-BY-2.0|MobiData BW"
  "dottheilbronn|https://api.mobidata-bw.de/sharing/gbfs/v3/dott_heilbronn/gbfs|DL-DE-BY-2.0|MobiData BW"
  "dottstuttgart|https://api.mobidata-bw.de/sharing/gbfs/v3/dott_stuttgart/gbfs|DL-DE-BY-2.0|MobiData BW"
  "dottkaiserslautern|https://api.mobidata-bw.de/sharing/gbfs/v3/dott_kaiserslautern/gbfs|DL-DE-BY-2.0|MobiData BW"
  "alf|https://api.mobidata-bw.de/sharing/gbfs/v3/herrenberg_alf/gbfs|DL-DE-BY-2.0|MobiData BW"
  "fare|https://api.mobidata-bw.de/sharing/gbfs/v3/herrenberg_fare/gbfs|DL-DE-BY-2.0|MobiData BW"
  "gülf|https://api.mobidata-bw.de/sharing/gbfs/v3/herrenberg_guelf/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtradherrenberg|https://api.mobidata-bw.de/sharing/gbfs/v3/herrenberg_stadtrad/gbfs|DL-DE-BY-2.0|MobiData BW"
  "hoppkonstanz|https://api.mobidata-bw.de/sharing/gbfs/v3/hopp_konstanz/gbfs|DL-DE-BY-2.0|MobiData BW"
  "limebw|https://api.mobidata-bw.de/sharing/gbfs/v3/lime_bw/gbfs|DL-DE-BY-2.0|MobiData BW"
  "meinkonrad|https://api.mobidata-bw.de/sharing/gbfs/v3/nextbike_kk/gbfs|DL-DE-BY-2.0|MobiData BW"
  "nextbikenorderstedt|https://api.mobidata-bw.de/sharing/gbfs/v3/nextbike_nn/gbfs|DL-DE-BY-2.0|MobiData BW"
  "boltkarlsruhe|https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_karlsruhe/gbfs|DL-DE-BY-2.0|MobiData BW"
  "boltstuttgart|https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_stuttgart/gbfs|DL-DE-BY-2.0|MobiData BW"
  "boltreutlingentübingen|https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_reutlingen_tuebingen/gbfs|DL-DE-BY-2.0|MobiData BW"
  "donkeybamberg|https://stables.donkey.bike/api/public/gbfs/3.0/Bamberg/gbfs.json|CC0-1.0|Donkey Republic"
  "donkeykiel|https://stables.donkey.bike/api/public/gbfs/3.0/donkey_kiel/gbfs.json|CC0-1.0|Donkey Republic"
  "voigermany|https://api.mobidata-bw.de/sharing/gbfs/v3/voi_de/gbfs|DL-DE-BY-2.0|MobiData BW"
  "yoiofreiburg|https://api.mobidata-bw.de/sharing/gbfs/v3/yoio_freiburg/gbfs|DL-DE-BY-2.0|MobiData BW"
  "zeobruchsal|https://api.mobidata-bw.de/sharing/gbfs/v3/zeo_bruchsal/gbfs|DL-DE-BY-2.0|MobiData BW"
  "mobibikedresden|https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_dx/gbfs.json|CC0-1.0|nextbike"
  "nextbikeleipzig|https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json|CC0-1.0|nextbike"
  "nextbikeberlin|https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bn/gbfs.json|CC0-1.0|nextbike"
  "esel-ac|https://di.esel.ac/gbfs/gbfs.json|CC-BY-4.0|esel.ac Bikesharing e. V."
  "euregiobike|https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_an/gbfs.json|CC0-1.0|nextbike"
  "myradlmunich|https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_ml/gbfs.json|CC0-1.0|nextbike"
  "westbike|https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_gh/gbfs.json|CC0-1.0|nextbike"
  "villo-brussels|https://api.cyclocity.fr/contracts/bruxelles/gbfs/v3/gbfs.json|Licence-Ouverte-Etalab|JCDecaux"
  "veloh|https://api.cyclocity.fr/contracts/luxembourg/gbfs/v3/gbfs.json|Licence-Ouverte-Etalab|JCDecaux"
)
