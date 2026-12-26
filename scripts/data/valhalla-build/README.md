# Our Valhalla for building routing graphs

`scripts/data/build-routing.sh` builds graphs with an image of its own:
`scripts/data/build-routing-valhalla.sh` compiles `valhalla_build_tiles` from Valhalla 3.9.3
with four patches and puts it into the upstream image. The service has an image of its own with
another patch (`infra/valhalla`, lower bounds for long routes,
[ADR 0023](../../../docs/decisions/0023-lower-bounds-for-long-routes.md)): it reads the finished
graph and doesn't touch how one is built. `VALHALLA_BUILD_IMAGE=upstream` builds without the patches.

- `build.patch` makes large builds fast with little memory. It doesn't change the graph.
- `border-control.patch` changes the graph: customs posts stay out of shortcuts (below).
- `speed-limits.patch` changes the graph: driving times use the tagged speed limit (below).
- `learned-speeds.patch` changes the graph: Dutch main roads with a limit above 50 get a speed of their own (below).

## The problem

The build writes what it parsed into temporary files several times the size of the graph
(`ways.bin`, `way_nodes.bin`, `nodes.bin`, `edges.bin`, `edge_shapes.bin`) and reads them through
`mmap`. `nodes.bin` is sorted by place, tile after tile. The files it points into are in the
order of the OSM way ids, so by age: neighbouring streets lie gigabytes apart. While the files
fit into memory nobody notices. Once they don't, nearly every edge of every tile costs a
disk read, and the kernel reads some more around each.

## What build.patch does

1. **Ways in map order** (`pbfgraphparser.cc`, `OrderWaysSpatially`). After the nodes are
   parsed, the ways are renumbered by the tile of their first node and, within it, along a
   Hilbert curve. Edges and shapes are made way by way, so they come out in map order too, and a
   tile's data is in one place in each file.
2. **The same edges in the same order** (`node_expander.h`). Valhalla orders equal edges of a
   node by their position in the file, which now differs. The patch compares the OSM way id
   first, which was that position's order. It sits in four bytes that were padding.
3. **Tiles in order** (`graphenhancer.cc`, `elevationbuilder.cc`, `restrictionbuilder.cc`,
   `graphvalidator.cc`). These stages shuffled their queue of tiles, so every tile's neighbours
   had to be read again.
4. **Less disk** (`sequence.h`, `graphbuilder.cc`, `util.cc`). Sorting a file gives its blocks
   back while they are merged into the sorted one, and the large temporary files are deleted
   after the last step that reads them.
5. Two switches, off by default: `VALHALLA_EXTRACT_MOVE=1` deletes each loose tile once it is in
   the archive (build-routing.sh sets it), `VALHALLA_RELEASE_INPUT=1` empties the OSM file once it
   is parsed (`VALHALLA_BUILD_RELEASE_OSM=1`, for disposable machines).

## What border-control.patch does

Passing a customs post (`barrier=border_control`) costs 600 seconds, which Valhalla adds at the
post's node. For long routes it searches on shortcuts, single edges that replace a chain of
edges. Gates and toll booths always end a shortcut, customs posts didn't: inside one their cost
was missing, so the search preferred a crossing whose ten minutes it only saw afterwards. The
patch adds them to the nodes a shortcut can't contain (`NodeInfo::can_contract`).

It matters where Valhalla searches from both ends: car routes above 500 km (shorter ones are
searched with the time of day, without shortcuts) and requests without a time. Measured around
Lake Constance (157 posts, 25 towns, two samples of 110 routes, no time given) against the best
possible route:

| Dearer than the best route | Before | After |
|---|---:|---:|
| Car, on average | 2.0 % / 2.2 % | 0.9 % / 1.1 % |
| Car, routes more than 5 % dearer | 18 / 21 | 6 / 9 |
| Truck, on average | 2.8 % / 3.1 % | 1.1 % / 1.6 % |

