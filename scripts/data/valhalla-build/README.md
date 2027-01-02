# Our Valhalla for building routing graphs

`scripts/data/build-routing.sh` builds graphs with an image of its own:
`scripts/data/build-routing-valhalla.sh` compiles `valhalla_build_tiles` from Valhalla 3.9.3
with five patches and puts it into the upstream image. The service has an image of its own with
another patch (`infra/valhalla`, lower bounds for long routes,
[ADR 0023](../../../docs/decisions/0023-lower-bounds-for-long-routes.md)): it reads the finished
graph and doesn't touch how one is built. `VALHALLA_BUILD_IMAGE=upstream` builds without the patches.

- `build.patch` makes large builds fast with little memory. It doesn't change the graph.
- `border-control.patch` changes the graph: customs posts stay out of shortcuts (below).
- `speed-limits.patch` changes the graph: driving times use the tagged speed limit (below).
- `seasonal-limits.patch` changes the graph: in winter the lower limit the map has for it (below).
- `driveway-access.patch` keeps access restrictions on driveways (below).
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
  Turn lanes at junctions keep the average. So do motorway ramps with a limit above 100 (Germany's `none` too) or a traffic light: the average is too fast there already.
- Roundabouts, driveways and rough surfaces keep their own values.
- A direction without a limit of its own has the road's general one. Valhalla gave it the other direction's (`maxspeed=60` with
  `maxspeed:backward=80`: 80 both ways; 13 such ways in the Netherlands).
- Roads without a tagged limit keep the average in towns, and motorways everywhere. Outside towns (road density up to 3 of 15) trunk to
  tertiary roads get `90^0.7 · average^0.3 · (1 - 0.04 · curvature)`, at least the average: see below.

**The router's own image has to be newer than such a graph**: without `infra/valhalla/speed-penalty.patch` the
eco option (`top_speed` 100) avoids motorways the more, the faster they are in the graph.

**The offline regions of the Android app wait.** The phone routes with a Valhalla of its own. Apps from 0.10.0 on tell it not to avoid fast roads
(`speed_penalty_factor`, `RoutingHttp.kt`), older ones can't, and all of them read the same list of regions. So `build-offline.sh` refuses
a graph with these speeds (`owm_limit_speeds` in its `valhalla.json`), and the phones keep the regions of the graph before. Allow it
with `OFFLINE_LIMIT_SPEEDS=1` once 0.10.0 has been published for 30 days, on 25 January 2027: apps from 0.6.0 on look for a new version every day.
Who still has an older app after that gets detours on eco trips without a connection, until they update. Until then the disk of the server also
holds the basemap and the packed graph the old regions are cut from.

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

The formula was fitted in the Netherlands only. Elsewhere it was checked on roads with a tagged limit above 50 (December 2026):

| | Measured by | Stretches | Typical miss, before | After |
|---|---|---:|---:|---:|
| Great Britain, main roads | detectors, 2 days in June | 751 | 36 % | 10 % |
| Flanders | detectors | 421 | 14 % | 6 % |
| Finland, October | detectors | 329 | 15 % | 6 % |
| Lithuania | detectors | 269 | 22 % | 9 % |
| Luxembourg | detectors | 315 | 19 % | 10 % |
| France, national roads | detectors | 251 | 8 % | 6 % |
| Thessaloniki | cars under way, 3 months | 392 | 46 % | 22 % |
| 26 countries, mostly without detectors | public GPS tracks of OpenStreetMap | 2,185 | 30 % | 15 % |
| of these the most winding third | | 729 | 32 % | 17 % |

"Typical miss" is here the mean over the stretches. Only Lithuania was measured on a built graph, the others by the formula on the
speeds of a graph without the patch; in Lithuania the two agree within 3 km/h on 95 % of the stretches. In Luxembourg and France 33 and 36
stretches are left out, because another rule compared there had no value for them. What got worse:

- **Roads with a lower limit in winter** need `seasonal-limits.patch` (below): with this patch alone Lithuania's motorways went from 5 to 12 %, Finland's fast roads from 7 to 13 %.
- Motorways with a limit of 120 or 130 where cars drive 90 to 110: around Thessaloniki 17 to 25 % (24 stretches), in France 12 to 18 % (12).
- On the GPS tracks, here with the slower cars too (the table has those that reach 60 km/h): winding trunk roads with a limit of 90 16 to 18 % (63).
- The slowest roads, on the same wider choice of tracks: where they show less than 40 km/h (45 stretches) the time was 42 % too short in the median and is now
  52 %, at 40 to 50 km/h (72) 10 and 25 %.
- For Sweden and Turkey the tracks are too few to show a gain. The map has no limit for half to two thirds
  of the driving time on main roads in Spain, Portugal, Greece, Turkey, Serbia and Bosnia (random trips).

The rule for tagged limits changes routes, not only times. Between the two graphs of the Netherlands 124 of 871 car trips take another way (less than 80 %
shared), and **the new ways aren't shown to be faster**: with 15 s added per traffic light, 62 of the changed trips are faster by measured
speeds and 72 slower, below 10 km 6 and 18. The router hardly counts the wait at lights, with or without the patch.
Bikes read a road's speed as stress: 18 of 300 rides changed. Trucks: 2 of 262.

**Roads without a limit in the map.** Outside towns the general limit counts there, 80 to 100 by country. Cars drove 63 km/h in the median where
we planned 51. The rule was fitted on 1,101 stretches of public GPS tracks, then tested on 633 others across 22 countries, sampled mainly where the map
lacks limits. No test recording shares its number or a point with the fitted ones. But half of the recordings are anonymous, without a number: another part of one
could have been in the fit. So the table has the identifiable ones on their own. It is an estimate: the rule is computed from the speeds of a graph without it.

| Outside towns, no limit in the map | Stretches | Typical miss, before | After | Time off in the median |
|---|---:|---:|---:|---:|
| Identifiable recordings (137) | 325 | 36 % | 20 % | +28 → +5 % |
| of these the most winding third | 109 | 35 % | 22 % | +26 → +8 % |
| of these the slower half of the tracks | 175 | 34 % | 23 % | +18 → -6 % |
| With the anonymous ones | 633 | 37 % | 20 % | +28 → +3 % |

By country, with the anonymous ones: **Cyprus got worse**, 39 to 48 % (17 stretches of 7 anonymous recordings). Our time is 58 % too short there in the median,
before 43 %. None of the 13 countries with 20 stretches or more got worse, but in Albania, Italy and Portugal the gain isn't certain.
An earlier rule, with a limit of 80 and without the bends, made Albania worse (22 to 27 %).
In Thessaloniki's streets without a limit, a town, the average is right (+2 %), so towns keep it. The tracks come from people out for a drive, some on motorbikes.

The estimate differs from a built graph in two ways: the build takes the density of an edge's start node, the estimate the average of both ends; and the
build knows limits tagged for one direction only (`maxspeed:backward`), the estimate takes such a road for one without a limit. Albania was built with the
patch: 95 % of all 121 stretches without a limit measured there are within 22 % of the estimate, half are the same. Of the 27 of them in the test the typical miss is 25 % before,
20 % by the estimate and 19 % as built, too few to be sure of the gain.

Routes change too. Two graphs of Albania from the same map, with and without the rule, random trips: 62 of 500 by car take another way (21 by more than a fifth), those
2 % shorter in the median. Whether they are faster wasn't measured. By bike 58 of 388 (35 by more than a fifth): **bikes avoid the roads that are now fast, and ride more on
unpaved ones**, 651 km instead of 518 on the rides that change. No truck speed changes.

The ramps' rule was fitted on 883 Dutch ramps (24 December 2026, noon). Checked against NDW's times of two quiet days, 24 and 25 December,
on the stretches of at least 100 m that are mostly ramp and have five good measurements or more. "Typical miss" is the median of how far we are off, whichever way:

| Dutch ramps | Stretches | Time off, before | After | Typical miss |
|---|---:|---:|---:|---:|
| Measured by cars' positions, all | 3,344 / 3,314 | +25 % / +29 % | +5 % / +7 % | 28 → 13 % / 31 → 14 % |
| of these in three areas not in the fit (rectangles around Zeeland, Groningen, Gelderland) | 420 / 405 | +31 % / +32 % | +6 % / +7 % | 34 → 13 % / 33 → 13 % |
| Loops in the road | 202 / 201 | +17 % / +18 % | +10 % / +10 % | 18 → 11 % / 18 → 10 % |

- Worse than before: motorway ramps with a limit of 70 (37 stretches, 5 % too long → 17 %) and 80 (81, 1 % → 5 %). The average is above
  the limit there, and we don't plan faster than the limit.
- Motorway ramps with a limit of 130 (105 stretches, 12 % too fast) and with traffic lights (89, 31 % too fast) keep the average, because the
  rule made them 21 % and 34 % too fast. The wait at lights isn't in the graph. For ramps with a light on primary and secondary roads the rule helps, on trunk roads it hardly matters.
- "After" was computed edge by edge from two graphs from the same map data, with and without the rule. A graph built with the final patch
  (26 December) gives the same time, within 0.4 %, on all 4,655 ramps.
- German ramps weren't measured.

**Whole trips** got better with both rules, for roads and ramps (graphs with and without them, before the two exceptions). 1,094 random car trips,
each with at least 60 % of its way (70 % of what differs) measured by cars' positions on 24 and 25 December, 18 s added per traffic light:

| Dutch car trips | Typical miss of the planned time | Estimated real time of the way we choose, mean of all trips |
|---|---:|---:|
| All | 9 → 4 % / 11 → 5 % | −6 s (−9 to −2) / −5 s (−9 to −3) |
| Under 10 km | 7 → 7 % / 8 → 6 % | −2 s (−5 to +2) / −2 s (−6 to +2) |

So the new ways are a little faster. On short trips the difference is too small to tell. They are now planned 4 to 7 % too short, before 4 to 6 % too
long: the router hardly counts the wait at lights. Rush hours weren't measured.

The table's speeds are those of a quiet day. The rush hour is live traffic's job.

## What seasonal-limits.patch does

Finland, Lithuania and others lower the limit of their fast roads in winter, and the map says so: `maxspeed:conditional=100 @ winter` or
`110 @ (Nov - Mar)`. Without it `speed-limits.patch` plans these roads with the summer's limit, further off than the averages before.
The patch gives a road the lower limit of the season, if it has one, and the rules above do the rest.

- `build-routing.sh` says for which day: in 15 days, the middle of the month the graph is used. `VALHALLA_SEASON=0` builds without, `VALHALLA_SEASON=1215` for 15 December.
- Read are `winter` (counted as November to March) and ranges of months or days. Not: hours, weekdays, years, a road without a general limit, one with "no limit".
- Only lower ones. A higher limit in summer (Estonia, Latvia) isn't used: nothing was measured there.
- The limit that a route shows stays the general one.
- Not a winter limit of 50 or less, nor any on ramps that have a speed above 100 without it: the rules above use the average up to 50 and on motorway ramps above 100, and
  that can be faster. The other ramps above 100 are left out with them, to keep it simple.

Two graphs from the same map and program, without and with it, at the road authorities' detectors on open road. "Miss" is the mean distance from the measured time:

| Roads with a winter limit | Stretches | Averages only | speed-limits.patch | With the winter limit |
|---|---:|---:|---:|---:|
| Lithuania, motorways 130 (110 in winter), 24 to 28 December 2026 | 57 | 5.2 % | 11.8 % | 4.7 % |
| Finland, motorways 120 (100), 1 December 2026, 9 to 15 h | 103 | 7.7 % | 12.6 % | 2.6 % |
| Finland, trunk roads 100 (80), the same day | 106 | 3.7 % | 13.4 % | 4.2 % |
| Finland, primary roads 100 (80), the same day | 27 | 13.7 % | 10.0 % | 5.3 % |

27,776 of Finland's 9.4 million edges and 3,086 of Lithuania's 2.4 million are slower with it, none is faster, for trucks neither. With `VALHALLA_SEASON=0` every
speed is the same as in a build without the patch. Car trips between
detectors are planned 5 % longer in Finland and 3.5 % in Lithuania (299 each, medians), 37 and 35 of them take another way.
On 3 December, checked by `apps/truth`'s thread with another matching, Finland's roads whose speed the winter limit changes went 6.6 → 12.1 → 4.2 % (153 directions), but the trunk roads with 100 are
1.1 points worse than with the averages (3.8 → 4.9 %, 52 directions). **Not shown**: that the other ways are faster, and how good it is away from detectors.

## What driveway-access.patch does

Valhalla 3.9.3 lets every mode use a `highway=service` road by default. It applies the access
tags, then lets every mode back onto a `service=driveway` if there is no general `access` tag.
The patch removes that last step. A driveway with `motor_vehicle=no` stays open to people on
foot and bicycles, and `vehicle=agricultural` rules out ordinary cars and bicycles. A more
specific permission such as `bicycle=yes` still wins. The image build tests both directions
with `luajit lua/test_driveway.lua` before compiling the builder.

## What learned-speeds.patch does

An average says the same about every road of a class with the same limit. The Dutch road authorities publish measured travel times
(NDW, CC0) for a part of the main roads. From these a model learns what makes a road slow or fast (class, limit, lanes,
lights, junctions, bends, houses and shops around it: only what OpenStreetMap knows), and says it for all of them with a limit above 50 km/h
(or none tagged, outside towns), from motorway to tertiary: 126,600 ways, `learned-speeds.bin`. The patch reads that file and gives
the edges of these ways their speed, after the rules above and before the shortcuts and the lower bounds are computed. The graph doesn't grow.

- A road that isn't in the file keeps its speed from the rules above: smaller roads, new ways, all other countries.
- Never above the limit that is tagged when the graph is built, in that direction, in winter the lower one: it may be newer than the file. Where
  Valhalla knows an advisory or practical speed, it takes that for the limit. A truck never gets faster than before.
- A road without a tagged limit in a town (50 there; the file leaves out towns by the residential streets and land around, the patch those Valhalla's
  road density does) or with `maxspeed=none` keeps its speed too. So does a way that isn't wholly in the Netherlands.
- These are speeds of quiet hours, and estimates: the app must not show them as measured. The rush hour is live traffic's job.
- A missing file stops the build, and so does one that is cut off, unsorted or has impossible speeds.

**Not for limits up to 50.** The times come from cars' positions, which miss most of the wait at traffic lights: cameras in Rotterdam see
about 18 s more per light, and the router adds next to nothing for one. With learned speeds these streets were 27 % too fast against the cameras
(56 stretches, 24 December 2026), with the averages 9 %. The driving speeds are probably good: they can come in once the router knows the lights.

`apps/truth` compared a graph with learned speeds with one without, both from before the winter limits and the estimate for roads without a limit (above). Only stretches that lie wholly inside provinces nothing was learned from, with a limit
above 50. One minute every 15 was recorded, on 24 December 2026 09:27 to 20:49 and 25 December 07:49 to 20:34 UTC; a stretch needs five trusted minutes, its
measured time is their median. "Miss" is the median distance from it, "change" the range (95 %) in which the difference lies, below 0 is better:

| Dutch roads | Stretches | Miss, 24 December 2026 | Change, points | Miss, 25 December | Change, points |
|---|---:|---:|---:|---:|---:|
| Cars' positions, all | 5,329 | 10.5 → 8.7 % | −2.5 to −1.3 | 12.4 → 9.8 % | −3.3 to −1.7 |
| Primary roads, limit 80 | 1,529 | 9.9 → 5.3 % | −6.5 to −2.6 | 9.8 → 4.6 % | −7.2 to −3.8 |
| Secondary roads, limit 80 | 362 | 10.0 → 5.8 % | −6.3 to −1.8 | 10.6 → 6.1 % | −7.3 to −2.9 |
| Ramps of motorways, limit 100 | 156 | 8.6 → 3.9 % | −7.2 to −3.9 | 10.6 → 5.0 % | −7.6 to −4.2 |
| Motorways, limit 100 | 2,110 | 11.0 → 10.8 % | −0.3 to −0.1 | 13.2 → 13.0 % | −0.4 to −0.1 |
| Trunk roads, limit 100 | 387 | 5.5 → 3.9 % | −3.9 to −0.6 | 5.2 → 6.0 % | −3.2 to +2.1 |
| Loops in the road, all | 696 | 4.9 → 4.5 % | −0.9 to 0.0 | 5.4 → 5.1 % | −0.8 to +0.1 |
| Many lights: ramps of motorways | 8 | 31 → 10 % | −27.9 to −5.2 | 27 → 7 % | −20.5 to −4.9 |
| Many lights: ramps of trunk roads | 8 | 22 → 34 % | +3.5 to +17.9 | 14 → 17 % | −0.9 to +19.7 |
| Many lights: **ramps of primary roads** | 18 | 20 → 26 % | +1.2 to +16.0 | 13 → 21 % | +2.6 to +16.3 |

(The stretches are the first day's. The two graphs come from two copies of the same day's map; stretches with another road in them are left out, 1 of 7,504.) So
single-carriageway roads and motorway ramps get clearly better, motorways hardly: cars drive faster than the limit there and we don't plan that. **Worse on both days:
ramps of primary roads with many lights**, now 21 to 26 % off, planned too short. The router doesn't count the wait there, with or without learned speeds. On 307 ramps
with a light in the provinces we learn from, each hidden in turn, the learned speeds are as near or nearer, and keeping the old speed on the piece up to the light has
no clear advantage: so there is no rule for them. **Not shown:** a gain against loops in the road, and on trunk roads. It is the same roads twice, and both days are holidays:
nothing here says how good it is on a working day. Roads above 50 with traffic lights have hardly any cameras to compare with (8 stretches): we are nearer
to the cars' positions there too, but those miss a part of the wait.

Of the 10.4 million edges both graphs have (without shortcuts), 269,912 got another speed from the file: none with a limit up to 50, none above its limit. (This and the table above: with 87 more ways in the file, which cross the
border or lie behind it, and before towns without a tagged limit were told by the density too.) The file as
first learned, on two graphs from one copy of the map: no truck faster, 135 of 882 car trips take another way, 8 of 300 bike trips (0.7 instead of 0.8 km
of them on main roads without a bike lane) and 6 of 263 truck trips.
**Whether the changed ways are really faster isn't known**: hardly any of them was measured from end to end in provinces nothing was learned from.

To learn again, from the archive of the live feeds (docs/data-sources/archive.md): `scripts/data/learned-speeds/run.sh <from> <to>`
(it reads the archive with `apps/archive`), with quiet
hours of a day without much traffic. The file here is from 24 December 2026, 08:47 to 11:41 UTC, in the Christmas holidays. The script also
hides one of nine provinces after the other and says how far the times are off on the roads there, with the speeds as they go into the file (the mean of a way's two directions):

| 24 December 2026, all ways of the stretch in the file | Stretches | Class × limit average | Learned |
|---|---:|---:|---:|
| Motorways, trunk roads | 6,494 | 8.5 % | 7.9 % |
| Others | 3,932 | 12.6 % | 7.9 % |

(Sum of the errors in time by the sum of the times. The learned speeds stop at the limit, the average doesn't.)

Zeeland, Groningen, Gelderland and the number plate cameras are never learned from: `apps/truth` judges there. A stretch that touches these
provinces is skipped here, and only one wholly inside is judged (each run writes the border it used, `held-back.geojson` in the work folder).

**Only for countries with measurements of their own.** An earlier version of the model, learned from other countries, was worse than the plain average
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
git commit -am limits && git apply --3way <this folder>/seasonal-limits.patch    # and again
git commit -am seasonal && git apply --3way <this folder>/driveway-access.patch
git commit -am driveway && git apply --3way <this folder>/learned-speeds.patch    # and again
```

Then check that the graph is still upstream's with build.patch alone: build a country with each
(`scripts/bench/valhalla-build/run.sh`, `IMAGE=` selects the image) and compare the tiles
(`scripts/bench/valhalla-tiles.py diff`) and the answers (`scripts/bench/valhalla-compare.py`).
Two upstream builds differ in a few tiles as well
(docs/research/2026-12-routing-build-scale.md): that is the measure.
