# Twenty countries on the existing instance

**Private candidate, 20 December 2026. Rollout is blocked.** The configured region
stays Germany, the Netherlands, Belgium, Luxembourg, Austria, Switzerland and
Liechtenstein. The candidate adds Andorra, Bosnia and Herzegovina, Croatia, Czechia,
Denmark, France, Hungary, Monaco, Montenegro, Poland, Serbia, Slovakia and Slovenia.
The European extracts include Corsica. The trial makes no claim for overseas territories.

## Preview without building

From the repository root, compare the plans, preview the proposed country rows
or print the combined offline TSV.
These commands read files only. No build, client, scheduled update or server reads
the candidate automatically.

```bash
check=(python3 -I scripts/data/check-coverage.py)
"${check[@]}" --config
"${check[@]}" --twenty --config
jq -r '.add[] | ["country", .[]] | join(" ")' scripts/data/twenty/region.json
"${check[@]}" --twenty --config |
  jq -r '.offline | to_entries[] | [.key, .value.name, (.value.bbox | join(","))] | @tsv'
```

The [extra rows](../../scripts/data/twenty/region.json) give the ISO code, OSM
level-2 relation, Geofabrik path and optional Photon override in import order.
The checker extends the [configured inputs](../../scripts/data/regions.sh) in
memory. It emits 20 extracts, 20 relations, the matching Overture codes and
18 distinct Photon dumps. Keep the publisher's spellings `luxemburg`,
`switzerland-liechtenstein` and `france-monacco`. The latter two serve two
countries each. The rectangle is **−7, 41.2, 24.2, 58.1** (west, south, east, north).
Keep `TILES_REGION` empty, the basemap through z15 and terrain through z12.
Map detail between countries does not imply roads, search or feeds there.

