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

In all: 21.2 million trees, 1.4 million rows of trees (186,000 km), 5.3 million crossings (38 % of them
zebras), 2.7 million benches and 4.6 million street lamps. They are spread unevenly: half of the trees are
in 26,762 tiles, and 18 % of the built-up tiles have 20 trees or more, from 1 % in Romania to 47 % in the
Netherlands, more only in the smallest countries. **Elsewhere the map shows no trees, though there may be
many.** Only 3 % have the width of their crown, and 4 % a height.

As tiles, all 49 countries:

| Layer, zoom 15 | Size | Tiles | Fullest tile | 99 % are below |
|---|---:|---:|---:|---:|
| Trees | 132.2 MB | 613,585 | 29 kB | 2.3 kB |
| Tree rows | 45.7 MB | 446,325 | 9 kB | 0.5 kB |
| Crossings | 49.0 MB | 270,107 | 3 kB | 0.9 kB |
| Benches | 35.3 MB | 477,265 | 3 kB | 0.4 kB |
| Street lamps | 31.8 MB | 168,377 | 10 kB | 1.4 kB |
| Lanes, with turns and markings | 299.4 MB | 1,548,622 | 4 kB | 0.8 kB |

Zoom 16 would weigh 23 % more for trees, and up to four times as many tiles for the same view.

<details><summary>Per country, by the number of trees</summary>

