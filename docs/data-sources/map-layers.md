# Our own map layers (hiking, cycling, junctions, indoor, place outlines)

`scripts/data/build-overlays.sh` builds `data/tiles/overlays.pmtiles` from the region's OSM
extract (`data/valhalla/region.osm.pbf`) in the `infra/datatools` image (osmium, GDAL,
tippecanoe); it takes about 5 minutes and is served at `/tiles/overlays.pmtiles` like the
basemap. Licence: © OpenStreetMap contributors, ODbL.

| Layer | Content | Zooms |
|---|---|---|
| `routes` | Route relations `route=hiking/foot/bicycle/mtb` as multilinestrings with `name`, `ref`, `network`, `osmc:symbol`, `colour` | by network: international/national from z5–6, regional from z8, local from z10 (`overlay-zooms.ts`) |
| `indoor` | `indoor=room/corridor/area/level` polygons and lines with `name`, `ref`, `level` | z15, overzoomed beyond |
| `junctions` | Numbered junctions of the cycling and walking node networks (fietsknooppunten, wandelknooppunten, Knotenpunkte): nodes with `rcn_ref` / `rwn_ref`, as points with `network` (`cycling`/`hiking`) and `ref` | z11–15 |

Every layer goes up to z15, the archive's maximum: MapLibre reads z15 tiles from z15 on, and a
layer that stopped at z14 vanished there (routes did until 2026-11-27).

**Junction routes.** The same build writes `data/tiles/junctions-cycling.json` and
`junctions-hiking.json` (`[[lon, lat, "ref"], …]`, 0.8 and 1.3 MB, ~300 and ~500 kB gzipped,
32k and 53k junctions in 2026-11), served at `/tiles/…`. Trip tools → "Cycle junction numbers"
(bike) or "Walking junction numbers" (on foot) loads the network's file once and turns "31 28
16" into a trip: the first junction is the one with that number nearest to the start (or the
middle of the map, within 30 km), each next one the nearest to the junction before (within
15 km). Valhalla routes junction to junction (10 locations per request, its limit), and the app
follows the joined shape like a GPX track (≤ 195 km), so a trip can have up to 40 junctions —
more than the 6 stops of a normal trip. Numbers repeat across a country; a junction mapped as
several nodes is fine (the nearest wins). The route between two junctions is Valhalla's bike or
walking route, which usually but not always follows the signposted network link.

- `region.osm.pbf` joins four country extracts, so objects on the borders are in it twice:
  the build sorts and merges the filtered file first (`osmium sort` + `osmium merge`), and
  GDAL runs with `OSM_USE_CUSTOM_INDEXING=NO`.
- The web app shows them as the "Hiking routes", "Cycling routes" and "Indoor maps" layers.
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

## World overview beyond the region

The basemap is an extract of our region (full detail, 9.4 GB). Beyond it, and on the globe,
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
- **Other sizes** of the same extract: zoom 7 190 MB, zoom 9 1.6 GB; all of Europe at full
  detail would be 49 GB. (Merging region and world into one archive with `pmtiles merge`
  needs about as much memory as the 9 GB basemap.)
