# Long routes: lower bounds for Valhalla (2026-12-23)

What [ADR 0023](../decisions/0023-lower-bounds-for-long-routes.md) changes, measured before and after.
"Before" is upstream's Valhalla 3.9.3 (with jemalloc), "after" is `infra/valhalla` with the lower bounds.
**Cost** is what Valhalla minimises (seconds plus penalties): a route with a lower one is better. "Same" is
within 0.01 %.

## How it was measured

- **Times: one GitHub runner** (4 vCPUs, 16 GB), both services next to each other, each request to one and then the other,
  the order changing, best of 2–3. Our development machine was too busy for times.
- **Graphs**: the motorways to secondary roads and ferries of all of Europe (2.7 GB, for cars and trucks up to 3,700 km), and
  the whole network of France (for bikes). Without live traffic.
- **Work and quality with live traffic**: the seven countries' graph of the production build with a snapshot of the live speeds and
  closures. The work is the number of roads the search puts on its list (*labels*), which doesn't depend on how busy the machine is.
- A second search without Valhalla's hierarchy shortcuts (`disable_hierarchy_pruning`) gives the true best cost ("exact"), except where
  shortcuts lose the fee for a customs post ([below](#found-on-the-way-customs-posts)).

## Times: cars and trucks

| cars, all of Europe | routes | before: median / slowest | after: median / slowest | cost after |
| --- | --- | --- | --- | --- |
| 500–1,000 km | 9 | 0.07 s / 0.10 s | 0.04 s / 0.05 s | 4 better, 5 the same |
| 1,000–1,500 km | 8 | 0.20 s / 0.43 s | 0.06 s / 0.09 s | 2 better, 5 the same, 1 worse (≤ 0.63 %) |
| 1,500–2,000 km | 8 | 0.20 s / 0.30 s | 0.06 s / 0.09 s | 2 better, 4 the same, 1 worse (≤ 0.05 %), 1 had no route before |
| 2,000–3,000 km | 11 | 0.33 s / 0.51 s | 0.08 s / 0.12 s | 6 better, 4 the same, 1 worse (≤ 0.02 %) |
| 3,000–4,000 km | 10 | 0.59 s / 0.65 s | 0.09 s / 0.10 s | 7 better, 3 the same |

Lisbon → Helsinki (3,359 km in a straight line) 0.54 → 0.09 s, Oulu → Seville (3,692) 0.63 → 0.09, Brest → Białystok 0.18 → 0.07, Helsinki → Vienna
0.43 → 0.09. Two places without a road or ferry between them: up to 1.3 s before, 0.01 s after. The full road network has
more to look at than this graph, so all of Europe takes longer in it (not measured: no such graph yet).

| cars with 2 alternatives | routes | before: median / slowest | after: median / slowest | cost after |
| --- | --- | --- | --- | --- |
| 500–1,000 km | 5 | 0.12 s / 0.17 s | 0.12 s / 0.17 s | 5 the same |
| 1,000–1,500 km | 3 | 0.19 s / 0.25 s | 0.24 s / 0.27 s | 2 the same, 1 worse (≤ 0.63 %) |
| 1,500–2,000 km | 5 | 0.28 s / 0.33 s | 0.34 s / 0.40 s | 1 better, 3 the same, 1 had no route before |
| 2,000–3,000 km | 5 | 0.38 s / 0.42 s | 0.36 s / 0.48 s | 3 better, 2 the same |
| 3,000–4,000 km | 5 | 0.73 s / 0.79 s | 0.48 s / 0.51 s | 4 better, 1 the same |

| trucks | routes | before: median / slowest | after: median / slowest | cost after |
| --- | --- | --- | --- | --- |
| 500–1,000 km | 3 | 0.06 s / 0.08 s | 0.04 s / 0.05 s | 1 better, 2 the same |
| 1,000–1,500 km | 3 | 0.15 s / 0.16 s | 0.06 s / 0.07 s | 2 the same, 1 worse (≤ 0.30 %) |
| 1,500–2,000 km | 3 | 0.23 s / 0.30 s | 0.07 s / 0.08 s | 3 the same |
| 2,000–3,000 km | 2 | 0.36 s / 0.36 s | 0.09 s / 0.09 s | 2 the same |
| 3,000–4,000 km | 2 | 0.64 s / 0.64 s | 0.12 s / 0.12 s | 1 better, 1 the same |

## Times: bikes

| bikes, France | routes | before: median / slowest | after: median / slowest | cost after |
| --- | --- | --- | --- | --- |
| 0–150 km | 13 | 0.40 s / 1.00 s | 0.13 s / 0.21 s | 13 the same |
| 150–300 km | 16 | 1.70 s / 2.36 s | 0.30 s / 0.37 s | 16 the same |
| 300–500 km | 13 | 5.23 s / 9.71 s | 0.67 s / 1.71 s | 13 the same |
| 500–800 km | 13 | 13.77 s / 14.25 s | 3.05 s / 4.46 s | 6 the same, 7 (over 700 km) not asked before |

The four kinds of bike together, one route at a time. Riders with a speed of their own (28 km/h on a road bike), without ferries and with 2 alternatives: the
same costs too. openwebmap.org takes about 2.4 times as long as a runner for long rides
([measured](2026-12-europe-one-box.md#what-the-server-would-need)), so expect 6–11 s there for 760 km in a straight line and 12–17 s for 1,000
_(estimate; in twelve countries it is [more](#how-far-a-ride-may-be))_.

| cars, France | routes | before: median / slowest | after: median / slowest | cost after |
| --- | --- | --- | --- | --- |
| 0–150 km | 7 | 0.07 s / 0.51 s | 0.02 s / 0.10 s | 7 the same |
| 150–300 km | 7 | 0.13 s / 0.47 s | 0.03 s / 0.06 s | 1 better, 6 the same |
| 300–500 km | 7 | 0.47 s / 0.51 s | 0.03 s / 0.09 s | 7 the same |
| 500–800 km | 7 | 0.10 s / 0.18 s | 0.05 s / 0.07 s | 1 better, 6 the same |

## Seven countries, with live traffic

| | routes | labels before | after | |
| --- | --- | --- | --- | --- |
| cars, 50–480 km (time-dependent search) | 60 | 591,000 | 137,000 | 4.3× fewer |
| cars, 500–1,150 km | 56 | 223,000 | 40,000 | 5.5× |
| trucks, 100–1,000 km | 28 | 480,000 | 212,000 | 2.3× |
| bikes, 100–285 km | 16 | 5,537,000 | 737,000 | 7.5× |
| … with 2 alternatives | 8 | 2,608,000 | 467,000 | 5.6× |
| … a rider of 25 instead of 18 km/h | 8 | 2,907,000 | 577,000 | 5.0× |

Costs of the 116 car routes compared with the exact search:

| | the best possible | within 0.1 % | within 1 % | worst |
| --- | --- | --- | --- | --- |
| before | 108 (93 %) | 110 (95 %) | 114 (98 %) | +2.16 % |
| after | 115 (99 %) | 115 | 115 | +1.28 % |

The runner's graphs without live traffic, 45 car routes up to 1,500 km: 36 the best possible before (worst +3.80 %), 42 after (Helsinki → Vienna
+3.31 %, Rome → Brussels +0.63 %, Nîmes → Caen +0.33 %, the last one as before).

Trucks: 3 of 28 better than before, 25 the same. Bikes (all four kinds, 40 routes): all the same.

**Closures**: with Flensburg → Lindau and Köln → Frankfurt (car and truck) the road in the middle of the route was closed in `traffic.tar`. The next
request went round it with both routers, and took the old way again once it was open. For Flensburg → Lindau the new one
found a way 20 min shorter than the old one did.

**Without the files** the routes and times are the old ones, a ride of 940 km is refused at once.

**Memory**: serving all requests of the French comparison, the old container reached 2.5 GB and the new one 0.65 GB (its own page cache included; the
graph and the files were in the machine's already). A search keeps some numbers per road it looks at, so fewer roads need less of it.

## How far a ride may be

The first limit with the bounds was 1,000 km, from the French rides above. In the twelve countries' graph long rides
take longer (why wasn't looked into), so the limit is **450 km**, the longest distance at which the slowest rides, asked again, stay
around 15 s on openwebmap.org.

Measured on 2026-12-23 on GitHub runners, a runner per bike (five for the road bike), with the twelve countries' graph of the
Region data workflow and the request the apps send (2 alternatives, elevation): 8 rides per distance between more than 70 cities, in all
directions, flat and across the Alps, each twice, with each of the four bikes. The times for openwebmap.org are **estimates**: the runner's times
multiplied by how much slower openwebmap.org was for nine routes that both had asked before without bounds (median
3.1–4.1× for a route asked again, 2.1–3.8× for a first one; the single worst was 6.6×).

| as the crow flies | rides | runner, first: median / slowest | asked again | openwebmap.org _(estimate)_, first | asked again |
| --- | --- | --- | --- | --- | --- |
| 300 km | 32 | 2.2 / 5.3 s | 0.6 / 1.2 s | 6 / 12 s | 2 / 5 s |
| 350 km | 32 | 1.8 / 6.5 s | 0.8 / 1.7 s | 6 / 14 s | 3 / 7 s |
| 400 km | 32 | 1.8 / 5.5 s | 0.9 / 2.5 s | 5 / 14 s | 4 / 10 s |
| 450 km | 32 | 1.9 / 4.9 s | 1.2 / 2.6 s | 6 / 14 s | 4 / 8 s |
| 500 km | 32 | 3.7 / 8.7 s | 2.7 / 7.3 s | 12 / 26 s | 10 / 25 s |
| 550 km | 32 | 3.8 / 8.5 s | 2.0 / 4.7 s | 12 / 23 s | 7 / 19 s |
| 600 km | 32 | 3.6 / 10.2 s | 2.5 / 6.4 s | 12 / 36 s | 9 / 26 s |
| 650 km | 32 | 4.3 / 12.1 s | 2.4 / 5.5 s | 15 / 43 s | 9 / 19 s |
| 700 km | 32 | 4.6 / 25.3 s | 2.4 / 13.2 s | 16 / 89 s | 10 / 53 s |
| 800 km | 32 | 4.8 / 9.5 s | 3.0 / 6.4 s | 16 / 29 s | 11 / 22 s |
| 900 km | 32 | 7.0 / 21.1 s | 5.0 / 11.7 s | 23 / 59 s | 19 / 43 s |
| 990 km | 29 | 8.2 / 20.2 s | 6.5 / 16.0 s | 27 / 65 s | 25 / 55 s |

- **Around the limit**, 45 other rides of 385–455 km with each of the four bikes: asked again 1.2 s in the middle, 95 % under
  3.2 s and 4.1 s at most (about 16 s on openwebmap.org; 3 of the 180 over 15). The first time 95 % took under 6.1 s, and
  Middelburg–Karlsruhe 8.5–12.7 s with every bike. Much of a first time is reading from the disk, so the factor says little
  about it: at worst 48 s on openwebmap.org, where the apps wait 45.
- **The bounds save more than time**: 56 rides of 150–450 km with a road and with a city bike, on the same graph with and
  without bounds. The slowest ride of 300 km took 1.5 instead of 8.3 s of CPU time, and the router's own memory reached 0.33
  instead of 1.7 GB; at 400–450 km 3.3 instead of 18 s and 0.46 instead of 2.5 GB. The costs are the same but for
  three of the 112: up to 0.15 % higher, 0.07 % lower.
- **On openwebmap.org itself**, minutes after the twelve countries' graph went live (2026-12-24), six rides one after the other, as the web app asks:

  | ride | as the crow flies | first | asked again |
  | --- | --- | --- | --- |
  | Brussel–Saarbrücken, city bike | 260 km | 4.6 s | 1.6 s |
  | Stuttgart–Köln, road bike | 288 km | 8.4 s | 2.7 s |
  | Frankfurt–München, city bike | 304 km | 8.4 s | 3.1 s |
  | Brussel–Hannover, road bike | 408 km | 11.6 s | 5.2 s |
  | Konstanz–Maastricht, city bike | 434 km | 19.0 s | 9.1 s |
  | Middelburg–Karlsruhe, mountain bike | 439 km | 17.0 s | 9.3 s |

  Asked again they took 2.2 to 2.8 times the runner's time, so the estimates here, with 3.1 to 4.1, are on the safe side. The last one is the slowest
  pair of all: 17 s instead of the 48 estimated.
- **Memory isn't what limits it**: rides of 700–990 km took the router's container to 3.4 GB at most, its page cache included.
- **Right after a restart**, with nothing of the graph in memory, a ride of 400 km took 5–8 s on the runner (about
  19–25 s on openwebmap.org), one of 500 km 10–16 s (37–47 s). Three bikes, without the road bike.
- **A rider just slow enough for the bounds** (0.86 of the usual speed) waits up to three times as long when asked again. Of
  three pairs per distance and bike the slowest at 400–450 km took 10.5 s on the runner, 6.7 s when asked again, both by road
  bike: up to 27 and 21 s on openwebmap.org, more than the 15 s. Accepted: the apps wait 45 s for them.
  At 990 km the slowest (Lille–Wien, road bike) took 41 s on the runner, asked again too: about 2.5 min on openwebmap.org.
- **Cars and trucks need no lower limit**: the longest drives in the graph (Skagen–Biarritz, 1,794 km) take 0.4–0.7 s on the
  runner with 2 alternatives once their part of the graph is in memory, about 2 s on openwebmap.org. The first
  time the disk decides: up to 9 s on the runner (Skagen–Biarritz), where most took under 2 s. The apps give up on a drive after
  15 s, so on openwebmap.org such a first request can fail, and the next one works.

## Building the bounds

| graph | file | time | size |
| --- | --- | --- | --- |
| France (4.3 GB), 4 vCPUs, two runs | cars | 92–113 s | 531 MB |
| | each kind of bike | 218–422 s | 607–631 MB |
| Europe's major roads (2.5 GB), 4 vCPUs | cars | 73 s | 366 MB |
| seven countries (8.4 GB), 2 threads on a busy machine | cars | 404 s | 931 MB |
| | each kind of bike | 715–950 s | 1,134–1,190 MB |
| 48 countries (31.5 GB), 4 vCPUs | cars | 607 s | 3,704 MB |
| | each kind of bike | 1,132–1,513 s | 4,329–4,444 MB |

`--check` compared the bounds of 8 places per file with every road of the graph: 65 million (Europe) and 666 million (France), none wrong.
For the 48 countries the five files are 21.2 GB and took 103 min together, with at most 3.7 GB of memory (2026-12-24).

**The 48 countries' graph with and without them** (121 routes on a runner, no alternatives): 10 were quicker
to travel than without bounds, none slower by more than 0.1 %. Asked again, Lisboa–Helsinki by car (3,361 km as the crow flies) took 0.27 instead of 0.89 s, Berlin–Athina 0.20 instead of 0.29 s.
The first time it is the other way round, up to 5.6 instead of 1.9 s: the bounds are read from the disk. The router's own memory reached 1.1 instead of 5.7 GB.

In the page cache afterwards: 60 MB of the cars' file for one drive of 500 km, 600 MB for 60 drives all over the seven countries, 150 MB of the
city bike's for a ride of 700 km, 590 MB for 8 of them.

## What didn't work

- **Valhalla's own settings.** Nothing in `bidirectional_astar` made long routes faster without making some of them worse,
  and bikes have no hierarchy to limit.
- **One file for all bikes.** The bound then has to hold for the cheapest bike on every road; the search looked at six times as many roads.
- **Bounds for cars with alternatives below 1,000 km.** Alternatives are found around the best route, where the bounds
  keep the search from looking: fewer came, or dearer ones.
- **Riders far from the usual speed.** Three rides of 510–620 km on a hybrid bike (bounds for 18 km/h): the work is 1.4× that of
  the usual rider at 25 km/h (1.4 times the speed), but 1.8× at 16.5 (0.92), 2.4× at 15.5 (0.86) and 3.3× at 13. A
  slower rider's costs can't be scaled up safely, because turns don't take longer. So the bounds are used from 0.85 to 1.4 times the usual speed.

## Found on the way: customs posts

Valhalla's build lets shortcuts run across border posts, whose fee (600 s in its costs) is then lost, so both routers
may choose a wrong crossing: Vienna → Lugano came out 2.4 % dearer than before, Rome → Brussels 0.6 % (0.3 % by truck), others better by as much. `NodeInfo::can_contract()`
keeps gates and toll booths out of shortcuts, but not `NodeType::kBorderControl`. That was a flaw in the graph: ours are built with [border-control.patch](../../scripts/data/valhalla-build/README.md) now. The routes above weren't measured again with it.
