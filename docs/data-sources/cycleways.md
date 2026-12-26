# Cycle tracks and lanes

The map layer "Cycle routes" (web and Android) shows signed routes and, from zoom 11 on, what there
is for bikes on and beside each road: a track apart from the cars, a painted lane, a way shared with
others, a cycle street, or nothing. The tracks and lanes come from our own tiles,
`data/tiles/cycleways.pmtiles`, one of the [themes](pistes.md#a-second-theme). Source: OpenStreetMap,
© OpenStreetMap contributors, ODbL, the same extract as our other map layers. The signed routes and
numbered junctions stay in `overlays.pmtiles` ([map-layers.md](map-layers.md)).

**Unknown is not "nothing".** Most roads in OSM say nothing about bikes. Only where the tags of a
main road (trunk to tertiary) say for both sides that there is nothing does the map draw `×` along
it. A road without a line and without `×` is one nobody has described, and the legend says so
(`cycleNote`).

## How it looks

One colour, so that nobody has to tell colours apart. The line says what it is:

| Line | What | `kind` |
|---|---|---|
| solid | apart from the cars: a way of its own, or a track at the road's side | `track` |
| dashed | painted on the road, for bikes | `lane` |
| dotted | shared: with people on foot (or farm vehicles), with cars (Schutzstreifen, suggestiestrook), with buses | `shared`, `advisory`, `bus` |
| wide and pale | a cycle street (Fahrradstraße, fietsstraat) | `street` |
| `×` along the road | a main road that has none of these, says OSM | `none` |

What runs at a road's side is drawn on that side. Under a signed route, whose violet line lies on
top, the line is wider (`route`), so that it shows at both edges. A tap says it in words, with what
the line can't show: "on both sides", "against the one-way street", "for bikes only", "only bike
symbols on the road".

## Tiles

`build-overlays.sh cycleways` makes them from `data/layers/layers.osm.pbf` with
`scripts/data/cycleways.ts` and tippecanoe, zoom 11 to 14, overzoomed beyond:

| Source layer | From | Properties |
|---|---|---|
| `cycleways` (lines) | ways of their own, and roads that have the same on both sides or are a whole of their own (`street`, `none`) | `kind`, `both`, and the ones below |
| `sides` (lines) | one side of a road, turned so that the side is on the line's right | `kind`, `against` (a one-way street), `own` (`lane=exclusive`), `signs`, `farm`, `route` (3 international or national, 2 regional, 1 local) |

Tracks, cycle streets and shared ways start at zoom 11, lanes at 12, the rest at 13.

### Reading the tags

- **A way of its own**: `highway=cycleway`; `path`, `footway`, `pedestrian`, `bridleway`, `track` and
  car-free `service` with `bicycle=designated`. `segregated=no`, or a sign for walkers without
  `segregated=yes`, makes it `shared`. `foot=yes` alone doesn't: every Dutch cycle track has it.
  Trails with `mtb:scale` from 1 on are left out, they are signposted for mountain bikes.
- **A cycle street**: `bicycle_road=yes` or `cyclestreet=yes`, on a field track or a pedestrian street
  as well as on a road.
- **A road's side**: `cycleway:left/right/both`, then `cycleway`, which in a one-way street means the
  side where cars drive (left in the UK, Ireland, Malta, Cyprus and on the islands), and
  `opposite_*` the other. `cycleway:<side>:lane` tells `exclusive` from `advisory`; `pictogram` and
  `shared_lane` are bikes painted on the road and no lane. `sidewalk:<side>:bicycle=designated` is a
  pavement for both.
- **Mapped twice**: OSM has a track as a way of its own or as a tag of the road, now and then as both.
  A road's track is left out where a separate one runs within 10 m of where it should be along most of
  it. The same check takes the `×` from a road whose `cycleway=no` only means that the track beside it
  is mapped on its own.
- **Left out**: ways nobody may ride (`bicycle=no/dismount`, `access=private` without a permission for
  bikes), `separate` (the track is a way of its own), motorroads.

`cycleways.test.ts` has a real street for each of these.

## Measured

All 49 countries, OSM of 24 December 2026, `cycleways.ts` prints the kilometres:

| Country | Tracks km | Lanes km | Shared km | Cycle streets km | Main roads with nothing km | Main roads nobody has mapped it for |
|---|---:|---:|---:|---:|---:|---:|
| **All** | 167,439 | 33,484 | 267,207 | 5,615 | 261,916 | 85 % |
| Germany | 23,755 | 3,470 | 82,874 | 2,390 | 66,955 | 50 % |
| France | 16,321 | 10,962 | 26,437 | 284 | 59,460 | 81 % |
| United Kingdom | 9,760 | 2,131 | 31,741 | 16 | 19,585 | 84 % |
| Netherlands | 26,550 | 2,940 | 11,326 | 615 | 2,708 | 32 % |
| Sweden | 7,493 | 311 | 19,039 | 17 | 7,759 | 90 % |
| Poland | 14,538 | 946 | 11,094 | 57 | 10,013 | 89 % |
| Italy | 10,057 | 1,329 | 14,574 | 211 | 25,004 | 85 % |
| Finland | 3,421 | 67 | 21,181 | 14 | 6,377 | 84 % |
| Belgium | 12,794 | 3,941 | 3,606 | 1,386 | 3,094 | 52 % |
| Denmark | 9,766 | 1,452 | 6,493 | 23 | 3,764 | 62 % |
| Spain | 10,006 | 536 | 4,066 | 256 | 8,614 | 93 % |
| Norway | 691 | 296 | 10,076 | 2 | 1,968 | 96 % |
| Austria | 2,268 | 345 | 5,917 | 174 | 8,443 | 72 % |
| Switzerland | 1,188 | 2,202 | 3,101 | 23 | 4,554 | 60 % |
| Hungary | 4,018 | 369 | 1,524 | 1 | 3,131 | 86 % |

The columns are the kinds of lines above. A road with the same on both sides counts once. 19,056 km of
the tracks are tags of a road, among them pavements signposted for both. "Shared" are ways with walkers
and field tracks signposted for bikes (257,853 km), advisory lanes (7,267 km) and bus lanes (2,087 km).
"Nothing" means on both sides. "Nobody has mapped it for" is the part of the main roads' length (trunk
to tertiary, where bikes may ride) that has no tag about tracks, lanes or cycle streets. **That is 85 %
in Europe**, 32 % in the Netherlands and 99 % in Türkiye, and 94 % on small streets. So a road without a
line is unknown, and the legend says so. Small streets with `cycleway=no` (228,000 km) aren't in the
tiles: nobody expects a track there.

