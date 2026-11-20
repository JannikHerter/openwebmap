# Development guide

## Prerequisites

- Node ≥ 24 and pnpm 12 (`npm i -g pnpm`)
- Docker with the Compose plugin (`docker compose version`)
- ~45 GB free disk, 16 GB RAM (32 GB recommended while building the routing graph)

## First-time setup

```bash
pnpm install

# 1. Download data for the region in scripts/data/regions.sh (DE, NL, BE, LU).
#    ~20 GB (incl. 1.5 GB terrain), and the OSM extracts are merged with osmium (in a container).
scripts/data/download.sh

# 2. Build the search index (Photon). ~55 min (45M documents), ~8 GB heap.
PHOTON_HEAP=8g scripts/data/import-photon.sh

# 3. Build the routing graph with all cores (~25 min) and start Valhalla with our limits.
#    Includes elevation: the first build downloads 94 SRTM tiles (~1 GB download, 2.3 GB
#    on disk in data/valhalla-elevation, ~9 min), later builds reuse them.
#    (Steps 2 and 3 can run at the same time — or use scripts/data/update-region.sh,
#    which does download + 2 + 3 + tiles in parallel; see below.)
scripts/data/build-routing.sh

# 3b. Start Photon and the gateway (and Valhalla, if it isn't running)
pnpm infra:up

# 4. Traffic service on the host (writes into data/valhalla/traffic.tar)
pnpm dev:traffic

# 4b. Places service (photos/descriptions for place cards, aerial imagery tiles)
pnpm dev:places

# 4c. Public transport (optional): GTFS feeds (~880 MB) + MOTIS import (see
#     docs/data-sources/transit.md for time and memory), then start the motis container
scripts/data/download-transit.sh
scripts/data/import-transit.sh
docker compose -p openwebmap -f infra/docker-compose.yml up -d motis

# 5. Web app
pnpm dev:web           # http://localhost:5173
```

## Updating the data (new region, fresh OSM)

```bash
scripts/data/update-region.sh     # downloads, then tiles + Photon + routing graph in parallel
```

Each step builds next to the live data and swaps its result in when done (routing is down
for about a minute during its swap). Measured on 12 cores / 32 GB for DE + NL + BE + LU,
all steps in parallel (2026-11-20):

| Step | Time | Notes |
| --- | --- | --- |
| downloads | 0 min | skipped, younger than 7 days (fresh: ~10 min, ~4 GB) |
| basemap tiles | 20 min | 9.4 GB PMTiles extract, network-bound |
| terrain | 19 min | 1.5 GB Mapterhorn extract z0–12, network-bound; kept for 90 days |
| routing graph | 21 min | 8 threads, incl. rebuilding `admins.sqlite` for the new countries |
| routing graph + elevation | 24 min | 6 threads, alone; first elevation download (94 tiles, 2.3 GB) took 9 of them |
| Photon | ~55 min | 44.8M documents at ~13.7k/s |

So the whole update takes as long as the Photon import (~55 min, one after the other it
was ~80 min). The script keeps the machine from suspending while it runs
(`systemd-inhibit`): a suspend pauses every step — the run above lost 65 minutes that way
before this was added. Speed-ups built in:

- downloads younger than 7 days and an unchanged OSM merge are skipped (`FORCE=1` redoes them),
- `timezones.sqlite` is always reused, `admins.sqlite` when the extract list is unchanged,
  elevation tiles (`data/valhalla-elevation`) are downloaded once and kept across graph swaps,
- no copy-on-write (`chattr +C`) for the build directories on btrfs,
- a watchdog aborts and retries a Photon import that stops making progress for 3 minutes.

Running Photon and Valhalla at the same time peaks at ~25 GB RAM. On a 32 GB machine add
swap/zram as a safety net (e.g. `zram-generator` with `zram-size = ram / 2`, plus a swapfile),
or run the steps one after the other: `STEPS="tiles photon" …` then `STEPS=routing …`.
Single steps: `scripts/data/import-photon.sh`, `scripts/data/build-routing.sh [build|swap|rollback]`.