The [49 new areas](../../scripts/data/twenty/offline-regions.tsv) extend the 17
existing ones. France uses 22 extracts and Poland 16. The other eleven additions
have one each. The boxes enclose their [Geofabrik outlines](https://download.geofabrik.de/index-v1.json)
from 16 December, rounded out to 0.1°. A phone needs the whole trip in one download.

## What the private build showed

The December 16–20 trial used separate builds and services. Sizes are decimal GB.

| Component | Evidence | Limit of the check |
|---|---|---|
| Map and terrain | 28.32 GB Protomaps schema 4.15.2 and 7.21 GB Mapterhorn. All 20 capitals had road and building layer names at z15 and WebP terrain at z12. | Samples cannot establish completeness between cities. |
| Road shields | 0.63 GB. The original and streaming builds matched all 2,589,773 compressed tiles. | The trial's builder set centre zoom 6 even when tiles start at z7. The builder now uses the lowest zoom with tiles. The coverage probe checks the tile range. Verify archive metadata separately. |
| Search | 7.52 GB of dumps produced a 7.40 GB Photon-only index with 18,089,387 documents and 74,613,455 house numbers. All countries contributed both. | 42,996 response comparisons matched on the **same expanded index**. Existing searches on seven versus twenty still need comparison. |
| Routing | 18.82 GB of OSM extracts. The graph, empty traffic archive and support files took 19.90 GB. Building with two threads and a hard 200 MB reader cache finished in 4 GiB without swap. | Sampled working files peaked at 102.89 GB excluding downloads and old builds. The first graph pass read 15.46 TB. Use a separate builder. |

Valhalla 3.9.3 passed the trial's **94 short car probes**, one per country
and both ways across 37 land borders. Rerun with the stricter checks below
for usable elevations and traces through only the expected countries.
Longer trips used all ordered capital pairs plus four outlying pairs in both
directions. These results compare limits on the same graph with empty traffic.

| Straight-line limit | Car | Truck | Motorcycle | Over limit | No path |
|---|---:|---:|---:|---:|---:|
| Current 1,500 km | 370/388 | 338/388 | 0/8 | 44 | 32 |
| Trial 2,500 km | 388/388 | 350/388 | 8/8 | 0 | 38 |

The larger limit preserved all 708 successful responses. **All 38 remaining
failures involved trucks to or from Andorra.** Fourteen car routes were at
least twice the direct distance. Ljubljana to Monaco was 1,632 km for 614 km
direct. Italy is missing from the graph, as is Spain south of Andorra. Investigate
vehicle restrictions and through routes before accepting the region. Neither a
larger limit nor a successful HTTP response establishes journey quality.

The trial projected **about 176 GB** for an overlapping monthly update against
a 314 GB planning budget. Using the measured tile sizes and scaling other
seven-country components by OSM or Photon input gives 82.73 GB served, 7.52 GB
cached dumps, 80.08 GB extra at peak staging and a 5 GiB margin. The serial
scenario releasing new dumps projected 157 GB. Both exclude the OS, containers,
timetables, registers, caches, failed transfers and earlier pinned generations.
Measure those separately. Neither estimate proves the complete stack fits.

## Checks before any rollout

1. **Wait for the build and client prerequisites.** The current scripts cannot
   select this plan. In a separate build checkout with private data, use the
   region configuration and client generator once available. Add the 13 rows
   once, widen the bounds and append the extra offline rows. Compare its
   `--config` output with the preview from the seven-country checkout. Keep
   the road limit and long-route traffic queries in sync across clients and router.
2. **Build one matched generation.** Use same-timestamp extracts, complete
   administrative boundaries (384 ways were missing for France and the Netherlands),
   elevation, a connected graph and its own traffic archive. Require the bounded
   routing and shield builds, safe staging and rollback. Recut even recently cached
   maps, terrain and all overlays. Keep the address registers and use the same
   Overture release and records in search and on the map. The
   [church names](../data-sources/worship-names.md) came after the trial and look up
   only the current seven countries. Add sources and languages for the other 13, or
   list their unnamed churches as a known gap.
3. **Run the probes below on private files and services.** Supply the trial data
   root in `OWM_DATA`, including `bin/pmtiles`. Omit `--twenty` in a checkout
   already configured for twenty. The route checks also exercise Brest to Białystok,
   Paris to Andorra la Vella by truck and Ljubljana to Monaco. Expect a nonzero
   exit on the trial graph. Review any long drive at twice the direct distance.

```bash
trial=(python3 -I scripts/data/check-coverage.py --twenty)
"${trial[@]}" --admins "$OWM_DATA/valhalla/admins.sqlite"
"${trial[@]}" --maps "$OWM_DATA/tiles" --tiles
"${trial[@]}" --search http://127.0.0.1:2322
"${trial[@]}" --router http://127.0.0.1:8002 --trace
"${trial[@]}" --url http://127.0.0.1:8080 --tiles --files
```

4. **Protect existing results.** Compare the same seven-country routes, addresses,
   prefixes, reverse queries and map views on both builds. Test the additions
   separately, including local scripts, postcodes, borders and islands. Repeat the
   long journeys in both directions. Check all 66 downloads on devices, including
   search, z14 maps, z15 POIs and routing. The gateway probe requires the POI
   overlay and checks advertised lengths via HEAD. It cannot verify the assembled bytes.
5. **Keep coverage claims separate.** [Timetables](../../scripts/data/transit-feeds.sh)
   cover DE, NL, LU and CH/LI. [Traffic sources](../data-sources/traffic.md)
   cover selected roads in DE, NL, LU and Flanders. The candidate adds no feeds.
   A simulated closure diverted traffic on the large graph. The
   seven-country traffic service had already peaked at 1,003 of 1,088 MiB.
   Replay real feed loads and timetable journeys together with searches, routing
   and a refresh under the existing limits. Check freshness, transfers, arrival
   times, closures, latency and memory. Leave unsupported services marked unavailable.
6. **Hold publication until these checks pass.** Verify generated country outlines,
   bounds, native styles and offline names on both clients. Keep the old generation
   available for rollback, including files pinned by downloads. In a separately
   approved release publish matching data first, recheck the gateway, then release
   clients and coverage text. Follow the [expansion checklist](2026-12-expansion-audit.md#how-to-add-a-country).
