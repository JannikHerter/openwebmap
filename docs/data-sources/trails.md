# Path difficulty, huts, shelters and drinking water

The map layer "Hiking routes" (web and Android) shows signed routes and, from zoom 12 on, how hard
paths are, signed or not, with mountain huts (from zoom 10), shelters and drinking water (from 13).
These come from our own tiles, `data/tiles/trails.pmtiles`, one of the
[themes](pistes.md#a-second-theme). Source: OpenStreetMap, © OpenStreetMap contributors, ODbL, the
same extract as our other map layers. The signed routes and numbered junctions stay in
`overlays.pmtiles` ([map-layers.md](map-layers.md)).

**Unknown is not "easy".** Most paths in OSM say nothing about their difficulty. They get no line, and
the legend says that such a path can be hard too (`trailNote`). It also says what no tag can: the
conditions, and whether a hut is open.

## How it looks

The SAC hiking scale, T1 to T6, in three kinds of lines, as on the Swiss national map:

| Line | Grade | `sac_scale` |
|---|---|---|
| solid | T1 hiking | `hiking` |
| dashed | T2–T3 mountain hiking | `mountain_hiking`, `demanding_mountain_hiking` |
| dotted | T4–T6 alpine hiking | `alpine_hiking`, `demanding_alpine_hiking`, `difficult_alpine_hiking` |
| the rungs of a ladder | via ferrata | `highway=via_ferrata` |

Each group has a colour too, but from zoom 14 on the grade is written along the line ("T3"), so nobody
has to tell colours apart. Under a signed route, whose orange line lies on top, the line is wider
(`route`), so that it shows at both edges.

A tap says the grade in words, and what the line can't show: ropes or ladders, a trail that is hard to
find, one that is closed at times. From T3 on, with ropes and on a via ferrata it adds that there can be places
to fall from. A hut opens the card of a place, with its phone number and website, like every place of
the map: where the basemap has its icon too (from zoom 16), ours is drawn instead.

## Tiles

`build-overlays.sh trails` makes them from `data/layers/layers.osm.pbf` with `scripts/data/trails.ts`
and tippecanoe, zoom 10 to 14, overzoomed beyond:

| Source layer | Properties |
|---|---|
| `trails` (lines) | `grade` (1 to 6), `ferrata`, `scale` (a via ferrata's, "K3"), `name` (a via ferrata's), `ropes`, `faint`, `closed`, `route` (3 international or national, 2 regional, 1 local) |
| `places` (points) | `kind` (`alpine_hut`, `wilderness_hut`, `shelter`, `drinking_water`), `name` and `name:<language>`, `seasonal`, `spring` |

### Reading the tags

- **Grade**: the hardest that `sac_scale` names. `strolling` (easier than T1) and unknown values are
  no grade: calling them T1 would be wrong. It counts on every kind of way that has one.
- **Hard to find** (`faint`): `trail_visibility` is `bad`, `horrible` or `no` (or a word for it: `poor`, `low`, `very_bad`). **Ropes** (`ropes`):
  `assisted_trail`, `safety_rope`, `rungs`, `ladder` or `via_ferrata_scale` on a path.
- **Closed at times** (`closed`): `access:conditional` or `foot:conditional` with `no @ …`. An advice
  (`discouraged`) isn't a ban.
- **Shelter**: `amenity=shelter` against rain. Four of five in OSM are at bus stops: those
  (`shelter_type=public_transport`, or a stop's own tags) and the ones for animals, bikes and rubbish
  are left out. One without a type counts.
- **Drinking water**: `amenity=drinking_water`, and a spring, tap, well or fountain with
  `drinking_water=yes`. Never with `drinking_water=no` or `conditional`, nor `drinking_water:legal=no`
  (a sign says it isn't checked). `drinking_water=yes` on a campsite or restaurant is a detail of that
  place and no point of its own. `seasonal` or `intermittent`: "not all year round".
- **Left out** everywhere: what is closed to the public (`access` or `foot` is `no`, `private` or
  `customers`, unless `foot` says otherwise), and what is disused, abandoned, broken or not built yet.
- **Winter rooms** are not shown: `winter_room` is on 44 of Austria's 1,482 huts and on 30 of
  Switzerland's 671. Where a winter room is mapped as a hut of its own, it is on the map.

`trails.test.ts` has a real path or place for each of these.

## Measured

@@MEASURED@@

## A server or region without them

As with the [cycle tracks](cycleways.md#a-server-or-region-without-them): a server with older data has
no archive, and then the hiking map is the map of its routes, as it was. Offline, the Android app has
the paths, huts and water of a downloaded region (`<id>.<build>.trails.pmtiles`) while the signed
routes still come from the server.

## Getting them onto a server

`build-overlays.sh trails` (part of a plain `build-overlays.sh`), then `build-offline.sh` for the
Android app's regions. The places service must know the pistes' generation of file names first
([pistes.md](pistes.md#getting-them-onto-a-server)); nothing else depends on the order.