| Country | Trees | Tree rows, km | Built-up tiles with 20 trees | Crossings | Zebras among them | Benches | Lamps | Main roads with `lanes` | with `turn:lanes` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **All** | 21,219,674 | 185,846 | 18 % | 5,312,319 | 38 % | 2,662,471 | 4,561,556 | 52 % | 2 % |
| Germany | 4,277,737 | 53,941 | 27 % | 499,166 | 11 % | 856,503 | 1,142,380 | 71 % | 5 % |
| France | 2,878,252 | 41,865 | 27 % | 1,423,314 | 55 % | 307,048 | 791,715 | 36 % | 1 % |
| Italy | 2,148,614 | 13,226 | 18 % | 543,627 | 39 % | 149,249 | 256,095 | 54 % | 0 % |
| United Kingdom | 1,874,298 | 11,226 | 24 % | 376,715 | 10 % | 168,103 | 416,243 | 60 % | 1 % |
| Poland | 1,823,624 | 14,018 | 17 % | 481,870 | 35 % | 230,313 | 382,163 | 53 % | 3 % |
| Spain | 1,494,700 | 3,751 | 19 % | 576,118 | 47 % | 131,262 | 222,242 | 53 % | 1 % |
| Netherlands | 1,046,358 | 4,204 | 47 % | 98,556 | 51 % | 112,767 | 122,869 | 56 % | 7 % |
| Switzerland | 1,044,368 | 760 | 47 % | 94,115 | 57 % | 106,839 | 79,612 | 64 % | 3 % |
| Ireland and Northern Ireland | 1,002,485 | 5,374 | 47 % | 96,745 | 6 % | 12,846 | 118,039 | 64 % | 0 % |
| Austria | 615,522 | 2,357 | 24 % | 77,382 | 33 % | 104,910 | 67,711 | 53 % | 3 % |
| Sweden | 424,502 | 1,121 | 12 % | 85,903 | 14 % | 35,182 | 216,773 | 48 % | 1 % |
| Belgium | 401,014 | 5,495 | 25 % | 121,152 | 49 % | 66,627 | 108,964 | 51 % | 4 % |
| Portugal | 271,342 | 2,004 | 10 % | 122,871 | 39 % | 18,389 | 21,108 | 47 % | 2 % |
| Denmark | 265,633 | 6,359 | 21 % | 30,792 | 39 % | 26,642 | 67,907 | 60 % | 2 % |
| Finland | 212,110 | 491 | 8 % | 120,199 | 15 % | 19,535 | 128,620 | 43 % | 1 % |
| Czech Republic | 152,414 | 2,484 | 11 % | 105,682 | 41 % | 90,913 | 68,414 | 33 % | 2 % |
| Moldova | 130,493 | 1,735 | 3 % | 8,044 | 5 % | 2,546 | 65,334 | 30 % | 0 % |
| Norway | 122,771 | 403 | 9 % | 43,097 | 39 % | 20,558 | 53,612 | 20 % | 1 % |
| Hungary | 114,831 | 4,273 | 8 % | 35,047 | 45 % | 31,804 | 40,303 | 53 % | 3 % |
| Latvia | 107,731 | 2,344 | 25 % | 18,730 | 19 % | 17,522 | 14,078 | 31 % | 0 % |
| Slovakia | 106,545 | 1,743 | 9 % | 52,808 | 66 % | 36,636 | 29,944 | 53 % | 2 % |
| Lithuania | 89,989 | 1,298 | 5 % | 16,821 | 35 % | 9,500 | 800 | 34 % | 2 % |
| Croatia | 89,586 | 234 | 11 % | 28,977 | 32 % | 14,419 | 11,863 | 54 % | 2 % |
| Estonia | 81,679 | 452 | 19 % | 22,520 | 41 % | 14,762 | 46,137 | 50 % | 1 % |
| Romania | 79,661 | 773 | 1 % | 61,656 | 19 % | 7,937 | 4,509 | 83 % | 1 % |
| Luxembourg | 79,116 | 821 | 64 % | 12,299 | 56 % | 9,668 | 7,952 | 98 % | 2 % |
| Greece | 62,909 | 423 | 3 % | 24,871 | 25 % | 15,595 | 13,232 | 61 % | 1 % |
| Slovenia | 51,923 | 91 | 10 % | 25,758 | 41 % | 9,588 | 7,632 | 47 % | 2 % |
| Serbia | 40,797 | 879 | 2 % | 40,100 | 65 % | 6,891 | 6,444 | 68 % | 2 % |
| Bosnia and Herzegovina | 35,988 | 155 | 3 % | 7,299 | 25 % | 1,749 | 1,756 | 53 % | 1 % |
| Bulgaria | 30,774 | 595 | 2 % | 22,104 | 45 % | 10,793 | 3,884 | 52 % | 1 % |
| Albania | 18,137 | 129 | 3 % | 5,379 | 43 % | 4,966 | 3,434 | 60 % | 1 % |
| Liechtenstein | 11,926 | 9 | 97 % | 1,118 | 44 % | 656 | 241 | 89 % | 3 % |
| Cyprus | 7,272 | 240 | 3 % | 5,674 | 6 % | 1,933 | 275 | 59 % | 2 % |
| Montenegro | 5,882 | 17 | 1 % | 3,884 | 57 % | 1,250 | 1,238 | 69 % | 2 % |
| Kosovo | 5,649 | 37 | 1 % | 2,428 | 20 % | 518 | 84 | 36 % | 0 % |
| Iceland | 4,787 | 290 | 8 % | 10,611 | 10 % | 1,814 | 37,226 | 53 % | 0 % |
| Malta | 2,758 | 29 | 26 % | 1,514 | 28 % | 1,498 | 54 | 71 % | 0 % |
| North Macedonia | 2,288 | 183 | 2 % | 3,477 | 9 % | 893 | 128 | 38 % | 1 % |
| Isle of Man | 982 | 9 | 19 % | 1,710 | 2 % | 630 | 247 | 27 % | 0 % |
| Andorra | 849 | 3 | 30 % | 965 | 33 % | 141 | 2 | 55 % | 1 % |
| Monaco | 667 | 0 | 86 % | 641 | 50 % | 252 | 29 | 88 % | 0 % |
| Guernsey and Jersey | 517 | 5 | 5 % | 293 | 38 % | 507 | 18 | 41 % | 0 % |
| Faroe Islands | 194 | 0 | 4 % | 287 | 25 % | 317 | 245 | 63 % | 0 % |

</details>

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

The same width decides it: 16 pixels for two or more lanes, with the street's name in the middle. The number
of lanes is mapped on half of the main roads (52 %), `turn:lanes` hardly (2 %), widths hardly (3 %). Where
lanes matter, on the road of a trip, the web's 3D driving view already draws them, with arrows, from the
routing graph and in true width (`apps/web/src/nav/streetScene.ts`).

## Benches and lamps

As dots they are noise beside the trees, as icons they would push names of places away. Lamps say
where it is lit, which the ways' `lit` says better. "The nearest bench" is a good question, but one for
the search: a category there helps more than a thousand dots.

## How it was measured

OSM of 24 December 2026, the 49 countries of `scripts/data/regions.sh`, on GitHub's runners. "Built-up" is a
tile of zoom 15 (about 800 m wide in Central Europe) with at least two kilometres of residential streets.
"Zebras" include the few ladder crossings. The weights are tippecanoe's tiles of zoom 15 with only what a
map would draw.
