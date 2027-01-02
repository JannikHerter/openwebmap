# Our own map layers (hiking, cycling, junctions, indoor, extra POIs, place outlines, public transport)

`scripts/data/build-overlays.sh` builds `data/tiles/overlays.pmtiles` from the region's OSM
extract (`data/valhalla/region.osm.pbf`) in the `infra/datatools` image (osmium, GDAL,
tippecanoe); it takes about 5 minutes and is served at `/tiles/overlays.pmtiles` like the
basemap. Licence: © OpenStreetMap contributors, ODbL.

**One small extract for all layers.** The layer scripts don't read the region's extract
themselves but `data/layers/layers.osm.pbf`, which has only what any of them asks for
(`LAYER_FILTERS` in `scripts/data/filter-layer.sh`, about a tenth of the region's; made once
per extract by whichever script comes first). A new tag in a layer's filter has to go into
that list too, `scripts/data/test/filter-layer.test.ts` fails otherwise. It can also be made
country by country (`download.sh layers`, then `layers-merge`), so no machine needs the whole
region's extract. And `build-overlays.sh <part …>` builds single layers, `join` puts them
together.

| Layer | Content | Zooms |
|---|---|---|
| `routes` | Route relations `route=hiking/foot/bicycle/mtb` as multilinestrings with `name`, `ref`, `network`, `osmc:symbol`, `colour` | by network: international/national from z5–6, regional from z8, local from z10 (`overlay-zooms.ts`) |
| `indoor` | `indoor=room/corridor/area/level` polygons and lines with `name`, `ref`, `level` | z15, overzoomed beyond |
| `junctions` | Numbered junctions of the cycling and walking node networks (fietsknooppunten, wandelknooppunten, Knotenpunkte): nodes with `rcn_ref` / `rwn_ref`, as points with `network` (`cycling`/`hiking`) and `ref` | z11–15 |
| `pois` | The named `healthcare=*` and `office=*` places the basemap leaves out (without a key it makes a POI of: `amenity`, `shop`, `craft`, `tourism`, `leisure`, …), as points (an area's at the centre of its largest polygon) with `kind` (the `healthcare` value, else the `office` value), `name`, `name:en/de/nl/fr/tr/ar`; id = OSM id × 10 + 1/2/3 (node/way/relation). 212,000 in 2026-12 (`scripts/data/extra-pois.ts`); unnamed toilet areas except `access=private/no`, and public playgrounds (see below); places of worship OSM has no name for, with the name of another source ([worship-names.md](worship-names.md); `kind_detail` = `religion`); and the 1.1 M places only Overture Maps has (`data/overture/places.geojsonl`, [overture-places.md](overture-places.md); `overture` = its source, id × 10 + 4); the web app's `pois_extra` layer ([map-style.md](../map-style.md#pois)) | z15, overzoomed beyond |

Every layer goes up to z15, the archive's maximum: MapLibre reads z15 tiles from z15 on, and a
layer that stopped at z14 vanished there (routes did until 2026-11-27).

A region with no routes, indoor maps or numbered junctions (Georgia has none of the last) gets an
`overlays.pmtiles` without that layer: the part leaves an empty `.mbtiles`, and `join` leaves it
out. The apps draw nothing for it. A `.mbtiles` that is missing still stops `join`.

**Playgrounds.** Only this layer supplies playground icons on web and Android. The builder
applies the [Nearby access rules](../research/2026-12-nearby-facilities.md#access-and-identity)
to the object's own tags before dropping them. A missing access tag is common and allowed.
The overlay and geocoder share the cases in `apps/geocoder/testdata/playground-access.json`.

Rebuild the overlays (`scripts/data/build-overlays.sh`) before releasing the style, then
refresh the Android offline regions. Older overlays have only unnamed playground areas
and checked only `access=private/no`. Older apps can still draw the basemap's unfiltered
points. Web downloads save only the basemap and shields, so playground icons need a
connection there, like other extra POIs.

**Extra POIs offline.** The same build writes the `pois` layer alone into
`data/tiles/pois.pmtiles` (82.9 MB for the seven countries, 13.5 MB of it OSM's, the rest the
Overture places, docs/data-sources/overture-places.md): `build-offline.sh` cuts each offline
region's `<id>.<build>.pois.pmtiles` from it (15.8 MB for Nordrhein-Westfalen, 2.5 MB without
Overture; a cut of the whole overlays would have been 114 MB without Overture, mostly routes
and indoor maps the app switches off offline). The monthly update pushes it with the overlays ([android.md](../android.md#offline)).

**Car parks.** The same build writes `data/tiles/carparks.json`, the park-and-ride and hikers'
car parks the transit service drives to (1.2 MB; also served at `/tiles/carparks.json`, ODbL
like the tiles): [transit.md#park-and-ride](transit.md#park-and-ride).

**Entrances of metro stations.** And `data/tiles/subway-entrances.json`, the places of OSM's
`railway=subway_entrance` that people may use (16,000 in Europe, about 0.4 MB; served at
`/tiles/subway-entrances.json`, ODbL like the tiles). The timetable import gets them from there.

**Hiking routes.** And `data/tiles/hiking-routes.json`, the hiking route relations as one
line each for hikes by public transport (14.1 MB; `scripts/data/hiking-routes.ts`):
[transit.md#hikes](transit.md#hikes).

**Junction routes.** Trip tools → "Cycle junction numbers" or "Walking junction numbers"
turns "31 28 16" into a trip. The first junction is the one with that number nearest to the
start (or the middle of the map, within 30 km), each next one the nearest to the junction
before (within 15 km). A trip can have up to 40 junctions (≤ 195 km). The apps ask Valhalla
for directions through them in order, with up to 10 locations per request and one shared
junction between requests. Interior points are `via` so the rider gets a turn instruction
even when reaching a sign means turning round. Matching the line a second time as a GPX
can cut off that turn. The apps check that the directions meet at the shared junction and
pass within 25 m of each number in order (a sign can be across the road from the cycle lane).
If two sections meet on different roads or the rider must turn back at the join, the apps
try once more. They move the breaks up to three numbers earlier to avoid splitting at a
U-turn. A continuous route can still use the next section's departure instruction there.
The apps refuse a route with a gap between roads.
Numbers repeat across a country. A junction mapped as
several nodes is fine (the nearest wins). The route between two junctions is Valhalla's bike or
walking route, which usually but not always follows the signposted network link.

The overlays build writes `data/tiles/junctions-{cycling,hiking}.json` (`[[lon, lat, "ref"], …]`,
~300 and ~500 kB gzipped in 2026-11). For faster first use on web and Android it also writes
`/tiles/junctions/<network>-<x>-<y>.json`. Only the start's half-degree cell
(`floor(2 * lon)`, `floor(2 * lat)`) and network go in this request. Each file contains every
row within 65 km of the cell centre, in original order so equal distances break ties the same way.

Before **each** number, the app adds the search radius to the distance from the cell centre
to the current point. If the sum fits inside 65 km with a metre to spare, every possible
candidate is in the file, even across a border. Only then can it choose a point or report a
missing number. Otherwise, or if the file is unavailable, the app starts over with the full
network file. A trip always uses one snapshot. Edits reuse the last index for that network.

The next overlays build and `remote-build.sh` transfer include the cells automatically. If
writing them fails, the build goes on without any and says so (`WARNING: no junction cells`),
and the transfer removes cells older than the full files. The gateway lets caches keep the 404 of a
missing cell for 5 minutes only, so clients find new cells soon after a build.
To add them sooner on a serving host with both full files already installed, run this from
its main checkout. The container needs no project dependencies.

```bash
source scripts/data/regions.sh
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD/data/tiles:/tiles" \
  -v "$PWD/scripts/data:/owm/scripts/data:ro" -v "$PWD/packages/shared/src:/owm/packages/shared/src:ro" \
  node:24-bookworm-slim node /owm/scripts/data/junction-tiles.ts /tiles "$TILES_BOXES"
```

- `download.sh` [merges](https://docs.osmcode.org/osmium/latest/osmium-merge.html)
  the country extracts in OSM order. Identical versions of a shared border object
  appear once. Extracts from different days can include multiple versions.
  [Tag filtering](https://docs.osmcode.org/osmium/latest/osmium-tags-filter.html)
  preserves this order. Both the overlay and transport builders check the filtered
  file with `osmium fileinfo` and only [sort](https://docs.osmcode.org/osmium/latest/osmium-sort.html)
  it if needed. This saves two temporary copies and the memory for a decoded
  copy of the entire file. GDAL runs with `OSM_USE_CUSTOM_INDEXING=NO`.
- The web app shows them as the "Hiking routes", "Cycling routes" and "Indoor maps" layers,
  and the extra POIs always, from zoom 16 (so it always loads this archive there; in central
  Köln its zoom-15 tiles are 2.6 kB on average and at most 10 kB with the POIs, the
  basemap's 6–45 kB; the POIs add about 11 MB to the archive's 630 MB, 2026-12). The Android
  app reads them from the server only: its offline maps have the basemap's POIs.
  A click on a route shows its name and network; the indoor layer adds a floor picker
  that lists the levels in view (`level` values such as `0;1` or `-1` are split).
- Traffic lights on a route come from the routing graph (Valhalla's `traffic_signal` on
  the route's nodes), not from these tiles.
- `update-region.sh` runs it after the downloads (step `overlays`).

## Outline of a selected place

When the place card shows a city, a district, a region or a country, the map draws its
boundary as a dashed red line (the pin's colour) on a white casing, as Google Maps does
(`apps/web/src/place/PlaceOutline.tsx`). The same build writes the outlines to an archive of
their own, `data/tiles/boundaries.pmtiles` (layer `boundaries`), from
`data/osm/admin-boundaries.osm.pbf` (every `boundary=administrative` relation of the region,
with complete copies of the country relations; `download.sh osm` fetches it for Valhalla).

- One feature per relation, as the lines of its rings, with only `osm`: `r964239`, the id the
  search gives the place. The app asks for it only for a relation that search calls
  `place=…` or `boundary=administrative` (a city, a country), not for a park or a station; a
  village that is only a node has no outline.
- Lines, not polygons: drawn as a line, a polygon in vector tiles also shows the edges where
  it was cut at a tile's border.
- Each outline is in the tiles from about two zooms out of the zoom that fits it on a phone
  (`boundary-lines.ts`): a country from z3, a village from z9–10. Up to z13, overzoomed
  beyond, with no dropped features (`--no-feature-limit --no-tile-size-limit`).
- The web app loads the archive only while a place card is open. The Android app doesn't
  draw outlines yet.

## Public transport

`scripts/data/build-transit-lines.sh` builds `data/tiles/transit.pmtiles` (its own archive,
served at `/tiles/transit.pmtiles`) from the same extract: route relations
`route=train/light_rail/subway/tram/monorail/bus/trolleybus/ferry`, their `route_master`s
(colour, ref and name are often only there), and stations (`railway=station/halt`) and tram
stops. The web app shows it as the "Public transport" layer (`apps/web/src/map/transitLayer.ts`),
the Android app the same layers from its exported style (docs/android.md, map layers).
Licence: © OpenStreetMap contributors, ODbL.

**Why OSM and not the GTFS feeds MOTIS has:** in the German DELFI feed 802 of 30,329 routes
have a `route_color` (2026-12), and its shapes are partly straight lines between stops; OVapi
(NL) colours half its routes, Luxembourg none. In OSM, 169 of 170 U-Bahn, 204 of 208
Stadtbahn, 973 of 1,170 tram and 1,214 of 2,707 train relations have a colour (on the
relation or its route_master), buses 41 %, and the lines follow the tracks.

**Bundling.** PTv2 maps each direction and variant of a line as its own relation over the same
ways, and a trunk carries many lines, so drawing relations would stack a dozen lines on one
track. The build (`scripts/data/transit-lines.ts`) instead collects per OSM way the lines that
run over it, joins neighbouring ways with the same lines into chains, turns neighbouring
chains the same way, and gives each line of a chain an offset from the middle (`o`, in line
widths), which `line-offset` draws side by side. Lines are ordered by mode, then ref, so a
line keeps its place while the lines around it stay the same; where a line joins or leaves,
the others shift by half a width. Orders that minimise crossings over the whole network are
what [LOOM](https://github.com/ad-freiburg/loom) (Uni Freiburg, GPL-3.0, also reads OSM)
computes; it would be the next step if the simple order looks too tangled somewhere.

For large regions the builder reads the relations twice. The first pass finds
the route masters and colours. The second associates each way with its lines
in a temporary SQLite database under `WORK`. The builder joins ways that
carry the same lines in their original order, works out directions from the
chain endpoints and reads full-precision coordinates as it writes each
feature. Memory still depends on the number of lines, the largest set of
ways carrying the same lines and the number of chains in the largest group.
The builder removes its `.transit-lines-*` directory on success or error.
A forced stop can leave this directory behind. Allow extra disk space for
the database. The new peak memory and disk usage on a full region still
need measuring.

| Layer | Content | Zooms |
|---|---|---|
| `lines` | `g=rail`: regional and long-distance trains, one feature per chain with `refs` ("RE1 · RE5 · ICE"), `ld=1` if long-distance. `g=urban`: S-Bahn, U-Bahn, Stadtbahn, tram, monorail, one feature per line and chain with `m` (mode), `ref`, `c` (colour), `cd` (colour on the dark map: very dark lines lightened), `tc`/`tcd` (badge text black or white), `o`, `n` (lines in the bundle), `name`. `g=bus`: one feature per chain with `refs` and `n`. `g=ferry`. | long-distance 5, regional 7, S-Bahn 8, U-Bahn/Stadtbahn 9, tram 10, ferry 8, bus 12 |
| `stops` | `kind` (`station`, `halt`, `metro`, `tram`), `name` | station 9, halt and metro 11, tram 13 |

- Look: the map below is dimmed (a translucent `background` layer under the overlays, the
  labels stay), trains a grey line with a white casing, urban lines in their colours with one
  white outline per bundle and a badge with the ref from zoom 12, buses thin and translucent,
  wider with more lines, refs from 15. Stations are white circles with a dark ring; their
  names come from this layer up to zoom 13, from there the basemap's station POIs take over.
- Service `tourism`, `event`, `industrial` and `museum` relations are left out.
- A route without a colour (nor one on its route_master) takes the colour the other routes of
  its route_master agree on: often only one direction is tagged. Otherwise it gets a default per
  mode (S-Bahn green, U-Bahn blue …). Refs alone don't make routes one line: they repeat from
  town to town, even within one network.
- On the transit map the basemap shows only public transport POIs (stations, stops, ferry
  terminals, airports) until zoom 17, and the badges and station names lie over its labels.
- A click on a line lists the lines there (`RoutePopups`, like the hiking and cycling routes).
  A POI under the click wins (the stops sit on their lines), and in directions the click fills
  the next field as usual: most main roads carry a bus.
- The four-country layer in December 2026 took 78 MB. Its largest tile was
  41 kB (zoom 5). It covered 13,400 lines over 2 million ways, 11k rail,
  7k urban and 350k bus chains and 23k stops. Before the SQLite change the
  bundling took 30 s and 2.3 GB of RAM. The whole build took about 20 minutes,
  mostly filtering the 7 GB extract.
- Try tiles built elsewhere without replacing data/tiles: `OWM_TILES=<folder> pnpm dev:web`
  serves `/tiles/<file>` from that folder when it has the file.

## Road shields

`data/tiles/shields.pmtiles` (layer `shields`, z7–15) holds the basemap's road pieces that
show a road number shield, with each shield's text, look and offset worked out at build
time from the basemap extract (`scripts/data/build-shields.sh`, run by `download.sh tiles`;
~190 MB, ~14 CPU minutes). It is derived from the basemap, same licence (© OpenStreetMap
contributors, ODbL), and must be rebuilt with every new basemap: see
[map-style.md](../map-style.md#road-shields).

## World overview beyond the region

The detailed basemap covers the [configured region](../architecture.md#the-region). Beyond it, and on the globe,
the map draws the **whole world at zoom 0–8** from the same Protomaps build
(`data/tiles/world-low.pmtiles`, ~560 MB, extracted by `download.sh tiles`): land, water,
towns, motorways and main roads, rivers, borders and place names. Zoomed in further than 8 it
is drawn larger (coarser), never empty.

- **Flat map:** areas and water from the world file lie under the regional basemap
  everywhere; its roads, borders and labels are filtered to features outside the region
  (`["!", ["within", region]]`), so nothing is drawn twice (`withBackdrop` in
  `apps/web/src/map/style.ts`). The lite map leaves the backdrop out.
- **Globe:** below zoom 6 every basemap layer is drawn from the world file (`withWorld`).
- **Cost:** the browser reads both archives by range requests and only fetches tiles in
  view, so the file's size doesn't slow the map. Inside the region a view also loads one or
  two world tiles (at most zoom 8) for the areas under the regional ones. Saved offline areas
  don't include the world file.
- **World overview sizes** at other zoom levels were 190 MB at zoom 7 and 1.6 GB at zoom 9.
  The [regional basemap sizes](../rollout-europe.md#disk) depend on the countries selected.

## Legends and states

A layer has to say what its colours mean, and why the map shows nothing of it. Every layer
does it with the same few parts (`apps/web/src/ui/LayerLegend.tsx`):

- **`LayerLegend`**, the card: the layer's icon and name, its state in words, "Try again", and
  the legend (its children) while there is something to explain. With an `id` it folds to a
  round button, and stays folded on this device (`owm:legends-folded`). A folded button turns
  red when the layer failed. A `note` stands in the card in every state. A credit the
  licence asks for goes there, and the card gets no `id`: sun and shade doesn't fold.
- **`LayerState`**, one of `loading`, `failed`, `zoom` (drawn further in only), `empty` (we have
  data for this area, and there is nothing), `notHere` (we have no data for this area) or
  `{ old: <ISO time> }` (the newest data is too old for this layer). `undefined`: all is well.
  Each has one wording for all layers, which follows the layer's name. A legend with controls in
  it (the time of the weather warnings, of wind and temperature) stays in every state: it is the `note` (Android: `always`).
- **`LegendKey`** (`ui/LegendKey.tsx`) for lines, dots and boxes with a name, **`LegendScale`** for an ordered scale:
  steps with names (air quality), or a band of colours between two words (rain).

A card may be rendered anywhere in the tree. It appears in the one stack at the bottom of the
map (`LayerStack`, once in `App.tsx`), so cards never cover each other. On phones, once Directions
has two stops, the map style's keys start folded without changing the saved choice. When only
buttons remain, they sit at the top, clear of the trip pins. Something of another shape goes in
with `InLayerStack` (the radar's time bar, the card of a place opened beside the directions).

**A layer of tiles** gets its state from `useDrawnState(map, { source, layers, from })`
(`map/layerState.ts`): it asks the map what it has drawn, once after each move. Is nothing of it
in view, the country decides between `empty` and `notHere`. **A layer of our own requests** knows
better itself: `airState` (`weather/air.ts`), `stateOf` (`weather/RadarLayer.tsx`) and `lookAt`
(`weather/warningsMap.ts`). Sun and shade (`sky/SkyLayer.tsx`) needs both: its table first, then
what the map has drawn.

**A layer of the map's style** needs only an entry in `LEGEND_LAYERS` (`map/legend.ts`: source,
style layers, first zoom, key) and its icon and title in `map/MapLegends.tsx`. The key takes its
colours from the constants the style draws with, and `legend.test.ts` compares the two in the
light, dark and satellite look. A key lists what is drawn at the current zoom only.

**A new layer with a component of its own**, all of it:

```tsx
const [state, retry] = useDrawnState(map, { source: "owm-pistes", layers: ["owm-pistes"], from: 9 });
return (
  <LayerLegend id="pistes" icon="ski" title={t("layerPistes")} state={state} onRetry={retry}>
    <LegendKey items={PISTE_KEY} />
  </LayerLegend>
);
```

On purpose without one: live traffic has its legend in the traffic panel, and only its failure is
a card. The credit of the aerial photos (`ImageryCredit`) is not a legend: the licences ask for
it at all times, so it doesn't fold. Relief, globe and 3D buildings explain themselves. While
navigating, only the rain radar, the air quality and failures are shown, never folded, each in
its own place on the screen (`.view-navigating .radar-bar` in `styles.css`).

**The Android app has the same parts** (`ui/LayerLegend.kt`: `LegendCard`, `LegendKey`,
`LegendSteps`, `LegendBand`) and the same states (`core/model/LayerState.kt`). `ui/MapLegends.kt`
lists the cards: a new layer adds one `LegendCard` there. The keys of the style's layers come
from the web app: `export-native-style` writes `LEGEND_LAYERS` to `assets/style/legend.json`
next to the styles, and a new text needs a line in `legendLabel`. What differs: `DrawnState`
learns from MapLibre's tile events whether tiles failed (`MapController.onTileAction`), and
"Try again" loads the style anew with other addresses for the layers' sources, because MapLibre
Native keeps the failed tiles of a source that hasn't changed. It doesn't say when it can't read an archive's index: that shows as no tile asked for within ten
seconds.