Most of what is left comes from Valhalla leaving out small roads far from both ends: on a graph
without any shortcuts it finds a route of the same cost for 93 of the 110 pairs, and one at most
1.8 % cheaper for the others. The patch makes a few routes worse: 3 of 110 car routes in each
sample, by up to 9 %, no truck route. All routes that
changed had a post on them, and with a fee of 0 none changes.

## What speed-limits.patch does

`default_speeds.json` has one speed per country, road class and density of roads: the average of all
roads of the class. Valhalla used it for every road and ignored a tagged `maxspeed`. So a Dutch
provincial road with a limit of 80 km/h was planned at 49 km/h, where cars drive 70, and a German motorway
at 106 instead of 122. For roads with a limit above 50 km/h the patch takes

    speed = limit^0.7 · average^0.3, at least the average, at most the limit

- Up to 50 km/h the average stays: in Rotterdam it is in the median within 8 % of what number plate cameras measure.
- Where the average is above the limit the limit counts. On motorways with a limit of 90 that made the typical miss
  larger (4 to 7 %, 74 stretches).
- "No limit" counts as 130 on motorways and trunk roads.
- Below tertiary roads the average stays: a lane's 100 is only the general limit of the countryside.
- Trucks never get more than the average (as the edge's truck speed), nor more than a tagged `maxspeed:hgv`: only
  cars were measured.
- Ramps have a rule of their own: `speed = √(limit · average)`, with at most 100 km/h as the limit. The average is
  further off there than on roads (primary roads' ramps: 39 km/h where cars drive 62), and a limit above 100 makes nobody drive a bend faster.
  Turn lanes at junctions keep the average.
- Roundabouts, driveways and rough surfaces keep their own values.
- Roads without a tagged limit keep the average. Two equal roads can so differ by a third or more in speed because
  only one of them is tagged.

**The router's own image has to be newer than such a graph**: without `infra/valhalla/speed-penalty.patch` the
eco option (`top_speed` 100) avoids motorways the more, the faster they are in the graph. The same goes for the
Android app and new offline regions: its release has to send `speed_penalty_factor` (`RoutingHttp.kt`) first.
Don't run Valhalla's `valhalla_assign_speeds` on such a graph, it would put the averages back.

Fitted on 558 stretches of Dutch roads that aren't motorways (NDW's travel times of 23 December 2026,
12:15). Checked with `apps/truth` on two graphs of the Netherlands from the same map data, with and without the patch, against
NDW's times of the next morning. "Off" is our time against the measured one in the median, without live traffic:

| Dutch roads | Stretches | Time off, before | After | More than 25 % off |
|---|---:|---:|---:|---:|
| Above 50 km/h, Zeeland, Groningen, Gelderland (not in the fit) | 229 | +29 % | +3 % | 57 % → 6 % |
| Above 50 km/h, elsewhere | 631 | +37 % | +3 % | 67 % → 9 % |
| Motorways, loops in the road | 2,446 | +4 % | +2 % | 1 % → 1 % |
| Limit of 50 or less | 469 | +18 % | +17 % | 44 % → 41 % |
| Links | 169 | +28 % | +28 % | 56 % → 56 % |

Except on the motorways the measured times come from cars' positions, which miss some of the waiting at
lights: against cameras they are 9 % too short in town. This table is from before ramps got their rule.
On 416 sections of German motorways (cars of 2019, 9-15 h) our time was 12 % too long; the formula makes
that 0 %, computed from the old graph's edges, not from a built one.

It changes routes, not only times. Between the same two graphs 35 of 291 car trips take another way (less than 80 %
shared). Over all trips the planned time is 3 to 7 % shorter in the median, by distance. Bikes read a road's speed as stress: 4 of 110 rides changed, with as many
kilometres on main roads without a bike lane as before. Trucks: 1 of 105.

The ramps' rule was fitted on 883 Dutch ramps (24 December 2026, noon). Checked with two more graphs from the same map data, with
and without it, against NDW's times of the same day, 13:19; both on quiet roads:

| Dutch ramps | Stretches | Time off, before | After | More than 25 % off |
|---|---:|---:|---:|---:|
| Measured by cars' positions, all | 793 | +24 % | +5 % | 52 % → 22 % |
| of these in Zeeland, Groningen, Gelderland (not in the fit) | 95 | +32 % | +6 % | 56 % → 26 % |
| of these with traffic lights | 126 | +22 % | −13 % | 57 % → 37 % |
| Loops in the road | 129 | +13 % | +7 % | 29 % → 15 % |

Two kinds got worse, both on motorways, where we were already too fast: ramps with a limit of 130 (25 stretches, 14 % too fast → 22 %)
and ramps with traffic lights (21 stretches, 20 % → 26 %). The wait at lights isn't in the graph. German ramps tagged
`maxspeed=none` may do the same: not measured. Of the tool's 28 groups (by source, class and limit, ramps and roads together) none got
worse, but the camera stretches (17) are too few to tell. 13 of 387 car trips take another way, and the
planned time is 1 to 3 % shorter in the median, by distance. No bike (110) or truck (105) trip does.

The table's speeds are those of a quiet day. The rush hour is live traffic's job.

## What learned-speeds.patch does

An average says the same about every road of a class with the same limit. The Dutch road authorities publish measured travel times
(NDW, CC0) for a part of the main roads. From these a model learns what makes a road slow or fast (class, limit, lanes,
lights, junctions, bends, houses and shops around it: only what OpenStreetMap knows), and says it for all of them with a limit above 50 km/h
(or none tagged, outside towns), from motorway to tertiary: 126,826 ways, `learned-speeds.bin`. The patch reads that file and gives
the edges of these ways their speed, after the rules above and before the shortcuts and the lower bounds are computed. The graph doesn't grow.

- A road that isn't in the file keeps its speed from the rules above: smaller roads, new ways, all other countries.
- Never above the limit that is tagged when the graph is built, in that direction: it may be newer than the file. Where
  Valhalla knows an advisory or practical speed, it takes that for the limit. A truck never gets faster than before.
- These are speeds of quiet hours, and estimates: the app must not show them as measured. The rush hour is live traffic's job.
- A missing or damaged file stops the build.

**Not for limits up to 50.** The times come from cars' positions, which miss most of the wait at traffic lights: cameras in Rotterdam see
about 18 s more per light, and the router adds next to nothing for one. With learned speeds these streets were 27 % too fast against the cameras
(47 stretches), with the averages 14 %. The driving speeds are probably good: they can come in once the router knows the lights.

`apps/truth` compared two graphs of the Netherlands from the same map data, with and without learned speeds. Only stretches wholly inside
provinces nothing was learned from, limits above 50. "Miss" is the median distance from the measured time:

| Dutch roads | Stretches | Miss before, 24 December 2026 | After | Before, 25 December | After |
|---|---:|---:|---:|---:|---:|
| Cars' positions, all | 3,590 | 10.9 % | 8.7 % | 12.3 % | 9.8 % |
| Loops in the road, all | 535 | 5.0 % | 4.6 % | 5.4 % | 5.0 % |
| Primary roads, limit 80 | 1,044 | 10.9 % | 5.4 % | 10.2 % | 4.6 % |
| Secondary roads, limit 80 | 179 | 8.7 % | 6.3 % | 9.3 % | 6.5 % |
| Trunk roads, limit 100 | 310 | 5.6 % | 3.8 % | 5.4 % | 6.1 % |
| Motorways, limit 100 | 1,443 | 11.4 % | 11.0 % | 13.3 % | 13.0 % |
| Ramps of motorways, limit 100 | 90 | 7.5 % | 4.3 % | 10.1 % | 4.2 % |

(The stretches are the first day's; a few less on the second.) Not beyond chance: loops and trunk roads on the second day, secondary roads
on the first. Both days are holidays: nothing here says how good it is on a working day. On motorways cars drive faster than the
limit and we don't plan that. No class or limit got worse beyond chance. Weak spots: ramps of primary roads with a limit of 100 (22 stretches)
went from 2 to 12 % too fast, and roads above 50 with traffic lights have no cameras to compare with: against cars' positions they are
4 to 8 % too fast on the first day, in truth probably more.

Edge by edge, 276,390 of 11.4 million edges (without shortcuts) have another speed: none with a limit up to 50, none above its limit, and no truck is faster.
135 of 882 car trips take another way, 8 of 300 bike trips (with as many kilometres on main roads without a bike lane as before) and 6 of 263 truck trips.
**Whether the changed ways are really faster isn't known**: hardly any of them was measured from end to end in provinces nothing was learned from.

To learn again, from the archive of the live feeds (docs/data-sources/archive.md): `scripts/data/learned-speeds/run.sh <from> <to>`, with quiet
hours of a day without much traffic. The file here is from 24 December 2026, 08:47 to 11:41 UTC, in the Christmas holidays. The script also
hides one of nine provinces after the other and says how far the times are off on the roads there, with the speeds as they go into the file:

| 24 December 2026, all ways of the stretch in the file | Stretches | Class × limit average | Learned |
|---|---:|---:|---:|
| Motorways, trunk roads | 6,553 | 8.6 % | 7.8 % |
| Others | 3,948 | 12.5 % | 7.8 % |

(Sum of the errors in time by the sum of the times. The learned speeds stop at the limit, the average doesn't.)

Zeeland, Groningen, Gelderland and the number plate cameras are never learned from: `apps/truth` judges there. A stretch that touches these
provinces is skipped here, and only one wholly inside is judged (each run writes the border it used, `held-back.geojson` in the work folder).

**Only for countries with measurements of their own.** The same model, learned from five other countries, was worse than the plain average
in Rennes (18.0 against 15.6 %) and no better in Padua (29.2 against 29.1 %).

## Limits

build-routing.sh is not affected by these: it merges the extracts into one file, sorted by id, and
starts every build in an empty directory.

- **No resuming.** Files are freed while they are read. After a crash or a full disk start over
  from the OSM file; a `parsenodes` that was killed must not be run again on what it left, it
  wouldn't notice the holes.
- **One OSM file.** With several, or with `pedestrian_areas` on, the edges of a node can come
  out in another order than upstream's. That is a different numbering, not a wrong graph.
- Two different ways that both start and end at the same node and tie in every property
  Valhalla sorts by can come out in another order. Not seen in Belgium.
- Way ids above 2^32 stop the build (OSM is at 1.4 billion).
- Valhalla's own tests don't compile with the patch (`ParseNodes` has one more parameter).

## A new Valhalla version

`infra/valhalla/Dockerfile` and `VERSION` / `COMMIT` in build-routing-valhalla.sh have to name the
same version, the script refuses otherwise. To move the patch:

```bash
git clone --recurse-submodules --branch <version> https://github.com/valhalla/valhalla.git && cd valhalla
git apply --3way <this folder>/build.patch     # fix conflicts, then:
git diff HEAD >…/scripts/data/valhalla-build/build.patch
git commit -am build && git apply --3way <this folder>/border-control.patch     # the same again
git commit -am border && git apply --3way <this folder>/speed-limits.patch      # and again
git commit -am limits && git apply --3way <this folder>/learned-speeds.patch    # and again
```

Then check that the graph is still upstream's with build.patch alone: build a country with each
(`scripts/bench/valhalla-build/run.sh`, `IMAGE=` selects the image) and compare the tiles
(`scripts/bench/valhalla-tiles.py diff`) and the answers (`scripts/bench/valhalla-compare.py`).
Two upstream builds differ in a few tiles as well
(docs/research/2026-12-routing-build-scale.md): that is the measure.
