# Hosting OpenWebMap publicly

Goal: cheap enough to run as a hobby/community project, and able to grow without
re-architecting.

## What needs to run

| Part | Kind | Resources (DE + NL) | Scales by |
|---|---|---|---|
| Web app | static files (~2.7 MB, ~700 kB gzipped on first load: ~485 kB app and MapLibre, ~170 kB map worker; no source maps) | — | CDN |
| Basemap | one static file (~9 GB PMTiles) + fonts/sprites | storage only | CDN |
| Photon | Java service | ~4–6 GB RAM, ~15 GB disk | more replicas |
| Valhalla | C++ service | ~4–8 GB RAM (mmap), ~10 GB disk | more replicas |
| Traffic service | Node process | ~0.5–1 GB RAM | one per graph (see below) |
| Places service | Node process (media, imagery, radar, EV, air, live relay) | ~0.3 GB RAM, up to 4 GB imagery cache + image cache on disk | one (in-memory live shares) |
| Public transport | MOTIS 2 | ~3–5 GB RAM, ~20 GB disk (timetables + street graph) | more replicas |
| Terrain | one static file (~1.5 GB PMTiles) | storage only | CDN |
| Gateway | Caddy | tiny | — |

Measured on the DE + NL + BE + LU stack (2026-11-24): Valhalla 4.9 GB, MOTIS 3.0 GB,
Photon 1.2 GB, traffic 1.0 GB, places 0.2 GB of RAM — about 10.5 GB together, so plan
**24–32 GB RAM** for one server with headroom, or move MOTIS to a second machine.

## Recommended setup (start)

```
                 ┌──────────── Cloudflare (free plan) ────────────┐
 users ────────► │ DNS + TLS + CDN cache + rate limiting           │
                 └───────┬───────────────────────────┬────────────┘
                         │ /tiles, /map-assets, web app  │ /api/*
                         ▼                           ▼
                 Cloudflare R2 / Pages        one VPS (32 GB RAM, 4–8 vCPU, 120+ GB SSD)
                 (no egress fees)             docker compose: gateway, valhalla, photon,
                                              motis, traffic, places
```

- **Static parts on Cloudflare**: the web app on Cloudflare Pages (free), `basemap.pmtiles`
  (served at `/tiles/`) and fonts/sprites (served at `/map-assets/` — not `/assets/`, which
  is the app bundle) in R2. R2 has no egress fees; storage for ~9 GB is ≈ $0.15/month, reads cost
  ≈ $0.36 per million requests after the free 10 M/month. Put the R2 bucket behind a custom
  domain so Cloudflare's cache serves most tile requests.
- **APIs on one VPS** with `infra/docker-compose.yml` (+ the `traffic` and `apps` profiles,
  `TRAFFIC_UPSTREAM=traffic:8090` and `PLACES_UPSTREAM=places:8091`). Cloudflare proxies
  `api.` or `/api/*` to it; set `TRUSTED_PROXIES` (see below).
- **Estimated cost** for the four countries: **≈ €35–60 / month** for the VPS (e.g. a
  32 GB cloud server at Hetzner/Netcup/OVH — server prices rose a lot in 2026 due to RAM
  costs, check current offers) + ~€10 / year for a domain + a few cents for R2.
- **Whole planet** later: Valhalla ≈ 100 GB disk, Photon ≈ 95 GB disk and 64–128 GB RAM.
  Expect a 128 GB dedicated server, **≈ €150–300 / month** at 2026 prices.

## Protecting the free service

- Cloudflare rate-limiting rule on `/api/route`, `/api/search` and `/api/transit` (free plan
  has one rule; e.g. 240 requests / minute / IP: a search round is up to three requests, one per keystroke pause). This is the real protection against people
  using our servers as a free API.
