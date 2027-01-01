# 0023 — The router finds long routes with precomputed lower bounds

Status: accepted (2026-12-23)

## Context
Valhalla looks for a route from both ends at once (A*). To search in the right direction it needs, for
every junction, a number that is never higher than the real cost from there to the other end: a *lower
bound*. Valhalla's own bound is the distance as the crow flies at the highest speed any road allows. That
is far too low, so the search spreads out almost in circles and its work grows with the *area* around
the route. Cars stopped at 1,500 km for that reason, bikes at 300 km after up to 16 s, and one such
search holds one of the router's six threads ([hosting.md](../hosting.md#router-queue)).

Live traffic and closures have to keep working on every length. That rules out the usual fast methods,
which compute whole routes in advance.

Options looked at:
1. **Valhalla's own settings** (hierarchy limits, thresholds): faster only by looking at less, so routes get
   worse. Bikes have no hierarchy to limit.
2. **A contraction hierarchy or an overlay instead of Valhalla's search** (as OSRM, GraphHopper's CH/LM or
   CRP): fastest, but turn restrictions, live speeds, closures by time, options and alternatives would all
   have to be written again, and live speeds need the overlay computed again every few minutes.
3. **Landmarks (ALT)**: simple, but the bounds are loose in the middle of a continent, and they need a number
   per landmark and junction in memory.
4. **Exact distances on the empty road network as the bound** ("CH-Potentials", Strasser and Zeitz 2021)
   (chosen): Valhalla's search and costs stay as they are and only get a much better bound.

## Decision
- `infra/valhalla/lower-bounds` adds a program to Valhalla that computes a contraction hierarchy for a
  finished graph (`build-routing.sh` runs it), and a patch that lets both of Valhalla's searches ask it.
  A junction's bound is the exact cost of the way from there over the empty road network, with the
  cheapest turn into every road. A request computes it for the junctions its search touches, each once.
- Live traffic, closures, turn restrictions and penalties only make a way dearer than that. So the bounds hold
  for every state of the traffic and nothing is computed again when it changes. Where a live speed is higher
  than the road's usual one the bound can be a little too high. The search from both ends goes on for 60 s of cost
  after the first route it finds. The one-way search (car routes with a time, under 500 km) stops at once, so there it
  matters that the feeds almost always write slower speeds than usual.
- **The one-way search gives up earlier.** Where the last stretch is dear (a private road, a track) or there is no way, it
  looked at every road around, up to 1.8 million in a row that led no closer: 20 s on openwebmap.org for a trip of 14 km. Now
  it stops after 500,000 (`thor.one_way_patience` in `valhalla.json`) and takes the way it has. If it has none, the search
  from both ends takes over, for one route as before. That one knows live speeds and closures too. It checks limits by
  time of day with an estimated time on the part it searches from the destination, as for trips over 500 km.
- **One file per kind of costs** (`LowerBoundsMetrics`): one for cars and motorcycles, one for trucks, and one for each of the apps' four kinds of bike. One file for all
  bikes would have to hold for the cheapest of them on every road, and the search looked at six times as many
  roads with it. `apps/web`'s `valhalla.test.ts` checks that the profiles are still the ones the apps send.
- **Trucks got a file of their own in December 2026**, when the graph began to follow speed limits: cars became faster on
  country roads, trucks didn't, and bounds that hold for the cheaper of the two were far below a truck's real cost.
  Counted on the graph of 51 countries, 78 truck trips of 76–3,500 km (sum; GitHub runner, everything in memory):

  | | Road pieces settled, best route only | The same with alternatives | Computing time |
  |---|---|---|---|
  | The graph before, shared file | 100 % | 100 % | 100 % |
  | The new graph, shared file | 171 % | 118 % | 115 % |
  | The new graph, file of their own | 77 % | 94 % | 90 % |

  The loose bounds also cost good routes, probably because the search left the smaller roads behind before it reached the best way. Of 301 truck
  trips on the new graph 50 were cheaper with a file of their own, 31 by over 1 % (at most 7 %: Salzburg → Zürich 334 minutes instead
  of 358), one was dearer (0.02 %). Often it was a border: one more customs post, 10 minutes each. It takes 3.9 GB of disk and
  12 min of build on 4 cores. Trucks are still in the cars' file: where theirs is missing, a request takes the next one that fits.
- **A request uses a file if none of its options makes a road cheaper** than in the file's profile (`NothingCheaper`):
  avoiding motorways, tolls or ferries, a truck's size, excluded places all fit. For a rider who is faster than the
  profile the bounds are scaled. Everything else is searched as before. Beyond the old limits
  that would take minutes, so such a request is refused as too long (`required_beyond` in `valhalla-limits.sh`).
