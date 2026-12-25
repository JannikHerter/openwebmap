# Trees

A tilted map draws the trees that somebody has mapped, from zoom 17 on: flat green crowns on the
ground, in light and dark, on the web and in the Android app, also offline. Source: OpenStreetMap,
© OpenStreetMap contributors, ODbL, the same extract as our other map layers.

**Only mapped trees.** Nothing is scattered over parks, forests or streets. How many trees are
mapped differs a lot by town and country ([Measured](#measured)): **a street without trees on the
map may well have some.** A tree whose crown nobody measured gets a small one, all the same size.

## Tiles

`build-overlays.sh trees` makes `data/tiles/trees.pmtiles` from `data/layers/layers.osm.pbf` with
`scripts/data/trees.ts` and tippecanoe. Everything is in zoom 15, closer in the map enlarges it.

| Source layer | From | Properties |
|---|---|---|
| `trees` (points) | nodes with `natural=tree` | `r`: the crown's radius, only where `diameter_crown` is mapped (up to 40 m, plain metres) |
| `rows` (lines) | ways with `natural=tree_row` | none |

A tree row stays a line, because OSM doesn't say how many trees it has. `r` is in metres of the
Mercator map (at 60° north it draws everything twice as large as at the equator), so that one
expression fits all latitudes. No feature is left out of a full tile.

## Drawing

Two layers, a line and a circle: `apps/web/src/map/trees.ts`, and with the same numbers
`map/TreeLayer.kt` on Android. They lie on the ground below ways, streets and houses, so they can't
hide a street, the route, a label or an entrance. Crowns that stand up were tried and left out, as were
zebra crossings, lanes, benches and lamps:
[research/2026-12-street-details.md](../research/2026-12-street-details.md).

They are there only

- on a map tilted beyond 10° (Android 20°), as the 3D buildings, and from zoom 17 on,
- not on a trip, where nothing should compete with the route,
- not over aerial photos, which show the real ones,
- not on the web's 3D terrain: MapLibre draws the ground in one piece as long as only areas and lines
  follow each other. Circles in between split it, and a view of Graz's Schlossberg went from 563,000 to
  1,002,000 triangles for 107 trees,
- not on the lite map, nor on the car's screen.

Everywhere else they cost nothing: the source is added when they are first needed and removed
afterwards, so a flat map or one further out has the same layers and requests as without them. On
the web not even their code is loaded.

## Measured

EUROPE_TABLE

## Getting them onto a server

One file, `data/tiles/trees.pmtiles`, that the gateway serves as soon as it is there.
`build-overlays.sh trees` makes it, `remote-build.sh` and `monthly-update.sh` bring it over with the
overlays, and `build-offline.sh` cuts it for the Android app's regions (`<id>.<build>.trees.pmtiles`,
listed under `themes`). It is a theme like the ski pistes, with the same order of deployment:
[pistes.md](pistes.md#getting-them-onto-a-server).

## A server or region without them

There is no switch and no message: the map looks as it did before there were trees.

- **Web**: asks once whether the archive is there (`HEAD`), when the trees are first needed. After a
  404 it doesn't ask again until the page is loaded anew.
- **Android online**: a 404 for the archive takes the layers out until the app starts again
  (`ArchiveVersions.isMissing`).
- **Android offline**: only a region that lists `trees` under `themes` with a size has them. The app
  offers "Update" for one from before them, which downloads only that file. An area picked on the
  map or kept around a route has none.