- **Archive**: 205 MB, 653,243 tiles of zoom 11 to 14. The fullest one (zoom 11) has 42 kB, the average
  0.3 kB.
- **Build**: 5:50 minutes on GitHub's runner with four cores, on top of the filtering that all map
  layers share, with at most 3.5 GB of memory. The filtered extract of all layers grows from 4.41 to
  4.76 GB.
- **Offline regions**: the Netherlands 22.8 MB, Niedersachsen with Bremen 17.0 MB, Bavaria 14.3 MB
  (its map and routing have 2.8 GB). Half of the 123 regions grow by less than 1.5 MB. On the server they
  are recipes of the main archive (ADR 0018), not copies.

## A server or region without them

As with the [pistes](pistes.md#a-server-or-region-without-them): a server with older data has no
archive, and then the cycling map is the map of its routes, as it was. The web asks once (`HEAD`) when
the layer is switched on; a failure other than 404 is said on the card, because a road without a line
would look like a road without a track. Offline, the Android app has the tracks and lanes of a
downloaded region (`<id>.<build>.cycleways.pmtiles`) while the signed routes still come from the server.

## Getting them onto a server

`build-overlays.sh cycleways` (part of a plain `build-overlays.sh`), then `build-offline.sh` for the
Android app's regions. The places service must know the pistes' generation of file names first
([pistes.md](pistes.md#getting-them-onto-a-server)); nothing else depends on the order.
