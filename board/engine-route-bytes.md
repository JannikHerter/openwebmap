# Engine: how many bytes and round trips does a route without a server need?

**Verdict (2026-12-24): possible, with a lot of room.** In the seven countries (19.0 M nodes, 44 M road arcs, more than the classic DIMACS
Europe graph), an exact car route of more than 1,000 km costs a client with nothing cached **226 KB (median; worst of 200: 256 KB) in 4 round trips, plus one for a
directory of about 180 KB** _(directory size estimated)_, and a second route near by about 45 KB. All 1,200 routes have exactly the travel time of a plain Dijkstra, also when they are answered from the
compressed blocks alone. For all of Europe I expect 0.3–0.6 MB _(estimate, below)_. The bytes don't decide this project: the size of the stored ways, live publishing and turn costs in full detail do.

Everything here is measured on this PC unless marked _(estimate)_. Weights are length / speed in 0.1 s. No turn costs except where said.

## One route, cold, seven countries

Cells of 1,024 nodes, search blocks of nominally 32 KB for both directions (a range is about half), codec: varint columns + deflate. 200 pairs per class. KB = 1,024 bytes, columns after the ranges are medians.

| km | total KB p50 / p95 / max | round trips after the directory p50 / max | ranges p50 / max | find both roads | end cells | search | geometry + names | second route, ends moved up to 5 km |
|---|---|---|---|---|---|---|---|---|
| 0-10 | 201 / 230 / 241 | 3 / 4 | 23 / 38 | 22 | 15 | 148 | 13 | 43 |
| 10-50 | 201 / 231 / 244 | 4 / 4 | 28 / 43 | 22 | 15 | 147 | 15 | 47 |
| 50-150 | 204 / 233 / 240 | 4 / 4 | 33 / 47 | 22 | 15 | 146 | 19 | 48 |
| 150-500 | 213 / 240 / 258 | 4 / 4 | 39 / 55 | 22 | 16 | 146 | 30 | 49 |
| 500-1000 | 219 / 248 / 277 | 4 / 4 | 45 / 61 | 22 | 15 | 143 | 40 | 47 |
| > 1000 | 226 / 247 / 256 | 4 / 4 | 54 / 66 | 22 | 15 | 138 | 52 | 43 |

The round trips: (0) directory, kept for the life of a data version → (1) locate tiles of both points → (2) both end cells and all blocks above them → (3) what the
found shortcuts consist of → (4) geometry and names. After (2) the travel time and a rough line are known.

**The hypothesis holds for the search**: all blocks are known from the two cells, one parallel round trip. **It fails for unpacking**: going down block by block costs
megabytes (Benelux, 150–500 km, 64 KB blocks: 2.6 MB more, 3 to 5 more round trips). Hence the separate file of finished ways.

## Block sizes and alternatives (seven countries, > 1,000 km, medians)

| | total KB | search KB | ranges |
|---|---|---|---|
| blocks of 4 KB | 150 | 61 | 78 |
| **16 KB** | **173** | **84** | **57** |
| 32 KB | 226 | 138 | 54 |
| 64 KB | 308 | 216 | 52 |
| 256 KB | 699 | 613 | 50 |
| ancestor tables instead of search blocks (without live traffic) | **96** | **6** | 46 |
| partition overlay (MLD/CRP, 5 levels of cells from the same dissection) | – | 551 | 9 (search only) |
| 32 KB, every shortcut's way stored whole | 208 | 121 | 29 (3 round trips) |

- *Ancestor table*: per cell, the distances from its border nodes to all nodes above it, pruned. The best idea for bytes, but traffic changes nearly all of them.
- MLD: 40 pairs per class, 0 of 240 wrong; it reads all neighbour cells of each level. A cleverer selection would save something, at the price of round trips.
- zstd-19 is 3–5 % smaller than deflate: not worth a decoder.

## CPU, counted
Search space of a node: 715 nodes and 125,144 arcs on average (max 1,011 / 223,248), of which a search needs 681 nodes and **39,285 arcs per direction**. That is milliseconds in WebAssembly _(estimate)_.

## Files (seven countries, one car profile)

| file | size |
|---|---|
| directory | 0.18 MB _(estimate, 5 bytes per tile)_ |
| locate tiles (36,491) | 404 MB |
| cells: arcs, middles (33,398) | 204 MB, + 9 % for the parents |
| **search blocks above the cells** | **12 MB, all of them** |
| ways of shortcuts, geometry + names | 2.4 GB (9.6 GB if every shortcut has its own copy) _(raw size counted: 2.8 and 10.8 GB; compression from a sample of only 137 and 327 records)_ |
| lists of these pieces | 76 MB _(estimate, 6 bytes per piece)_ |
| geometry inside the cells | about 0.5 GB _(estimate)_ |
| ancestor tables, optional | 249 MB |

"Always cached top": the first block is only 20 KB, and caching it saves 20 KB. The whole search file is 12 MB, so an app could simply keep all of it.

## Live traffic (seven countries)

| | today's feed: 95,907 road pieces, 4,530 closed, nearly all in NL | simulated: 150,395 pieces in clusters |
|---|---|---|
| shortcuts with another weight, by subtree of the lower node: ≤ 256 / 1 k / 16 k / 131 k / 1 M / all | 0.3 / 2 / 4 / 6 / 9 / 12 % | 0.7 / 4 / 9 / 23 / 49 / 73 % |
| "changed weights, the same for everyone", search blocks, one file | **0.51 MB** | **1.30 MB** |
| the same per block: pieces, p50 / p95 / max | 146 of 346, 0.5 / 21 / 37 KB | 335 of 346, 2.7 / 10 / 19 KB |
| the same for the cells | 0.60 MB, 2,089 of 33,398 cells | 1.24 MB, 3,694 cells |
| shortcuts that go another way, as lists of stored pieces | 3.5 MB | 12 MB |
| what a route of > 1,000 km reads on top, p50 / max | 24 / 76 KB | 64 / 78 KB |
| the same, worst route of any class | 127 KB | 131 KB |
| full customization | 407 M triangles, 3–5 s on one busy core, + 4–9 s to find the needed arcs | same |
| incremental, share of the triangles of a full one | 64 % | 121 % |