By default the gateway on `:8080` forwards `/api/traffic` to a traffic service on the host
(`pnpm dev:traffic`). To run it in Docker instead (as in production):
`TRAFFIC_UPSTREAM=traffic:8090 docker compose -f infra/docker-compose.yml --profile traffic up -d`.

### Public transport

`scripts/data/download-transit.sh` fetches the timetables listed in
`scripts/data/transit-feeds.sh`, `scripts/data/import-transit.sh` builds MOTIS' data in
`data/transit/build` and swaps it into `data/transit/live` (the `motis` container reads it,
API on `127.0.0.1:8095`, via the gateway at `/api/transit/v6/*`). Re-run both weekly; the
import only redoes steps whose inputs changed. The Vite dev server proxies `/api/transit`
straight to MOTIS (`OWM_TRANSIT`, default `http://127.0.0.1:8095`), so it works without
restarting the gateway.

### Routing graph extras

- **Countries (`admins.sqlite`)** — driving side, country access defaults, border crossings.
  Built from `data/osm/admin-boundaries.osm.pbf` (`scripts/data/download.sh boundaries`):
  the boundaries of the merged extract plus complete copies of the country relations in
  `COUNTRY_RELATIONS` (`regions.sh`), fetched from the OSM API (cached 30 days, ~55 MB).
  Geofabrik extracts cut boundary relations at their edge, and Valhalla drops a country
  whose outline doesn't close: the Netherlands' relation (2323309) includes the Caribbean
  islands, so NL roads had no country until 2026-11-20. Check:
  `sqlite3 data/valhalla/admins.sqlite "select name from admins where admin_level=2"` —
  `build-routing.sh` warns when a country is missing.
- **Elevation** — `/height`, `elevation_interval` on routes, `use_hills` for bike/foot.
  Skadi tiles from the public AWS bucket `elevation-tiles-prod`, stored in
  `data/valhalla-elevation` (mounted read-only into the Valhalla container).
  `BUILD_ELEVATION=0 scripts/data/build-routing.sh` builds without.

## Useful things

- `http://localhost:8090/v1/sources` — status of every traffic source.
- `http://localhost:8095/api/v6/plan?fromPlace=50.943,6.958&toPlace=51.22,6.794` — MOTIS
  directly (public transport); `/api/v1/health` for its status.
- `?simulate=1` in the web app URL — navigation mode drives along the route by itself;
  `?simulate=offroute` leaves the route once to test rerouting.
- Right-click (long-press on touch) on the map — directions from/to here, what's here.
- `TRAFFIC_SOURCES=autobahn pnpm dev:traffic` — only run some sources.
  `TRAFFIC_SOURCES=all,verkeerscentrum` adds the opt-in Flanders source.

## Tests

```bash
pnpm test                  # unit tests (Vitest)
pnpm check                 # lint + typecheck + tests (what CI runs)
pnpm --filter @openwebmap/web test:e2e        # e2e against the dev server (desktop + mobile)
pnpm --filter @openwebmap/web build && pnpm --filter @openwebmap/web test:e2e:prod   # built app via :8080
```

Parser tests use trimmed real feed samples in `apps/traffic/test/fixtures/`. When a feed
changes format, refresh the fixture and fix the parser.

## Troubleshooting

- **No routes / 502 on `/api/route`**: Valhalla is still building. `pnpm infra:logs`.
- **Live traffic not applied**: `/v1/sources` shows `liveTrafficError`; usually
  `traffic.tar` is missing (Valhalla built without `traffic_name`) or not writable.
- **Matches look wrong after a data update**: the cache is cleared automatically when the
  graph build changes; if in doubt, delete `data/traffic/match-cache.sqlite`.
- **Docker Compose missing**: install the `docker-compose` package or the Compose plugin.
