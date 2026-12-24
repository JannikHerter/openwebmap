# Adding countries on the 16 GB host

20 December 2026. **Twenty countries look plausible on disk.** Eight of the
countries in this example fit in the rectangle already needed for the other
twelve. Adding them raises the estimated monthly disk requirement by
6.7 GB with the two storage options below. Check the countries in between
as well. The trial graph routed Ljubljana to Monaco via a long detour
because it lacks Italy. The next decision depends on journey quality, the
number of live measurements, transit stops and trips, and how much of the
routing graph people use at the same time.
A country count alone predicts none of those. Measure them with the proposed feeds
before announcing coverage.

I tested [five of the proposed countries](2026-12-routing-build-capacity.md#five-more-countries-in-one-graph)
together on a separate graph. Both storage settings passed all seven shared
land crossings. All 40 car and truck journeys between their capitals matched,
including directions, times and elevations. All five countries also passed
[search and reverse lookup](#six-more-cuts-in-five-candidate-countries).
At three junctions [targeted tests](2026-12-routing-build-capacity.md#what-the-random-routes-missed)
found a few costs and bicycle times that varied between graph builds.
The same paths and distances were returned in all five builds.
In 16 runs of Valhalla's enhancement step from identical input tiles, both
storage settings produced both stop-sign values at each of those junctions.
The [twenty-country trial](2026-12-twenty-country-trial.md) checks those
projections against real files. Full-detail map and terrain took 35.53 GB
combined, within 1% of the estimate. Both passed the tile checks in all
twenty capitals. A [connected graph for all twenty](2026-12-twenty-country-trial.md#the-finished-routing-graph)
finished under a 4 GiB build limit, including elevation and turn restrictions.
The routing and traffic archives and support files take 19.90 GB on the server.

This builds on the [December baseline](2026-12-scale-limits.md#deployed). The existing
compressed geocoder, offline recipes, routing cache and timetable import already cut
the four-country footprint. The experiments here keep the zoom levels, routing graph,
search results, timetables, feed cadence and service limits. They use local copies and
isolated test data. No production service or country list was changed.

For a first estimate in any checkout with Python 3, run
`python3 -I scripts/bench/footprint.py --reference --disk-gb 314`.
It reproduces the [monthly disk budgets](#how-much-disk-to-allow) from the
December measurements without network access or local map files. Append
`--scenario NAME OSM PHOTON BASEMAP TERRAIN` for another region, with the
four combined sizes in decimal GB. The [measurement tool](#inputs-and-reproduction)
can produce these arguments. Omit `--reference` on a host with complete
data to use the files actually present there.

## Where this helps

| Work | What changes as countries are added | Evidence and limits |
|---|---|---|
| [Routing build](2026-12-routing-build-capacity.md) | Merge first, then release the individual downloads. Optionally compress temporary files on Btrfs. | The merged file matched byte for byte. On the five-country graph, the larger of two build snapshots fell from 3.63 to 1.24 GB. The live peak still needs measuring. |
| [Traffic](2026-12-feed-capacity.md) | Share storage for lines and speeds, update the archive with fewer copies and skip feeds outside the view. | With 60,000 simulated sites and the writer, peak RSS fell from 641 to 509 MiB. With 20 geographically separate feeds, 400 local views took 0.35–0.40 CPU seconds, down from 3.54–3.62. All 2,525 responses in the comparison matched. |
| [Hiking and transit](2026-12-transit-capacity.md) | Index just the occupied areas. Remove the 65,536-route and 32,768-point limits. An optional MOTIS build sizes temporary arrays for the requested journey. | All 626,271 hiking hits matched in order, and loaded RSS fell from 247 to 131 MB. The compiled transit engines agreed on 277 journeys and 362,496 arrival times. |
| [Address registers](2026-12-twenty-country-trial.md#converting-the-address-registers) | Keep duplicate keys in a temporary SQLite index. | North Rhine-Westphalia's peak RSS fell from 1,925 to 260 MiB at the production limit. All 20 million rows from twelve sources matched. Allow extra temporary disk writes. |
| [Offline cuts](#offline-search) | Read the streets, houses, map ranges and cached articles needed by each region. | All eleven regional search cuts and four Luxembourg downloads matched byte for byte. In the [larger index](2026-12-twenty-country-trial.md#offline-neighbourhoods), median time for 22 small cuts fell from 46.3 to 0.67 seconds. |
| [Road shields](#road-shields) | Read tile directories in order and limit the work queued for each worker. | The original builder exceeded 1,984 MiB on the [larger map](2026-12-twenty-country-trial.md#road-shields). The new builder finished with a process peak of 532 MiB. |
| [Charging](#charging) | Give each feed its own spatial index and save large snapshots a page at a time. | A 46,500-site replay retained about 75 MiB of heap, down from 112 MiB. All 200 queries matched. |

These are different workloads on different machines. Their savings cannot be added
together as spare memory on the server. In particular the build machine's scratch
disk and the serving machine's disk have separate budgets.

### Public coverage and server measurements

On 20 December at 09:09 UTC the server ran `af24c49e`. Its filesystem
reported 247.38 GB available, 75.66 GB used and 336.85 GB total. Some
space is reserved. The 314 GB planning limit below remains conservative.
The [footprint tool](../../scripts/bench/footprint.py) counted 40.24 GB
of served files including a 2.27 GB timetable. Inputs included a further
4.01 GB of Photon dumps, 3.61 GB of address registers, 0.93 GB of transit
feeds and 0.12 GB of cached articles. There were no old archives pinned.
This was a read-only measurement.

The host reported 10.3 GiB available out of 15.6 GiB and no swap. These
are container readings in MiB, including charged file cache. Each peak
starts at the last restart of that container. Traffic, places, routing and
the gateway had run about 42 hours, search 41 hours and transit four hours.

| Service | Current | Peak | Limit | Times at the limit | Memory kills |
|---|---:|---:|---:|---:|---:|
| Valhalla | 2,740 | 3,333 | 9,728 | 0 | 0 |
| Timetable router | 398 | 539 | 2,048 | 0 | 0 |
| Search | 193 | 206 | 1,280 | 0 | 0 |
| Traffic | 743 | 1,003 | 1,088 | 0 | 0 |
| Places | 549 | 665 | 768 | 0 | 0 |
| Transit | 221 | 289 | 768 | 0 | 0 |
| Gateway | 107 | 128 | 128 | 762 | 0 |

The gateway hit the limit during this interval. That counter includes
attempts to reclaim file cache. None of the seven containers recorded
an out-of-memory event. Traffic got within **85 MiB** of its cap.
Unused memory in the routing container does not enlarge the traffic limit.

At 10:03 UTC on the same release, the file owner measured the pages
present in RAM with [mincore](../../scripts/dev/page-cache.py). They
included 3.27 of 7.83 GiB of the road graph (42%), 0.14 of 0.71 GiB of
live traffic (20%), 0.15 of 3.78 GiB of the search index (4%) and 2.11
of 2.11 GiB of transit data. The graph's motorway level was 87% resident,
versus 38% for local roads. A bigger area can add many rarely read roads
without using as much RAM as disk. Timetable files need their own test.
This is one point in time, subject to caching and eviction. These pages
already count in the host totals.

At 09:12 UTC all 17 configured regions in the [public
catalogue](https://openwebmap.org/tiles/offline/regions.json) had format
2 search indexes and extra POI tiles. All 85 listed lengths matched HTTP
headers. Two older custom areas were still listed. All search, reverse,
local and border probes passed. The shield header was the sole failure.
The fix in this branch takes effect when the shields are rebuilt.

#### Earlier measurements

The [gateway](https://openwebmap.org) passed the original 34 online checks at 16:17 UTC.
These covered the three archive headers, a search, a reverse lookup and a
short car route in each of the seven countries, plus a drive across each
of the ten shared land borders. A further
14 tile probes at 11:57 UTC found the roads and buildings layer names in each
city's z15 map tile and the expected WebP signature and length in its z12
terrain tile. These samples cover one location per country. At the time of
the check the [offline catalogue](https://openwebmap.org/tiles/offline/regions.json)
lacked `oesterreich` and `schweiz-liechtenstein`. It listed 15 of the 17 configured
areas and two older custom downloads. All 60 file headers for the 15 published
areas reported the listed sizes at 11:29 UTC. This checks availability and
length, leaving file contents and the reason for the missing areas unverified.

The [twenty-country build](2026-12-twenty-country-trial.md#road-shields)
led to an extra header check. Replaying the three public headers recorded
on 16 December showed one failure. The [shield archive](https://openwebmap.org/tiles/shields.pmtiles)
advertised zoom 6 as its initial view, outside its actual zooms 7–15.
The basemap and terrain passed. This is a metadata problem. It does not
show that shield numbers are missing from the map.

On 17 December at 12:35 UTC, the catalogue and the first 127 bytes of
the shield archive still matched the previous day's files byte for byte.
The catalogue listed no separate [extra POI files](../data-sources/overture-places.md).
Those files are for offline use. The online map can serve the same
points from the combined overlays archive.

Both missing areas were present in the 20 December check. To diagnose a
future gap, check the last offline build log and the version in `infra/.env`
first. Once the online data and the deployed geocoder are verified, the
operator can refresh just the downloads from the current checkout with
`scripts/data/monthly-update.sh owm@62.83.174.116 offline`. Follow the
detached job to its exit code and repeat the coverage check.

## What to do for the next expansion

1. **Check the starting point.** Run the commands below against the intended box.
   Record free disk, any earlier archives still pinned by offline downloads, and
   container memory on an ordinary day and during an update. Save the output outside
   a temporary directory.
2. **Size the whole candidate area.** Try the [example below](#inputs-and-reproduction)
   before changing the country list. `scripts/bench/measure-region.sh --suggest`
   lists other countries that fit inside the proposed map. To get sizes instead,
   use `--bbox auto`. It uses HEAD requests and two PMTiles
   dry runs at full detail. Use its four totals in
   `--scenario`. Allow for both running and updating the larger region.
3. **Run an isolated build.** Keep one connected graph across borders. Use the
   serial option for tight memory or disk, and the [routing storage
   options](2026-12-routing-build-capacity.md) where applicable. Validate real
   searches, border crossings, closures and transport connections on that build.
   The [regional search sampler](../development.md#search-geocoder) compares
   the original countries on both indexes and tests the additions separately.
   The [capital route checks](2026-12-twenty-country-trial.md#can-the-countries-route-to-each-other)
   flag missing connections, large detours and gaps in elevation data.
   Replay proposed feeds at their real sizes, including simultaneous refreshes.
4. **Publish the clients and data together.** Follow the [expansion
   checklist](2026-12-expansion-audit.md#how-to-add-a-country) with the changes below.
   Test the public gateway again after the offline catalogue finishes. Keep the
   previous data available for the existing rollback checks.

From the operator's checkout, with a host that has the stack and data installed, these are
read-only checks. Use the usable filesystem size in decimal GB for `--disk-gb`.

```bash
ssh owm@62.83.174.116 'cd openwebmap && df -B1 data && python3 -I - --stack --disk-gb 314' \
  < scripts/bench/footprint.py
python3 -I scripts/data/check-coverage.py --config
python3 -I scripts/data/check-coverage.py --url https://openwebmap.org --files --tiles
```

The first command measures the box with the local script. It also works locally with
`python3 -I scripts/bench/footprint.py --data /path/to/data`. Use `--base 'DE NL BE LU'`
for an older four-country snapshot. Pass a new `--scenario NAME OSM PHOTON BASEMAP TERRAIN`
to add a column or replace a baseline. Each size is a **total**, in decimal GB. To
project from a different region, use the same name with `--base NAME`. A partial checkout
prints the components it finds and skips the monthly estimate when core files are absent.

Look for **Listed downloads using old archives**. A small custom download can
keep a whole previous map and graph on disk through hard links. During the
monthly job this is expected. If a custom region is still listed after that
job, rebuild it with its original `REGION` definition or include it in
`offline-regions.tsv` for future runs. The builder removes unneeded archives
only after publishing a complete catalogue. Deleting source files by hand
would break downloads. The report also counts partial OSM and Photon downloads
left by interrupted jobs, counting a hard link to a cached file only once.

To check a busy period, run the sizing command on the same host just before it
with `--stack --json before.json`, then repeat with `--stack --compare before.json`.
The report includes host memory and swap. For each container, `anon` includes the
heap, `file` includes file cache, and `current` and `peak` include other charges too.
The [Linux memory events](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory)
show attempts to exceed the limit (`max`), out-of-memory events (`oom`) and
processes killed. A plus sign marks the change since the first snapshot. Plain
counts cover the lifetime of the container's current run, including when it
restarted between snapshots. A rising `max` with no kills can still mean slow
responses, so check the request latencies too.

The uploader or an offline build may be charged for pages that the router
and timetable still read. As the file owner, also check what is resident
after a few days of traffic, before starting another build.

```bash
ssh owm@62.83.174.116 'cd openwebmap && python3 -I - data/valhalla/valhalla_tiles.tar data/valhalla/traffic.tar data/geocoder/index data/transit/live' \
  < scripts/dev/page-cache.py
```

These pages already count in host memory. Adding the reading to the container
totals would count some pages twice. Just after an import, the builder has
touched much of each file. Under sustained memory pressure, eviction can hide
how much the services need. Compare a warm period with the same requests
during an update, checking response times and failures in both.

### Changing the region

- In `scripts/data/regions.sh`, add a single `country` row with the lower-case ISO
  code, full level-2 relation, Geofabrik path and, when different, Photon path.
  Switzerland and Liechtenstein demonstrate a shared Photon dump. Each distinct
  OSM or Photon source is fetched and processed once. Check publisher spelling, for example
  [France and Monaco](https://download1.graphhopper.com/public/europe/france-monacco/)
  use `europe/france-monacco`. The [Overture import](../data-sources/overture-places.md)
  gets the same country list in upper case. With search on the serve host,
  the parallel monthly job imports the previous Overture file. Use
  `UPDATE_SERIAL=1` for the first update so the initial search index
  includes the new countries' extra places.
- For large areas, avoid downloading every country's outline through the
  [OSM editing API](https://operations.osmfoundation.org/policies/api/).
  [Complete the merged extract](2026-12-twenty-country-trial.md#completing-the-borders)
  with `OSM_BOUNDARY_OVERPASS` on the builder. The twenty-country trial needed
  384 missing ways, all from two countries, in one query.
- Widen `TILES_BBOX` and add offline boxes to `scripts/data/offline-regions.tsv`.
  [Regenerate the clients](#generating-client-settings) from the routing build.
  `scripts/data/check-coverage.py` already
  has probes for the [twenty-country trial](#inputs-for-a-twenty-country-trial).
  For other countries, add two nearby, drivable points and a known search to
  `TRIPS` and a short drive to `BORDERS` for each new land border. The configuration test
  checks the three clients' bounds, the web country's result at both endpoints, the
  Android country list and the offline coverage of the probes. It cannot certify
  an entire polygon from two points.
- The geocoder checks the presence of every configured country before swapping
  an index. New builds count documents and house numbers by ISO code. Once both
  builds carry counts, an individual drop below 90% stops the import even when
  the total increases.
  `GEOCODER_ALLOW_SHRINK=1` still allows an intentional shrink. Missing countries
  still fail. A resumed search stage must match the region, import scripts,
  address registers, explicit image choices and import settings. The serving
  host checks the candidate against the live index again after repairing any
  interrupted renames. This also covers a build machine with an older or
  smaller index. The routing build and the server both check the input list
  and the countries in the routing database before a swap.
- A terrain file younger than 90 days can still stop at the old border. The
  downloader checks the PMTiles type, zooms, tile data extent and bounds before
  reuse and promotion. Custom outlines are recut because their bounding rectangle
  cannot establish the outline. Force a refresh when switching from an outline
  to a rectangle with the same outer bounds. The gateway check reads the first 127 bytes of
  each of the basemap, terrain and shield archives. It also checks search,
  reverse lookup, a short drive per country, the border crossings and the
  advertised offline files, search format and boxes. Each drive must be
  under 100 km. Both endpoints of its geometry must be within 600 m of
  the requested points.
  `--files` adds a HEAD request per configured file. `--tiles` reads two tiles
  for each city's first point with `data/bin/pmtiles` (or `OWM_DATA/bin/pmtiles`).
  Choose a point with roads and buildings. Omit these flags for a quick check.
  [PMTiles v3 header layout](https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).
- Choose offline article languages in `LANGUAGES` in
  `scripts/data/offline-wiki-texts.py`. English is always included. The test
  requires a choice for each country, including an explicit empty list for
  English only. The table covers the trial's twenty countries. The language
  choices are defaults for article lookup, independent of the UI languages.
- Existing app releases have compiled bounds. The 1,500 km car limit, local
  postcodes, languages, holidays, time zones, address registers, road shields,
  warnings, licences and availability of transit and traffic feeds all need review.
  Increasing the distance limit without measuring simultaneous long routes could
  exhaust the router's memory. A successful data build alone does not provide
  these country-specific features.

### Generating client settings

The Android trip planner and Android Auto check the endpoint coordinates
before asking the router. Updating only the server leaves their old limits
in place. In a checkout with the expanded country rows, use the matching
graph's administrative database, generated by `build-routing.sh`. With
`SWAP=0` it is in `data/valhalla-next`. On the machine preparing the clients
you only need the one SQLite file and the project's data tools image.

```bash
docker build -t openwebmap/datatools:local infra/datatools
node scripts/data/region-clients.ts data/valhalla-next/admins.sqlite
pnpm --filter @openwebmap/web export-native-style
python3 -I scripts/data/check-coverage.py --config
pnpm check
apps/android/scripts/core-test.sh RegionTest RouterTest TrafficApiTest TransitCoverageTest
```

Commit the generated TypeScript and Kotlin together with the styles and
configuration. Rebuild the web, places and Android clients. The original
seven-country settings can be regenerated without a database or Docker by
omitting the argument to `region-clients.ts`. For additional countries, the
generator requires their ISO-coded polygons in the new box. It keeps
separate islands and holes. The clients decode a polygon on the first
lookup inside its bounding rectangle. The display copy uses `ogr2ogr` with
a tolerance of 0.003° and five decimal places. Border points can still be
misclassified. The router uses the original database and full road graph.

The clients track timetable coverage separately. New countries get an
explanation about missing local timetables, including when a neighbouring
feed supplies a connection. Add a code to `TIMETABLES` in the web and
Android transit coverage modules once its own schedules are available.
The Swiss feed already covers Liechtenstein.

`ROAD_ROUTE_LIMIT_M` in `regions.sh` sets the sum of straight-line legs for
cars, trucks and motorcycles. The default stays at 1,500,000 metres. Apply
it to a private Valhalla with `scripts/data/valhalla-limits.sh` and restart
that instance. The normal swap does this too. Test the new limit with the
same clients, traffic lookups and concurrent requests before release. Walk,
bike, scooter, map matching and matrix limits stay independent.

### Testing geographically distributed routing

Check a private graph before any of the other services are ready with
`python3 -I scripts/data/check-coverage.py --router http://localhost:8002`.
This runs just the drives and crossings. Add `--trace` to test both directions
across the borders, check the elevation samples and walk the returned paths
through Valhalla's `/trace_attributes` endpoint. Each drive must touch the
expected country or countries in the graph. That check can catch an incorrect
border even when both directions return a route. It needs direct access to
the router. To test a private geocoder, run
`python3 -I scripts/data/check-coverage.py --search http://localhost:2322`.
This looks up the city name and reverses the coordinate of the first probe
in each country. Neither command needs an offline catalogue or map archive.

The original routing benchmark draws trips around 33 cities in the four
original countries. It cannot show the cost of serving an expanded graph
across the new countries. The new `--countries` option draws trips around
one city per selected country, giving the centres equal weight. It reuses
the gateway probes and reserves one car trip per country in the normal
request mix. If a probe fails or snaps either endpoint more than 600 m
away, the generator stops before writing the file. Other random samples
that fail, for example in a lake, are discarded as before. Use the separate
coverage check for map, search and download errors.

Run this load test against a private Valhalla with the proposed graph.
The example selects Berlin alone, then all configured countries. A list
such as `at,ch,li` works too. Keep the saved requests to repeat a comparison
on the same graph with different server settings.

```bash
scripts/dev/heavy-lock.sh -- bash -c '
set -euo pipefail
for area in de all; do
  requests="data/bench/routes-$area.jsonl"
  node scripts/bench/valhalla.ts requests --countries "$area" --out "$requests"
  node scripts/bench/valhalla.ts run --requests "$requests" --warmup \
    --clients 1,4,8 --seconds 60 --label "$area" --out data/bench/routes-results.jsonl
done
'
```

The default endpoint is `http://localhost:8002`. For another private router
pass `--url` to both commands. Check throughput, the 95th percentile of
response times per request kind, errors and memory pressure. A distributed
sample also changes trip lengths and road density. It is a stress test,
not a forecast of the actual mix of users. With the new flag omitted, all
8,000 seeded comparisons of the original request generators matched.

On a private Luxembourg graph with Valhalla 3.9.3, `--countries lu,de` stopped
at the Berlin probe (HTTP 400) without writing a request file. With
`--countries lu`, 100 requests covered all 13 request kinds. The warm replays
with one and two clients both reported zero errors. The four-second runs
verify the tool. They are too short to estimate the capacity of a larger graph.

## How much disk to allow

Decimal GB. The seven-country data is DE, NL, BE, LU, AT, CH and LI. Twelve
adds France, Monaco, Denmark, Czechia and Poland. Twenty also includes Andorra,
Bosnia and Herzegovina, Croatia, Hungary, Montenegro, Serbia, Slovakia and
Slovenia. The last column uses the earlier study's Europe scenario, a box from
11° W to 32° E and 34.5° N to 71.5° N. It excludes some European territory.

| Estimated disk at the target size | Seven | Twelve | Twenty | Europe scenario |
|---|---:|---:|---:|---:|
| Live map, routing, search and offline files | 37.97 | 78.46 | 82.40 | 147.87 |
| Cached Photon dumps | 4.01 | 6.88 | 7.52 | 13.46 |
| Additional files staged before swap | 31.00 | 65.76 | 68.54 | 122.65 |
| Additional data held during offline publication | 28.08 | 57.99 | 60.80 | 104.20 |
| Monthly allowance with overlapping jobs | 84.33 | 166.72 | 175.03 | 309.40 |
| Monthly allowance with `UPDATE_SERIAL=1` | 78.35 | 156.46 | 163.83 | 289.35 |
| Also release the new dumps with `SEARCH_KEEP_DUMPS=0` | 74.34 | 149.58 | 156.31 | 275.89 |
| **Left for everything else on 314 GB, both options** | **239.66** | **164.42** | **157.69** | **38.11** |

This suggests a useful order of expansion. Size the map around the largest
planned markets, then look for countries inside those bounds. The extra eight
use the same 28 GB of map tiles and 7.2 GB of terrain. They still need their
own routing, search and offline data. The cost of the new public transport,
traffic and other live feeds needs measuring independently.

**These are planning estimates.** Budget separately for the OS, containers and
logs, timetables and their uploads, address registers, Wikipedia and other
caches, partial transfers, failed builds and older generations. The last
column leaves little room for these. An earlier estimate of 146.32 GB for
twenty countries used four-country routing and search measurements. It
underestimated [search](2026-12-twenty-country-trial.md#search) and omitted
Overture, transit line tiles and support files. The seven-country data
includes those files.

The model in `scripts/bench/footprint.py` budgets one normal monthly refresh after
the expansion, with search on the serve host, index format 3, a full terrain
refresh, and a 5 GiB margin. The first expansion can have smaller old files.
The search preflight asks for twice the live search index plus 6 GiB. During
the import its disk guard asks for 2.5 times the dumps, including the new index.
The shield conversion allows an additional two times the shield output for its
SQLite input and indexes. This last factor is an estimate. A search import and
shield generation share a lock. A fetch can coincide with the import. Running the
import first removes that overlap. The model takes the **largest simultaneous**
stage. It keeps both old and new offline files in the publication estimate,
including the old basemap, extra POI tiles and graph pinned by the recipes until the new list is
ready. Live hard links cost no second copy. No saving is assumed from reducing
resolution, removing addresses, splitting cross-border routes or shrinking caches.

### Inputs and reproduction

On 16 December, the published archive lengths from HTTP ranges totalled 12.602 GB
for the basemap (z0–15), 2.402 GB for terrain (z0–12), 0.250 GB for road shields
(z7–15), 0.566 GB for the world overview, 0.766 GB for overlays and boundaries,
and 0.018 GB for the five hiking, parking, junction and low-emission files.
The transit line archive was a further 0.078 GB. The [Geofabrik
extracts](https://download.geofabrik.de/europe.html) and [Photon
dumps](https://download1.graphhopper.com/public/europe/) for the seven countries
summed to 8.446 and 4.014 GB respectively by HTTP content length. The twelve
totalled 17.168 and 6.885 GB. All twenty totalled 18.815 and 7.522 GB.

For projected components use the [20 December measurements](#public-coverage-and-server-measurements).
Scale the 8.40 GB routing tar, 0.76 GB traffic archive, 3.52 GB packed graph,
7.7 MB of recipes and other OSM-derived data by OSM size divided by 8.446 GB.
The transit line archive is built from OSM. Its timetable is a separate
input with separate storage. Scale the 4.06 GB geocoder and 2.92 GB of
configured offline search files by Photon size divided by 4.014 GB. Keep
the two older standalone regions (0.529 GB including search), the world
overview and routing support files constant. Scale shields by basemap size.
The older Europe inputs are 35.72 GB OSM, 13.46 GB Photon, 43 GB map and 18 GB
terrain. Round only after combining the stages. Overlap between future offline
regions, address register sizes and OSM density will change these ratios.

For both twelve and twenty, `--bbox auto` read the [Geofabrik extract
outlines](https://download.geofabrik.de/index-v1.json), included the existing
box and rounded outwards to tenths of a degree. The result was
`-7.0,41.2,24.2,58.1` in both cases. These outlines can include a coastal
buffer. The earlier box `-5.2,41.3,24.2,57.8` excluded parts of the French
and Danish extracts. Widening it cost 0.3 GB of terrain. The basemap estimate
rounded to 28 GB for both boxes. The [PMTiles CLI](https://docs.protomaps.com/pmtiles/cli)
read the directories of Protomaps build `20261216.pmtiles` at full zoom
and Mapterhorn at z0–12. Its message about bytes transferred estimates a
real extract. Each distinct box only needs one pair of dry runs.

To find countries that need **no additional basemap or terrain area**, use
`--suggest`. It needs curl and Python 3 and reads just the Geofabrik index.
The example lists the eight additional countries above. It checks every
outer ring, including outlying islands, and only lists extracts with ISO
country codes. This tests map extent alone. Check the Photon paths, licences,
local feeds and routing data for each suggestion separately.

```bash
scripts/bench/measure-region.sh --suggest \
  --add europe/france --add europe/monaco --add europe/denmark \
  --add europe/czech-republic --add europe/poland
```

For the sizes, use a checkout with the PMTiles CLI installed.
Set `OWM_DATA` to an alternate directory containing `bin/pmtiles` if
needed. With no arguments the script measures the configured countries. Use
`--add` for each extra Geofabrik path, appending `=PHOTON_PATH` when the two
sources differ. Shared dumps count once. Inspect the suggested bounds, especially
for overseas territories. An explicit `--bbox west,south,east,north` must include
the current map and should cover every island you intend to add. These options leave the
country list and shared data alone. The script prints individual download
sizes on stderr and one line of arguments for the sizing tool on stdout.

```bash
scripts/dev/heavy-lock.sh -- scripts/bench/measure-region.sh \
  --bbox auto \
  --add europe/france=europe/france-monacco \
  --add europe/monaco=europe/france-monacco \
  --add europe/denmark --add europe/czech-republic --add europe/poland \
  --add europe/andorra --add europe/bosnia-herzegovina --add europe/croatia \
  --add europe/hungary --add europe/montenegro --add europe/serbia \
  --add europe/slovakia --add europe/slovenia
# Append the returned --scenario line. On 16 December this gave:
python3 -I scripts/bench/footprint.py --reference --disk-gb 314 \
  --scenario candidate 18.8153315 7.52178617 28 7.2
```

### Inputs for a twenty-country trial

These are the thirteen extra rows for an **isolated trial** in `regions.sh`,
just before `unset -f country`. Set `TILES_BBOX="-7.0,41.2,24.2,58.1"` in the
same copy. The [OpenStreetMap API](https://api.openstreetmap.org/api/0.6/relations.json?relations=2202162,1124039,50046,51684,49715,9407,2528142,214885,21335,53296,1741311,14296,218657)
returned the expected ISO codes, `admin_level=2` and `boundary=administrative`
for all thirteen relations on 16 December. This verifies the identities.
The map rectangle and Geofabrik extracts target the European area.
Country relations can include more territory.

```bash
country fr 2202162 europe/france europe/france-monacco
country mc 1124039 europe/monaco europe/france-monacco
country dk 50046 europe/denmark
country cz 51684 europe/czech-republic
country pl 49715 europe/poland
country ad 9407 europe/andorra
country ba 2528142 europe/bosnia-herzegovina
country hr 214885 europe/croatia
country hu 21335 europe/hungary
country me 53296 europe/montenegro
country rs 1741311 europe/serbia
country sk 14296 europe/slovakia
country si 218657 europe/slovenia
```

For the same offline trial, append the [49 additional rectangles](../../scripts/bench/twenty-offline.tsv)
once to the original 17 in `scripts/data/offline-regions.tsv`. They follow
the [Geofabrik download index](https://download.geofabrik.de/index-v1.json)
as of 16 December, split France and Poland into smaller areas, and cover
the remaining eleven additions with one box each. Check the names, overlap
and largest downloads for the intended devices. A phone still needs the
whole offline trip to fit one download.

I rehearsed the build scripts in an isolated copy with the twenty ISO codes,
twenty OSM sources, eighteen distinct Photon dumps and the wider box.
All 133 tests covering downloads, boundary completion, layer extraction,
offline articles, routing builds, imports, tile and search staging, recovery and update order
passed. These use stand-ins for the build tools and remote host. The
[separate data trial](2026-12-twenty-country-trial.md) uses real inputs.
Before launching, check the proposed feeds and user journeys on the combined data.

## Monthly builds on the same machines

`UPDATE_SERIAL=1` trades elapsed time for less overlap. Local `update-region.sh`
runs one step at a time and stops on a failed Overture import. With the default
steps the builder goes first. The `places` phase sends just the new Overture
search file. The serving host checks its SHA-256 and holds a read lock on
the upload directory during the import. This prevents a second upload from
replacing the file before the geocoder reads it. It then downloads the
basemap, shields, world overview and terrain. The remaining files come last.
If the builder already finished, resume with `places search tiles fetch swap`
and the same `STEPS`. An explicit list of phases keeps its order.
All validation, data sources and outputs stay enabled. When space is tight,
the fetch credits only completed files in the right stage whose relative path,
length and modification time match rsync's default quick check. A replaced
partial file needs space for a second copy. Custom rsync options get no credit.

On reconnect, the operator's script checks the command of the running job
before following it. This includes the requested parts of a swap, the region
checks and the checksums of the uploaded files. A different request fails
with a retry message, even if the other job succeeds.

The serving host holds `data/.region-stage.lock` exclusively from the
first region check through the last restart. Downloads and imports on that
host take shared locks, so they can still run together. An upload takes a
shared lock for each rename of a staging directory. This prevents a second
upload from replacing a checked graph while the swap waits for search to
come back. A changed graph directory also stops the swap if the uploader
uses an older script without the lock.

There is a separate writer lock on the receiver. Two local builds have their
own job logs, but used to write into one `valhalla-next.partial` on the server.
In a two-builder test, the second job published that directory while the first
was still writing to it. Now the second job reports a busy receiver and can
retry when the first finishes. Uploading a search index also excludes a
simultaneous import into the same `index.next`. I checked both push and pull
commands with real rsync processes over local pipes. Each staged all nine
test files unchanged, excluded the raw graph inputs and released both locks.
Use the updated scripts on all build machines.

On the serving host, `SEARCH_KEEP_DUMPS=0` puts new Photon downloads in
`data/photon/.import`. A failed import keeps the inputs for a retry. A successful
one releases those downloads after validating and staging the new index. The
next fresh import will have to download them again. A fresh file already in
`data/photon` can be reused with a hard link. Existing caches stay in place
and still require their own space. The last two rows above assume the box
starts without such a cache. The model still reserves all dumps through the
import. This option has the largest effect when search runs first.

The monthly job sends its own offline builder and region list in a private job
directory on the host. A server checkout with last month's list can no longer
omit a new region from the monthly job. It still uses the host's data, deployed
geocoder image, Wikipedia cache and lock. The old catalogue remains available
until the new one is ready. The swap waits for a running offline build and
vice versa. A second monthly offline job cannot overwrite the first one's log.
New cuts check the serving search index, region id, box, format and nonempty records.
A missing map, routing file, packed file or required search table stops publication
of a new build. An older download already listed stays compatible. A stopped
job can be run again. Follow its log and run the coverage check when it exits.

Include `venues` alongside `search` on expansion so the place cards can
list shops inside malls, stations and airports across the new region.
The builder sends the outline file separately. The search restart loads it.

In the main checkout, a **dry run** for a Btrfs build machine is below. This
still contacts the serving host for read-only checks. On other filesystems omit
`VALHALLA_BUILD_STORAGE=btrfs-zstd`. A real monthly run changes the live data.

```bash
DRY_RUN=1 UPDATE_SERIAL=1 SEARCH_KEEP_DUMPS=0 \
  STEPS='download tiles terrain overture search routing overlays venues' \
  BUILD_ENV='OSM_KEEP_EXTRACTS=0 VALHALLA_BUILD_STORAGE=btrfs-zstd' \
  scripts/data/monthly-update.sh owm@62.83.174.116
```

## Offline search

Previously every region inspected every search document and opened distant
streets' house-number records. The geocoder now finds candidates in the existing
zoom-12 search grid. A street also gets a separate entry in each other cell in
which it has a house, including houses attached to named places. These entries
have a separate prefix, so online location queries still use the original
document centres. The cut pads the grid bounds for coordinate rounding, then
uses exactly the same point and house checks as before. Sorted server ids give
the regional id order. This removes a lookup array the size of the whole server
index from each cut.

A geocoder update can serve existing indexes. The first import with the new
binary builds the additional grid terms and counts. Older indexes and very
large cuts still take the exhaustive path. The offline SQLite format stays at 2.
No search ranking or Android reader changed.

### Five cuts from the same real index

Built old and new release binaries from the parent revision and this checkout,
then imported the same Belgian and Luxembourg Photon 1.0 dumps dated 13 December
with the new binary, two parser threads, a 512 MB sort budget, four languages,
the normal extra tags and no address registers. It read 5,279,385 lines and
built 651,095 documents, 4,455,912 house numbers and 5,368,837 reverse points.
Both binaries cut from that single index, alternating run order for the middle
samples. That keeps timestamps, ids and record order identical and isolates
the cut. Each pair passed `cmp`, including all bytes of the SQLite database.

| Area (west, south, east, north) | Old seconds | New seconds | Old peak MiB | New peak MiB |
|---|---:|---:|---:|---:|
| Brussels neighbourhood (4.34,50.84,4.36,50.86) | 2.23 | 0.38 | 115 | 48 |
| Brussels (4.2,50.75,4.55,50.95) | 6.60 | 3.61 | 162 | 124 |
| Border (5.655,49.5,5.94,49.9) | 2.12 | 0.86 | 124 | 66 |
| Luxembourg (5.7,49.4,6.6,50.2) | 4.20 | 2.17 | 157 | 114 |
| Nearly the full index (2.5,49.4,6.5,51.6) | 57.26 | 40.75 | 409 | 402 |

These are single observations with `/usr/bin/time` on a shared machine.
The broad cut includes 650,830 documents and does almost all the original work.
Its time is especially sensitive to machine load. The byte comparison is the
quality check. The Wikipedia enrichment step was outside the comparison.

```bash
# With two release binaries and the same new index in an isolated directory
for v in before after; do
  /usr/bin/time -v ./"$v" offline --index ./index --bbox 5.7,49.4,6.6,50.2 \
    --region luxembourg --out "$v.sqlite"
done
cmp before.sqlite after.sqlite
```

### Six more cuts in five candidate countries

I also imported the five [Photon dumps](https://download1.graphhopper.com/public/europe/)
for Bosnia and Herzegovina, Croatia, Montenegro, Serbia and Slovenia in
one index. This used the same import settings as the previous test. The
five dumps totalled 352,380,922 bytes. The import took 239 seconds and
peaked at 868 MiB RSS, with a 2,304 MiB memory limit and no swap. The
273,500,098-byte index contained 634,572 documents and 3,434,888 house
numbers. The country checks passed, as did forward and reverse searches
in all five capitals, including a search for `Београд` in Cyrillic.

Both binaries read this new index. I alternated the order and compared each
pair of SQLite files with `cmp`. All six matched. Times are single runs on
the shared machine. Reading and writing a busy area like Belgrade still
costs time even when the cutter can skip the rest of the index.

| Area (west, south, east, north) | Old seconds | New seconds | Old peak MiB | New peak MiB |
|---|---:|---:|---:|---:|
| Ljubljana (14.37,45.93,14.61,46.17) | 3.91 | 0.94 | 132 | 63 |
| Zagreb (15.86,45.68,16.10,45.92) | 10.57 | 1.63 | 134 | 59 |
| Sarajevo (18.29,43.74,18.53,43.98) | 1.91 | 0.65 | 129 | 55 |
| Podgorica (19.14,42.32,19.38,42.56) | 1.42 | 0.17 | 121 | 39 |
| Belgrade (20.34,44.69,20.58,44.93) | 3.37 | 3.00 | 143 | 73 |
| Slovenia–Croatia border (15.45,45.76,16.06,46.1) | 2.50 | 1.38 | 142 | 86 |

### Online search comparison

As a separate check, I built two Luxembourg indexes from the same dump, with
one parser thread each, 512 MB of sort memory, languages de, nl, en and fr, and
the usual extra tags. The new postings are only for houses outside the street's
own cell. The old index took 15,222,367 bytes and the new one 15,223,681 bytes,
including the country counts. Those counts matched the 50,056 documents and
172,536 house numbers in the import.
I ran both release binaries on loopback with two workers each. Using
`apps/geocoder/eval/diff.ts --prefixes --concurrency 1`, all 6,153 pairs of HTTP
status codes and bodies were identical. The inputs were 250 names, 250 street
addresses, their 500 reverse lookups, 500 more random reverse lookups and all
odd-length prefixes starting at three characters. Half the searches had a
location and a third had a bounding box. This tests that the new grid entries
do not change online answers on this sample.

I then built the five-country index independently with each binary, using
two parser threads. The original took 273,462,881 bytes. The new one
added 37,217 bytes (0.014%). The document records, house numbers and
compressed place information matched byte for byte. Both passed all
ten checks for the five capitals.

For each country I sampled 80 names and 80 addresses from every thirteenth
line of the dump. I added a reverse lookup at each of those 160 points
and 80 random reverse lookups near the capital. The 2,000 queries included
163 with Cyrillic text. Adding prefixes as above gave **8,945 pairs of
identical HTTP responses**. I used a 10 s deadline for the comparison.
The 95th percentile was 4.3 ms for the old binary and 5.2 ms for the
new one. This single run on a shared machine checks answers. It cannot
establish a performance change.

## Offline map and article cuts

The old map cutter put every requested tile id into a Python set. PMTiles orders
tiles along a Hilbert curve, so a complete square at one zoom has a contiguous
range of children at each higher zoom. The cutter now descends only through
squares crossed by the boundary and intersects the resulting intervals with
directory entries, including runs of identical tiles. It still emits every
requested tile and every parent. This reduces the memory needed for the
selection. The directory entries for the chosen map still take space.

| Extract through z14 | Entries | Old CPU seconds | New CPU seconds | Old peak MiB | New peak MiB |
|---|---:|---:|---:|---:|---:|
| Luxembourg | 3,286 | 0.07 | 0.07 | 21 | 21 |
| Austria | 91,153 | 0.84 | 0.45 | 62 | 55 |
| Entire seven-country box | 530,317 | 19.24 | 3.12 | 257 | 212 |

One run each, user plus system CPU time. The Austria and whole-box tests read
the real published header and directories only. Both versions wrote identical
recipes for each test. Luxembourg used a complete 115,373,725-byte Protomaps
extract. The reconstructed archive passed `pmtiles verify`. A separate seeded
comparison checked 208 small rectangles and mixed tile runs against the prior
selection algorithm.

For Wikipedia enrichment, the shared SQLite cache can eventually contain the
articles of every country. Each cut used to read all of them. The builder now
fetches only its own Wikidata ids and article keys, in batches of 500, using
the same freshness policy, API batches and pacing. With 50 German places in
one compressed document block and 4,950 unrelated cached places, peak traced
Python allocations dropped from 7,901 KiB to 482 KiB. Each place had German
and English links and two 320-character articles. With just the 50 relevant
places the new version also used 482 KiB. This excludes fixture setup and
SQLite's native buffers. The compressed article rows matched byte for byte.

The cache now checks the languages of each item. A border region used to
refresh every item lacking any language used anywhere in the region. With
500 German and 500 Polish places already cached in their own language
and English, the old algorithm with the same language table made 20
simulated Wikidata calls for all 1,000 items. The new one made zero and
returned identical compressed rows. An item tagged on both sides gets
the union of the languages. A refresh also keeps any other languages that
are still fresh. Tests cover redirects, stale data and cached negative answers.

### Download compatibility

I ran the old builder and the new monthly job with one real Luxembourg region
each. The new job ran against an isolated checkout with outdated definitions.
A local shell stood in for SSH and invoked the geocoder binary directly in
place of Docker. The test used the new Belgium and Luxembourg index, the full
map extract above and a real Valhalla 3.9.3 archive. Wikipedia requests were
disabled for this comparison and tested separately. The files reconstructed
from the recipes and the SQLite files compared equal with `cmp`.

| Download | Bytes |
|---|---:|
| Map | 64,885,391 |
| Routing tar, 20 tiles | 44,113,920 |
| Gzipped routing tar | 19,543,920 |
| Search, 57,470 documents and 208,523 house numbers | 9,175,040 |

The packed tar decompressed to the original and SQLite's integrity check passed.
An integration test runs the catalogue builder with a stub geocoder. When
the input index changes mid-cut or the result has an old format, wrong region,
missing table or incomplete record blocks, the previous catalogue and SQLite
file stay intact. The builder checks the 16 bytes per document that Android
loads on opening the file, the block sizes and the number of document blocks.
A failed `SEARCH_ONLY=1` run can replace a damaged file on retry if it was
never advertised. The bytes of a published download must stay the same so
that a phone can resume it.

An overview tile or motorway can extend far beyond the areas with local
coverage. The builder requires a tile at the cut's highest zoom and a
local-level routing tile. These are minimum checks. They cannot detect
every gap inside a box. A recipe that would read beyond the end of its
source fails before publication. Replacing an archive with a different
file of the same size and timestamp keeps the two generations separate.
The optional extra POI archive can have no points in a small area. In
that case the region has no extra POI download. The coverage check
verifies the length of every listed extra POI file along with the map,
graph and search downloads.

## Road shields

The map builder now walks one PMTiles directory at a time. Each worker requests
at most 128 addressed tiles, compresses the results and transfers only their
bytes. It receives more work after the SQLite writer has caught up. A long run
of identical tiles splits across batches. The cache for repeated road properties
is also bounded to 32,768 keys per worker. Clearing it can cost a repeat
evaluation, with the same expressions, geometry and result.

The builder records the first and last zooms with actual shields in the
metadata, including the initial view and vector layer. The styling rules
still decide which features appear. `scripts/data/build-shields.sh` now
runs `pmtiles verify` on the converted result before replacing the previous
file. The [larger trial](2026-12-twenty-country-trial.md#road-shields)
explains why this matters. On the twenty-country input the original builder
needed a higher limit to finish. All 2,589,773 tile payloads matched.
The streaming build used 532 MiB peak RSS, down from 2,475 MiB, and
took 15 min 16 s compared with 8 min 56 s on the original.

The directory test used all 2,077,850 entries from the seven-country basemap,
with an out-of-area filter so neither builder read any tile bodies. The
Luxembourg test ran both bundled builders with two workers and the full input.
Before the metadata correction I compared the MBTiles metadata and every coordinate and gzipped tile in both
directions with SQLite `EXCEPT`. All 9,214 rows matched, totalling 2,873,154
bytes of tile data. The desktop and mobile road shield tests rendered the
expected numbers together using the public gateway for the map assets. The
full web suite stopped at its first area-card test because the local gateway
on port 8080 was unavailable. A full seven-country shield build remains
unmeasured.

Two runs each, in old, new, new, old order on the shared machine. The directory
test isolates the cost of loading millions of entries. It excludes the cost
of processing the roads. A later change also limits the optional sample and
box filters to the individual addresses they select within a long run.

| Input | Old peak RSS, MiB | New peak RSS, MiB | Old elapsed seconds | New elapsed seconds |
|---|---:|---:|---:|---:|
| Seven-country directories only | 416, 410 | 236, 237 | 4.4, 9.3 | 11.2, 5.8 |
| Full Luxembourg extract | 383, 455 | 381, 404 | 37.0, 24.0 | 62.0, 30.4 |

The full run took longer in this test. CPU time for the last Luxembourg run of
each was closer (35.2 and 36.9 seconds). The memory benefit is clearest in
the directory scan. The small extract's peak varied substantially across runs.

## Charging

The charging store indexes each publisher separately. A Swiss update no longer
rebuilds the German, Dutch and other indexes. German live sites still refresh
the German register's duplicate check. Lookups visit the visible sources in
their prior order within each cell, so each active source adds a grid lookup.
The German live feed reuses its charge-point index, shares immutable connector
indices, and reads and writes snapshots a page at a time. The snapshot is still
one valid JSON document. Old snapshots load through the original one-line path.

Use separate Node processes for the two revisions. This replay creates no
network traffic. It loads 46,500 locations with three points each, refreshes
the snapshot while the old one is live, reloads the disk cache and then
replaces a 5,200-site feed 20 times. It hashes 100 box queries and 100
along-route queries after the updates. It exercises only the charging store
and the synthetic sites have simple connector and price data.

| Two runs each, old, new, new, old | Old | New |
|---|---:|---:|
| Heap after first snapshot and GC, MiB | 111.4, 111.7 | 74.5, 74.9 |
| Peak RSS through first snapshot, MiB | 410, 403 | 365, 385 |
| Peak RSS through reload and queries, MiB | 530, 533 | 440, 460 |
| CPU milliseconds per update of the 5,200-site feed | 14.3, 29.6 | 1.6, 2.7 |

All four response digests were identical. The new JSON file grew by 48 bytes
for the line breaks. The 768 MiB production limit also covers every other
feature of the places service. These measurements do not establish how many
additional real feeds that service can take.

```bash
scripts/dev/heavy-lock.sh -- bash -c '
set -euo pipefail
mkdir -p data/research
bench=$(mktemp -d data/research/charging.XXXXXX)
git archive fa1a944c:apps/places/src/charging | tar -xf - -C "$bench"
for src in "$bench" apps/places/src/charging; do
  node --expose-gc --max-old-space-size=512 scripts/bench/charging.ts 46500 "$src" --reload
done
'
```

## Remaining limits on the serving host

The current [16 GiB profile](../../infra/compose.16gb.yml) gives Valhalla 9.5 GiB,
MOTIS 2 GiB, search 1,280 MiB, traffic 1,088 MiB, places and transit 768 MiB
each and the gateway 128 MiB. Keep a record of each container's anonymous
memory, page cache, peak and limit events, as well as overall available memory.
The [kernel's cache accounting](2026-12-server-limits.md#finding-2-the-hard-limits-dont-divide-the-page-cache-the-way-the-docs-say)
makes the sum of those limits a poor measure of free space.

- **Traffic.** The [public status](https://openwebmap.org/api/traffic/v1/sources)
  showed 14 sources in three samples. On 16 December at 09:52 UTC there were
  129,536 directed edges with live traffic and 637 MiB of process RSS.
  At 12:35 UTC the next day there were 135,308 edges and 843 MiB of RSS.
  At 09:12 UTC on 20 December there were 63,617 edges and 625 MiB of RSS.
  These are snapshots of the existing deployment. They measure neither
  peak usage nor the headroom under the container limit, which includes
  the file cache. Replay the combined current and proposed
  feeds under the production limit, including a site table refresh, cold
  matches and simultaneous requests. Check poll freshness, closed edges,
  detours and limit events. [With the archive writer](2026-12-feed-capacity.md#including-archive-updates),
  120,000 simulated sites used 992 of 1,088 MiB when forcing garbage
  collection between polls. With [normal garbage collection](2026-12-feed-capacity.md#normal-garbage-collection)
  the replay reached the cap at both 120,000 and 180,000 sites. All
  answers matched, but one feed alone left too little room to count
  on fitting other sources.
- **Transit.** The [earlier timetable study](2026-12-transit-import-scaling.md)
  estimated 6–9 GB of import heap and about 5 GB of timetable for a related
  ten-country set. The 13 GB daily runner and the 2 GiB serving container
  have different jobs. The [optional query patch](2026-12-transit-capacity.md#exceeding-the-2-gib-limit)
  completed four runs at the 2 GiB limit that killed the original server.
  All 176 responses matched the reference. This test added two million
  disconnected stops to Luxembourg. With real German and Luxembourg data,
  all 440 serial answers matched. Four simultaneous clients requesting
  trips without intermediate stops used 1,232 MiB peak RSS, down from
  1,546 MiB. Mixed requests produced different answers under load, even
  between repeated runs of the original engine. Keep the patch experimental.
  For imports, the [separate GTFS patch](2026-12-transit-capacity.md#import-memory)
  saved 19% of peak anonymous memory on Germany and Luxembourg. It finished
  in 4 GiB where the control was killed. That saves space on the machine
  importing the feeds. The timetable pages users touch still have to fit
  on the serving host for good response times. Compare both ordinary trips
  and cross-border journeys under the current limits, including
  real-time updates and cold starts. Verify the full 60-day window, transfers,
  arrival times and response times before expanding.
- **Routing and search.** The [Valhalla measurements](2026-12-server-limits.md)
  describe the gap between a geographically concentrated workload and users
  simultaneously requesting distant routes. Replay both, with the same route
  profiles, under the same service limits during a refresh.
  [Five-country tests](2026-12-routing-build-capacity.md#when-requests-spread-across-the-map)
  grew the map and traffic pages in RAM from 144 to 383 MiB when requests
  spread from one city to five. Limiting read-ahead cut memory use in that
  test and slowed some requests. The server keeps its original setting.
  Compare results, latencies and failures. Recheck the age and coverage of the official
  address registers, which can add many houses without adding streets.
- **Rollout.** Install compatible service images before the new data job. The
  geocoder and hiking readers accept previous files. Rebuild to get the new
  indexes, then update the offline catalogue. The optional MOTIS experiments
  have separate image tags and are outside the default release. A new country
  still needs its own permissions, operator feeds and smoke tests.