- The places service limits each client itself (`apps/places/src/limits.ts`, by the same
  client key as notes and live sharing, see below): place lookups (media,
  reviews, street photos) to a burst of 60 then 1 / s, tiles and images to a burst of 1,200
  then 20 / s. Above that it answers 429, so one client can't keep Wikimedia, Mangrove or
  Panoramax busy for everyone.
- Valhalla `service_limits`: run `scripts/data/valhalla-limits.sh` after the first graph
  build (defaults allow 5,000 km car routes with 20 stops; we set 1,500 km / 10 stops).
- No CORS: the gateway sends no `Access-Control-Allow-Origin` (and strips Valhalla's/Photon's
  `*`), so other websites can't call our APIs from their visitors' browsers.
- The gateway only exposes the Valhalla endpoints the app needs (`infra/caddy/Caddyfile`).
- Photon and Valhalla ports are bound to `127.0.0.1` in compose.

## Updating data

| Data | How often | How |
|---|---|---|
| Traffic | continuous | traffic service |
| Basemap | monthly | `scripts/data/download.sh tiles` (also the world overview for the globe), upload to R2 |
| Search index | monthly | `scripts/data/download.sh photon && scripts/data/import-photon.sh` (atomic swap) |
| Routing graph | monthly | `scripts/data/download.sh osm`, then restart Valhalla with `force_rebuild=True` (the traffic service notices the new graph and clears its match cache itself) |

Rebuilding the graph on the production box takes ~1 h of high CPU. Better: build on a
separate machine (or a short-lived bigger cloud server), then copy `valhalla_tiles.tar` +
`traffic.tar` over and restart.

## Growing

1. **More regions**: add extracts to `scripts/data/regions.sh`. Disk and RAM grow roughly
   with the OSM extract size.
2. **More traffic**: more API replicas behind the gateway. Valhalla replicas each need their
   own `traffic.tar`; the planned approach is that the traffic service publishes the merged
   edge-speed table (a few MB) and each replica runs a tiny writer sidecar. Not built yet.
3. **Separate regions per server** (e.g. Europe / North America) with the gateway routing by
   bbox — the usual way to keep RAM per box bounded.

## Legal checklist before going public

- Imprint (Impressum) and privacy policy — required in Germany for a public website. The app
  itself stores nothing server-side, but the gateway/Cloudflare logs IPs.
- Attribution: OpenStreetMap (ODbL), Protomaps, each traffic publisher (the app shows them).
- Check traffic source terms (see the open questions in `data-sources/traffic.md`).
- Name/trademark: "OpenWebMap" had no conflicting project or registered `.com`/`.org`
  domain as of 2026-11-19. Register the domain before announcing.

## Client addresses behind a CDN

The places service limits notes, live-location shares (`LIVE_SHARES_PER_HOUR`, default 10)
and lookups per client. The client is
the `X-Client-IP` header, which only the gateway sets (from Caddy's `{client_ip}`, replacing
anything a client sent), and the service only believes it from the gateway's network. It
never reads `X-Forwarded-For`: its first entry is whatever the client wrote.

Caddy's `{client_ip}` is the connecting address, unless that is a proxy listed in
`TRUSTED_PROXIES` (default: none). Then Caddy reads `X-Forwarded-For` from the right
(`trusted_proxies_strict`) and takes the last address not in that list, which is what the
trusted proxy saw. Behind Cloudflare set `TRUSTED_PROXIES` to Cloudflare's published ranges
(https://www.cloudflare.com/ips/), space-separated, or all users would share one limit. Don't
set it to private ranges on a Docker host: Docker's userland proxy (used for IPv6 clients, for
example) connects from a private address, and anyone could then pick their own identity.

That same proxy means that, without a CDN in front, **all IPv6 clients look like one** (the
Docker bridge address) and share one limit. Serve IPv6 straight to the gateway instead: run
it with `network_mode: host`, or enable IPv6 in Docker with `"userland-proxy": false` (and
`ip6tables`) in `/etc/docker/daemon.json`, so the real client address reaches Caddy.
