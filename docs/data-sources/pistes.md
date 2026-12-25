# Ski pistes and lifts

The map layer "Ski pistes" (web and Android, also offline) shows pistes, cross-country trails,
sledge runs, winter walks, ski tours and lifts from our own tiles, `data/tiles/pistes.pmtiles`.
The hiking layer shows the lifts from the same tiles that carry people on foot. Source:
OpenStreetMap, © OpenStreetMap contributors, ODbL, the same extract as our other map layers.

**It says where, not whether.** OSM knows where a piste runs and how difficult somebody found it.
It doesn't know whether it is open, groomed or closed after the last snowfall, and nothing about
avalanches. The legend says so whenever the layer is on (`pisteNote`), and so does the popup of
every piste. Opening status would need each operator's own data: there is no open feed for it.

## Tiles

`build-overlays.sh pistes` makes them from `data/layers/layers.osm.pbf` with
`scripts/data/pistes.ts` and tippecanoe, zoom 9 to 14:

| Source layer | From | Properties |
|---|---|---|
| `pistes` (lines) | ways and `route=piste`/`route=ski` relations with `piste:type` | `kind` (`downhill`, `nordic`, `sled`, `hike`, `offpiste`, `skitour`, `connection`, `park`, `play`), `level` 1–4, `novice`, `name`, `ref`, `lit`, `style` (`classic`, `skating`, `both`), `ungroomed` |
| `areas` | ways with `area=yes` and multipolygons with `piste:type` | the same |
| `lifts` (lines) | `aerialway=*` (not `zip_line`, `goods`, stations, pylons, nor private ones), `railway=funicular` | `kind`, `snow` (pulls people over snow), `winter` (mapped as closed in summer), `name`, `ref`, `seats`, `minutes` |

A piste is a way, or a relation of ways, or both. Many ways of a cross-country trail are ordinary
forest tracks, so the build collects per way what runs over it, draws each way once, and joins
neighbours that say the same. Member ways of a `route=ski` relation without any `piste:type` are
left out.

### Difficulty

`piste:difficulty` becomes `level`, the colour of the sign: 1 green, 2 blue, 3 red, 4 black
(`expert` is black too). The map adds one to four dots to the name, so nobody needs to tell red
from green. There is room for them from zoom 13 on; further out a tap says it. A piste nobody has rated is grey and has no dots: "Difficulty unknown".

The colours differ by country. Germany, Austria, Switzerland, Liechtenstein and Italy have no
green sign: their easiest pistes are blue (DIN 32912, ÖNORM S 4610 and the Swiss and Italian
practice). OSM's `novice` is drawn blue there (`NO_GREEN` in `pistes.ts`), and the popup says "Very
easy". In France, Poland, Spain, Bulgaria, the UK and Scandinavia it is green as on the signs. The
legend therefore names the difficulty ("Very easy", "Easy", …), not the colour.

### What must not look like a piste

`offpiste` and `skitour` are dotted lines in a colour of their own, never a solid line or a filled
area, with "Not secured: ski tour, off-piste" in the legend and "Don't expect it to be groomed,
checked or secured" in the popup. Cross-country routes that nobody grooms (`ungroomed`), often marked over open mountains, are dotted too.
`offpiste` is a downhill piste (or a link between two) whose way or relation has `piste:difficulty=freeride` or
`extreme`, `patrolled=no`, or `piste:grooming=backcountry`, `no` or `none`. That is on the
cautious side: OSM's wiki says `backcountry` only means "not groomed", and some marked routes in
Switzerland (the yellow ones) are secured against avalanches although nobody grooms them. A
difficulty isn't shown for them, a tour's is measured on other scales.

### Lifts in summer

`owm-lifts` are the lifts without `snow` and `winter`: cable cars, gondolas, chairlifts and
funiculars. Drag lifts and magic carpets have `snow`. OSM rarely says that a lift stands still in
summer (11 of 6,995 lifts in the Alps extract), so a chairlift on the hiking map may well be closed:
its popup says to ask the operator.

## Measured

NUMBERS

## Getting them onto a server

The archive is one file, `data/tiles/pistes.pmtiles`, and the gateway serves it as soon as it is
there: nothing to restart. `build-overlays.sh pistes` makes it (it is one of the parts of a plain
`build-overlays.sh` too), `remote-build.sh` and `monthly-update.sh` bring it over with the overlays.
Then `build-offline.sh` cuts it for the Android app's regions. The places service has to know the new
file name first (`<id>.<build>.pistes.pmtiles`, `apps/places/src/offline-files.ts`): deploy it before
running `build-offline.sh`, an older one answers 404 for the file and the region's download fails.

## A server or region without them

A region without a single piste or lift (Malta) gets no archive: `build-overlays.sh` says so and goes on.

Both apps work with a server whose data is older than this layer, and say so:

- **Web**: asks once whether the archive is there (`HEAD`). A 404 is "No data for this area yet",
  another failure "Can't be loaded right now" with "Try again". The hiking map just has no lifts.
- **Android online**: MapLibre reads the archive itself. A 404 for it takes the pistes and lifts out
  of the style until the app starts again (`ArchiveVersions.isMissing`), else the map would never
  come to rest.
- **Android offline**: a region has them as `<id>.<build>.pistes.pmtiles` and lists the size under
  `themes` in `regions.json`. 0 means that there is nothing in the region ("Nothing in this part
  of the map"), not listed that its build is from before the layer ("No data for this area
  yet"). Offline, the hiking switch shows the region's lifts, as its routes come from the server. An
  area picked on the map or kept around a route has no themes.

## A second theme

`THEMES` in `scripts/data/themes.sh` lists the map layers with an archive of their own. Another one
(cycle tracks, say) needs:

1. its name there, and a `build_<name>` in `build-overlays.sh` that writes `data/tiles/<name>.pmtiles`
   (its tags in `LAYER_FILTERS`, `filter-layer.sh`). Offline regions and `remote-build.sh` follow the list.
2. the monthly build: the `layer` job in `.github/workflows/region-data.yml` builds and keeps what
   it names.
3. the web layer (`apps/web/src/ski` is an example, [map-layers.md](map-layers.md#legends-and-states)).
4. Android: its group in `export-native-style.ts`, `THEMES` in `core/offline/OfflineRegions.kt`, and
   what `MapController` does with `noPistes`.
