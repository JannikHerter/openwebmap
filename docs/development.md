# Development guide

## Prerequisites

- Node ≥ 24 and pnpm 12 (`npm i -g pnpm`)
- Docker with the Compose plugin (`docker compose version`)
- ~40 GB free disk, 16 GB RAM (32 GB recommended while building the routing graph)

## First-time setup

```bash
pnpm install

# 1. Download data for the region in scripts/data/regions.sh (DE, NL, BE, LU).
#    ~18 GB, and the OSM extracts are merged with osmium (in a container).
scripts/data/download.sh

# 2. Build the search index (Photon). ~30 min.
scripts/data/import-photon.sh

# 3. Start Valhalla, Photon and the gateway. On the first start Valhalla builds the
#    routing graph (~1 h for DE + NL with 6 threads). Follow progress with:
pnpm infra:up
pnpm infra:logs

# 3b. Tighten Valhalla's limits (once, after the first build)
scripts/data/valhalla-limits.sh && docker compose -f infra/docker-compose.yml restart valhalla

# 4. Traffic service on the host (writes into data/valhalla/traffic.tar)
pnpm dev:traffic

# 4b. Places service (photos/descriptions for place cards)
pnpm dev:places

# 5. Web app
pnpm dev:web           # http://localhost:5173
```

By default the gateway on `:8080` forwards `/api/traffic` to a traffic service on the host
(`pnpm dev:traffic`). To run it in Docker instead (as in production):
`TRAFFIC_UPSTREAM=traffic:8090 docker compose -f infra/docker-compose.yml --profile traffic up -d`.

## Useful things

- `http://localhost:8090/v1/sources` — status of every traffic source.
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
