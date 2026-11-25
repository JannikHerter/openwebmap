# Our own map layers (hiking, cycling, indoor)

`scripts/data/build-overlays.sh` builds `data/tiles/overlays.pmtiles` from the region's OSM
extract (`data/valhalla/region.osm.pbf`) in the `infra/datatools` image (osmium, GDAL,
tippecanoe); it takes about 5 minutes and is served at `/tiles/overlays.pmtiles` like the
basemap. Licence: © OpenStreetMap contributors, ODbL.

| Layer | Content | Zooms |
|---|---|---|
| `routes` | Route relations `route=hiking/foot/bicycle/mtb` as multilinestrings with `name`, `ref`, `network`, `osmc:symbol`, `colour` | by network: international/national from z5–6, regional from z8, local from z10 (`overlay-zooms.ts`) |
| `indoor` | `indoor=room/corridor/area/level` polygons and lines with `name`, `ref`, `level` | z15, overzoomed beyond |

- `region.osm.pbf` joins four country extracts, so objects on the borders are in it twice:
  the build sorts and merges the filtered file first (`osmium sort` + `osmium merge`), and
  GDAL runs with `OSM_USE_CUSTOM_INDEXING=NO`.
- The web app shows them as the "Hiking routes", "Cycling routes" and "Indoor maps" layers.
  A click on a route shows its name and network; the indoor layer adds a floor picker
  that lists the levels in view (`level` values such as `0;1` or `-1` are split).
- Traffic lights on a route come from the routing graph (Valhalla's `traffic_signal` on
  the route's nodes), not from these tiles.
- `update-region.sh` runs it after the downloads (step `overlays`).

## World overview for the globe

The basemap is an extract of our region, so the globe view would show an empty sphere when
zoomed out. `download.sh tiles` also extracts the **whole world at zoom 0–5** from the same
Protomaps build (`data/tiles/world-low.pmtiles`, ~15 MB). With the globe on, the style draws
every basemap layer from that file below zoom 6 and from the region's own file above
(`withWorld` in `apps/web/src/map/style.ts`); the flat map and saved offline areas don't use
it. (Merging both into one archive with `pmtiles merge` needs about as much memory as the
9 GB basemap.)
