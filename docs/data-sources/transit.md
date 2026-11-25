# Public transport data sources

Public transport directions and departures come from a self-hosted
[MOTIS 2](https://github.com/motis-project/motis) (MIT, see
[ADR 0007](../decisions/0007-motis-for-public-transport.md)) that imports **GTFS** timetables
and polls **GTFS-RT** realtime feeds. Only feeds that need **no registration, API key or signed
licence agreement** are used; the feed list is `scripts/data/transit-feeds.sh`, based on
[Transitous' feed configs](https://github.com/public-transport/transitous/tree/main/feeds).

```bash
scripts/data/download-transit.sh      # GTFS zips → data/transit/feeds (If-Modified-Since)
scripts/data/import-transit.sh        # MOTIS import → data/transit/build, swap to live
docker compose -p openwebmap -f infra/docker-compose.yml up -d motis
```

> **Keep the static timetables fresh.** OpenOV rebuilds the Dutch GTFS every day with new
> trip ids; with a static feed a few days old, MOTIS can't match a third of the realtime
> trip updates (`trip_resolve_error` in its log) and delays go missing. Run
> `download-transit.sh && import-transit.sh` daily (it only re-imports what changed). The
> same log shows occasional `parser_error=1` for `tripUpdates.pb`/`alerts.pb` when a poll
> catches the file while OpenOV rewrites it; the next poll is fine.

## In use

| Feed id | Publisher | Coverage | Licence | Static refresh | Realtime |
|---|---|---|---|---|---|
| `de` | [DELFI e.V.](https://www.opendata-oepnv.de) — "Deutschlandweite Sollfahrplandaten (GTFS)" | All of Germany: DB long-distance + regional, all transport associations, buses, trams, ferries | CC BY 4.0 | weekly | **service alerts only** (community mirror, see below), CC BY-SA 4.0 — no delays |
| `nl` | [OpenOV](https://gtfs.openov.nl) (formerly OVapi) | All Dutch public transport incl. NS, Arriva, Keolis, GVB, RET, HTM, ferries; international trains | CC0 1.0 | daily | GTFS-RT `tripUpdates`, `trainUpdates`, `alerts` (CC0), every 60 s |
| `lu` | [Administration des transports publics](https://data.public.lu/fr/datasets/horaires-et-arrets-des-transport-publics-gtfs/) (ATP, via data.public.lu) | All of Luxembourg: RGTR, AVL, TICE buses, CFL trains, Luxtram | CC BY 4.0 | weekly | none published openly |

Attribution: the app shows "Timetables: DELFI e.V. (CC BY 4.0) · OpenOV (CC0) · ATP
Luxembourg (CC BY 4.0) · MOTIS (MIT)" under every transit result and every departures list
(`apps/web/src/transit/sources.ts` — keep it in sync with the feed list).

### DELFI (DE)

- Download URL is a "sharing" link on opendata-oepnv.de that redirects to the newest file
  (`…/datasets/delfi/<date>_fahrplaene_gesamtdeutschland_gtfs.zip`, ~590 MB zipped). No login.
- Unzipped ~4.9 GB (`stop_times.txt` alone 4 GB, 539k stops, 30k routes); includes
  `shapes.txt`, `pathways.txt` and `transfers.txt`.
- `route_color` is set for only 773 of 30,269 routes (2026-11-16 feed); other lines get a
  colour per vehicle class (`DEFAULT_LINE_COLORS` in `apps/web/src/transit/motis.ts`).
- 113k stops have a `platform_code` → "Pl. 4" in the UI.
- **Realtime:** DELFI's official GTFS-RT is only on [Mobilithek](https://mobilithek.info)
  (free registration, contract). We use the public mirror
  `stc.traines.eu/mirror/german-delfi-gtfs-rt/latest.original.gtfs-sa.pbf` that Transitous also
  uses (community-run, CC BY-SA 4.0 as stated on Mobilithek). It contains **only service
  alerts** (`gtfs-sa`, ~320 alerts, 100 % matched on 2026-11-20), no trip updates — so German
  trains show no delays yet. Transitous' second DELFI realtime URL
  (`germany.motis-project.org/gtfsrt`) returned 404. **For delays in Germany the owner must
  register at Mobilithek** for DELFI's GTFS-RT and put the URL into `TRANSIT_RT_FEEDS`.

### OpenOV (NL)

- `gtfs-openov-nl.zip` (~270 MB, shapes included, `route_color` for 1,305 of 2,827 routes)
  is rebuilt nightly; realtime feeds refresh every minute and
  are fetched by MOTIS itself (`timetable.datasets.nl.rt` in the generated config).
- Contains the cross-border trains also present in DELFI (e.g. ICE Amsterdam–Köln, RE 19
  Arnhem–Düsseldorf). MOTIS merges such duplicates (`merge_dupes_inter_src: true`).

### ATP (LU)

- data.public.lu lists one resource per weekly upload; the script takes the newest
  (`data.public.lu:` URLs in `transit-feeds.sh` are resolved through the dataset API).
- mobiliteit.lu has realtime departure boards, but only through an API that needs a key
  (see "Not included").

## Not included (owner must register / sign)

| Source | What | Why not | What to do |
|---|---|---|---|
| **SNCB/NMBS** (BE rail) | GTFS + GTFS-RT | Download link is personal, issued after accepting the [SNCB open data licence](https://www.belgiantrain.be/en/3rd-party-services/mobility-service-providers/public-data) | Request access, put the personal URL into `TRANSIT_FEEDS` (id `be-sncb`) and `TRANSIT_RT_FEEDS` |
| **De Lijn** (Flanders) | GTFS + GTFS-RT (trip updates, alerts) | API key (`bmc-partner-key`) from the [De Lijn open data portal](https://data.delijn.be) | Register, then the download needs a header: extend `download-transit.sh` with per-feed headers |
| **STIB-MIVB** (Brussels) | GTFS | API key from the [STIB open data portal](https://data.stib-mivb.brussels) | Same as De Lijn |
| **TEC** (Wallonia) | GTFS + GTFS-RT | API key (same BMC portal as De Lijn) | Same as De Lijn |
| **DELFI GTFS-RT (official)** | Delays/cancellations for all of DE | Mobilithek registration + contract | Register; until then DE has alerts only |
| **VBB realtime** (Berlin/Brandenburg) | GTFS-RT | Needs a key (requested from VBB) | VBB timetables are already in DELFI |
| **mobiliteit.lu** (LU realtime) | HAFAS API | API key on request | Would need a converter to GTFS-RT |

Without SNCB, De Lijn, STIB and TEC, **Belgium only has the international/cross-border
trains contained in the DE and NL feeds** (ICE/Eurostar to Brussels, IC Amsterdam–Brussels,
Aachen–Liège …). Domestic Belgian trains, trams, buses and metro are missing until the owner
registers.

## Import

`scripts/data/import-transit.sh` runs `motis import` in the pinned Docker image:

1. **Street network:** `data/valhalla/region.osm.pbf` → `osmium time-filter` (the merged
   Geofabrik extracts contain some border objects twice in different versions; MOTIS' OSM
   reader aborts on that) → `osmium tags-filter` to highways, platforms, railway, entrances,
   elevators, turn restrictions (7.2 → 1.7 GB) → drop the ~20 ways that still reference nodes
   missing from all extracts → `data/transit/osm/transit.osm.pbf`.
2. **MOTIS import** (`osr` street graph, timetable, stop-to-street matching) into
   `data/transit/build/data`. MOTIS stores hashes of each step's inputs, so a re-run only
   redoes changed steps (new GTFS = timetable + matching only).
3. **Swap:** reflink-copy to `data/transit/live` and restart the `motis` container.

Settings (generated `config.yml`, see the script): 60 days of timetable from the import day
(`TRANSIT_DAYS`), no geocoding (we have Photon), no map tiles, no OSM footpath routing between
platforms (`osr_footpath: false`; transfer times come from the feeds + distance), and
**limits** for a public API (`routing_max_timeout_seconds: 20`, max. 32 itineraries, 12 h search
window, 200 stop times per request).

### Measurements (12 cores, 32 GB RAM, Valhalla + Photon running; 2026-11-20)

| Step | Time | Peak RAM | Output |
|---|---|---|---|
| Downloads (DE 561 MB, NL 271 MB, LU 16 MB) | ~25 min at ~400 KB/s (opendata-oepnv.de is slow) | – | `data/transit/feeds`, 850 MB |
| OSM preparation (time-filter, tags-filter, cleanup) | ~4 min | < 1 GB | `data/transit/osm/transit.osm.pbf`, 1.7 GB |
| `osr` (street graph) | 1 min 56 s | | |
| `tt` (timetable: DE 3.17M trips / 501k stops, NL 1.10M / 57k, LU 25k / 2.8k; 60 days) | 2 min 2 s | **8.1 GB** (whole import) | |
| `matches` (stops ↔ streets) | 42 s | | `data/transit/build/data`, 8.4 GB |
| Re-import with new feeds, same OSM | ~3 min (osr reused) | | |

The import fits next to the running services with the default container limit
(`TRANSIT_IMPORT_MEM=11g`, +12 GB swap allowed). Disk: feeds + OSM copy + build + live ≈
19 GB (the swap is a reflink copy on btrfs/xfs, a full copy elsewhere).

**Server** (`motis` container): 4.7 GB resident after warm-up (mostly the memory-mapped data),
starts in ~5 s. Response times, warm, 5 itineraries within a 1 h window:

| Query | Time |
|---|---|
| Köln Hbf → Düsseldorf Hbf | 0.18 s (first request after start: 1.6 s) |
| Amsterdam Centraal → Utrecht Centraal | 0.31 s |
| Essen → Dortmund, Hamburg → Bremen, Aachen → Amsterdam | 0.26–0.27 s |
| Luxembourg → Köln | 0.32 s |
| Amsterdam → Köln, Berlin → München | 0.42 s |
| Departures (stoptimes, 12, 150 m radius) | 7–30 ms |

## Realtime

MOTIS polls each GTFS-RT URL every 60 s (`update_interval`). Match rates on 2026-11-20: NL
trip updates 94.6 %, NL train updates 98.2 %, NL alerts 97.7 %, DE alerts 100 %. The app shows realtime when MOTIS
has it for a leg/departure: times in green (on time) or red with "+N" (late), changed
platforms outlined in red, cancelled trips struck through, service alerts (as plain text —
feed texts are untrusted) on the affected leg.

## Bike and scooter sharing (GBFS)

Public transport trips can include **shared bikes and scooters** ("Use shared bikes and
scooters", URL `rent=1`): MOTIS reads GBFS feeds and plans rental legs before, after or
instead of transit (`preTransitModes`/`postTransitModes`/`directModes` = `WALK,RENTAL`). A
rental leg shows the system, the vehicle type, the pick-up station and the operator's web
link; the map shows docks and free-floating vehicles near the trip.

- Feeds are listed in `TRANSIT_GBFS_FEEDS` in `scripts/data/transit-feeds.sh`
  (`id|url|licence|publisher`), 62 systems: MobiData BW (DL-DE-BY-2.0; Call a Bike,
  RegioRad, stadtmobil, and the Baden-Württemberg fleets of Dott, Lime and Bolt, which
  MobiData BW republishes under its licence), nextbike (CC0), Donkey Republic (CC0),
  esel.ac (CC BY 4.0), JCDecaux Villo/Vel'OH (Licence Ouverte). `import-transit.sh` writes
  them into MOTIS' `gbfs:` config; MOTIS polls them itself, honouring each feed's `ttl`.
- **Not included:** the operators' own feeds of Lime (own terms), Dott and Zeus (no licence
  stated) outside Baden-Württemberg, and De Lijn's Blue-bike (no licence stated).
- Attribution of the sharing operators is shown under results that use them
  (`SHARING_SOURCES` in `apps/web/src/transit/sources.ts`).

## Limitations

- **Leg geometry** comes from the feeds' `shapes.txt`; trips without a shape are drawn as
  straight lines between their stops. MOTIS could compute missing shapes from OSM
  (`timetable.route_shapes`), at the cost of a much longer import.
- **Belgium:** see "Not included".
- **Via points** are ignored for public transport (start → destination only).
- **Fares** are not shown (no fare data in these feeds).
- Timetables are valid until the next import; schedule a weekly
  `download-transit.sh && import-transit.sh` (e.g. Monday night, after DELFI's upload).

## Verifying

```bash
curl -s 'http://localhost:8095/api/v6/plan?fromPlace=50.9430,6.9583&toPlace=51.2199,6.7942' \
  | jq '.itineraries[] | {startTime, duration, transfers, legs: [.legs[] | .displayName // .mode]}'
curl -s 'http://localhost:8095/api/v6/stoptimes?center=52.3791,4.9003&radius=150&n=5' \
  | jq '.stopTimes[] | {displayName, headsign, realTime, dep: .place.departure, track: .place.track}'
```
