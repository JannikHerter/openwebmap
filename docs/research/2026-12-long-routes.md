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
same costs too. One core of openwebmap.org is about five times slower than the runner's (a ride of 294 km in a straight line took 14.6 s there), so expect
12–22 s there for 760 km in a straight line and 25–35 s at the limit of 1,000 _(estimate)_.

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

## Building the bounds

| graph | file | time | size |
| --- | --- | --- | --- |
| France (4.3 GB), 4 vCPUs, two runs | cars | 92–113 s | 531 MB |
| | each kind of bike | 218–422 s | 607–631 MB |
| Europe's major roads (2.5 GB), 4 vCPUs | cars | 73 s | 366 MB |
| seven countries (8.4 GB), 2 threads on a busy machine | cars | 404 s | 931 MB |
| | each kind of bike | 715–950 s | 1,134–1,190 MB |

`--check` compared the bounds of 8 places per file with every road of the graph: 65 million (Europe) and 666 million (France), none wrong.
For all of Europe the files come to about 20 GB _(estimate: 3.8 × the seven countries', as the OSM extracts)_.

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
