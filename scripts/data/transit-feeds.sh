# Public transport feeds for the region (sourced by download-transit.sh and import-transit.sh).
# Only feeds that need NO registration, API key or signed licence agreement are listed here;
# the others are documented in docs/data-sources/transit.md ("Not included").
#
# One line per static GTFS feed:  id | download URL | licence | publisher
# The id becomes the MOTIS dataset tag (prefix of stop/trip ids in API responses, e.g.
# "de_de:05315:11201") and the file name data/transit/feeds/<id>.gtfs.zip.
# A URL starting with "data.public.lu:" is a data.public.lu dataset slug: the newest
# resource of that dataset is downloaded.
TRANSIT_FEEDS=(
  # Germany: DELFI e.V. nationwide timetable (all public transport incl. DB long-distance)
  "de|https://www.opendata-oepnv.de/ht/de/datensaetze/sharing?tx_vrrkit_view%5Bsharing%5D=eyJkYXRhc2V0IjoiZGV1dHNjaGxhbmR3ZWl0ZS1zb2xsZmFocnBsYW5kYXRlbi1ndGZzIn0|CC-BY-4.0|DELFI e.V."
  # Netherlands: OpenOV (all Dutch public transport incl. NS and cross-border trains)
  "nl|https://gtfs.openov.nl/gtfs-rt/gtfs-openov-nl.zip|CC0-1.0|OpenOV"
  # Luxembourg: Administration des transports publics (all buses, CFL trains, Luxtram)
  "lu|data.public.lu:horaires-et-arrets-des-transport-publics-gtfs|CC-BY-4.0|Administration des transports publics (ATP)"
)

# Realtime (GTFS-RT), fetched by the MOTIS server every minute:  feed id | URL | licence
# Set TRANSIT_RT=0 when importing to leave realtime out.
TRANSIT_RT_FEEDS=(
  "nl|https://gtfs.openov.nl/gtfs-rt/tripUpdates.pb|CC0-1.0"
  "nl|https://gtfs.openov.nl/gtfs-rt/trainUpdates.pb|CC0-1.0"
  "nl|https://gtfs.openov.nl/gtfs-rt/alerts.pb|CC0-1.0"
  # DELFI's GTFS-RT is only published on Mobilithek (registration). This is a public mirror
  # run by a community member for Transitous; matches the DELFI static feed.
  "de|https://stc.traines.eu/mirror/german-delfi-gtfs-rt/latest.original.gtfs-sa.pbf|CC-BY-SA-4.0"
)
