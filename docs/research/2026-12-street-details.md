# Trees, zebra crossings, lanes, benches and lamps on the map (2026-12)

The comparison with OpenMapX found that its map shows trees, benches, street lamps, crossings and
lane markings from close by, and ours nothing between the houses and the street. This note says what
OSM has of it in our 49 countries, what it costs, and why only the trees are on the map
([data-sources/trees.md](../data-sources/trees.md)).

| | On the map | Why |
|---|---|---|
| Mapped trees, flat on a tilted map | **yes** | parks, avenues and squares become recognizable, for 1 to 4 % more triangles |
| Trees that stand up | no | an avenue's trees hide the avenue |
| Trees on the flat map | no | every view from zoom 17 on would load them; the flat map should cost what it does |
| Zebra crossings | no | our streets are wider or narrower than real ones, a true zebra looks like stairs |
| Lanes and turn arrows | no | no room in the street, and the web's driving view has them for the trip's own road |
| Benches, street lamps | no | hundreds of dots that nobody can tell apart |

## What OSM has

COVERAGE_TABLE

## Trees: flat or standing

Counted on the web, 1280 × 800 at a pixel ratio of 2, tilted by 55 to 60°, triangles of one frame:

| View | without | flat crowns | standing crowns |
|---|---:|---:|---:|
| Vienna, Prater, zoom 17 (1,774 trees) | 140,231 | 145,953 | 203,202 |
| Vienna, Ring, zoom 17 | 238,368 | 242,250 | 270,650 |
| Vienna, Ring, zoom 18 (366 trees) | 74,325 | 75,685 | 87,379 |
| Berlin, Friedrichshain, zoom 18 | 39,653 | 40,121 | 43,645 |

(The trial's layers, crossings included. The finished ones are below.) The standing ones, eight-sided
prisms, looked better in an empty park. But the trees of the Prater's Hauptallee, four rows of them,
hid the Hauptallee, its name and the ways beside it. Low ones hide less and look like hedges. They also
need outlines in the tiles, twice the bytes. A flat crown can lie *below* the street, so it can't hide
anything.

The finished layers, before → after:

| View | Triangles | Draw calls | Requests and bytes of trees |
|---|---:|---:|---:|
| Prater, zoom 17 | 140,025 → 145,747 | 990 → 1,151 | 8, 53 kB |
| the same on a phone (412 × 860) | 80,119 → 83,537 | 494 → 579 | 5, 36 kB |
| Ring, zoom 17 | 234,504 → 238,511 | 636 → 739 | 6, 39 kB |
| Ring, zoom 18 | 74,325 → 75,653 | 802 → 962 | 5, 34 kB |
| Vienna, Alsergrund, zoom 18.3 | 48,473 → 49,065 | 588 → 696 | 3, 20 kB |
| Krems, zoom 17.2 | 55,980 → 56,406 | 638 → 727 | 7, 25 kB |
| Ring, zoom 18, flat | 26,213 → 26,213 | 224 → 224 | 0 |
| Ring, zoom 16.5, tilted | 344,150 → 344,150 | 519 → 519 | 0 |

The draw calls are two layers times the tiles in view, and MapLibre's mask for each tile.

Android, the Prater at zoom 17.5 on an emulator, by MapLibre's own statistics: 106 → 109 draw calls, and
6.7 → 6.5 ms for a frame (median of 60, the difference is noise). The flat map has 47 draw calls and asks for
nothing of the trees. **Frame times on a real phone were not measured.**

## Zebra crossings

Only `crossing:markings=zebra` and the older `crossing=zebra` (or a `crossing_ref` of a zebra) say
that there is one. `crossing=marked` doesn't: it can be two lines of dots. OpenMapX draws a zebra for it,
which invents most of Berlin's: there 2 % of 20,380 mapped crossings are zebras, in Vienna 26 % of 14,173.

They were drawn along the road's direction, in white and in grey, at the size of the street. In the two
places of Vienna with the most of them there are five to eight in a view, each a few pixels of stripes.
White ones can't be seen on our white streets. Grey ones look like the stairs of our own map, beside
which they lie. The reason is that the map draws streets schematically: a street with two lanes is 12 to
16 pixels wide at zoom 18, where a true one would be about 34. A zebra as wide as our street is too small
to read, and a true one doesn't fit. That needs streets in true width first, which is another map.

## Lanes and turn arrows

The same width decides it: 16 pixels for two or more lanes, with the street's name in the middle. The
number of lanes is mapped well on main roads (Luxembourg: 98 %), `turn:lanes` hardly (2 %), widths
hardly (1 %). Where lanes matter, on the road of a trip, the web's 3D driving view already draws them,
with arrows, from the routing graph and in true width (`apps/web/src/nav/streetScene.ts`).

## Benches and lamps

As dots they are noise beside the trees, as icons they would push names of places away. Lamps say
where it is lit, which the ways' `lit` says better. "The nearest bench" is a good question, but one for
the search: a category there helps more than a thousand dots.

## How it was measured

OSM of 24 December 2026, the 49 countries of `scripts/data/regions.sh`, on GitHub's runners. "Built-up"
is a tile of zoom 15 (about 800 m wide in Central Europe) with at least two kilometres of residential
streets. The weights are tippecanoe's tiles of zoom 15 with only what a map would draw.
