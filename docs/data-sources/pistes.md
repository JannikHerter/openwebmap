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

All 49 countries, OSM of 24 December 2026 (Türkiye: the newest of 25 December), `pistes.ts` prints the table:

| Country | Downhill km | with difficulty | Cross-country km | Off-piste and tours km | Lifts | for walkers |
|---|---:|---:|---:|---:|---:|---:|
| **All** | 27,741 | 97 % | 82,730 | 9,135 | 19,614 | 7,083 |
| France | 6,373 | 99 % | 4,428 | 1,144 | 3,304 | 1,207 |
| Austria | 5,656 | 98 % | 3,533 | 3,110 | 2,756 | 1,229 |
| Switzerland | 4,019 | 100 % | 2,726 | 1,510 | 2,488 | 1,352 |
| Italy | 3,946 | 97 % | 1,563 | 734 | 2,255 | 1,350 |
| Norway | 1,202 | 88 % | 36,511 | 905 | 739 | 106 |
| Sweden | 1,193 | 95 % | 6,931 | 192 | 936 | 99 |
| Germany | 1,029 | 98 % | 9,268 | 554 | 1,674 | 339 |
| Spain | 888 | 100 % | 125 | 520 | 514 | 278 |
| Czechia | 558 | 98 % | 4,933 | 120 | 1,026 | 138 |
| Finland | 375 | 87 % | 8,854 | 19 | 397 | 33 |
| Slovakia | 371 | 96 % | 1,613 | 142 | 640 | 62 |
| Poland | 370 | 94 % | 841 | 78 | 796 | 147 |
| Türkiye | 226 | 89 % | 3 | 4 | 178 | 128 |

Also 1,986 km of sledge runs, 4,817 km of winter walks and 181 km of links between pistes. Clearly
worse than the rest is Bulgaria (192 km, 78 % with a difficulty). These are the kilometres that OSM
has: how many of the real ones that is, nobody can say without the operators' lists.

- **Archive**: 54.4 MB, 121,758 tiles of zoom 9 to 14. The fullest one (zoom 9) has 45 kB, the
  average 0.4 kB.
- **Build**: 43 s on four cores, on top of the filtering that all map layers share. Most memory:
  osmium's filter with 2.4 GB (page cache included), then `pistes.ts` with 0.7 GB. The filtered
  extract of all layers grows by 45 MB.
- **Offline regions**: Austria 11.2 MB, Østlandet 10.3 MB, Switzerland with Liechtenstein 9.0 MB,
  Bavaria 7.2 MB (next to 978 MB of its map and 1,864 MB of its routing). Half of the 123 regions
  grow by less than 0.1 MB, and 5 have none. On the server they are recipes of the main archive
  (ADR 0018), not copies.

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

`THEMES` in `scripts/data/themes.sh` lists the map layers with an archive of their own.
[Cycle tracks and lanes](cycleways.md) are the second, [path difficulty, huts and water](trails.md) the third.
Another one needs:

1. its name there, and a `build_<name>` in `build-overlays.sh` that writes `data/tiles/<name>.pmtiles`
   (its tags in `LAYER_FILTERS`, `filter-layer.sh`). Offline regions and `remote-build.sh` follow the list.
2. the monthly build: the `layer` job in `.github/workflows/region-data.yml` builds and keeps what
   it names.
   What the builders share is in `scripts/data/osm-ways.ts`.
3. the web layer: `useThemeState` and `useThemeLayers` (`map/theme.ts`) ask for the archive and draw it,
   `describeTheme` (`map/themeTap.ts`) says what a tap found (`apps/web/src/cycling` is the short
   example, [map-layers.md](map-layers.md#legends-and-states) has the legends).
4. Android: its group in `export-native-style.ts`, `THEMES` in `core/offline/OfflineRegions.kt`,
   `THEME_GROUPS` in `map/StyleLayers.kt`, and its tap in `MapController`.