A full customization every minute is cheap, an incremental one not worth its code. 30 live routes per scenario were compared with Dijkstra: 0 wrong.

## Turn costs, once, as a size estimate (Benelux, 150–500 km)
A node per directed road, a cost for left, right and sharp turns, the simple turn bans.

| | without | with | factor |
|---|---|---|---|
| total KB | 178 | 210 | 1.2 |
| search KB | 118 | 148 | 1.25 |
| needed arcs per search and direction | 9,782 | 21,844 | 2.2 |
| search file / cells / ways | 2.7 / 42 / 433 MB | 8.2 / 137 / 939 MB | 3.0 / 3.3 / 2.2 |
| triangles of a full customization | 60 M | 655 M | 11 |

0 of 240 routes wrong. The client hardly notices turn costs, the build and the live customization do: about 4.5 G triangles for the seven countries _(estimate)_.

## All of Europe _(estimate)_
- Size: Valhalla's Europe graph is 34 GB against 8.4 GB here, so about 4 times the nodes.
- Separators: the average border of a cell doubles with every 8 times more nodes (9.2, 18.4, 37.4, 72.3, 148.4 from 512 to 2 M nodes), so it grows with n^(1/3) and the arcs above a node with about n^(2/3).
- Measured from Benelux to the seven countries (4.9 times the nodes): search KB × 1.25 (n^0.14), needed arcs × 4.0 (n^0.87, steeper than the theory).
- With 4 times the nodes the search part grows by 1.2 to 3.3 times, so a long route needs **about 0.3 to 0.6 MB**. Search file about 50 MB, everything about 15 GB per profile.

## Recommended layout
1. **Order**: nested dissection, nodes numbered so that every subtree is contiguous. Topology and weights of the *needed* arcs only; up and down separate, as each end reads one direction.
2. **Cells** of up to 1,024 nodes (whole subtrees): arcs, middles, parents. The geometry inside them apart, in parts of 256 nodes.
3. **Search blocks of 16 KB**: connected top parts of the dissection tree, biggest subtree first. Everything a cell needs is one list of offsets, stored in the locate tile, so no index is read.
4. **Ways**: a shortcut gets its own geometry record only where it crosses a whole cell of a level (1 k, 16 k, 256 k nodes); longer ones are lists of pieces.
5. **Locate tiles**: a kd-tree of about 11 KB per tile. For Europe split the directory in two, or name tiles by coordinates, to avoid another round trip.
6. **Live**: every minute new search blocks (12 MB, or 0.5–1.3 MB as changes) and changes per cell, bound to one build. Start with whole blocks: the client reads the live block *instead of* the static one, which needs no patching code.
7. **Ancestor tables** as an extra for routes without traffic.

## What could still break it
- **Options and profiles**: "avoid motorways", bikes and trucks each need their own needed arcs, ways and live files. This multiplies the gigabytes, not a client's bytes.
- **Live ways**: the 3.5–12 MB of lists assume that every shortcut's way is stored (the 9.6 GB variant). With the small variant the lists get longer. Not measured, the weakest part of the live design.
- **40 to 60 ranges in parallel** need HTTP/2 or 3 and a CDN that caches ranges of gigabyte files. Headers (some 10–25 KB _(estimate)_) are not counted.
- **Privacy**: the host sees which cells are read, so roughly where a route starts and ends.
- Somebody still has to customize every minute and upload.

## Not measured
- Nothing ran in a browser or over a network; round trips are counted, connection setup is not.
- Ends are road junctions, not points along a road, and a point close to a tile's border may need a second tile.
- Lanes, signs and what instructions need beyond geometry, names, times and road class; bans over several roads (8,317 starts in the data); time-dependent closures.
- Decoded for real: cells and search blocks. Locate tiles, ways, lists and live changes were encoded and weighed, but no client reads them yet. Pointers in the locate tiles are not counted.
- The simulated jams are my invention, and today's feed is almost only the Netherlands.
- Pairs share sources (3 to 7 targets each), and random junctions favour towns.

## Rerun
In `work/engine/route-bytes` (own git repo, raw outputs in `results/`):
```
./run.sh extract <valhalla_tiles.tar> <traffic.tar> data/all        # 30 s; add a box (min lon, min lat, max lon, max lat) for a part
./pipeline.sh all                                                    # order 13 min, reference routes 21 min on 2 busy cores, 1.2 GB
<repo>/scripts/dev/heavy-lock.sh --profile research --max-hold 120 -- $PWD/seven.sh     # 12 min, up to 6.6 GB
<repo>/scripts/dev/heavy-lock.sh --profile research --max-hold 60 -- $PWD/last.sh       # bytes-only check, Benelux, turns
```
`last.sh` also needs Benelux: `./run.sh extract … data/bnl 2.3 49.4 7.3 53.7`, then `./pipeline.sh bnl`. Finished steps are skipped: delete the file in `logs/` to repeat one (for the turn costs all `bnl-turns*`, their data is deleted). Own dissection: `src/order.rs` (take it from commit 632315a or later).
