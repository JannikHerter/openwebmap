# Public transport feeds for the region (sourced by download-transit.sh and import-transit.sh).
# Only feeds that need NO registration, API key or signed licence agreement are listed here;
# the others are documented in docs/data-sources/transit.md ("Not included").
#
# One line per static GTFS feed:  id | download URL | licence | publisher
# The id becomes the MOTIS dataset tag (prefix of stop/trip ids in API responses, e.g.
# "de_de:05315:11201") and the file name data/transit/feeds/<id>.gtfs.zip.
# A URL starting with "data.public.lu:" is a data.public.lu dataset slug: the newest
# resource of that dataset is downloaded. "opentransportdata.swiss:<dataset>" names a Swiss
# dataset with "{year}" for the timetable year that runs today (download-transit.sh).
TRANSIT_FEEDS=(
  # Germany: DELFI e.V. nationwide timetable (all public transport incl. DB long-distance)
  "de|https://www.opendata-oepnv.de/ht/de/datensaetze/sharing?tx_vrrkit_view%5Bsharing%5D=eyJkYXRhc2V0IjoiZGV1dHNjaGxhbmR3ZWl0ZS1zb2xsZmFocnBsYW5kYXRlbi1ndGZzIn0|CC-BY-4.0|DELFI e.V."
  # Netherlands: OpenOV (all Dutch public transport incl. NS and cross-border trains)
  "nl|https://gtfs.openov.nl/gtfs-rt/gtfs-openov-nl.zip|CC0-1.0|OpenOV"
  # Luxembourg: Administration des transports publics (all buses, CFL trains, Luxtram)
  "lu|data.public.lu:horaires-et-arrets-des-transport-publics-gtfs|CC-BY-4.0|Administration des transports publics (ATP)"
  # Switzerland and Liechtenstein: the national timetable (SBB for the Federal Office of
  # Transport, all operators, LIEmobil's buses too). One file per timetable year; terms
  # "Commercial Allowed / Reference Not Required" (opentransportdata.swiss terms of use)
  "ch|opentransportdata.swiss:timetable-{year}-gtfs2020|opentransportdata.swiss|opentransportdata.swiss (SBB, BAV/OFT)"
)

# Realtime (GTFS-RT):  feed id | URL | licence. The transit service fetches them (one at a time
# per publisher, apps/transit/src/realtime.ts) and MOTIS reads them from it every minute.
# Set TRANSIT_RT=0 when importing to leave realtime out.
TRANSIT_RT_FEEDS=(
  "nl|https://gtfs.openov.nl/gtfs-rt/tripUpdates.pb|CC0-1.0"
  "nl|https://gtfs.openov.nl/gtfs-rt/trainUpdates.pb|CC0-1.0"
  "nl|https://gtfs.openov.nl/gtfs-rt/alerts.pb|CC0-1.0"
  # DELFI's GTFS-RT is only published on Mobilithek (registration). This is a public mirror
  # run by a community member for Transitous; matches the DELFI static feed.
  "de|https://stc.traines.eu/mirror/german-delfi-gtfs-rt/latest.original.gtfs-sa.pbf|CC-BY-SA-4.0"
)

# Shared bikes, scooters and cars (GBFS), polled by the transit service (apps/transit) for
# rental legs (import-transit.sh writes them to data/transit/live/gbfs-feeds.json):
#   id | auto-discovery URL | licence | publisher
# From Transitous' feed lists, only feeds with an open licence stated by the publisher:
# MobiData BW (Datenlizenz Deutschland – Namensnennung 2.0), nextbike and Donkey Republic
# (CC0), esel.ac (CC BY 4.0), JCDecaux Villo/Vel'OH (Licence Ouverte). Left out: Lime (own
# terms), Dott, Zeus and De Lijn's Blue-bike (no licence stated).
TRANSIT_GBFS_FEEDS=(
  "regioradstuttgart|https://api.mobidata-bw.de/sharing/gbfs/v3/regiorad_stuttgart/gbfs|DL-DE-BY-2.0|MobiData BW"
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
  "fordcarsharingautohausbölz|https://api.mobidata-bw.de/sharing/gbfs/v3/ford_carsharing_autohausboelz/gbfs|DL-DE-BY-2.0|MobiData BW"
  "einfachunterwegs|https://api.mobidata-bw.de/sharing/gbfs/v3/einfach_unterwegs/gbfs|DL-DE-BY-2.0|MobiData BW"
  "seefahrer|https://api.mobidata-bw.de/sharing/gbfs/v3/seefahrer_ecarsharing/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stadtwerkewertheim|https://api.mobidata-bw.de/sharing/gbfs/v3/stadtwerke_wertheim/gbfs|DL-DE-BY-2.0|MobiData BW"
  "hertlein|https://api.mobidata-bw.de/sharing/gbfs/v3/hertlein_carsharing/gbfs|DL-DE-BY-2.0|MobiData BW"
  "laratogo|https://api.mobidata-bw.de/sharing/gbfs/v3/lara_to_go/gbfs|DL-DE-BY-2.0|MobiData BW"
  "car-ship|https://api.mobidata-bw.de/sharing/gbfs/v3/car_ship/gbfs|DL-DE-BY-2.0|MobiData BW"
  "stella|https://api.mobidata-bw.de/sharing/gbfs/v3/stella/gbfs|DL-DE-BY-2.0|MobiData BW"
  "frank-e|https://api.mobidata-bw.de/sharing/gbfs/v3/freibe/gbfs|DL-DE-BY-2.0|MobiData BW"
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