- **Cars with alternatives below 1,000 km keep the search without bounds.** Alternatives are found by looking around
  the best route, which is what the bounds save, and at that length the old search is quick. It can miss the best
  route, so that one comes from a search of its own with the bounds: the same as in an answer without alternatives.
  It runs at the same time, on a thread of its own, and is the shorter of the two: nobody waits for it. If one of them finds no way,
  the other one stops too, and both are asked again one after the other with Valhalla's second pass
  (only the alternatives if the best route was found just before).
  Only two such threads run at once in the whole router (`thor.second_searches` in `valhalla.json`, 2 if it isn't set; 0 switches them off).
  Further requests search one after the other. Without that limit, on a machine with 4 cores and 4 times the usual load, car routes under 30 km
  took 685 ms instead of 476 (slowest 5 %).
  Whatever is cheaper or faster than it, or mostly the same, isn't offered as an alternative. Of
  288 drives of 500–1,000 km between cities of 40 countries 90 got a better first route, by up to 6.4 % (#816).
- **Long car trips with alternatives often need only one bound at a junction.** After finding a route the
  search can rule out a branch by subtracting the other search's bound from a cost and comparing the
  result with a limit. The two searches already know the cheapest cost between the ends on the empty
  network, from where their paths up the hierarchy meet. Going via this junction can't be cheaper.
  Subtract the part already known here, in the file's integer units, to get a minimum for the other
  part. If subtracting even that minimum keeps the branch, skip the lookup. Otherwise use the exact
  bound as before. The search still considers the same roads for alternatives.
- **With the bounds the searches' queues start at 0**, not at the bound for the whole route: they don't sort what costs
  less than their start. A start in the sea, 28 km from the next road, cost less than nothing (Valhalla rounds its score), and its
  route was 0.43 % dearer than the best. Of 801 car trips of 200–1,400 km 3 are dearer with the bounds than without, by about 1 % at most.
- **Valhalla's limit for small roads stays as it is.** A search may change up to larger roads 400 and 100 times (`max_up_transitions`), then it
  leaves the smaller ones. That misses the best route now and then, with and without bounds. On the graph of 48 countries, car trips of 300–1,100 km:

  | Limits | Dearer than the cheapest found | By over 1 % | Worst | Computing time for one route |
  | --- | --- | --- | --- | --- |
  | 400 / 100, no bounds | 185 of 398 | 85 | 7.4 % | |
  | **400 / 100** | 71 | 22 | 7.4 % | 107 ms |
  | 400 / 400 | 25 | 8 | 7.4 % | 127 ms |
  | 4,000 / 1,000 | 1 | 0 | 0.05 % | 173 ms |

  The last column is for 200–1,400 km; over 1,500 km it is 204 ms today and 461 ms with the highest limits.

  Raising only the limit for the smallest roads was tried on 2026-12-28 and turned down (#1126), on the graph of 51 countries, most trips with two alternatives and a fixed departure time.
  Of 771 car and truck trips 400 made 81 first routes cheaper, 16 of them by over 1 % (at most 1.8 %), and 5 dearer (at most 2.2 %): a search that stays longer on small roads
  can also stop on another route. 200 made 43 cheaper, 6 of them by over 1 %, and 4 dearer. No trip lost its route. Under load that costs what the two searches at once had gained.
  Mean time of car routes of 300–1,000 km, with 1,200 of 1,404 routes under 100 km:

  | Routes at a time | One search after the other (before #997) | **400 / 100** | 400 / 200 | 400 / 400 |
  | --- | --- | --- | --- | --- |
  | 1 | 312 ms | 245 ms | 269 ms | 283 ms |
  | 4 | 448 ms | 399 ms | 443 ms | 480 ms |
  | 8 | 734 ms | 692 ms | 758 ms | 816 ms |

  - Car routes under 100 km that leave now hardly change (middle at 8 at a time: 87, 88 and 92 ms). Without a departure time they take 121, 135 and 143 ms.
  - How far to trust it: one GitHub runner with 4 cores (the server has 8), 8.5 GB for Valhalla, routes all over Europe without a pause. Each column had two turns, but one with 400 and one
    from before #997 are left out: they had to fetch far less of the graph into memory again than the same turn before, cause unknown. So those two columns rest on one turn each.
  - Open: car routes under 100 km that leave now were a few ms faster before #997 (middle 26 ms instead of 30 at 4 at a time, 78 instead of 87 at 8). The router also got
    another reader for the bounds in between (#966), so the cause isn't known. Nobody notices a few ms: look again only if short routes are reported as slow.
- A file has a fingerprint of each tile it was made from and of the costs (profiles and Valhalla's version). With
  another graph or other costs it isn't used, and the router says so in its log.
  - The graph stays the same until the router restarts. It computes each tile's fingerprint once from its
    header and checks every file against them. Otherwise changing the kind of bike could read all the
    headers again and make even drives wait for the disk.
  - The router asks for just the pages with the headers, 64 tiles at a time. Already open files stay
    available during the check. If a request is cancelled the next one can reuse the fingerprints so far,
    but must still check its whole file.
- The Valhalla image compiles the service from the release's source with the patch, instead of taking
  upstream's binary. Building the graph stays apart, with an image and patches of its own (scripts/data/valhalla-build).

## Consequences
- Measured ([2026-12-long-routes.md](../research/2026-12-long-routes.md)), before and after on one GitHub runner: Lisbon → Helsinki
  by car 0.54 → 0.09 s, rides of 300–500 km 5.2 → 0.7 s (median) with the same cost, rides of 700–760 km in a straight line 2–4.5 s. Of 116 car
  routes with live traffic 115 are now the cheapest possible, 108 before.
- A few routes got dearer: Vienna → Lugano by 2.4 %, Rome → Brussels by 0.6 %. Both cross customs posts, whose fee Valhalla's graph build lost
  on shortcuts ([customs posts](../research/2026-12-long-routes.md#found-on-the-way-customs-posts)). Graphs built with `border-control.patch` keep it.
- With alternatives, long drives are hardly faster than before: looking for them is most of the work. From
  500 to 1,000 km they take as long as before the bounds, if both searches can run at once: 0.21 s (median of 240 trips, GitHub runner; 0.25 s
  one after the other). They cost about 20 % more computing time than before the bounds.
- Rides may now be 450 km instead of 300 ([why not more](../research/2026-12-long-routes.md#how-far-a-ride-may-be)): in
  the twelve countries' graph the slowest rides of 500 km would keep one of openwebmap.org's six threads busy for
  about 25 s _(estimate)_.
- Disk: 5.8 GB for the seven countries (5.4 GiB: 0.9 for cars, 1.1 for each kind of bike) next to a graph of 8.4 GB, 21.2 GB
  for the 48 countries of wave 2 next to 31.5 (3.9 more for trucks since, with 51). Memory: only the pages in use (60 MB after a drive of 500 km, 150 MB after a ride of 700 km).
- A graph build takes longer: 18–23 min more for France on four cores.
- Upgrading Valhalla takes longer than changing a number: the patch has to apply to the new release. The image's
  build fails if it doesn't. `valhalla_build_lower_bounds --check` compares the bounds with the graph they
  were made from.
- The files are read as memory-mapped files, like the graph. They compete with it for the page cache.
- The search fetches what it is about to read itself, in blocks of 32 KB and many at a time. Left to the kernel, each
  spot would bring 128 KB into memory. `MADV_RANDOM` turns that off, and we had it first, but since Linux 6.3 it also
  makes the kernel drop these pages before all others when memory is short, however often they are read: with 48
  countries the cars' bounds were hardly ever in memory. The blocks cost memory too: the first drive from Vienna to
  Hamburg reads 50 MB of the bounds instead of 23 (the figures above are from before).
- **Packed files** (`lower_bounds_format.h`): the same numbers in fewer bits, 64 junctions at a time, 13.8 GB instead of 22.1 for
  49 countries. `valhalla_pack_lower_bounds` makes one of a plain file and compares every number. The router reads
  both. Graph builds still write plain ones: a server whose router is older refuses packed ones, and long routes with them. So the
  router goes out first, then `LOWER_BOUNDS_PACKED=1` in the build. Not taken: a length per number instead of per 64 (1 GB less, but
  a junction's numbers can then only be read one after the other) and packed turns (0.6 GB). In an EROFS image
  ([ADR 0022](0022-packed-data-files.md)) they save little.
  They are for a server that is short of disk, not a faster format. Measured with 49 countries on one GitHub runner (router limited to 9 GB, both kinds in
  turn, twice): all answers of 210 long trips the same, 13–18 % less read from the disk, but more time for long trips
  once the files are in memory: cars 16 % (0.19 → 0.22 s on average), trucks 17 %, bikes 4 %. Under the load test's
  usual load and five times that the times were about the same, at ten times p95 was worse (drives of 600–1,400 km 1.4 → 1.7 s, bikes 0.29 → 0.37 s; one run each).
