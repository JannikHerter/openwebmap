# Places inside a venue ("At this place")

The place card of a mall, station, airport, museum and similar venues lists the shops,
cafés and services inside it with their floor and whether they're open, all of them by floor
behind "View all", each floor linked to the indoor map (web `place/AtThisPlace.tsx`, Android
`ui/AtThisPlaceUi.kt`). Like Google Maps' "At this place", from OpenStreetMap only.

## How the places are found

1. **Outlines.** `scripts/data/build-venues.sh` (~4 min, a step of `update-region.sh`) filters
   the region's extract for areas tagged `shop=mall|department_store`,
   `building=train_station`, `public_transport=station`, `railway=station`,
   `aeroway=terminal|aerodrome`, `tourism=museum|zoo|theme_park`,
   `amenity=hospital|university|exhibition_centre|conference_centre`, `leisure=stadium` and
   writes their polygons to `data/geocoder/venues.geojsonl` (osmium export; ~24k venues,
   19 MB for DE+NL+BE+LU). The geocoder reads it on start (`--venues`, default next to the
   index) and is restarted by the script. Licence: ODbL, © OpenStreetMap contributors.
2. **Which venue.** `/inside?lat&lon&osm=W123&osm_key&osm_value` takes the place's own outline
   when it has one. A station is usually a node (`railway=station`) next to its building, so
   for a node the smallest outline of the same kind around its point is taken (any station
   outline for a station, a terminal for an airport, else the same key=value: a museum node on
   a university campus isn't the campus, a department store node isn't the mall); a station node
   over the tracks, between its buildings (Köln Hbf), takes the station buildings within
   ~90 m. Station buildings that touch (within ~30 m) form one station (München Hbf is six
   ways); an airport stands for its terminals.
3. **What's inside.** The geocoder's own documents whose point lies in the outline(s), read
   from its reverse grid: named places with key `shop`, `amenity`, `tourism`, `leisure`,
   `craft`, `office`, `healthcare`, `club`, `historic`, without what isn't a destination
   (parking, taxi, bus station, vending machines, benches, information boards, parks…) and without the venue
   itself. Most important first (Nominatim importance), facilities (toilets, lockers, ATMs,
   offices) after the rest, at most 200. Floor = OSM `level`
   (already one of the index's extra tags); `0;1` is listed under the lowest.

The dumps' own polygons (Photon dumps carry `geometry`) were the first idea, but they only
have named objects: the main buildings of Frankfurt, München and Köln Hbf are unnamed
`building=train_station` ways (checked in the OSM extract).

## Coverage (OSM, 2026-11 extract, measured 2026-12-06)

What `/inside` lists (named places in the outline; at most 200), how many have `level`, and
the time the geocoder took (warm):

| Venue | Venue found | Places | with level | ms |
|---|---|---|---|---|
| Mall of Berlin | the mall's outline | 160 | 152 | 5 |
| Hoog Catharijne, Utrecht | the mall's outline | 155 | 126 | 13 |
| Leipzig Hbf (station node) | 3 station buildings | 141 | 137 | 9 |
| Alexa, Berlin | the mall's outline | 95 | 75 | 3 |
| Amsterdam Centraal (station node) | 3 station buildings | 71 | 46 | 9 |
| Frankfurt Hbf (station node) | its unnamed building | 44 | 33 | 9 |
| Bruxelles-Central (station node) | 3 station buildings | 37 | 29 | 4 |
| Köln Hbf (node over the tracks) | 4 station buildings near it | 23 | 17 | 3 |
| München Hbf (station node) | 6 station buildings | 13 | 13 | 10 |
| Rijksmuseum | the museum's outline | 9 | 1 | 11 |
| Deutsches Museum | the museum's outline | 6 | 3 | 4 |
| Frankfurt Airport | 20 terminals | 200 (limit) | 137 | 23 |
| Rotterdam Centraal (station node) | none: no station outline in OSM | 0 | 0 | 1 |

Big malls and main stations are well mapped, usually with `level` on 80–95 % of the shops.
Museums are thin (their café and shop at most). Coverage is OSM's: what's missing there is
missing here; the card's "Edit on OpenStreetMap" is the way to add it.

## Limits

- `addr:floor` and `level:ref` (the floor's name, "UG", "Mezzanine") aren't in the Photon
  dumps; only the numeric `level` is shown.
- Places mapped only as indoor rooms (`indoor=room` with a name, no shop tag) aren't in the
  search index and so not listed (they are on the indoor map).
- Offline (the Android app's region index) there are no outlines: no section.
- A station node with no station outline within ~90 m lists nothing (Rotterdam Centraal in
  2026-11); mapping the station building in OSM fixes it.
- A station building that is mainly a mall (`building=train_station` + `shop=mall`, Berlin-
  Lichtenberg in 2026-12) is the mall's venue, not its station node's.
- München Hbf's main hall is being rebuilt: few shops mapped there for now.
