# Hosting OpenWebMap publicly

Goal: cheap enough to run as a hobby/community project, and able to grow without
re-architecting.

For the full European region, see the [disk and memory estimates](rollout-europe.md#3-what-fits-on-the-server)
and [region updates from GitHub Actions](#region-data-from-github-actions). The smaller
configurations below are useful for hosting a subset of countries.

## What needs to run

| Part | Kind | Resources (DE + NL) | Scales by |
|---|---|---|---|
| Web app | static files (~3.2 MB of text; the build writes Brotli copies, ~690 kB for all of it instead of ~825 kB gzipped, which the gateway serves as they are; no source maps) | — | CDN |
| Basemap | one static file (~9 GB PMTiles) + fonts/sprites | storage only | CDN |
| Search | geocoder service | see `research/2026-11-cost-reduction.md` | more replicas |
| Valhalla | C++ service | ~3 GB RAM: 1–1.5 GB process ([with jemalloc](#valhalla-memory)) + page cache for the mmap'd tiles; ~10 GB disk | more replicas |
| Traffic service | Node process | ~0.6 GB RAM (heap cap 768 MB) | one per graph (see below) |
| Places service | Node process (media, imagery, radar, EV, air, live relay) | ~0.5–0.7 GB RAM ([heap cap 432 MB](#places-memory)), up to 4 GB imagery cache + image cache on disk | one (in-memory live shares) |
| Public transport | MOTIS 2 (timetables, no street graph) | 2 GB limit with realtime (with France and the coaches they just do, with more countries give it 2.5 to 3 GB; 1.5 GB isn't measured: [transit.md](data-sources/transit.md#france-fr)); 4 GB disk | more replicas |
| Transit service | Node process (walks and shared vehicles for MOTIS' plans, via Valhalla; ADR 0012) | ~0.3 GB, up to ~0.4 GB with 15 plans at once and Europe's 300 sharing systems (limit 768 MB, heap cap 256 MB, `TRANSIT_HEAP_MB`) | more replicas |
| Terrain | one static file (~1.9 GB PMTiles) | storage only | CDN |
| Gateway | Caddy | tiny | — |

Sizing for DE + NL + BE + LU (measurements in `research/2026-11-cost-reduction.md`): the
serving stack fits a **12 GB RAM** box (as fast as or faster than the 16 GB setup of
2026-11-26 in every measured category; a 16 GB box gives Valhalla room for all its data)
with **~100 GB disk or more**, as long as the monthly rebuilds run **on another machine**
(they peak at ~18 GB RAM and need ~30 GB of inputs). The live data is ~35–50 GB; during a
fetch the new versions sit next to the live ones, so expect a peak of **~70–80 GB** (see
[Updating data](#updating-data)). The 64 GB of the earlier plan were rebuild headroom, not
serving. 8 GB works with slower routing ([Smaller boxes](#smaller-boxes)).

- **Valhalla** needs ~3 GB: its process (1–1.5 GB, [Valhalla memory](#valhalla-memory))
  plus the page cache for the parts of `valhalla_tiles.tar` that requests touch. With less,
  routes get slower (2 GB: p50 22 ms instead of 6 ms in our benchmark; 1 GB is unusable
  with parallel requests). A memory limit
  must leave that much page cache above the process (5.25 GB in `infra/compose.16gb.yml`,
  see [A 16 GB box](#a-16-gb-box)). `scripts/data/valhalla-limits.sh` sets
  `thor.clear_reserved_memory`, so that search memory is freed after each request instead
  of piling up to 1–2.7 GB in a long-running process (build-routing.sh applies it on every
  graph swap; on an existing graph run the script once and restart Valhalla). With 3 GB for
  Valhalla that made it ~26 % faster; with RAM to spare it costs ~5 % throughput under
  parallel load (`VALHALLA_CLEAR_RESERVED_MEMORY=0` turns it off).
  It also limits what map matching keeps in memory (`meili.grid.cache_size`): with the default it
  grows with the area matched, and the traffic service matches places everywhere after each new
  graph. `mjolnir.max_cache_size` doesn't matter (the tiles are read from the mmap'd tar).
- **Search:** ~0.1 GB process, its limit is index cache (`architecture.md`).
- **Public transport:** MOTIS ~0.4 GB heap with realtime plus the timetable in the page
  cache: with France 2 GB just do (it uses 1.6 GB of the timetable; 2026-12-24, data-sources/transit.md).
  With today's countries give it 3 GB, `MOTIS_MEMORY=3g VALHALLA_MEMORY=8.5g`: at 2 GB it reads parts of the timetable from disk
  again and again ([rollout-europe.md](rollout-europe.md#timetables)).
  1.5 GB, the default for the 8 and 12 GB boxes, isn't measured with France: probably it reads from disk
  all the time. Without France it worked a little slower (2026-12-11), 1 GB was slow. The transit service ~0.2 GB, up to
  ~0.45 GB while it computes plans with shared vehicles (three at a time; 512 MB limit). It asks Valhalla
  for one tree per side for walks and up to ~35 for a plan with sharing, so Valhalla's CPU
  and cache are shared with it ([data-sources/transit.md#streets](data-sources/transit.md#streets)).
- **traffic, places, gateway:** ~1 GB together. Traffic uses ~0.45 GB (peak ~0.55 GB during the
  NDW polls, recorded feeds of 2026-12-23 in a container; ~100 MB live JS heap, ~15 MB
  of shortcut lookups, `/v1/sources` → `shortcutIndex.bytes`, which grow with the edges the
  feeds cover, not with the graph; the matches are read from SQLite, through the page cache),
  places
  ~0.5 GB, up to ~0.7 GB during the German live charging snapshot, every 6 hours ([Places
  memory](#places-memory)); the radar's Swiss and Austrian layers while someone watches the
  radar: ~30 MB kept, dropped after 10 idle minutes (the 8 GB file turns them off,
  `PLACES_RADAR_FOREIGN=0`). Places also reads the big
  archives now: the terrain for a place's ground height (ADR 0017) and, while a phone
  downloads an offline region, the basemap, the routing tar and the packed graph (ADR 0018).
  Their page cache is charged to its container, which then sits at its limit and gives
  cached pages back there (98 MB of its own in the test, 5,514 reclaims at the 768 MB limit,
  no OOM kill; docs/research/2026-12-offline-recipes.md). _Not measured_: how its other
  answers (photos, charging, weather) behave during such a download. If their p95 rises
  then, raise `PLACES_MEMORY`.
  - Both run with a V8 heap cap (`TRAFFIC_HEAP_MB`, default 768, 512 on the 8 GB box;
    `PLACES_HEAP_MB`, default 432, 384 on 8 GB; set in the shell or `.env` for compose). Rule
    of thumb: **cap ≈ 3.5 × the live heap**.
    Much tighter and the polls get expensive (traffic: 384 MB doubled the CPU of a poll,
    256 MB made it ~8×); too small and V8 stops the process (traffic then resets its live
    traffic until the next polls).
    Places' cap doesn't follow the rule: most of its data is outside the heap
    ([Places memory](#places-memory)).
  - The live heap of traffic is in `/v1/sources` (`memory.heap.used_heap_size`, after a poll;
    `heap_size_limit` is the cap). It grows with the number of matched locations and flow
    segments: raise the cap when adding countries or another NDW-sized source. Places
    keeps the charging feeds outside the heap: ~80 MB for all of them, with the state
    tables of ~380,000 charge points.
  - A container memory limit should leave room above the cap: traffic ~1090 MB, places ~770 MB.
    Before the flow sources openwebmap.org's traffic container already reached its old 832 MB
    limit (3,491 reclaims at the limit in four days, no OOM; research/2026-12-server-limits.md).
    That was page cache from reading all of `traffic.tar` and the level 0/1 tiles at each
    start, not process memory; since 2026-12-10 a clean restart reads neither
    (research/2026-12-traffic-scaling.md).

## Recommended setup (start)

Prices and the reasoning behind this are in `research/2026-11-hosting-costs.md` and
`research/2026-11-cost-reduction.md` (checked 2026-11-26, prices re-checked 2026-12-04).

```
                 ┌──── Cloudflare (optional, free plan) ────┐
 users ────────► │ DNS, TLS, DDoS protection, rate limiting  │ ── or straight to the box
                 └────────────────────┬──────────────────────┘
                                      ▼
            one VPS, serving only (12–16 GB RAM, ≥ 100 GB disk, e.g. netcup VPS Lite 3)
            docker compose: gateway (web app, /tiles, /map-assets, /api/*), valhalla, search,
                            motis, transit, traffic, places
                                      ▲ the results (~14 GB; the box downloads basemap and
                                      │ terrain itself), atomic swaps
            once a month, for ~2 h: a temporary build server (32 GB, billed hourly), or
            your own machine (`remote-build.sh local`, pushes the results)
            scripts/data/remote-build.sh: OSM/tiles downloads, search index, routing graph,
                                          MOTIS import
```

- **Everything on one box** with `infra/docker-compose.yml` (+ the `traffic` and `apps`
  profiles, `TRAFFIC_UPSTREAM=traffic:8090` and `PLACES_UPSTREAM=places:8091`). The gateway
  serves the web app, the PMTiles archives (range requests from local NVMe) and the APIs from
  one origin, as in development. The images come from CI ([Deploying](#deploying)).
- **Why not tiles in R2 behind the Cloudflare cache:** the cache only holds files up to 512 MB
  on the free/Pro/Business plans, and the [European basemap](rollout-europe.md#disk) is tens of GB.
  Every tile would then be an
  R2 read (free up to 10 M/month, then $0.36 per million, with 500 ms+ latency). The working
  Cloudflare variant is a Worker serving `/z/x/y` tiles ($5/month from 10 M requests), which
  needs the app to switch from `pmtiles://` to z/x/y URLs. A session loads ~1–3 MB of tiles,
  so the box's unlimited 1 Gbit/s covers up to roughly 100,000 sessions/day for free.
- **Cloudflare in front is optional.** It adds DDoS protection and the free rate-limiting
  rule, but sees all traffic (including which area people look at, see ADR 0009). With it, set
  `TRUSTED_PROXIES` (see below). Without it, the API rate limits have to live in the gateway,
  IPv6 needs the Docker setting at the end of this page, and the gateway does TLS itself
  ([TLS on the box](#tls)).
- **Builds elsewhere:** `scripts/data/remote-build.sh <build-host> <serve-host>` runs the
  monthly update on a separate machine and copies only the results to the box (see
  [Updating data](#updating-data)). `scripts/data/hcloud-build-server.sh` creates and deletes
  a Hetzner hourly server for it (CPX62, 32 GB, €0.18/h in Helsinki, €0.21/h in Germany:
  **< €1 per month**). On 2026-12-04 Hetzner's website showed every cloud plan as
  unavailable (only an account's Cloud Console shows real stock). Any ssh host works as the
  build host; other hourly 32 GB servers are listed in
  `research/2026-11-hosting-costs.md#update-2026-12-04`. With `local` as the build host it
  builds on your own machine and pushes the results to the box
  ([Building on your own machine](#building-on-your-own-machine)), which is the current plan.
- **Estimated cost** for DE, NL, BE and LU (checked 2026-12-04): **€14 / month excl. VAT**
  (€16.66 incl.) for a 16 GB VPS (netcup VPS Lite 3: 8 vCPU, 16 GB, 320 GB SSD, 1 Gbit/s,
  2-month minimum term; throttled to 100 Mbit/s only while the 24-hour average exceeds
  100 Mbit/s, ~30 TB/month) + < €1 for builds (or none, built locally) + ~€16–20 / year for
  `openwebmap.org` and `openwebmap.de`. A 12 GB VPS is enough
  ([Smaller boxes](#smaller-boxes)): Contabo Cloud VPS 6 (6 vCPU, 12 GB, 200 GB SSD) is
  €6.00 excl. VAT for the first 24 months, then €7.50. The alternative without a build
  server is a box that rebuilds while it serves (≥ 32 GB; the 12 GB limits plus the ~18 GB
  build peak need ~29 GB): e.g. Contabo Cloud VPS 12 (48 GB, 400 GB SSD, €20 excl. VAT on
  the 24-month price) or netcup VPS Lite 4 (32 GB, tight, €25.93). Hetzner's 64 GB
  dedicated EX44/AX41 (€59) are no longer offered; the cheapest now is the AX42 at
  **€99 / month + €49 setup** (server auction from ~€87, no setup fee).
- **Speed of the cores**: a long bike or walking search is seconds of work for one core
  (Valhalla has no road hierarchy for either, so it looks at millions of roads), and the VPS's
  shared cores are slow at it. One request at a time on 2026-12-21: Basel–Frankfurt by bike
  (294 km in a straight line, a ride of 347 km) took 14.6 s on openwebmap.org and 4.3 s on a
  desktop (Core i5-12400F), Hamburg–Berlin 7.2–9.9 s and 2.1–2.5 s, a walk Basel–Frankfurt
  5.5 s and 1.3 s. The time is Valhalla computing: no disk reads, no steal, no throttling, and
  memory to spare. A plain loop takes 2.2 times as long on the box as on the desktop, and a
  read from memory outside the cache 3.2 times. So more threads or memory don't shorten such
  a search, only faster cores would _(not tried on another server)_. The apps give a bike or
  walking search over 100 km 45 s instead of 15 s (`architecture.md`, "A far ride or walk gets more time").
- **Whole planet** later: Valhalla ≈ 100 GB disk; the geocoder ~36 GB index with little RAM
  (a few hundred MB of process, the rest page cache; extrapolated in
  `architecture.md#geocoding-appsgeocoder`) instead of Photon's 95 GB and 64–128 GB RAM.
  RAM is then set by Valhalla's page cache and MOTIS' timetable, not by search and no longer
  by a second street graph in MOTIS (osr would have been ~60–80 GB for the planet): a
  64 GB dedicated server (≈ €99 / month + setup in 2026-12, Hetzner AX42) is the likely size _(estimate, not measured)_. Builds stay off the
  box with `remote-build.sh`; a planet build needs a bigger hourly server for longer
  (64–128 GB RAM for Valhalla, ~140 GB temporary disk for the geocoder, several hours
  _(estimate)_), still a few euros a month.

### A 16 GB box

Start the stack with `infra/compose.16gb.yml`, which gives every service a hard memory
limit without swap (`mem_limit` = `memswap_limit`). **First** build the patched MOTIS image
on the box (or copy it there) and select it: MOTIS' 2 GB limit is measured with that image,
and the upstream one was killed at it with realtime ([transit.md#memory](data-sources/transit.md#memory)):

```bash
scripts/data/build-transit-motis.sh          # ~1 h the first time
echo 'MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap' >>infra/.env
docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml \
  --profile traffic --profile apps up -d
```

With the upstream image instead, give MOTIS 3 GB and Valhalla 1 GB less, so the limits
still add up to under 16 GB: `MOTIS_MEMORY=3g VALHALLA_MEMORY=8.5g` in `infra/.env`
(upstream MOTIS peaked at 2.1 GB; Valhalla at 8.5 GB is _not measured_, its limit is mostly
page cache for the routing tiles).

| Service | Limit | Variable |
|---|---|---|
| Valhalla | 9.5 GB | `VALHALLA_MEMORY` |
| MOTIS | 2 GB | `MOTIS_MEMORY` |
| geocoder | 1280 MB | `GEOCODER_MEMORY` |
| traffic | 1088 MB | `TRAFFIC_MEMORY` |
| places | 768 MB | `PLACES_MEMORY` |
| transit | 768 MB | `TRANSIT_MEMORY` |
| gateway | 128 MB | `GATEWAY_MEMORY` |
| limits | 32 MB | `LIMITS_MEMORY` |

Together 15.47 GB, ~0.53 GB for the OS. Transit needs the 768 MB for the hiking routes of
hikes by public transport: with the earlier, larger route index it took 344 MB at start and
430 MB with three discoveries at once ([memory](data-sources/transit.md#hikes)). Why hard limits: a container's limit covers its
process memory and the page cache **it brought in**, so a service that reads a lot can only
evict its own cached pages, not the other services'. They don't reserve a share of the
cache for anyone, though. The kernel charges a cached page to the cgroup that read it first,
and it stays charged there. Pages that another process read first (rsync copying new data in,
`build-offline.sh`'s containers cutting regions, a health check from the host) count against
no service's limit. When that process's cgroup ends, they move to its parent (`system.slice`,
`user.slice`), where no limit applies. On openwebmap.org (2026-12-09) the geocoder
container was charged with 1.2 MB of cache while 2.5 GB of its index was cached
(`research/2026-12-server-limits.md`). Such pages still serve the service's reads. Only
memory pressure on the whole box evicts them, and then the kernel's LRU decides, not the
limits. So `docker stats` understates what a service has cached:
`scripts/dev/page-cache.py <file or directory>` shows what is really resident. Soft limits
(`mem_reservation`, cgroup `memory.low`) would be the gentler tool, but they have no effect
here: Docker's containers live under `system.slice`, which has no `memory.low` of its own,
and a child's protection can't exceed its parent's. The data
scripts restart services with `docker compose start`/`restart`, which keep the limits (an
`up` without the override file would drop them). With MOTIS' own street graph
(`TRANSIT_STREET_GRAPH=1`, see `data-sources/transit.md#import`) MOTIS needs 7 GB: then
`MOTIS_MEMORY=7g VALHALLA_MEMORY=5.25g` (the limits before the transit service).

**The gateway's 128 MB and downloads.** The limit covers Caddy (~22 MB on openwebmap.org),
the page cache it brought in (tiles, the web app) and the kernel's buffers of its sockets.
The last part is what many downloads at once cost: the Android app's offline regions are
files of up to 2 GB, and by default Linux lets Caddy queue up to `tcp_wmem`'s maximum for
each slow client (4 MB, or what the host's `/etc/sysctl.d` says: 32 MB on openwebmap.org),
which got a gateway at this limit killed: by 16 phones downloading at 50 Mbit/s each with
the 32 MB maximum, by 10–15 slow readers over plain HTTP. So the gateway service
sets two sysctls for its own network namespace and one variable
(`infra/docker-compose.yml`): `net.ipv4.tcp_notsent_lowat=131072` (Caddy may queue 128 KB
that are not sent yet; what is on its way to a fast phone is not counted, so nothing gets
slower), `GODEBUG=multipathtcp=0` (without it the kernel ignores that sysctl for Caddy's
connections) and `net.ipv4.tcp_wmem` with Linux' default maximum of 4 MB, which bounds
what is on its way: a fast phone behind a deep queue (mobile networks) held 3.7 MB instead
of 6.1 MB. A download then costs 0.2 MB of socket memory on a slow line, 1.1 MB at
50 Mbit/s and up to 3.7 MB behind a deep queue (the highest measured), plus 0.2–0.4 MB of Caddy's own: 128 MB hold
100 slow downloads at once comfortably and 200 at the limit (the 8 GB file's 64 MB: 50),
and about 25 of the worst kind _(estimate)_ (`research/2026-12-gateway-send-buffer.md`,
`scripts/bench/gateway-send-buffer.sh`). For more, raise `GATEWAY_MEMORY`. The maximum is
also a speed limit (the buffer has to hold what is on its way for one round trip).
Measured: 4 MB carry 400 Mbit/s at 50 ms and ~205 Mbit/s at 100 ms (a host with 32 MB,
like openwebmap.org before: 350), 1 MB only ~135 Mbit/s at 50 ms, so don't go lower. A serve host gets the settings with the next
`docker compose … up -d` (it recreates the gateway); check with
`docker exec openwebmap-gateway-1 cat /proc/sys/net/ipv4/tcp_notsent_lowat`. What the
sockets hold right now is `sock` in the container's `memory.stat`
(`/sys/fs/cgroup/system.slice/docker-<id>.scope/`).

**Upgrading a serve host to the transit service** (MOTIS without street graph, ADR 0012):
`git pull`, then `docker compose … up -d` with the override file (recreates `gateway` with
the new Caddyfile and `TRANSIT_PLAN_UPSTREAM`, starts `transit`), then swap in a transit
build from the new `import-transit.sh`. A gateway that isn't recreated keeps sending plans
to MOTIS, which then finds nothing from coordinates (the swap's health check goes through
the gateway and catches that). Rolling back to a transit build from before has no
`gbfs-feeds.json`: plans work, without shared vehicles.

### TLS

Without a CDN in front, add `infra/compose.tls.yml` and name the public host:

```bash
OWM_SITE=maps.example.org docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml \
  -f infra/compose.tls.yml --profile traffic --profile apps up -d
```

The gateway (Caddy) then gets a Let's Encrypt certificate for that name by itself and renews
it, serves the site on 443 over HTTP/2 and HTTP/3, and redirects port 80 there. The name must
point at the box, with ports 80 and 443 (TCP, and 443 UDP for HTTP/3) open. Certificates live
in the `caddy-data` volume: keep it across updates. Plain HTTP stays on `127.0.0.1:8080`,
which the data scripts' health checks use. This matters for speed, not only for the padlock:
a map view is dozens of small tile requests at once, which browsers send six at a time over
HTTP/1.1; and geolocation, the service worker (offline maps) and live-location encryption
only work on HTTPS pages at all. If a proxy of your own terminates TLS, turn on HTTP/2 there:
besides the tiles, watching a live location keeps one request open. Checked with Caddy's own
CA for `localhost` (`scripts/ci/smoke-gateway.sh`), not yet with a real name and Let's Encrypt. Behind
Cloudflare leave `OWM_SITE` unset: Cloudflare terminates TLS and reaches the gateway on
`:8080` (compose binds that port to 127.0.0.1, so e.g. through a Cloudflare Tunnel).
Shared place links' previews in messengers name the site with absolute URLs, taken from the
address the gateway was asked for (`X-Forwarded-Host`, `-Proto`). If the gateway can't tell
that the site is on HTTPS (plain HTTP from a proxy it doesn't trust), set
`PLACES_PUBLIC_ORIGIN=https://maps.example.org` for the places service.

#### HSTS

Over TLS the gateway sends `Strict-Transport-Security: max-age=604800`: for a week after a visit the browser asks
this host over HTTPS only, also when somebody types or follows an `http://` address. Without it, whoever controls
the network (a hostile Wi-Fi) can answer that first plain request instead of our redirect. Never on `:8080`; a
proxy that terminates TLS in front has to send the header itself.

**The price**: with a broken certificate nobody who was here in that time can click the warning away, and removing the
header doesn't help them, as they can't load a page that says so. The [monitor](#monitoring) warns 14 days before the
certificate runs out. Hence a week at first. After a few weeks without certificate trouble, and at least one renewal,
set `max-age=31536000` (a year) in `infra/caddy/Caddyfile`. Not `includeSubDomains` (it would bind every later
subdomain) and not `preload` (a list built into the browsers, which takes months to leave).

### The Android app's links

For the Android app to open this server's links (places, live locations) without asking, set
`OWM_ANDROID_CERT_SHA256` to the SHA-256 fingerprint of the key the app is signed with: the
gateway then names the app in `/.well-known/assetlinks.json`. The app must be built for this
host (release builds are for `https://openwebmap.org`; for another,
`-Powm.serverUrl=https://maps.example.org`). See `docs/android.md#links`.

### The feed archive

`--profile archive` starts the recorder of the traffic and realtime feeds ([archive.md](data-sources/archive.md)): at most
768 MB of memory (`ARCHIVE_MEMORY`), which is on top of the limits above, and at most `ARCHIVE_MAX_GB` (20) on the disk.
Once, before the first start: `mkdir -p data/archive`. Then add the profile to the commands of every
[deploy](#deploying), or the recorder keeps running its old version. `data/archive` is the only folder in `data/` that can't be
downloaded or built again: back it up (`rsync` copies only what is new, no file is ever changed after its day, the roads' shapes after their month).

### Smaller boxes

`infra/compose.12gb.yml` and `infra/compose.8gb.yml`, started the same way. Whole-stack
benchmark (routing, search and transit load at the same time, page caches cleared before,
`research/2026-11-cost-reduction.md`), p50 / p95:

| | before (2026-11-26, no limits) | 16 GB | 12 GB | 8 GB |
|---|---|---|---|---|
| Valhalla limit | – | 9.5 GB | 6 GB | 3.5 GB |
| Routing, all requests | 13 / 164 ms | 10 / 143 ms | 10 / 142 ms | 16 / 202 ms |
| Routing, car long-distance | 385 / 965 ms | 358 / 910 ms | 352 / 916 ms | 495 / 1,310 ms |
| Elevation (`/height`) | 3 / 6 ms | 2 / 4 ms | 2 / 4 ms | 30 / 41 ms |
| Search, typing round | 43 / 92 ms | 9 / 30 ms | 9 / 31 ms | 9 / 33 ms |
| Transit plan | 220 / 673 ms | 198 / 471 ms | 196–209 / 463–598 ms ¹ | 200 / 465 ms |
| Departures | 6.3 / 11.2 ms | 5.0 / 8.9 ms | 5.8 / 9.6 ms | 5.5 / 8.9 ms |

¹ 463 ms before the review fixes of 2026-11-27, 588–598 ms after (two runs): a 30-minute
walking tree (the app's second try when nothing is in reach on foot) is no longer kept in
the cache, so the benchmark's long-walk query computes it every time. Still below 673.

- **16 GB** and **12 GB** measure the same: Valhalla used ~5.3 GB of its limit in both,
  the rest of the 16 GB is headroom (more countries, more traffic).
- **12 GB** (Valhalla 6 GB, MOTIS 1.5 GB, geocoder 1.25 GB, transit 512 MB, traffic 768 MB,
  places 640 MB, gateway 128 MB; 10.75 GB): as fast or faster everywhere.
- **8 GB** (measured with Valhalla 3.5 GB, MOTIS 1.5 GB, geocoder 1 GB, transit 448 MB,
  traffic 704 MB, places 448 MB, gateway 64 MB, on a bigger host): works, search and transit
  as on 12 GB, but routing is ~25 % slower at p95 and `/height` ~10×, because
  Valhalla's tiles (6.9 GB) and elevation data (2.3 GB) don't stay cached in 3.5 GB. (Route
  elevation profiles come from the graph, not from the elevation tiles; since ADR 0017 the
  box has none. The hiking Stages of hikes by public transport take their heights from the
  terrain archive, like the weather card; `/height` only where it has none.) The
  file now gives Valhalla 2.94 GB, transit 768 MB (the hiking routes) and traffic 768 MB (7.5 GiB in all: an "8 GB" VPS shows
  ~7.6–7.8 GiB), so routing will be a little slower still. Not "at least as good"; an
  option if the money matters more. Not tried on a real 8 GB box.

### Valhalla memory

Valhalla runs from `infra/valhalla/Dockerfile`: the upstream image with jemalloc preloaded
(`LD_PRELOAD`) and `MALLOC_CONF=background_thread:true`. With glibc's malloc the process on
openwebmap.org grew to 3.46 GB of anonymous memory in four days (2026-12-09), of which
~1.1 GB is data it uses. Four of its 14 malloc arenas held 3.2 GB: glibc keeps memory a
request frees in the middle of a thread's arena there, for that thread's next requests.
jemalloc returns freed pages after ~10 s. Its background thread does that work, not the
request threads; without it, p95 at 8 parallel clients was 5–8 % worse than glibc's in
most runs.

Measured with `scripts/bench/valhalla-compare.sh` on openwebmap.org: a second Valhalla
next to the live one (same tiles, read-only, `--cpus 4 --memory 5g`), 600 requests in the
production mix (`scripts/bench/valhalla-requests.ts`: the traffic service's map matching,
the transit service's trees, the app's routes, isochrones and elevation). Speed in 5
rounds of glibc and jemalloc back to back, memory over 2 h of load: 10-minute cycles of
2 min with 8 clients, 3 min with 2, 5 min idle.

| | glibc (before) | jemalloc + background thread |
|---|---|---|
| Anonymous memory under load, average (max) | 1,778 MB (1,891) | 1,335 MB (1,552) |
| Anonymous memory idle | 1,752 MB, never lower | 1,140 MB |
| Throughput at 1 / 4 / 8 clients, median of 5 rounds | | −1 % / +11 % / +7 % |
| p95 at 1 / 4 / 8 clients | | +6 % / −6 % / +3 % |

The speed changes are inside glibc's own spread between rounds (the box served the live
site at the same time): no measurable loss.

In 2 h glibc wastes ~0.6 GB. On the live box it was ~2.3 GB after four days, so expect
more there. Not worth it: THP off for Valhalla (1,689 MB after 2 h, no faster),
`glibc.malloc.arena_max=4` (1,540 MB, still never lower when idle), a fixed
`glibc.malloc.mmap_threshold` (−60 % throughput). Details:
`research/2026-12-server-limits.md#finding-1-valhallas-anonymous-memory-is-allocator-waste`.

Most of Valhalla's allowance is for the graph's page cache. See [the limits](#a-16-gb-box).
If the OS needs more room, lower this allowance once the process has stayed near 1.5 GB
for a week without a [deploy](#deploying). Each new image restarts Valhalla.
Traffic's 1,088 MB covers its own Node heap independently of the Valhalla allocator.

To see it on the box, as the user the stack runs as:
`grep Anonymous /proc/$(pgrep -o valhalla_serv)/smaps_rollup`. To run Valhalla with glibc
again, set `LD_PRELOAD: ""` in its environment.

### Long routes

Next to the routing graph lie files with *lower bounds* (`data/valhalla/lower-bounds/*.bounds`,
[ADR 0023](decisions/0023-lower-bounds-for-long-routes.md)): with them the router finds long
drives and rides quickly. `build-routing.sh` computes them at the end of each graph build, and they
are staged, swapped and rolled back with the graph's folder.

- They fit exactly one graph. The router checks this when a request first needs a file, and
  says so in its log: `Lower bounds …: 32649071 vertices` or `No lower bounds, long routes will be slow if no other file fits: …`.
- Trucks have a file of their own, `truck.bounds`. A graph from before January 2027 lacks it: the log says so once, and trucks use
  the cars' `road.bounds`, which costs them about a quarter more computing time and sometimes the best route.
- Without them (or with an upstream image) everything works as before 2026-12-23, within the old lengths:
  the router refuses longer trips (`required_beyond` in `valhalla-limits.sh`), and the apps
  say that the trip is too far, with the limit the router names in its answer.
- They also fit only the costs they were made for. After a change to the profiles in `lower_bounds.cc` or a
  new Valhalla version, build them again (`build-routing.sh bounds`) before the new image goes out.
- For a graph that has none: `scripts/data/build-routing.sh bounds`, then Valhalla restarts.
  Not on a serving box, it needs the cores for a while: 18–23 min for France on 4 cores, about an
  hour for the seven countries on two busy ones, 1 h 43 min for the 48 on 4, 4 GB of memory.
- They can be a third smaller: `LOWER_BOUNDS_PACKED=1 scripts/data/build-routing.sh` (or `… bounds`) packs them. Only once the serving
  router reads such files: an older one, also after going back to it, says `is no file of this version` and refuses
  long routes. Back to plain ones, a few minutes _(estimate)_ instead of a new build: `valhalla_pack_lower_bounds --plain <file> <new file>` in
  the newer image.
- That is another thing than the [EROFS image](#packed-data-files) (`PACK_GRAPH`), which leaves the files' content as it is. In an image the packed
  ones save less: Luxembourg's five take 29.6 MB plain and 15.7 packed, in an image 16.5 and 13.0. For the 48 countries it is
  probably almost nothing there _(estimate)_. So they are for servers with a plain graph (`PACK_GRAPH=0`), like openwebmap.org.
- Disk and memory: 5.8 GB for the seven countries (3.4 in an [EROFS image](#packed-data-files)), 21.2 GB for the 48 (3.9 more for trucks with 51). A drive
  of 500 km reads 60 MB of them, a ride of 700 km 150 MB, and rides and drives all over the seven
  countries 0.6 GB per file. They are memory-mapped like the graph and count towards the
  container's limit only as page cache.

### After a start of Valhalla

With nothing in memory, the first long drives wait for the disk: with the 48 countries, London to
Rome took 15 s on openwebmap.org right after a restart and 3 s when asked again. So the container reads
the parts that long drives share right after its start, in the background and several at once
(`infra/valhalla/warm-up.py`):

- the first page of every tile (the router computes each fingerprint once for all the files of lower bounds),
- the arcs of the lower bounds for cars and motorcycles (`road.bounds`): all of them, the important
  ones are spread over the whole file (not those for trucks, which are rare),
- the motorways of the graph (level 0).

For the 48 countries that is 3.8 GB (2.8 of it the arcs, 1.0 the motorways), read in 11 s on a GitHub
runner. The load test there, with a limit of 10.5 GB, drives of
600–1,400 km, median / 95 % / 99 % under (right after the start these are only 17, so the last two are the slowest one):

| | without | with |
|---|---|---|
| right after the start | 0.99 / 5.4 / 5.4 s | 0.77 / 2.6 / 2.6 s |
| 20 minutes of the usual load | 0.74 / 2.5 / 3.0 s | 0.70 / 2.0 / 2.7 s |

- It happens after every start: a swap, a deploy, a crash, a reboot. `docker logs openwebmap-valhalla-1 | grep Warm-up` says
  what it read and how long it took.
- It is page cache, within the container's memory limit, and at most 40 % of that. With a smaller limit it
  reads less, in the order above. Requests are answered meanwhile, and what they need stays longer than what nobody asks for.
- Bikes have a file of their own per kind of bike, too large to read them all. Their first long ride after a start stays slow.
- `VALHALLA_WARM_UP=0` in `infra/.env` turns it off (from the container's next start: `docker compose … up -d valhalla`).

### Search memory

The geocoder's index (16 GB for the 48 countries) is memory-mapped with `MADV_RANDOM`: without it a new
address read ~60 MB instead of 0.9 MB (kernel 6.18). The price: the kernel
(`vma_has_recency`, 6.x) doesn't count uses of such pages. When routes, trips and tiles fill the
machine's memory, the pages that every search needs are dropped like all others, and known addresses wait for
the disk again.

So the geocoder locks a page in memory once a search has used it, up to `GEOCODER_KEEP_MB` (300; 0 turns it
off). Above the limit the index is let go part by part until there is room
again, and pages used again are locked again (`apps/geocoder/src/keep.rs`).

Measured in a virtual machine with openwebmap.org's kernel (6.12) and too little memory (1.3 GB): 83 addresses
asked again and again, with routes in seven countries and tile reads between them:

| | without | with |
|---|---|---|
| disk waits of a known address | 233–321 | 0.0–0.1 |
| its time, middle | 61–99 ms | 3 ms |
| the same right after a restart | 226 waits | 0 |
| disk waits of a route | 280–329 | 323–353 |

With 16 searches at once at most 335 MB were locked (limit 300) and the container used 763 MB. An address that
is asked rarely still goes when many new ones come: with a limit of 150 MB and ~1 GB of new pages a round, known
ones waited 142–191 times. _Not measured_: public transport plans next to it.

- The locked pages count towards the container's limit (`GEOCODER_MEMORY`) like its other page cache, and the
  kernel can't take them back: leave room for the process itself (~170 MB) and for what is only cached.
- It needs `ulimits: memlock: -1` of `infra/docker-compose.yml`. `docker logs openwebmap-geocoder-1 2>&1 | grep memory`
  says whether it works: "keeping up to 300 MB of the index in memory". Rootless Docker may not raise that limit
  and then doesn't start the container _(not tested)_: take the `ulimits` out there.

A new address reads what it needs side by side ([architecture](architecture.md#geocoding-appsgeocoder)). That
locks somewhat more than its own pages: 110 instead of 78 MB for those 83 addresses. The limit is the same.

### Router queue

Bike and walking routes have no road hierarchy in Valhalla, so a long one takes seconds
(Köln–Frankfurt by bike: 12.6 s on openwebmap.org, the same trip by car 0.25 s), and Valhalla
works on `VALHALLA_THREADS` requests at a time. Most of those long searches are ones nobody
waits for: the times on the Bike and Walk tabs, also when somebody looks up a drive, and up to
five extra searches for alternatives. With four threads one person's long ride held them all,
and everybody else's route waited for seconds.

So the clients mark these searches (`X-Owm-Lane: background`; web `valhalla.ts`, Android
`Router.kt`: bike and walking, over 40 km in a straight line), and the gateway passes on
`VALHALLA_BACKGROUND_SEARCHES` of them at a time (4, as many as Valhalla had threads before).
The others wait in the gateway, in the order they came. Everything else goes straight to
Valhalla: the route of the selected tab, every car route, shorter trips, map matching and the
transit service. Two of the six threads are always left for it.

The slowest of these searches, over 100 km (`X-Owm-Lane: background-far`), get at most
`VALHALLA_FAR_SEARCHES` (3) of the four places. One of them can take 7–16 s on openwebmap.org, so
four people who look up drives of 200–300 km would otherwise keep every place, and somebody's 62
km trip would wait for its Bike and Walk times until they are through. A far search waits for one
of the three places first, then in the same queue as the others.

- Keep `VALHALLA_BACKGROUND_SEARCHES` two below `VALHALLA_THREADS`. With as many as there are
  threads, the queue protects nobody. With four threads and two searches, a cyclist who is alone
  waits about 1.5 s longer for the alternatives (9.2 instead of 7.7 s).
- The two extra threads cost Valhalla 0.2 GB of memory when idle and 0.4 GB under load (0.43
  instead of 0.23, 0.71 instead of 0.31, after about 100 long searches). Where that is too
  much: `VALHALLA_THREADS=4` and `VALHALLA_BACKGROUND_SEARCHES=2`. Leave `VALHALLA_FAR_SEARCHES` alone
  there: with 1, a lone cyclist's extra searches over 100 km would run one after another, and the
  last ones could miss the 45 s. Far searches can then keep both places, as they could before.
- The clients wait up to 45 s instead of 15 s, because the time in the queue comes on top. The
  gateway lets a search run just as long: a ride of 300 km took about 15 s on
  openwebmap.org with nobody else there (Basel–Frankfurt by bike: 14.6 and 16.4 s on
  2026-12-21), so a limit of 15 s would cut off the times of the longest rides. With the
  [lower bounds](#long-routes) rides take a fraction of that, but walks have none.
- A search whose client hangs up leaves the queue, or is stopped if it runs.
- At most 100 of these searches wait, and the gateway has at most 400 requests at Valhalla in all. The
  next one gets a 503 at once. Each waiting request costs the gateway ~75 KB: 1,000 fitted into its
  128 MB, 2,000 got it killed, and the map and the search with it (measured on 2026-12-23 with a
  router that never answers; with the limit 52 MB). A load test of the whole stack killed it that way on a
  runner with 4 cores at 20 times openwebmap.org's busiest minute. It is no protection against an
  attack: 5,000 connections opened at once still kill the gateway. The numbers are for 128 MB: with
  the 8 GB file's 64 MB, full queues and many large downloads together can still be too much.
- **Long car routes on a busy server.** Car routes with alternatives under 1,000 km use a second thread for a moment, at most two at once in
  the whole router ([ADR 0023](decisions/0023-lower-bounds-for-long-routes.md)). With far more long routes than usual on full
  cores, short routes and trips get slower by about a quarter (4 cores, 4 times the usual load; nothing with the usual mix). Then set `"second_searches": 0` under `thor` in
  `data/valhalla/valhalla.json` and restart Valhalla: the answers stay the same, long routes take longer. A new graph brings a new
  file, so set it again after that.
- An older app sends no mark and an older gateway ignores it: both work as before
  ([Deploying](#deploying)).

Measured on 2026-12-20 on a busy development machine (12 cores), four threads without the queue
(before) and six with it (after) in turns. The cyclist rides Nürnberg–Ulm. Three people (one of
them by bike) come within three seconds, five (three by bike) within five seconds:

| | before | after |
|---|---|---|
| A lone cyclist's alternatives, mean of 8 runs | 6.8 s | 6.9 s |
| … 4 runs each with Valhalla held to 8 and to 4 cores | 6.9 and 7.9 s | 7.1 and 7.9 s |
| Somebody else's 3 km car route meanwhile, slowest | 1.6–3.0 s | 0.1–0.3 s |
| Three people: somebody else's 3 km car route, slowest | 4.5–5.9 s | 0.3–0.6 s |
| … the two drives with their alternatives | 1.3–10.5 s | 0.9–1.4 s |
| … the cyclist's alternatives | 13.3–14.8 s | 8.7–9.0 s |
| … the drives' Bike tab (its time) | 6.6–10.3 s | 8.3–11.6 s |
| Five people: somebody else's 3 km car route, slowest | 5.6 s | 1.1 s |
| … the cyclists' alternatives | 10.3–12.1 s | 9.3–13.9 s |
| … the drives' Bike tab (its time) | 5.9–12.2 s, missing in 2 of 3 runs | 7.1–16.5 s, never missing |

The limit for searches over 100 km, measured on 2026-12-22 with every deadline scaled to
openwebmap.org's slower cores (2 runs each, times in its seconds). Four people look up drives of
219–294 km within two seconds. Somebody else looks up a drive of 62 km three seconds later:

| | before | four places for all | three for the far ones |
|---|---|---|---|
| The 62 km trip's Bike tab (its time) | missing after 15 s | 9.2–12.1 s | 4.8–5.6 s |
| … its Walk tab | missing once, 14.8 s | 8.8–9.8 s | 1.7–2.0 s |
| Somebody else's 3 km car route, slowest | 9.3–10.0 s | 0.3–0.5 s | 0.2–0.3 s |
| The four long drives' Bike times | 6 of 8 missing | 1 of 8 missing | 1 of 8 missing |

A lone cyclist's alternatives (Nürnberg–Ulm, 141 km) don't come later with three places than with
four.

The queue matters more since rides over 100 km may take 45 s
([architecture.md](architecture.md), "A far ride or walk gets more time"): the opened ride is never
queued, but its up to five extra searches run three at a time. Measured the same way, one person
opens Basel–Frankfurt by bike (294 km), 3 and 4 runs: somebody else's 3 km car route waits up to
21.6–23.9 s without the queue (four threads) and 0.3 s with it (six). The ride's last alternative
comes after 63.4–67.8 s instead of 61.6–62.9 s. With two such rides opened within four seconds and
four long drives, the car route waits up to 2.3–6.1 s instead of 32 s.

**What it costs:** the router does the same work, so when several people search long trips at the
same moment, some of what nobody waits for comes later: a Bike tab's time by 1–4 s. On four
cores the cyclist's alternatives also take longer while others ask for routes all the time (10.6
instead of 8.3 s), because those routes now get their share of the processor. The routes and
times are the same ones. A route somebody has opened is never queued, so several long bike
routes opened in the same moment can still fill the router.

`scripts/ci/smoke-route-queue.ts` checks the queue on every PR.

### Places memory

Between 2026-12-12 and 2026-12-17 places was killed seven times at its 768 MB limit
(anonymous memory 763–770 MB). The three kills with logs all came 1–1.5 hours into a
snapshot of German live charging (OCPDB), when the old and the new data are both in memory.
The feeds don't leak: the lowest memory stayed the same over ~8 replayed hours.
The process has three parts, and together they didn't fit:

- **JS heap.** Garbage fills it up to the cap before V8 collects it all. At the old cap of
  512 MB the heap alone could take two thirds of the container. `PLACES_HEAP_MB` is now 432.
  The worker that draws shared maps has its own V8 heap. The cap applies to each heap
  separately, and the container limit covers both. The worker exits after a minute idle.
- **Buffers outside the heap** (downloads, radar images): up to ~180 MB for moments.
- **malloc.** When a big buffer is freed, glibc raises the size from which it gives memory
  back to the system (128 kB at first, up to 32 MB). Later buffers come from the malloc heap,
  whose holes stay with the process: ~90 MB. `MALLOC_MMAP_THRESHOLD_=131072` in
  `infra/places/Dockerfile` keeps the size fixed. (For Valhalla that cost throughput, above;
  places used no more CPU.)

The wind and temperature map takes 45–70 MB while somebody looks at it and next to nothing else
([measured on its own](data-sources/weather.md#wind-and-temperature-on-the-map)). `compose.8gb.yml`
turns it off (`PLACES_WEATHER_MAP=0`).

The radar covers Europe since 2026-12-23 (EUMETNET OPERA) without needing more memory than
before. Measured on the radar code alone, with recorded files, 13 frames made again for each of
8 steps of 5 minutes, and the settings above (anonymous memory, sampled from outside on a busy
machine): 290–320 MB at the peak before (four runs), 207 and 277 MB after. Frames are drawn one
at a time now, which also shortened the longest pause of the event loop from 3.1–4.9 s to
1.8–4.7 s. `compose.8gb.yml` turns it off, like the Swiss and Austrian layers
(`PLACES_RADAR_OPERA=0`).

Since 2026-12-23 the charging data, until then ~185 of the ~230 MB of live heap, is packed
outside the heap (`apps/places/src/charging/packed.ts`):

- each location is its JSON text, with the phrases all texts share shortened to a byte, plus
  its position and power in typed arrays. A map view filters by the arrays and joins the texts
  of its at most 500 locations; nothing is parsed;
- the German charge points' states are a table (`ocpdb-sites.ts`): a poll changes a number,
  and a site's free counts are written into its text when somebody asks for it;
- the files are parsed as they arrive, straight into that form. The German register's rows
  wait as text until its end. The feeds that come as whole files are downloaded
  one after the other (`in-turn.ts`); the German live states and Eco-Movement, read page by
  page, keep timers of their own;
- `--max-semi-space-size=16`: V8 let new objects take ~130 MB before it looked for garbage.

Measured in a container with 768 MB, 2 CPUs and the feeds of 2026-12-23. "Three times" is every
feed three times, the copies moved to other places: 677,000 locations, 442,000 charge points
with a state.

| Charging alone | Feeds | Kept (heap + buffers) | Peak RSS while every feed is refreshed |
|---|---|---|---|
| objects | today's | 205 MB | 547 MB |
| **packed** | today's | **55 MB** | **279 MB** |
| objects | three times | 620 MB | out of heap at the cap of 432 MB |
| **packed** | three times | **169 MB** | **435 MB** |

The answers are the same bytes (map views, chargers along a route, twelve recorded polls and a
snapshot in between), and cost a quarter less CPU (0.58 instead of 0.80 ms a map view). The
whole service, started with production's caches, held 42 MB of heap and 45 MB of buffers
after 75 s instead of 228 MB of heap.

Since 2026-12-25 France, Finland, Lithuania, Ireland and Greece are in it too (53,300 sites, 236,000
charge points, [charging.md](data-sources/charging.md#national-access-points)). The whole service,
started with the caches of the others and downloading these five, on a desktop with the settings above:

| Whole service | Without the five | With them |
|---|---|---|
| Kept after a garbage collection (heap + buffers) | 111 MB | 133 MB |
| Peak RSS in the first minute | 292 MB | 486 MB |

Switzerland's new API (2026-12-25, 6,060 sites) replaced files that had been empty for a week. The whole
service with everything on, measured twice like the table: **149 MB** kept (heap + buffers), 256 and
276 MB of RSS when idle, a peak of **435 MB** in the first minute with six feeds downloaded, of the
container's 768 MB.

The peak is France's file, once a day: 133 MB, parsed as it arrives, but its rows aren't sorted by
station, so the sites (~100 MB of heap) wait for its end. _Not measured_: the German snapshot at the
same time. `PLACES_CHARGING_IRVE=0` takes France out of a small box.

In the service come on top: ~45 MB of other live heap, more than half of it the copy of the
region's reviews (24 MB), and the radar images while someone watches them (up to ~110 MB). So
the limit of 768 MB had room for about three times the charging data of 2026-12-23.

To see it on the box: `docker stats`, and `docker inspect -f '{{.RestartCount}}'` of the
places container. A kill is in the host's `journalctl -k | grep -i oom`.

## Setting up the server

A fresh Debian 13 server (netcup's "Debian 13 minimal" image) becomes the serve host with
`scripts/setup-server.sh`, run as root once your ssh key logs you in:

```bash
ssh root@<server> 'bash -s' < scripts/setup-server.sh
```

It updates the system, creates the user `owm` (uid 1000, in the `docker` group, with root's
ssh keys), turns off password logins, sets up a firewall (nftables: only 22, 80 and 443 TCP
and 443 UDP; its own table, so Docker's rules survive a firewall restart), automatic security
updates without automatic reboots, and Docker from Docker's repository with
`"userland-proxy": false`. It also keeps the hostname across reboots (netcup's image has
cloud-init, which would reset it) and turns on lingering for `owm`, so its systemd user
timers run with nobody logged in. Safe to run again. Everything after that runs as `owm`;
the daily timetable refresh is then `scripts/data/install-transit-timer.sh` plus the
memory drop-in ([Updating data](#updating-data)). With the checkout there, one more step as root
keeps the largest files packed: [Packed data files](#packed-data-files).

If netcup's image install didn't take the ssh key (keys saved under "SSH Keys" in the panel
only apply to installs that offer them): Access → Set Root Password sets a password through
the guest agent; log in with it once, add the key to `/root/.ssh/authorized_keys`, then run
the script, which locks the password again. With the key lost, the same panel page and the
Screen tab are the way back in.

The box (2026-12-05): netcup VPS Lite 3 in Nuremberg, `62.83.174.116` and
`2a03:4000:24:197e:a491:eaff:feda:1d64` (from the network card's MAC, so stable), DNS at
Porkbun.

Reboot test (2026-12-05): ssh back after 32 s, the site with search, routing and transit
plans after 48 s, all traffic feeds polled again within 1.5 min, the monitor's first check
after 2 min; no manual step (Docker and the containers start by themselves:
`restart: unless-stopped`; the hostname stayed).

## Deploying

The changes of 2026-12-23 need a few steps in a certain order, once: [rollout-europe.md](rollout-europe.md).

Our own services and the web app reach the box as **images that CI built**, not as builds
on the box (which would compile Rust and bundle the app next to the running services).

- **What CI does** (`.github/workflows/ci.yml`, job `publish-images`): for each commit on main that
  passed the checks (merges in quick succession: only the newest, [development.md](development.md#ci-runners)), `scripts/ci/build-images.sh` builds `geocoder`, `traffic`, `places`,
  `transit`, `tiles` (`owm-tiles`, the archive converter of the [tiles phase](#the-tiles-phase): no
  service, the data scripts run it), `valhalla` (compiled with our patch for [long routes](#long-routes), with jemalloc, [Valhalla
  memory](#valhalla-memory)) and `gateway` (Caddy with the Caddyfile and the built web app
  in it), the gateway image is checked with `scripts/ci/smoke-gateway.sh`, and all seven are
  pushed as `ghcr.io/<owner>/<repo>/<service>:<commit id>`. Never a moving tag like
  `latest`: what runs is one known commit. (`buildcache` holds only the layers the next build
  reuses.)
- **On the box** (`infra/compose.images.yml` on top of the other files). The settings live
  in `infra/.env`, which compose reads for every command (so a later `restart` or `up` uses
  the same ones). openwebmap.org's:

  ```bash
  OWM_SITE=openwebmap.org
  OWM_IMAGES=ghcr.io/jannikherter/openwebmap      # the owner in lower case, as ghcr.io has it
  OWM_VERSION=<commit id, all 40 characters>      # the tag CI pushed
  MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap
  OWM_ANDROID_CERT_SHA256=F6:57:…:45:48             # the Android release key (docs/android.md#release-signing)
  TRAFFIC_UPSTREAM=traffic:8090                   # without these two the gateway looks for
  PLACES_UPSTREAM=places:8091                     # dev servers on the host: 502 for traffic/places
  PLACES_USER_AGENT="OpenWebMap/0.1 (+https://openwebmap.org; hello@openwebmap.org)"   # publishers ask for a contact
  ```

  Then, for every deploy:

  ```bash
  git pull        # the compose files and data scripts still come from the checkout
  sed -i "s/^OWM_VERSION=.*/OWM_VERSION=$(git rev-parse HEAD)/" infra/.env
  files="-f infra/docker-compose.yml -f infra/compose.16gb.yml -f infra/compose.images.yml -f infra/compose.tls.yml"
  docker compose $files --profile traffic --profile apps pull
  docker compose $files --profile traffic --profile apps up -d --no-build
  ```

  (Without `compose.tls.yml` where a CDN or proxy in front does TLS.) `pull` fails if CI
  hasn't pushed that commit yet, or never will because a newer merge took its run's place: `git
  pull` again and wait for the newest commit's run; `--no-build` keeps a missing image from being built here
  instead. The box then needs Docker and the checkout, but no Node, pnpm or Rust. Every
  service whose image changed is recreated; since PR #155 that includes Valhalla (our
  image with jemalloc), which answers again ~2 s after its start (the tiles stay in the
  page cache).
- **A box whose `infra/.env` sets `VALHALLA_THREADS`**: since 2026-12-20 the gateway lets
  four long searches run at once, for Valhalla's new default of six threads ([Router
  queue](#router-queue)). Remove the line, or set `VALHALLA_BACKGROUND_SEARCHES` with it (2 for
  four threads): otherwise one person's searches can still hold every thread, as before.
- **The lower bounds for long routes** (since 2026-12-23, [Long routes](#long-routes)): the new
  Valhalla image first, then a graph with bounds, whose swap also sets the new limits. In the other
  order the old image would take rides of 450 km without bounds and be busy with one for a minute or so _(estimate)_.
  Until the graph is there the router refuses the same trips as before. The apps then name the router's
  limit of 300 km for a ride of 400, and the new one of 450 for a ride beyond that.
- **The gateway and the apps for the router queue** can go out in any order; the box first is
  better. The web app is in the gateway's image, so both change together. A browser tab or an
  Android app from before sends no mark: its hidden searches still go straight to the router, as
  today, and gain only from the two extra threads. A new Android app on a box that isn't updated
  is not queued either, but it waits for a hidden search for up to 45 s instead of 15 s.
- **The data a release needs first**: since 2026-12-10 the web app draws the road shields
  from `data/tiles/shields.pmtiles` (built from the basemap, [map-style.md](map-style.md#road-shields));
  without it the map has none. The tiles phase of every data update builds it; a box whose
  basemap predates that builds it once before the deploy, from a checkout with
  `pnpm install` (the box has no Node: the bundled builder runs in a container there: ~14 CPU minutes, a memory cap of ~3 GB with 6 threads):

  ```bash
  (cd apps/web && node scripts/bundle-shield-builder.ts)
  tar -cf - scripts/data/{build-shields,regions}.sh apps/web/scripts/build-shield-tiles.bundle.mjs |
    ssh owm@<box> 'mkdir -p openwebmap/data/jobs/shields && tar -xf - -C openwebmap/data/jobs/shields'
  ssh owm@<box> 'cd openwebmap && OWM_DATA=$PWD/data nice -n 19 \
    data/jobs/shields/scripts/data/build-shields.sh data/tiles/basemap.pmtiles'
  ```

  It needs `data/bin/pmtiles` on the box: `download.sh tiles` installs it, but a box whose
  tiles always came from the build host (`TILES_ON=build`) may have none. Then copy this
  machine's first (Linux x86_64): `ssh owm@<box> mkdir -p openwebmap/data/bin && scp
  data/bin/pmtiles owm@<box>:openwebmap/data/bin/`. The monitoring's tile check fails while
  shields.pmtiles is missing.
- **Going back**: the same two commands with the previous commit's id in `OWM_VERSION`.
  To a commit from before PR #155, check that commit out too: its compose files run the
  upstream Valhalla, for which CI pushed no `valhalla` image. And a geocoder from before
  search index format 3 (2026-12) can't read a format 3 index and won't start. Going back
  past that change needs a format 2 index with it: the copy kept before the first format 3
  import (`data/geocoder/index.v2`, docs/research/2026-12-search-index-size.md#rollout), or
  a new search import with the old image, with search down until it is swapped in. Before
  going back past the offline regions' recipes (ADR 0018), build the regions as files
  (`OFFLINE_SEARCH= OFFLINE_FILES=1 scripts/data/build-offline.sh`): the older gateway answers 404
  for a recipe. After building packed-only regions, keep the new `build-offline.sh` and
  `offline-virtual.py` together for catalogue updates. Older scripts look for a plain tar
  and can drop packed-only builds from the list. Before going back past the packed data files (ADR 0022), unpack them
  ([Packed data files](#packed-data-files)). And if a traffic service from before 2026-12 is killed in the middle of a write,
  swap in a graph build before the newer one starts on that `traffic.tar` again: its reset
  would skip the tiles the old writer hadn't stamped yet
  (docs/research/2026-12-traffic-scaling.md).
- **Access**: the packages follow the repository's visibility. Since the repository is public
  (2026-12-05) anyone can pull them, the box without logging in. A private fork's box logs in
  once with a token that may only read packages (`docker login ghcr.io -u <user>`, a classic
  personal access token with `read:packages`).
- **MOTIS** with the memory and ticketing patches is cached by the import workflow. CI
  doesn't publish it to the registry. Build it with `scripts/data/build-transit-motis.sh`
  and copy it to the box
  (`docker save localhost/openwebmap-motis:2.11.4-mmap | zstd | ssh owm@<box> 'zstd -d |
  docker load'`, 200 MB), then select it with `MOTIS_IMAGE` (`data-sources/transit.md#memory`).
  An image with another timetable format goes there under a name of its own and live together
  with its timetable ([Switching a server](../scripts/data/transit-motis/README.md#switching-a-server)).
  Compose never pulls it (`pull_policy: missing`).
- **Cost**: storage and transfer of container images on ghcr.io are currently free, also for
  private ones; for a private repository the CI minutes come out of the plan's allowance
  (checked 2026-11-27, https://docs.github.com/en/billing/concepts/product-billing/github-packages).
- **Running** on openwebmap.org since 2026-12-05 (CI's push to ghcr.io, pull and `up` on the
  netcup box, Let's Encrypt certificate, IPv4 and IPv6). The first data came straight from a
  dev machine's `data/` with rsync (~33 GB at ~5 MB/s: 1 h 50 min): `valhalla` without
  `region.osm.pbf`, `valhalla-elevation`, `geocoder/index`, `transit`, `tiles` without
  `offline`, `assets`. Leave out `valhalla/valhalla_tiles/` too: that rsync brought the
  loose tiles along, a second copy of the tar (6.5 GB, deleted on 2026-12-09). A serving box
  needs only `valhalla_tiles.tar`: Valhalla reads the tiles from it
  (`mjolnir.tile_extract`) and never looks at `tile_dir`, which the image writes back into
  `valhalla.json` on every start; the traffic service and `build-offline.sh` read the tar
  too. `remote-build.sh` leaves the loose tiles on the build host.

Without a registry the old way still works: leave `compose.images.yml` out and compose
builds the images on the box (`up -d --build`). Then also set
`PLACES_OSM_API=https://api.openstreetmap.org` in `infra/.env`: without
`compose.images.yml`, "Report a problem" notes go to OSM's dev API (ADR 0006), where no
mapper sees them.

### A new MOTIS

Our MOTIS is no image of CI, and its tag stays the same when a patch in `scripts/data/transit-motis` changes. So neither a deploy nor the daily import, which uploads only data,
brings a new one to the box. When a merged change touches those patches (as the [chances](data-sources/transit.md#chances) do):

1. Before the deploy, build it somewhere else (about an hour, 6 GB) and copy it over under a name of its own:

   ```bash
   scripts/data/build-transit-motis.sh
   new=localhost/openwebmap-motis:2.11.4-$(git log -1 --format=%h -- scripts/data/transit-motis)
   docker tag localhost/openwebmap-motis:2.11.4-mmap "$new"
   docker save "$new" | zstd | ssh owm@<box> 'zstd -d | docker load'
   ```

   **Does it read the timetable that is there?** Not if another patch since the box's image changed the timetable's format (the README of the patches says so).
   Then image and timetable go live together, and back together: follow [Switching a server](../scripts/data/transit-motis/README.md#switching-a-server) instead of step 2 and of "Back" below.

2. On the box give the running one a second name, the new one the name that `infra/.env` has (`MOTIS_IMAGE`: it stays the same, other steps count on it), and start it:

   ```bash
   docker tag localhost/openwebmap-motis:2.11.4-mmap localhost/openwebmap-motis:before
   docker tag localhost/openwebmap-motis:2.11.4-<commit> localhost/openwebmap-motis:2.11.4-mmap
   docker compose $files up -d motis
   ```

   Plans fail for the few seconds until it has started. Nothing is imported: the patch for the chances leaves the timetable's format as it is. The transit service that runs
   then doesn't ask it for anything new.
3. Look at its memory with the usual load, at least over a morning: `docker stats motis`, against the limit of `infra/compose.<size>.yml`.
4. Deploy as [above](#deploying), so that the transit service asks the new questions. Then see that they are answered: `node scripts/dev/check-chances.ts https://openwebmap.org`. It fails when
   MOTIS doesn't know them; the apps then show connections without chances, as before.

Back, with the same timetable format: `docker tag localhost/openwebmap-motis:before localhost/openwebmap-motis:2.11.4-mmap` and the same `up`. The old service and the old MOTIS each work with the new other one.

## Monitoring

The box checks itself every 5 minutes and reports to a Healthchecks-style ping URL
(healthchecks.io's free plan, or a self-hosted Healthchecks), which emails when a report says
"failed" **or when none comes** (box down, hung, offline, timer broken):

- `scripts/monitor/check.sh` asks the public site what a visitor would: the page, a search,
  a car route and a transit plan (Berlin Hbf → Potsdam Hbf), places, a tile range request
  and the traffic feeds (fails only when no feed got through for 15 min; feeds that are down
  are listed in the report). On the box: the certificate (fails under 14 days left: Caddy
  renews at 30), disk use (fails from 85 %) and the compose containers (all running, none
  unhealthy). A failed check is tried again after 30 s before it counts (the daily timetable
  swap restarts MOTIS for ~20 s). `check.sh dry` only prints. Every service in
  `infra/docker-compose.yml` has a Docker health check (Photon, the fallback, has none), so
  `docker ps` shows `(healthy)`/`(unhealthy)` for each of them. Each check asks the
  container's own port, never through the gateway: Valhalla `/status`, the geocoder `geocoder
  health`, traffic, places and transit `/health` (bash's `/dev/tcp`, because a second node
  process would cost ~75 MB of the container's limit), MOTIS `/api/v1/health` (200 once the
  timetable is loaded and the first realtime update has run, whether or not its feeds
  answered), and the gateway a route Caddy answers itself (`/.well-known/assetlinks.json`).
  Every 30 s; `unhealthy` after 3 failures in a row. Failures right after a start don't count
  while the container starts up (`start_period`: a few times the start times measured on
  openwebmap.org, e.g. traffic ~20 s to build its shortcut index before 2026-12-10, so 2 min).
- The daily timetable refresh reports its start and exit status
  (`scripts/monitor/ping-transit.sh`, hooked into `owm-transit-refresh`), so a failed run, a
  run that hangs, and a day without one alert as well.
- The report lists how old the monthly data is (map, routing graph, search index: the
  build's file times). While the oldest is under 35 days (`MONITOR_DATA_MAX_DAYS`), each
  run also pings `DATA_PING_URL`; once the pings stop, that check's email is the reminder
  that the [monthly update](#the-monthly-update) is due.
- **Data feeds that are too old** (warnings, charging, fuel prices, parking, air, radar,
  forecasts, traffic, transit delays, shared vehicles) are in the report and go to a check of
  their own, `FEEDS_PING_URL`: the site works without them, so they mustn't hide an outage. See
  [below](#feeds-that-are-too-old).

Setup, as `owm` on the box: put the ping URLs into `~/.config/openwebmap/monitor.env`
(`MONITOR_PING_URL=…`, `TRANSIT_PING_URL=…`, `DATA_PING_URL=…`, `FEEDS_PING_URL=…`), then `scripts/monitor/install.sh` (systemd user
timer `owm-monitor`; log: `journalctl --user -t owm-monitor`; `remove` takes it out). The
checks on healthchecks.io: the site with period 5 min and grace 5 min, the refresh with the
cron schedule `0 5 * * *` UTC and grace 2 h (a run starts up to 20 min late, DELFI's
download can take ~25 min), the data and the feeds with period 1 day and grace 1 day each.

What it doesn't see: problems only outside the box (its checks reach the site through
the public name, but over the box's own network stack, so a firewall rule or a routing
problem that only hits visitors stays hidden), and slow answers. An external HTTP
monitor (UptimeRobot or similar) would close that gap.

On openwebmap.org since 2026-12-05 (healthchecks.io, the account's email).

### Feeds that are too old

Traffic, places and transit each answer `/v1/sources` (`/api/traffic/v1/sources` and so on):
one line per feed with its publisher, licence, last success, last error and its own limit
(`FeedStatus` in `packages/shared`). `scripts/monitor/feeds.py` compares them, every 5 minutes:

- **Age** counts from the last success or, if that is older, from the newest time in the data
  itself (`dataAt`): a publisher whose server keeps answering with last week's file is dead too.
  Traffic's speeds go by their measurements, the closures of three German states, Berlin, Zagreb and Charente-Maritime by the newest
  change in the file. Traffic's other events (roadworks, closures) and a few
  others (Chargy, the registers, the warnings) have no such time: there only an answer counts.
- **Limits** (`maxAgeS`): warnings 2 h (KNMI 6 h without a key of our own, `KNMI_API_KEY`: the
  key everyone shares is often refused), the DWD radar 6 h, transit delays 12 h, most others a
  day, and longer where the publisher is slow by nature: Italy's fuel prices 4 days, the
  Bundesnetzagentur's register 7. They are in `apps/places/src/feeds.ts` and
  `apps/transit/src/sources.ts`. A traffic feed has a day. Data that changes seldom has a limit of
  its own (`maxDataAgeS`, 20 days for the German states and Charente-Maritime, 6 for Berlin): a server that is down is still reported
  after a day.
- **When it mails**: once when a feed dies, once more for each further one, and once when all are
  back. (healthchecks.io mails when a check changes between up and down. For a further feed the
  script reports "up" and at once "down" again, so there is an "up" mail with it.)
- **What it leaves alone**: a feed has to be too old for half an hour in a row, so an outage of
  ours doesn't count against the feeds. A service that doesn't answer leaves its feeds as they
  were; the site's own check reports that. The services forget their last successes when they
  restart, so the script remembers them in `~/.local/state/openwebmap/feeds.json`.
- **France's realtime feeds** (about 250 operators, some 20 of them always down) are one line that
  ages once more than half have stopped. The shared vehicles have such a line for each operator that
  runs several systems (`sharing-nextbike.net`), and `sharing-others` for the rest. A system
  counts as stopped after a day without data, or when it answers without any vehicle and station.
  The service asks a system nobody plans near every 6 hours, so that alone never looks dead.
- Radar and forecasts are fetched only when someone looks. When nobody has for an hour, places
  asks each once, so that a quiet night doesn't look like a dead feed.

`scripts/monitor/check.sh dry` prints the report without pinging or remembering. A feed that is
gone for good keeps the check down until it is switched off (e.g. `PLACES_CHARGING_BFE=0`,
`TRAFFIC_SOURCES`) or taken out of the code.

## Backup

Map, routing, search and timetables are downloaded or built again. These files can't be:

| What | Where | When it is lost |
|---|---|---|
| The Android signing key | the computer that signs the releases, `~/.config/openwebmap` ([android.md](android.md#release-signing)) | nobody can update the installed app any more, ever |
| Settings and tokens | the box: `infra/.env`, `~/.config/openwebmap` | written again by hand, tokens requested again |
| How full car parks and pools usually are | the box: `parking-history.json`, `venue-history.json` in `data/places-cache` | the charts start from nothing and need weeks |
| Reports of wrong fuel prices | the box: `fuel-complaints.jsonl`, there after the first report | reports nobody has passed on yet |

`scripts/backup.sh` pulls them to your own computer, into `~/openwebmap-backup`
(`OWM_BACKUP_DIR`), as one encrypted file per run (0.4 MB for openwebmap.org on 2026-12-25). It only
reads on the box and never deletes a backup.

```bash
scripts/backup.sh server owm@62.83.174.116
scripts/backup.sh key                      # on the computer with the signing key, once per key
```

- **The passphrase** is all it takes to open a backup, and without it nobody can. The first run sets
  it (at least 20 characters). Keep it in a password manager that isn't only on this computer.
  A passphrase rather than a key file, because a key file would need a backup itself.
- **Copy the key's backup to a second place** (another computer, a USB stick). It is encrypted, so
  a cloud folder is fine too. On the same disk as the key it helps only against deleting it by mistake.
- A run ends with an error when a history has shrunk to less than half since the last backup: the places service
  starts afresh when it can't read the file. A new history is half as large as the old one after four or
  five days, so a run later than that doesn't notice. The older backups are still there.
- There is no timer: run it now and then, and before you change something on the box.
- The feed archive (`data/archive`, PR #791) is copied to `~/openwebmap-backup/archive` as soon as
  the box has one: only what is new, and not encrypted, since it is open data. What the box
  deletes, or a file that got shorter there, stays whole in the copy.

**Is it any good?** `scripts/backup.sh check <backup>` asks for the passphrase, lists the files and, for
the signing key, opens it with the password stored next to it. The fingerprint it prints has to be the
one in [android.md](android.md#release-signing).

**Restoring.** Unpack into a new folder on your computer:

```bash
scripts/backup.sh restore ~/openwebmap-backup/server-<date>.tar.gz.gpg ~/restored
```

- *A new box* ([Setting up the server](#setting-up-the-server)), with the checkout there and before the
  first start: `rsync -r ~/restored/openwebmap ~/restored/.config owm@<box>:`. Look at
  `OWM_VERSION` in `infra/.env`: it is the version of the backup's day. The timers have to be installed again.
- *Only the histories, on a running box*: stop the places service first. It saves what it has in
  memory when it stops, over the file you just restored. With `$files` as in [Deploying](#deploying):

  ```bash
  docker compose $files --profile apps stop places          # on the box
  rsync ~/restored/openwebmap/data/places-cache/*-history.json owm@<box>:openwebmap/data/places-cache/
  docker compose $files --profile apps start places         # on the box; its log: "… sites loaded"
  ```
- *The signing key*: the two files go into `~/.config/openwebmap`. `storeFile` in
  `android-signing.properties` is a full path: change it if the home folder has another name.

Then delete `~/restored`. Without this repository, `gpg -d <backup> | tar -xz` does the same.

Tried on 2026-12-25 with made-up files over a real ssh connection: the files came back
byte for byte, the places service's code loaded the history, and a key made by `keytool` opened.
Never tried yet: the real box and the real key.

## Embeds

Other websites can show our map in an `<iframe>` (`/embed`, [ADR 0016](decisions/0016-embeddable-map.md)).
A visitor's first view of a 600 × 450 embed downloads about 0.8 MB from the box, measured on
2026-12-06: the page's JavaScript and CSS (~440 kB Brotli, 375 kB of it MapLibre and its
worker), 4 range requests into `basemap.pmtiles` (~190 kB including the archive's directory),
2 glyph ranges (~100 kB) and the sprite (~110 kB). Browsers keep a separate HTTP cache per
top-level site, so our app's visitors don't bring these along, but further views on the same
site reuse them (bundle and sprite immutable, tiles a day, fonts a week). At 1 Gbit/s that is
well over a million cold embed views a day; the route in an embed costs nothing (its line is in
the snippet, no Valhalla request). The snippet asks for `loading="lazy"`, so a map below the
fold isn't loaded until it is scrolled to. The [limits per client](#limits-per-client) count its
visitors one by one: if one embed draws a lot of traffic, a CDN in front of the static files is the answer.

## Protecting the free service

- Routing, search and tiles have [limits per client](#limits-per-client), counted by the `limits` container.
  They stop one script, not an attack from many addresses: that needs something in front of the server
  (Cloudflare's rate-limiting rule, one on the free plan, for `/api/route`, `/api/search` and `/api/transit`).
- The places service limits each client itself (`apps/places/src/limits.ts`, by the same
  client key as notes and live sharing, see below): place lookups (media,
  reviews, street photos) to a burst of 60 then 1 / s, tiles and images to a burst of 1,200
  then 20 / s. Above that it answers 429, so one client can't keep Wikimedia, Mangrove or
  Panoramax busy for everyone.
- The traffic service limits each client the same way (`apps/traffic/src/server.ts`): its
  `/v1` requests to a burst of 180 then 3 / s, and the sources list (the Traffic panel) on its
  own to 60 then 1 / s, so map moves don't take the panel's list away.
- These per-client limits (`limits`, places, traffic, transit) count clients on the local or private
  network too. Never set `RATE_LIMIT_PRIVATE_CLIENTS=0` on a server: it is for development
  machines, whose e2e tests are all one client. On a box with Docker's userland proxy, every
  IPv6 visitor reaches the gateway as the Docker bridge's address (below), and behind a proxy
  the gateway doesn't trust every visitor has the proxy's address.
- Valhalla `service_limits`: run `scripts/data/valhalla-limits.sh` after the first graph
  build (defaults allow 5,000 km car routes with 20 stops; we set 5,000 km / 10 stops, 450 km
  by bike and 300 km on foot, measured as the crow flies; without the [lower bounds](#long-routes)
  the router still refuses drives over 1,500 km and rides over 300 km). How far a ride may be is a question
  of its search time ([measured](research/2026-12-long-routes.md#how-far-a-ride-may-be)). The apps read the limit
  for cars from the server ([region.json](architecture.md#the-region)) and keep a copy of the others
  (`valhalla.ts`, `Router.kt`), to name them and to skip requests beyond them; a box set up
  before 2026-12-10 still refuses walks over 100 km: run the script again and restart Valhalla.
  It also lets requests set map matching's `breakage_distance`, which the traffic service
  needs for feed lines with points several km apart (a box set up before 2026-12-03: run it
  again and restart Valhalla).
- Long bike and walking searches that nobody waits for queue in the gateway, so they can't hold
  all of Valhalla's threads ([Router queue](#router-queue)).
- No CORS: the gateway sends no `Access-Control-Allow-Origin` (and strips Valhalla's/Photon's
  `*`), so other websites can't call our APIs from their visitors' browsers.
- The gateway only exposes the Valhalla endpoints the app needs (`infra/caddy/Caddyfile`).
- Somebody who finds a hole learns from `/.well-known/security.txt` where to report it in private: GitHub's
  "Report a vulnerability" of this repository. The web build writes the file (`apps/web/security-txt.ts`) with an
  expiry date half a year ahead, which each new web build renews. Whoever runs a changed OpenWebMap puts their own contact there.
- The services' own ports are bound to `127.0.0.1` in compose: Valhalla 8002, geocoder 2322,
  Photon (fallback) 2323, traffic 8090, places 8091, MOTIS 8095, transit 8096. Only the
  gateway is meant to be reachable from outside.
- Public transport plans go only through the transit service (GET; it computes the offsets
  itself), so nobody can hand MOTIS offsets or ask it for street routing. A plan with shared
  vehicles costs Valhalla a few seconds of CPU: the transit service runs at most three at a
  time and 16 plans overall (64 more wait, then 503); a rate limit on `/api/transit` still
  helps.

### The engine's packs

The files that search and routes on the user's own device read ([ADR 0026](decisions/0026-engine-on-the-device.md)). The apps
don't ask for them yet, so the monthly update leaves them out ([how to get them](#files-for-the-engine-on-the-device)). They are below `data/tiles/.engine`, and the gateway serves them as `/data/…`:
`current.json` names the release in service, a release names its packs, and a file's content never changes under its name.

```bash
python3 -I scripts/data/publish-packs.py data/tiles/.engine publish europe graph=<file> hierarchy.car=<file>
python3 -I scripts/data/publish-packs.py data/tiles/.engine back
```

The first one checks the packs as a whole, moves them in and switches to the new release at the very end; datasets that aren't
named stay as they are. It needs the packs on the same disk, and about 15 s for all of Europe's roads _(estimate from Belgium's)_. The release before stays, so that `back` can
return to it, and so does one that was in service in the last 24 hours. Before a new release there must be room for its packs next to
all of these. Packs that didn't change are there once.

### Limits per client

Before the gateway passes on a request to `/api/route`, `/api/search`, `/tiles` or `/data/packs`, it asks the `limits`
container ([ADR 0030](decisions/0030-limits-per-client.md), `apps/geocoder/src/limits.rs`) whether this client may. Each client has four
buckets of points that fill up again by the second, and a request costs more the more work it is:

| Variable (`infra/.env`) | Default: points at once / back per second | A point is about |
|---|---|---|
| `LIMIT_ROUTE` | `3000/100` | 20 ms of one of the router's threads (a short route: 5) |
| `LIMIT_SEARCH` | `2400/80` | one search |
| `LIMIT_TILES` | `10000/200` | one tile, or 1 MB of a download |
| `LIMIT_PACKS` | `10000/200` | one piece of the engine's packs (`/data/packs`), or 1 MB of a larger one |

After a change: `docker compose … up -d limits`. All clients then start with full buckets.

- **Is somebody being refused?** `docker compose … logs limits` has a line for every minute in which it happened:
  `refused in the last minute: route 412, search 0, tiles 0, packs 0 (clients: 1)`. Never an address: one that the server
  never writes down can't leak. One client with hundreds is a script. Many clients with a few each means that the limits are
  too low, or that the gateway takes many visitors for one ([below](#client-addresses-behind-a-cdn)).
- **Without the container** the map works, without limits: the gateway goes on when it gets no answer. To switch the
  limits off, stop it (`docker compose … stop limits`).
- `scripts/ci/smoke-limits.ts` checks what the gateway asks and does (CI runs it), `node scripts/bench/limits.ts` lets a
  script loose on a gateway on your machine, with and without the limits. Never try that on openwebmap.org.

## Updating data

### The monthly update

For openwebmap.org's European region, use [region data from GitHub Actions](#region-data-from-github-actions).
The server runs `scripts/data/region-update.sh` to fetch and swap one part at a time.
Deploy a geocoder with `build --facilities` before the first update with [Nearby facilities](research/2026-12-nearby-facilities.md).
The workflow builds the search index with the image running on the server.
The older `monthly-update.sh` process needs [more disk space than the server has](rollout-europe.md#disk).

#### Building a smaller region on your own machine

With this setup your machine builds the routing graph and map overlays and pushes them
to the server. The server downloads the basemap and terrain, builds the search index and
cuts the offline regions. Use this method only with a checkout whose `SERVED` list in
`scripts/data/regions.sh` matches the smaller region on both machines. A local
`OWM_COUNTRIES` setting alone won't reach the remote build steps.

```bash
OFFLINE_SEARCH= scripts/data/monthly-update.sh owm@maps.example.org   # (empty: the server cuts the search files itself)
```

1. `remote-build.sh local` ([below](#building-on-your-own-machine)) with `STEPS="download
   tiles terrain overture worship facilities search routing overlays"`: the box starts downloading the basemap, the
   world overview and the terrain (the `tiles` phase, [below](#the-tiles-phase)) and
   building the search index (the `search` phase, [below](#the-search-phase)) while this
   machine builds the rest (~12 GB RAM at the peak with Valhalla's default tile cache, the
   routing graph; build-routing.sh now gives each build thread 200 MB of it, which takes
   most of that away, see `docs/research/2026-12-routing-build-scale.md`, but the
   four-country peak is not measured yet, so the script still refuses with less than 12 GB
   free, `MIN_FREE_GB`; stop the local stack if needed) and pushes ~3.5 GB compressed (rsync
   `-z`, ~12 min at 40 Mbit/s _(estimate)_; routing graph ~7.5 GB, ~2.8 compressed;
   overlays ~0.7, already compressed). Then each part is swapped in, the
   tiles first, with a real query as the check, and only the containers concerned are
   restarted (`restart`/`start`: the box's compose override files, memory limits and images
   stay). Timetables are not part of it: the box refreshes them daily. `TILES_ON=build` and
   `SEARCH_ON=build` build those here too and push them (~14 GB more, ~18 GB RAM with the
   search import), as before 2026-12-09. `DRY_RUN=1` prints what both steps would do.
2. The box runs this checkout's `build-offline.sh`, helpers and region list in a private
   job directory. Follow the detached worker in `data/logs/build-offline.log` and check its
   exit status there. It builds the regions from the new map, graph and search index in
   `data/geocoder/index` only after a successful swap. Measured with one region on the box (2026-12-05,
   Köln: 4 min, ≥ 13 GB RAM free throughout); all of them took ~1 h on a 12-core machine,
   expect 1–3 h on the box. Its search-cutting container runs with a low CPU weight, the
   rest with `nice`, so the live services come first. It uses the geocoder image the box
   serves with (from `infra/.env`). Phones offer "Update" for each region once its new
   build is listed. Repeat just this step with
   `OFFLINE_SEARCH= scripts/data/monthly-update.sh owm@maps.example.org offline`.

#### Region data from GitHub Actions

GitHub's runners build the map layers, routing graph and search index. The server fetches
the finished files, checks them and swaps them in. Nothing goes through your PC or its upload, and GitHub gets no key to the box:
the box starts the run and downloads the result like anybody could.

```
box: region-update.sh ──start──► GitHub: region-data.yml
                                   plan ─► extracts (a job per group of countries; all from one day's OSM data)
                                            ├─► layer-data ─► layer: places, routes, transit, boundaries, small ─► layers
                                            │                   └─► search (with "places" and the job "registers")
                                            └─► region-osm ─► graph ─► routing   ("routing": the lower bounds)
                                                                    └► packs     (only when asked for)
                                   publish ─► release data-… (chunks + generation.json)
box: fetch, check, swap  ◄──https──┘
     search → layers → terrain → graph → (you look at it) → basemap → offline regions → packs
```

- **One generation.** The job `plan` picks the newest day of which Geofabrik has every
  country (it keeps dated files for a week), and every job takes that day's files. The
  release's `generation.json` names the day, the commit, the countries, the Protomaps build
  for the basemap, and every file with its size and SHA-256.
- **Each country is downloaded once.** The jobs `extracts` keep the files as artifacts for
  `region-osm`, which merges them, and filter them for the layers. A group is about 5 GB, three download at a
  time. Geofabrik is slow on some nights (all of Europe one after the other: 1 hour on 2026-12-26, almost 6 two
  nights later). A group that isn't done after four hours fails, with what it got so far kept: its next try
  goes on from there, in the middle of a file too.
  That is for "Re-run failed jobs", which `region-update.sh` does too. "Re-run all jobs" begins from zero:
  GitHub deletes what the run has made so far.
- **Between the jobs** the files go through GitHub's artifacts, up to 33 GB each. `scripts/ci/download-artifact.sh`
  fetches them: a cut download goes on where it stopped, five tries with pauses of 30 seconds to 2 minutes, and only a file
  with GitHub's checksum is unpacked. One that takes too long (25 December 2026: 106 minutes, usually 5) fails its job, which then runs again. (GitHub's own action begins from zero each time and gave up after 14 minutes on
  2026-12-29, with a graph that had taken over four hours.)
- **Each part by itself.** What a job made is kept, so a failed one runs again alone. The box
  does that twice once the run has ended, by hand it is "Re-run failed jobs". Address registers whose portal doesn't answer the
  job `registers` are fetched by another runner in the same run, also when Overture's copy stands in for one (`registers-again`,
  [addresses.md](data-sources/addresses.md#a-portal-that-doesnt-answer)). The release stays a draft until every
  part is in it. The newest three stay: the one just built, the one in service and one more to go back to.
- **On the box** `region-update.sh` takes one part after the other: check the disk, download
  (in chunks of 1.9 GB, a dropped connection resumes), check every file, swap with `swap-staged.sh` and
  its health checks, delete the previous version. A failed check puts the previous version back
  and stops the update there. Running it again goes on at that part. It refuses layers below
  80 % of the live ones and an index with less than 90 % of a country's documents
  (`ALLOW_SHRINK=1` accepts them).
- **The basemap and the terrain** come straight from Protomaps and Mapterhorn, as in
  [the tiles phase](#the-tiles-phase). The road shields are built on the box from the new
  basemap (a container without network, with the script from the release).

##### Offline search files

The Android app's offline regions each have a search file, cut from the search index. Cut on the box,
that took 3 hours for 48 countries and read most of the 16.6 GB index: the pages that the live search
needs were pushed out of memory, and searches took 255 ms instead of 9 (2026-12-25). So the workflow
`offline-search.yml` makes them on a runner, from the release of a generation:

```bash
gh workflow run offline-search.yml -f generation=data-…
```

It cuts all regions, asks Wikipedia for the texts that are missing, adds them, and publishes the files as
the release `offline-data-…` with `offline-search.json`: the index they belong to, and each file's size and
SHA-256. The step `offline` takes the files of the generation whose search index is live from there
(`OFFLINE_SEARCH` in `build-offline.sh`), one region at a time, and lists each region when its files are
complete. Start the workflow for the release `data-…` that brings the search index, as soon as it is there
(it only needs the part `search`: a release of that part alone will do, and the map and the graph can be of
another one); all other steps can go ahead meanwhile. The step stops before it changes anything when the
files aren't there, or belong to another search index than the live one.

- **Not before 25 January 2027 with a graph that has speeds from the limits**: the step then stops, the phones keep the regions of the
  graph before, and the update stays open: the timer goes on with it instead of starting the next one. From that day on
  put `OFFLINE_LIMIT_SPEEDS=1` into `region-update.env` and run `scripts/data/region-update.sh offline`
  ([why](../scripts/data/valhalla-build/README.md#what-speed-limitspatch-does)). The server's checkout must have this check before it
  fetches the first such graph: deploy first, then update the data.
- **After going back to an older generation** with its search index: `GENERATION=data-<the older one> scripts/data/region-update.sh wait offline`.
- **Without the workflow**: `OFFLINE_SEARCH= scripts/data/region-update.sh offline` cuts them on the box, as before,
  each cut with at most 2 GB of memory (`CUT_MEMORY`). It takes hours. How much it slows the live search
  down with that limit isn't measured.
- **`build-offline.sh` by itself**, or through `monthly-update.sh`, wants `OFFLINE_SEARCH` set on a box with
  CI's images: to the address of a release, or empty.

- **Wikipedia's texts** are kept in the release `offline-wiki-texts`, one file that each run replaces.
  One job after the other asks, one request at a time, and stops before its six hours are over; what
  is missing after three jobs (~16 h) is asked for by the next run. Texts older than 90 days are asked for
  anew in the time that is left, without holding up the regions. Nothing is published before all texts are
  there, so that phones load a region once. When Wikipedia keeps refusing, the run stops and keeps what
  it got. Their search dumps are no way around it: of 11,069 Danish texts 11 % were missing there or
  different, and the eleven languages are 105 GB.
- **Which article belongs to an item** comes from Wikidata's public dump of that table (1.9 GB, new each
  month), not from its API: Wikidata lags for hours on some days, asks such jobs to wait then, and in the
  first run ten of 120 regions took five hours. The API is asked for the few others: items newer than the
  dump, and newer answers that lack a language wanted now.
  Against 765,583 of the API's own answers (dump of 4 December, compared on the 26th): 99.8 % the same, 0.24 % of
  the links missing. Those come with a later dump.
- **Releases**: the workflow keeps the newest three `offline-data-…` and deletes older ones, never
  a `data-…`.

##### Files for the engine on the device

The part `packs` has the roads and the routes by car for [the engine on the device](#the-engines-packs). No app reads them yet, so
a release only has them when somebody asks for them. For all of Europe that is 4.6 GB, about three and a half hours of a runner next to the
others, and 10 GB of its memory. A release of this part alone goes into service without the rest of an update:

```bash
gh workflow run region-data.yml -f generation=data-<name> -f parts=packs
GENERATION=data-<name> scripts/data/region-update.sh wait packs    # on the box, once it is published
```

Not while an update is under way: the second line would forget that one. Interrupted? Run it again without a step. The release counts as one of the newest three. To have the files in every monthly update, put
`REGION_UPDATE_PARTS="layers routing search packs"` into `region-update.env`. After the stop for the new graph the steps are then `basemap offline packs`.

**Setup** (once, as `owm` on the box):

1. A fine-grained token (GitHub → Settings → Developer settings → Fine-grained tokens) for this
   repository only, with the one permission "Actions: Read and write" and an expiry date you
   put in your calendar. The one from the [transit imports](#transit-imports-from-github-actions)
   (step 6) has exactly that and works here too. In `~/.config/openwebmap/region-update.env`:

   ```
   REGION_UPDATE_TOKEN=github_pat_…
   ```

2. `scripts/data/install-region-timer.sh` (a systemd user unit; needs `python3`, `zstd` and
   `curl`, which the box has).
3. The first run by hand, in the evening: `systemctl --user start --no-block owm-region-update`.
   Follow it with `journalctl --user -fu owm-region-update`. The run on GitHub is in the
   repository's Actions tab.
4. When that went well: `scripts/data/install-region-timer.sh enable` runs it on the 3rd of
   every month. Leave this out to start each update yourself.

The checkout on the box must know the countries (`regions.sh`): deploy first, then update.

**Before each update: make room,** also when the timer starts it. The update itself keeps no copies, but a switch
by hand does: `data/keep` ([step 0](rollout-europe.md#step-0-keep-a-way-back)) becomes as large as the data that was live before.
Once the new data has proven itself for some days, delete it (not while it is the only copy from before 2026-12-23), and
look at the disk:

```bash
rm -rf data/keep
df -h data    # 48 countries need 70 GB free with a plain graph (estimate; the table below)
```

With less, the update stops at the part that doesn't fit, before its download: this part and the later ones stay
as they were, those swapped in before it are new ([what each step needs](#disk-during-an-update)).

A copy of links (`cp -al`) of the live graph in `data/keep` holds the previous graph on the disk after its step: then the
basemap has no room. The graph needs no such copy, the update keeps the previous one itself (next paragraph).

**The update stops once, for you.** After the step `graph` the new routing graph is live and the previous one waits in
`data/valhalla-previous`. A run without a step then ends with exit code 10. Look at routes and load for some hours, then one of:

```bash
scripts/data/region-update.sh basemap offline   # goes on: deletes the previous graph, then downloads the basemap
scripts/data/region-update.sh graph-back        # back to the previous graph, no download
```

`basemap` deletes the previous graph only when Valhalla answers a route on the new one, everything the download needs is there,
and the basemap fits after the deletion. It says what it deletes and how much that frees. `DROP_PREVIOUS_GRAPH=1` in the settings file: a run doesn't stop
(for the timer).

From the graph's swap to the basemap's, the new graph and the old map are live together. Nothing reads both by id: the apps draw
routes, traffic and junctions by their coordinates, live traffic and rental walks follow the graph's build, the shields come with
the basemap, and the offline regions read their own copies until the step `offline`. A road that is new in OSM can be in a route before the map shows it.

**Interrupted?** Start the unit again: finished parts are kept, the one it was at is downloaded
again unless it was complete, and a swap that was cut before its health check is taken back and
done again. Do it soon after a reboot, the timer doesn't by itself: a cut in the middle of the
graph's swap can leave Valhalla stopped until then. When the run on GitHub failed for good
(after two restarts of its failed jobs), the update stops and the next start begins a new run.

**Back to the previous data.** While a part's health check runs, `swap-staged.sh` goes back by
itself. The graph: `region-update.sh graph-back`, until the step `basemap`. Later, fetch the release before (they are at
`/releases` on GitHub, the newest three), all of it or named steps:

```bash
GENERATION=data-20261203-2004 ALLOW_SHRINK=1 scripts/data/region-update.sh
GENERATION=data-20261203-2004 scripts/data/region-update.sh wait graph   # only the routing graph
```

Afterwards the next run without a step would go on with that older release. To begin a new update instead,
forget it: `rm data/jobs/region-update/current`, then a run without a step. (After `graph-back` a run without a step refuses by itself.) The graph you left is still in
`data/valhalla-previous` then: delete it first when you don't want it any more (`scripts/data/packed-files.sh drop
data/valhalla-previous`), or the new update stops at its step `graph`.

The graph alone needs the free disk of its row in the table below, because the graph you leave stays until the end. The previous basemap isn't in a release. Until the step `offline` has
listed the last new region, it is still on the disk as the older `data/tiles/offline/.sources/map.*.pmtiles`.

**What the token can do**: start, cancel and delete this repository's workflow runs and
caches and turn workflows off. No code, no secrets. The run it starts is main's workflow.
Whoever can push to `main` decides what the box fetches, as with its service images. The
release jobs run with write access to the repository's contents, on files the other jobs made;
those jobs can only read.

**GitHub's limits and terms** (docs.github.com, read on 2026-12-23):

| | Limit | What we use |
|---|---|---|
| [Release files](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) | "Each file included in a release must be under 2 GiB." "Up to 1000 release assets may be associated with a single release." "There is no limit on the total size of a release, nor bandwidth usage." | chunks of 1.9 GB |
| [Jobs](https://docs.github.com/en/actions/reference/limits) | "Each job in a workflow can run for up to 6 hours of execution time." 20 jobs at once for the account, CI included | at most 4 at once (`max-parallel`); Belgium and Luxembourg: 64 job minutes, the longest job 19 min. The layers of all of Europe: 4.5 job hours, the longest job 40 min, 5.5 GB of RAM at most (routing and search come on top) |
| Runner | 4 vCPU, 16 GB of RAM; "Use of the standard GitHub-hosted runners is free and unlimited on public repositories." | the same |

**A risk, accepted by the owner on 2026-12-23.** The
[terms for Actions](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions)
don't clearly allow this, nor the daily timetable import. They rule out "any activity that
places a burden on our servers, where that burden is disproportionate to the benefits provided
to users (for example, don't use Actions as a content delivery network or as part of a
serverless application)" and "any other activity unrelated to the production, testing,
deployment, or publication of the software project associated with the repository". And they
say: "You may only access and use GitHub Actions to develop and test your application(s)."
Building the data this project publishes with its own scripts, once a month, and fetching it
once can be read as production and deployment of the project. GitHub may read it otherwise,
and names the consequences: "termination of jobs, restrictions in your ability to use GitHub
Actions, disabling of repositories …, or in some cases, suspension or termination of your
GitHub account". For release files, the
[acceptable use policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies#9-excessive-service-use)
allow it to "throttle your file hosting, or otherwise limit your activity" when usage is
"significantly excessive in relation to other users of similar features".

Limit downloads to one server once a month. For a smaller region with enough disk space,
`monthly-update.sh` works without GitHub Actions. To be sure, ask GitHub's
support before a run for all of Europe.

**Geofabrik refuses some runners.** A part of GitHub's x86 runners is on AWS (`Region: us-west-2`
in the log's "Set up job"), and Geofabrik refuses every connection from there (9 of 9 jobs on
2026-12-23, none on Azure). So everything that asks Geofabrik (`plan`, `extracts`) runs on arm64 runners, which were all on Azure so far. If that changes, such a
job ends within a minute, and `region-update.sh` starts it again, twice at most.

##### Disk during an update

Every part exists twice only from its download to its swap, and `region-update.sh` checks the
space before each (`DISK_MARGIN_GB=10` stays free). `region-update.sh disk` prints it for the
generation under way.

| Step | Downloaded before the swap | Seven countries | Europe _(estimate)_ |
|---|---|---|---|
| `search` | the index | 4 GB | 20 GB, measured |
| `layers` | our layers | 1 GB | 4 GB, measured (3.8 GB) |
| `terrain` | every 90 days (whole and coarsened for a while) | 4 GB | 32 GB |
| `graph` | the graph with its [lower bounds](#long-routes), [packed on arrival](#packed-data-files), its traffic archive and two chunks of the download | 10 GB (measured) | 38 GB (measured), ~40.5 with the trucks' bounds _(estimate)_ |
| the same with `PACK_GRAPH=0` | the graph and its bounds plain | 19 GB | 60 GB (measured), 64 with the trucks' bounds (3.9 GB, measured) |
| the same on a host that can't pack a download | the graph and its bounds plain, then their image next to them | 22 GB | 85 GB, ~91 with the trucks' bounds _(estimate)_ (without that room they stay plain) |
| `basemap` | basemap ([slimmed while it downloads](#the-tiles-phase)), overview and shields; the previous graph is deleted before | 11 GB | 39 GB |
| `offline` | the packed routing tiles, then one region at a time: its old search file goes when the new one is listed | 4 GB | 15 GB |

(Seven countries: the box on 2026-12-23. Europe: the sizes in
[rollout-europe.md](rollout-europe.md#3-what-fits-on-the-server).)

Until December 2026 the graph arrived next to the new basemap, which took 39 GB more. Now the peak is in `graph` with a plain graph, and in `offline`: the Android app's offline
regions are recipes that read the basemap they were made from through a hard link, so the previous one (38 GB) stays until `offline` has
listed all the new regions. (A run that is cut leaves some regions new and the others as they were; both work, the next run builds
them all.) Taken all at once, as `remote-build.sh` stages them, the disk would hold ~330 GB.
The sum, part by part, and what to leave out if it gets too tight:
[rollout-europe.md](rollout-europe.md#3-what-fits-on-the-server).

#### Packed data files

The routing graph and the timetables are large files that Valhalla and MOTIS map into memory.
They pack well, but ext4 can't compress. A Debian 13 host can keep them packed all the same
([ADR 0022](decisions/0022-packed-data-files.md)): in an EROFS image, a read-only file system in
one file, whose parts the kernel unpacks when they are read. The graph then takes 43 % of its
size (3.6 instead of 8.4 GB), the timetables 24 % (0.54 instead of 2.25 GB).

Set it up once, as root, in the serving checkout:

```bash
ssh root@<server> 'cd /home/owm/openwebmap && scripts/setup-packed-files.sh'
```

It installs `erofs-utils`, `fuse3` and `python3-fusepy`, a small helper that may only mount and unmount these images, a `sudo`
rule for it, and `owm-packed-files.service`, which mounts them at boot before Docker starts. From
then on the swaps pack what they are about to put into service (`scripts/data/packed-files.sh`):

- **What it looks like**: `data/valhalla/packed.erofs` is mounted on `data/valhalla/packed`, and
  `valhalla_tiles.tar` is a link to `packed/valhalla_tiles.tar`. The same in `data/transit/live`
  for the `*.bin` files. The containers need no change.
- **When**: before anything is stopped. Packing takes one core at low priority and 24 MB of memory:
  2.5 min for the timetables, ~12 min for the graph. It needs the unpacked size free on the disk
  for that time.
- **The monthly graph from GitHub** (`region-update.sh`) is packed while it downloads, with its lower bounds:
  the plain files never lie on the disk (`scripts/data/pack-stream.py`). Every file is then read back from the mounted
  image and compared with the checksum in the release. A run that is cut downloads and packs the graph
  again. If the packing itself fails, or the image is wrong, the update stops, the live graph stays, and the next run
  takes the graph plain. Set up before 2026-12-24? Run `setup-packed-files.sh` once more: it adds `fuse3` and `python3-fusepy`.
  Until then the log says `can't be packed while it downloads here`, and the graph arrives plain, as before.
- **If something fails**, the plain files stay and the swap goes on with them (`WARNING: … stays
  unpacked` in its log). A plain file only goes once its mounted copy was compared with it byte for
  byte. A host that isn't set up keeps plain files.
- **Choose per data set** in `infra/.env`: `PACK_GRAPH=0` or `PACK_TIMETABLES=0` keeps that one plain
  from the next swap on (`unpack`, below, for the live files). Packed costs no speed as long as the
  pages in use fit in the service's memory limit. If they don't, plain files are faster: MOTIS with half
  the memory it needs took 1.5 times as long packed, Valhalla 15 % longer
  ([measurements](research/2026-12-packed-data-files.md)). So with the timetables of many countries
  and a tight limit for MOTIS, raise the limit or set `PACK_TIMETABLES=0`, if the disk has room for them
  (4 times the size). Too tight means that `workingset_refault_file` in the container's
  `memory.stat` keeps growing.
- **After a reboot** the service mounts them. If Valhalla or MOTIS don't find their files, look at
  `systemctl status owm-packed-files` and `findmnt -t erofs`.
- **Delete such a folder** with `scripts/data/packed-files.sh drop <dir>`. `rm -rf` stops at the
  mounted part.
- **Plain files again**: `scripts/data/packed-files.sh unpack data/valhalla data/transit/live`, then
  restart Valhalla, MOTIS and the traffic service. Do this before going back to a version from
  before 2026-12-23, whose swaps can't delete a folder with a mount in it. Without
  a kernel that mounts it: `fsck.erofs --extract=<new dir> packed.erofs`.

`traffic.tar` stays a plain file, because live speeds are written into it. It is nearly all zeros,
so the swap turns those into holes: 222 of 765 MB remain on the disk. That needs no setup.

#### Using less disk during the update

Updates run in parallel by default. Preview a serial run on the build machine with
read-only checks on the box. Remove `DRY_RUN=1` to run it.

```bash
UPDATE_SERIAL=1 SEARCH_KEEP_DUMPS=0 BUILD_ENV='OSM_KEEP_EXTRACTS=0' \
  STEPS='download tiles terrain overture worship facilities search routing overlays venues' \
  OFFLINE_SEARCH= DRY_RUN=1 scripts/data/monthly-update.sh owm@maps.example.org
```

- `UPDATE_SERIAL=1` runs one step at a time. Here the builder finishes first. The box
  receives and verifies the Overture places, facilities and church names in `places`, imports search,
  downloads tiles and receives the rest. A failed `overture`, `facilities` or `worship` step stops the
  update. Leave it out of `STEPS` to go on with its last result. Include `venues` for
  fresh outlines at geocoder restart.
- The cleanup switches release new country extracts in `data/osm/.merge` after merging
  and new Photon dumps in `data/photon/.import` after a checked import on the box.
  Failures keep the inputs for retry. Existing caches stay. Downloads and merged file
  must still fit together. A fallback mirror may have a different snapshot date.
  Older cached extracts are refreshed once. Retry later if dates still differ.
  Missing dates give a warning.
- Serial uploads of map layers wait in `data/tiles/.upload`. The swap waits for a running
  offline build and checks the requested stages and routing extract list. When updating
  search, keep the geocoder running so the swap can check it before publishing the map.
  Rollback is per service. A later routing failure leaves the new map in place.
  The update stops before building offline regions on any failure.
- To resume this example after a successful build, repeat the same settings with
  `scripts/data/remote-build.sh local owm@maps.example.org places search tiles fetch swap`.
  After a successful swap run `OFFLINE_SEARCH= scripts/data/monthly-update.sh owm@maps.example.org offline`.
  Only a matching detached job can be followed. Wait for a different job to finish
  before retrying.

#### Update schedule

When: the data is from Geofabrik's daily extracts, so any day works; the monitor's
reminder comes at 35 days. The box's data before the first run: map and routing graph
2026-11-20, search index 2026-11-26, offline regions 2026-12-01.

| Data | How often | How |
|---|---|---|
| Traffic | continuous | traffic service |
| Basemap, terrain, overlays | monthly | `scripts/data/download.sh tiles`, `download-terrain.sh` (with `remote-build.sh` on the serve host itself: [the tiles phase](#the-tiles-phase)), `build-overture.sh` (the Overture places OSM lacks, for the overlays and search: [overture-places.md](data-sources/overture-places.md)), `build-worship-names.sh` (names for churches without one: [worship-names.md](data-sources/worship-names.md)), `build-overlays.sh`, `build-transit-lines.sh` (they need the OSM extract) |
| Venue outlines ("At this place" on the card) | with the OSM extract | `scripts/data/build-venues.sh` (~4 min, `data/geocoder/venues.geojsonl`, restarts the geocoder; without it the cards just have no such section, and trips to an airport go to the middle of its area; the transit service reads the file too and takes a new one by itself). A box without `region.osm.pbf` (the first copy above left it out) gets the file by rsync from a dev machine, or runs `scripts/data/download.sh osm` first |
| Search index | monthly | the search import script (atomic swap), after `scripts/data/build-facilities.sh` for [Nearby](research/2026-12-nearby-facilities.md) and `scripts/data/download-addresses.sh` for the register house numbers (`update-region.sh` runs all three; with `remote-build.sh` on the serve host itself: [the search phase](#the-search-phase)) |
| Routing graph | monthly | `scripts/data/download.sh osm && scripts/data/build-routing.sh` (builds next to the live graph, then swaps and restarts Valhalla and the traffic container, whose bind mount would otherwise keep the old directory; the traffic service then re-matches its feeds against the new graph by itself) |
| Public transport | **daily** | Dutch delays need that day's timetable (OpenOV renumbers its trips every night), and an import covers 60 days: `scripts/data/refresh-transit.sh` (downloads what changed, imports only then), on GitHub Actions with `TRANSIT_REFRESH=upload`, else on the box: `scripts/data/install-transit-timer.sh` (see below) |
| Offline regions of the Android app | after every new map or routing graph | `scripts/data/build-offline.sh` on the serving box, after the swap: it needs `data/tiles/basemap.pmtiles` and `data/valhalla/valhalla_tiles.tar` (what `remote-build.sh` brings over). The basemap has to be on the file system of `data/tiles/offline`: the map and routing files are recipes, which read the map through a hard link in `data/tiles/offline/.sources` and the routing tiles from a packed copy there. The places service serves them (deploy it before these scripts: one from before 2026-12-23 offers no route corridors; [ADR 0018](decisions/0018-offline-regions-as-recipes.md); `OFFLINE_FILES=1` writes copies instead: run it that way before going back to a version from before the recipes, whose gateway answers 404 for them), plus the regions' search files from a release (`OFFLINE_SEARCH`, [above](#offline-search-files)). Or, with `OFFLINE_SEARCH=`, Docker (the geocoder's image cuts each region's search index from `data/geocoder/index`) and outgoing requests to Wikidata and Wikipedia for the places' texts (cached in `data/offline-wiki/`; the first run takes hours, set `WIKI_USER_AGENT` to a contact of yours, `OFFLINE_WIKI=cached` takes only the cached ones, `OFFLINE_WIKI=0` leaves them out; `SEARCH_ONLY=1` only adds a search index to the listed builds that have none, `PACK_ONLY=1` only the packed routing tiles the app downloads, [android.md](android.md#packed-routing-tiles)) ([android.md](android.md#offline)) |

**The daily transit refresh** has two modes, chosen with `TRANSIT_REFRESH` in `infra/.env`.
`install-transit-timer.sh` reads it and writes it into the service, so the service and what
starts it always agree: run it again after a change.

- `upload`: a GitHub Actions run imports and uploads the result, the box only checks and
  swaps it ([below](#transit-imports-from-github-actions)). The import's ~9 GB peak is then no
  longer the box's.
- `import` (the default, and the fallback): the box downloads and imports itself.

In both, the swap is the same (`swap-staged.sh`, with its health check and rollback), and
the box's `owm-transit-refresh` service reports each run to the monitor.

**Importing on the box** (`import`): `scripts/data/install-transit-timer.sh`
as the user that runs the stack installs a systemd user timer (05:00 UTC, after OpenOV's
nightly upload; `remove` takes it out again). A user timer needs lingering on a server nobody
logs in to: `sudo loginctl enable-linger <user>`. Log: `journalctl --user -u
owm-transit-refresh`. The import itself peaked at 7.8–8.5 GB (four runs on 2026-12-04; container limit
`TRANSIT_IMPORT_MEM=11g` plus up to 12 GB swap) next to the running stack on a 32 GB machine;
on the 16 GB box (openwebmap.org, no swap; measured 2026-12-05 with every service running)
it peaked at 8.4 GB in 3 min, with 2.1 GB still available at the lowest point, and was
killed at a 6 GB limit. Those numbers are from zipped feeds: imported from unpacked
folders with only the trips of the imported days (since 2026-12-10), the same import needed
4.6 GB of heap and finished at a 5 GB limit; with the Swiss timetable (2026-12-11) 5.2 GB of
heap, at a peak of 5.9 GB ([data-sources/transit.md#import-memory](data-sources/transit.md#import-memory)).
The timer there runs with `TRANSIT_IMPORT_MEM=9g` (drop-in
`~/.config/systemd/user/owm-transit-refresh.service.d/memory.conf`): an import that needs
more is killed in its own container, and the live data stays as it was. Each import restarts `motis` and `transit`
(a few seconds, then a minute or two without Dutch delays while the transit service fetches
the realtime feeds again). It swaps like `remote-build.sh` does (`swap-staged.sh`: a plan
through the gateway, else the previous data back), from its own staging directory
(`data/transit/live.local`): a build fetched into `live.next` waits for its own swap. Both
take `data/transit/.lock`, so they don't swap at the same time. A fetch that copies new
feed files in while the timer imports is harmless: the import records the feed files before
it reads them, so the next refresh sees they differ and imports again. The check is a Berlin Hbf → Potsdam Hbf
plan through the gateway (`127.0.0.1:8080`, so the gateway, Valhalla and the transit service
must run; another region: `HEALTH_FROM`/`HEALTH_TO`, lat,lon), within `HEALTH_TIMEOUT`
(600 s). Only running containers are restarted; with the `transit` container stopped,
MOTIS is checked alone (its stops around the start). If the check fails, the new data stays
in `data/transit/live.failed` (removed by the next good swap) and the refresh exits with an
error (`journalctl --user -u owm-transit-refresh`). If even the previous data didn't pass
after the rollback (gateway or Valhalla down), `data/transit/live.restore` names the
services to restart: every later run restarts those of them that run and checks again, and
reports an error while that fails or while one of them doesn't run (stopped on purpose, or
failed to start: it can't tell, and doesn't start it); the next refresh imports anyway, and
a good swap of new data ends it. Once the services work again you can also delete the file
by hand. An interrupted first swap (no previous data) is checked by the next run, not taken
as it is.

#### Transit imports from GitHub Actions

`.github/workflows/transit-import.yml` runs daily at 05:05 UTC, after OpenOV's nightly
timetable and after the monitor's 05:00 slot (a run before it would count for the day
before, and the check would alert at 07:00), with two backups at 05:35 and 06:05. GitHub
starts schedules late under load, and sometimes not at all: on 2026-12-11 and 2026-12-12 it
started none of the six, though the workflow was active on the default branch, and one at
21:53 UTC that matches no cron (no incident on githubstatus.com; others report the same
since 2026-01: community discussion 185355). From 2026-12-12 to 2026-12-14 it started all
of them, but 14 to 20 hours late (19:51 to 01:24 UTC), so the monitor alerted every morning.
So the box starts the workflow itself at the
same times: `owm-transit-dispatch.timer` runs `scripts/data/dispatch-transit-import.sh`,
which asks GitHub's API for a `workflow_dispatch` run on `main` with `if_due` (setup step 6).
Every scheduled or dispatched run's first job (`due`) asks GitHub's API whether a run
uploaded since the last 05:00 UTC (`scripts/data/transit-uploaded-since.sh`, by the step "Upload to the
box"; a run after midnight UTC asks about the day before's) and imports only if none did; one at a time (the workflow's concurrency group), so a
later run asks once the run before it has finished. Two runs started at the same time (the
box's and a schedule) thus upload once. GitHub also turns schedules off in a public
repository after 60 days without activity (the box's dispatch doesn't depend on them); the
monitor's grace (until 07:00 UTC) is what catches a day without an upload, for instance
once the dispatch token has expired (`journalctl --user -u owm-transit-dispatch`: HTTP 401). On a runner (2026-12-09, nothing cached): downloads 51 s, import
1.5 min with an 8.2 GB peak (zipped feeds, page cache included), 84 GB of disk free (more than the 14 GB GitHub promises); the whole run ~3.5 min.

Before that the box can load the few timetables whose publishers don't answer GitHub's runners, and pass them on to the import
([data-sources/transit.md](data-sources/transit.md#feeds)). That is optional and off: `scripts/data/install-transit-timer.sh fetch` switches it on
(daily at 04:40 UTC, `journalctl --user -u owm-transit-fetch`), `systemctl --user start owm-transit-fetch` runs it at once.

1. It restores the last good file of every feed from the **draft release** `transit-feeds`
   (`transit-store.py`), with the publishers' file times and ETags, so `download-transit.sh`
   asks only for newer files: DELFI's 636 MB come again only when DELFI publishes a new file,
   OpenOV's ~270 MB daily. After the upload the run stores what changed. A release has no
   limit on its total size and doesn't expire. The Actions cache, used until December 2026,
   has 10 GB for the whole repository, and the Android jobs' Gradle caches pushed the feeds
   out on 2026-12-11. A draft is visible only to people who can write to the repository, so
   the feeds aren't republished: **don't publish it**. If it is deleted, the next run downloads
   every feed again. A trial of a pull request or a branch only reads it
   ([below](#updating-data)). Which files are accepted, what happens to a feed that breaks the import and
   when a run fails: [data-sources/transit.md#feeds](data-sources/transit.md#feeds).
2. `import-transit.sh build` with the [GTFS ticketing fix](data-sources/transit.md#import).
   Before downloading feeds, the runner restores the MOTIS image from the Actions cache
   (keyed by `build-transit-motis.sh` and the patches) or builds it on a miss. A cold build
   can delay the morning refresh (35 min to compile locally with four parallel jobs, plus
   dependency downloads). Every run checks ticket links and the walks between stops on tiny
   local feeds. Only an image that passes gets cached. After importing the real feeds, the
   runner checks the addresses in the result with the box's own `refresh-transit.sh check`,
   so a change the box would refuse fails its pull request. With hundreds of feeds the runner's
   disk is too small for their text: `scripts/ci/runner-disk.sh` then makes room first
   ([data-sources/transit.md](data-sources/transit.md#import-memory)).
3. `upload-transit.sh` rsyncs `data/transit/build/data` into the box's
   `data/transit/upload/data`, compressed (0.40 GB of 2.27 on 2026-12-23), then
   `manifest.sha256` (every file's SHA-256). The box deletes the upload once it is live: until
   2026-12 it kept it as rsync's basis, which took 2.2 GB there and still sent 0.86 GB a day
   (OpenOV renumbers its trips every night). A feed that failed is in the import with its older
   file, so one publisher's outage doesn't hold the other countries back. When somebody should
   look (a watched feed too old or running out, many failures at once, realtime that names trips of a feed
   marked as if it named none), the import names the feeds in
   `.stale-feeds`, and the run fails after the upload.
4. After the upload it asks the box's own Valhalla (the public `/api/route`) for the
   [walks between stops](data-sources/transit.md#walks-between-stops) this import lacked, two
   requests at a time for at most 15 min, and stores the list for the next import in the same draft
   release (`walks-<time>.<number of walks>.<content>.txt.gz`, the last two). At some 25,000 walks
   a day it takes weeks to collect them all
   ([how long](data-sources/transit.md#walks-between-stops)), then seconds a day. A rate limit on `/api/route` ([below](#protecting-the-free-service))
   ends the day's round early: leave out requests with the user agent
   `OpenWebMap-data-scripts` until it is done. An unreachable box only skips a day. If the list is missing, can't
   be read or has lost more than a tenth of its walks, the timetable is uploaded all the same, but
   the run's summary says so and the run fails at its end. A much shorter list never replaces the
   stored one. Runs on main only, not for pull requests: they only read the list.

On the box, `owm-transit-upload.path` starts `owm-transit-refresh` when a manifest is waiting
(also after a reboot). The refresh takes the manifest out of the upload directory, copies the
data to `data/transit/upload.partial`, accepts it (as `live.upload`) only if the copy holds exactly the files the
manifest lists with those contents (regular files only), and only if its MOTIS config and
feed lists name no address that the box's own `transit-feeds.jsonl` doesn't list (or the
transit service's realtime relay), and only if it is newer than the live data; then it
swaps it in like its own import. The copy (4 GB with France; a full copy on the box's ext4, no reflinks) is what makes a new upload arriving meanwhile
harmless. In this mode the box doesn't import: a day without an upload is a day without a run, and
the refresh check on healthchecks.io (cron `0 5 * * *`, grace 2 h) alerts. So do a failed
import (the workflow fails and uploads nothing), a rejected upload and a failed swap (the
run exits with an error); yesterday's data stays live in each case. An upload whose
`.stale-feeds` names feeds is swapped in, and then the run exits with an error that names
them, like an import on the box: the other countries are fresh, and the monitor alerts all the
same. The import's report on single feeds is in the box's log too, and so in the monitor's. A pull request that changes
the import scripts runs the import too, without the upload,
once it has the `ready-to-merge` label. So does a run from the Actions tab on a branch. Such a trial takes the timetables
from the store of the daily import and asks only the publishers of feeds that main doesn't have or that aren't in the store yet: some
ten trials that loaded every feed on 2026-12-26 ended with Serbia's portal refusing us. The daily import also notes who gave it no file
(no connection, or an answer like 403, 404 or 500), and for a day no trial asks there again, unless its branch changes that feed's line in
`transit-feeds.jsonl`, or you tick "ask again" when you start it from the Actions tab. A trial only reads the store: `transit-store.py`
stops at any request that would change it, and it is main's copy of that script that runs, since the token could write (a draft can't be read
with less). **So a change of `transit-store.py` is tried by its unit tests and not by its pull request's trial.** If a branch's scripts need the
files as only its own copy would restore them (`FORMAT` in that script), its trial stops and says so: bring that change into main first. The trial's summary begins with the feeds it asks for. A green trial says nothing about whether the other
publishers answer, nor whether a feed newly marked `rt_trips: false` really names no trips (the daily import looks). Apart from the feeds it asks for
the Swiss occupancy forecast, once. The trial of a fork's pull request can't read the store and stops. A run from the Actions tab
(`workflow_dispatch`) on main uploads as well.

**The import runs main's scripts, the box checks with its own checkout.** A merged change to
the feeds or to `import-transit.sh` goes live the next morning, whether or not it has been
deployed. The box checks only where it would connect to: a new timetable alone goes live, but
new realtime feeds are refused until the box's checkout lists them: deploy first. A refused upload
changes nothing, the box keeps the old timetables. The shared vehicles' feed lists the box writes from
its own `sharing-feeds.jsonl`, whatever the upload says: a change of that list needs a deploy, in
any order, and goes live with the next import after it. A change that needs a newer service image (like the
[realtime relay](#updating-data) did) must be deployed before it is merged. The workflow's
`MOTIS_IMAGE` and `build-transit-motis.sh`'s image are the same version: change both.
A hand run of `refresh-transit.sh` on the box takes the mode from `infra/.env`; in upload mode
it swaps in a waiting upload (`systemctl --user start owm-transit-refresh` does the same), and
fails without one, so that it can't count as the day's run for the monitor.

**Setup** (once; the workflow's schedule stays off until `TRANSIT_UPLOAD_TARGET` is set):

1. A key only for this, made on your machine: `ssh-keygen -t ed25519 -N '' -C
   owm-transit-upload -f owm-transit-upload`.
2. On the box, as `owm` (rsync ≥ 3.5.0 there: its `rrsync` has the restricted-directory
   fixes; the box has 3.5.0): `mkdir -p ~/openwebmap/data/transit/upload` and this line in
   `~/.ssh/authorized_keys`:

   ```
   restrict,command="rrsync -wo -munge /home/owm/openwebmap/data/transit/upload" ssh-ed25519 AAAA… owm-transit-upload
   ```

3. In the repository's settings: an environment `transit-upload` whose deployment branches
   are only `main` (if it exists already, e.g. GitHub made it at an earlier run, set that
   before adding the secret), with the secret `TRANSIT_UPLOAD_KEY` (the private key); repository
   variables `TRANSIT_UPLOAD_TARGET=owm@62.83.174.116` and `TRANSIT_UPLOAD_KNOWN_HOSTS` (the
   box's host key as a known_hosts line: `ssh-keyscan -t ed25519 62.83.174.116`, compared with
   `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the box). Delete the private key
   file afterwards.
4. Switch: `TRANSIT_REFRESH=upload` in `infra/.env`, then `scripts/data/install-transit-timer.sh`
   (enables the path unit, disables the timer, sets the mode in the service).
5. Right away (an upload older than the box's next own import would be refused): run the
   workflow once from the Actions tab, check that it passed, and look at the box:
   `journalctl --user -u owm-transit-refresh` there shows the upload checked and swapped.
   `data/transit/build` (4 GB) and the feeds are only needed for the fallback.
6. The box's start of the daily run (GitHub's schedule alone isn't reliable): a fine-grained
   token (GitHub → Settings → Developer settings → Fine-grained tokens) with access to this
   repository only and the one permission "Actions: Read and write", with an expiry date you
   put in your calendar. On the box, as `owm`, in `~/.config/openwebmap/transit-dispatch.env`
   (mode 600): `TRANSIT_DISPATCH_TOKEN=github_pat_…`, then `install-transit-timer.sh` again
   (enables `owm-transit-dispatch.timer`). Test it outside the schedule times with
   `systemctl --user start owm-transit-dispatch` and look at the run in the Actions tab: with
   today's upload done, its job `due` says "nothing to do". The token can start, cancel and
   delete this repository's workflow runs and caches and turn workflows off, nothing else
   (no code, no secrets); the run it starts is main's workflow, with main's scripts.
   Revoking it: delete it on GitHub (the dispatch then fails with HTTP 401).

Back to importing on the box: `TRANSIT_REFRESH=import` (or remove the line) and
`install-transit-timer.sh` again (disables the dispatch timer too), and disable the workflow in the Actions tab (or delete
`TRANSIT_UPLOAD_TARGET`), or it keeps downloading OpenOV's feed a second time each day. Its
first import starts from the box's own, older feed files (downloads what changed) and redoes
every step once.

**What the key can do.** `restrict` turns off the shell, port forwarding and agent
forwarding; `rrsync -wo` only lets rsync write below `data/transit/upload` (no reading, no
path outside it). The box's other data, its checkout and `infra/.env` are out of reach. What
remains:

- Whoever has the key decides what MOTIS loads the next morning: a timetable with made-up
  departures, or a file crafted against MOTIS' reader (its binary files are trusted input,
  read without validation). The box's check only proves the upload is complete, not that it
  is honest; the health check only proves Berlin → Potsdam still works. MOTIS runs in its
  container as uid 1000 with the data mounted read-only: an exploit would run there, reach
  the internet and the other services on the compose network, but not the host's files.
- It can't choose where the box connects to: an upload whose MOTIS config names anything but
  the realtime relay, or whose list of realtime feeds names one the box doesn't list, is refused
  (that config is plain `key: value` lines, so an address can't hide in YAML syntax). The
  shared vehicles' addresses, headers and credits are never taken from an upload.
- Each accepted upload restarts `motis` and `transit` (a few seconds without transit plans),
  so the key holder also decides how often that happens.
- It can fill the disk (rsync has no quota): the monitor's disk check fails from 85 %.
- The key lives in GitHub. The environment gives it only to runs of the workflow on `main`;
  forks' pull requests never get secrets. The actions of that job are pinned to commits.
  Whoever can push to `main`, or take over the repository, can use it, but they could also
  change the service images the box runs (with a deploy that you start, though; the
  timetable swaps in by itself).
- Revoking it: delete the line in `authorized_keys`.

An alternative without a key to the box: the workflow keeps the result as an artifact and
the box pulls it with a read-only GitHub token, choosing only runs on `main`. Same trust in
GitHub, more code on the box (the API and the artifact's zip), and a token that expires.

**When the import outgrows the runner.** A public repository's standard Linux runner has
4 vCPU, 16 GB RAM and 14 GB of SSD (checked 2026-12-09; 84 GB were free); the import needs
5.2 GB of heap for DE + NL + LU + CH (4.7 GB without CH on 2026-12-11; 7.8 GB before the feeds were
unpacked into folders). With the swap the workflow sets up, all of Europe fits into
memory: 17.1 GB of heap, 13 min
([data-sources/transit.md](data-sources/transit.md#import-memory), measured 2026-12-23). The
disk is the next limit: 58 GB of unpacked feeds and 21 GB of results, with ~52 GB free. If it
is ever too much: run the same three steps
(`download-transit.sh`, `import-transit.sh build`, `upload-transit.sh`) on an hourly cloud
server (`hcloud-build-server.sh`; a few cents a day, an estimate) with the same
restricted key, or a larger GitHub runner (paid).

**Swap for the import only** (a stopgap, not needed with uploads): the import container may
already swap (`--memory-swap` is `TRANSIT_IMPORT_MEM` + 12 GB), and every service in
`compose.16gb.yml` has `memswap_limit = mem_limit`, so they never swap. The box just has no
swap. A swap file (e.g. 8 GB) would let an import above the limit finish slowly instead of
being killed, at the cost of the box's other processes (Docker, sshd) being allowed to swap.
Worth it only if the fallback has to carry a larger region.

**Upgrading a serve host to the realtime relay** (MOTIS fetches the GTFS-RT feeds from the
transit service, `data-sources/transit.md#realtime`): deploy the new `transit` image first,
then import. A MOTIS config from the new `import-transit.sh` next to an older `transit`
image has no realtime at all (MOTIS gets 404); the new image next to an older import works
as before (no `gtfsrt-feeds.json`: MOTIS fetches the feeds itself).

`scripts/data/update-region.sh` runs all of these (except transit, unless listed in `STEPS`,
and except the offline regions: they are optional, a search index per region and recipes
for the rest (ADR 0018), and built from
the finished map and graph, so run `build-offline.sh` on the serving box afterwards; it
writes a build's files and its record (`<id>.<build>.json`: name and box) first and
`regions.json` last, so the list never names files
that are not there yet. Phones with a region of the old graph keep using it until they
update),
in parallel where possible. It peaks at ~18 GB RAM (Valhalla build + geocoder import; ~25 GB
with Photon's import), so on a 16 GB serving box run it **on another machine**:

```bash
host=$(scripts/data/hcloud-build-server.sh create)   # optional; needs HCLOUD_TOKEN, HCLOUD_SSH_KEY
BUILD_KNOWN_HOSTS=$(scripts/data/hcloud-build-server.sh known-hosts) \
  scripts/data/remote-build.sh "owm@$host" owm@maps.example.org
scripts/data/hcloud-build-server.sh delete
```

`remote-build.sh` (default phases `push seed tiles search build fetch swap`, options in its header,
`DRY_RUN=1` prints everything it would do):

1. **push** copies this checkout to the build host: the files git would commit (tracked and
   untracked, not ignored), never `.env` files or `data/`.
2. **seed**: with `TILES_ON=build` the serve host gives the build host its terrain extract
   (kept for 90 days), so that it isn't downloaded again; and elevation tiles, if the serve
   host still has some. Since ADR 0017 the serve host needs none (the graph has its heights
   built in) and fetch no longer copies them there; a build host without them downloads
   them (~1 GB, ~9 min for DE + NL + BE + LU). Once ADR 0017 is deployed, the serve host's
   `data/valhalla-elevation` (2.4 GB) can be deleted; as long as it is there, seed still
   saves a fresh build host that download.
3. **tiles** (`TILES_ON=serve`, the default): the serve host downloads the basemap, the
   world overview and the terrain itself ([below](#the-tiles-phase)), detached, while the
   build runs; fetch waits for it.
4. **search** (`SEARCH_ON=serve`, the default): the serve host builds the search index
   itself ([below](#the-search-phase)), detached, while the build runs; swap waits for it.
5. **build** runs `update-region.sh` with `SWAP=0` on the build host, detached (`setsid
   nohup`, log in `data/jobs/`): a dropped ssh connection doesn't stop it, and running the
   phase again follows the running job.
6. **fetch**: the serve host **pulls** the results (detached as well). It first checks its
   free disk against the size of the results. Its own key (`~/.ssh/owm_build_pull`, created
   on first use) is added to the build host's `authorized_keys` as
   `restrict,command="rrsync <checkout>/data"`, so it can only rsync in that directory, and
   removed after the fetch; the build host's host key is pinned for it, read over your own
   connection. No agent forwarding, and the build host never gets access to the serve host.
   Directories arrive in `X.partial` and are renamed to the staged name (`X.next`,
   `valhalla-next`) only when complete; the tiles wait in `data/.incoming-tiles` (not served)
   and are renamed into `data/tiles` at the end in parallel mode. Only the selected
   steps' files are sent. On a tight disk the check credits staged directory files
   and serial tile uploads that rsync can skip by name, size and timestamp.
7. **swap** (`swap-staged.sh`, detached): the tiles of the tiles phase are renamed from
   `data/tiles/.next` into `data/tiles`; then the search index, the routing graph
   (`build-routing.sh swap`, which also applies `valhalla-limits.sh`) and the MOTIS data are
   renamed into place and their service restarted (a short restart each, as with the local
   swaps). The restarted service must answer a real query (search, a route, a transit plan)
   within `HEALTH_TIMEOUT`; only then is the previous version deleted (including
   `data/valhalla-old`). Otherwise the previous version is put back and restarted, and the
   new one is kept as `X.failed` / `data/valhalla-next`. A swap interrupted between its two
   renames is repaired on the next run.

If the upload failed before the swap, resume the update with the original steps and
settings. After a partial swap, check the logs and retry only the failed parts.
A missing stage could already be live.
If the graph is live and a parallel search import failed, use `STEPS=search` with
`search swap` on the same hosts. If only transit rolled back, use `STEPS=transit` with
`fetch swap`. If routing rolled back after a successful index swap, use `STEPS=routing`
with `swap` to retry the staged graph.

The build host needs Docker with compose, rsync (with `rrsync`, part of rsync ≥ 3.2.4),
python3 and Node ≥ 24.2, ~32 GB RAM and ~150 GB disk for DE, NL, BE and LU (AT, CH and LI add about a fifth); it must be
reachable from the serve host over ssh (except with `local`, below). With `TILES_ON=serve`
the serve host also needs python3, curl and `data/bin/pmtiles` (downloaded from GitHub if
missing). **Disk on the serve host:** live data ~35–50 GB
(Valhalla ~10, geocoder ~5.5, MOTIS ~2.1, tiles ~12, places caches up to ~4, feeds ~1, the
offline regions ~5: their search indexes and the packed graph, plus the previous map and packed
graph while the regions of before are still listed; Valhalla ~4.5 and MOTIS ~0.6 with
[packed data files](#packed-data-files); the Photon fallback adds ~15 if kept); an update stages ~27 GB next
to it (routing graph ~7.5, geocoder ~5.5, MOTIS ~2.1, tiles ~12: the tiles phase's
downloads in `data/tiles/.next`, the fetched ones while `--delay-updates` holds both
versions) and the previous graph stays until the new one is verified; the search phase
needs ~2 GB of temporary files next to the new index while it builds
([research](research/2026-12-search-index-europe.md)) and keeps the Photon dumps (~3.3 GB) and
the address registers (~2.5 GB): **~90–120 GB peak**.

#### The tiles phase

The server extracts the basemap and world overview from Protomaps and the terrain
from Mapterhorn with `pmtiles extract`. It [slims the tiles](map-style.md#slim-tiles)
and builds the [road shields](map-style.md#road-shields) from the new basemap.
With `TILES_ON=serve` (the default), these steps run on the serving host. This saves
uploading the archives from the build host. The [archive sizes](rollout-europe.md#disk)
depend on the region.

- **Same scripts as the build:** this checkout's `download.sh`, `download-terrain.sh`,
  `regions.sh`, `convert-tiles.sh`, `build-shields.sh` and `terrain-sources.json` are sent to `data/jobs/tile-scripts`
  on the serve host, so the region and the tile schema check are this checkout's, whatever the
  serve host's own checkout is. The shield builder goes along bundled with its dependencies into one file
  (`apps/web/scripts/bundle-shield-builder.ts`, so this checkout needs `pnpm install`) and runs
  in a `node:24-bookworm-slim` container with a low CPU weight: the box has no Node.
  `TILES_REGION` (an outline file) is not sent along: use `TILES_ON=build` with it.
- **The basemap made smaller:** `convert-tiles.sh` and the rules (`apps/tiles/keep.json`) go along
  too and leave out of the new basemap what no app reads ([map-style.md](map-style.md#slim-tiles))
  while it is downloaded. It runs in the `tiles` image of the version in the box's
  `infra/.env` (else `TILES_IMAGE`), with a low CPU weight and 1 GB at most. The job stops before
  the download if there is no such image: deploy first, or `SLIM_BASEMAP=0`. The whole
  basemap is never on the disk, only the slim one as it grows (`basemap.slim.pmtiles.part` in
  `data/tiles/.next`). A run cut short goes on from there, with the same Protomaps build as long as
  they have it.
- **Tiles left out around a country at the edge** ([map-style.md](map-style.md#tiles-left-out)): only with a country of `COARSE_AROUND`
  served, and only when the web app that runs there can show it. The job asks before the download, the swap before the renames.
- **The terrain gets smaller there** ([coarser height steps](data-sources/terrain.md#coarser-height-steps)):
  `convert-tiles.sh` runs CI's `tiles` image of the version the box runs (`infra/.env`), with a
  low CPU weight and at most 1 GB of memory. If that version has none yet, the extract is used as
  it is. While it converts, the extract and the new file are both on the disk (the check before
  the download counts them). After a kill or a reboot the next run goes on from there.
- **The live services first:** it runs detached (log in `data/jobs/tiles.log`) with
  `nice -n 19` (and `ionice -c 2 -n 7`, which only works with the bfq/cfq I/O schedulers:
  openwebmap.org's disk uses `none`, there the 1 Gbit/s line caps the writes at ~125 MB/s).
  Before each extract a dry run of it (`pmtiles extract --dry-run`, only the archive's
  directories) gives its exact size, which must fit next to the served files with
  `DISK_MARGIN_GB` (default 5) left free, also when the region grew.
- **Not served until the swap:** the files go to `data/tiles/.next` (the gateway answers 404
  for dot paths), and `data/tiles/.next/.done` lists them once all are complete. The swap
  (its `staged-tiles` part, sent only with `TILES_ON=serve`) renames each into `data/tiles`
  before routing (after search in serial mode). The swap checks the file identities
  and sizes in `.done` before starting, so `build-offline.sh`
  afterwards sees the new basemap and the new graph. A rename is safe under the running
  gateway: Caddy opens the file for each request, so a request in flight finishes on the
  old file (freed once nobody reads it) and the next one gets the new file; a PMTiles client
  that mixes both notices the changed ETag and reloads the header. Never copy over a served
  file in place.
- **Reused, not repeated:** the box keeps served terrain for 90 days if its PMTiles header
  covers the requested bounds and zooms and the declared tile data is present.
  `FORCE=1` refreshes it. Staged files younger than 7 days are kept (also with
  `FORCE=1`), but only for the same request: `data/tiles/.next/.request` is a hash of the
  sent scripts (region, tile schema), the files asked for and `TERRAIN_*`, and a stage made
  for another one is deleted by the job and refused by the swap. Fetch runs the job again
  before it uploads (a finished one only checks its files), so after a failure only what is
  missing is downloaded; a swap run again after a failed routing check finds the tiles
  already in place. pmtiles can't resume a
  cut-off file: that one starts again. `TERRAIN_MAXZOOM` and `TERRAIN_URL` are passed on.

The map overlays, transit lines, low-emission zones and junctions stay with the build: they
are made from the region's OSM extract (~7 GB), which only the build host has.

#### The search phase

The search index (2.8 GB for DE, NL, BE and LU; 5.7 GB in format 2) is built from
GraphHopper's Photon dumps (~3.3 GB) and the official address registers (~0.76 GB of
downloads), not from the OSM extract. With `SEARCH_ON=serve` (the default) the serve host
downloads them and builds the index itself instead of an upload. Measured on the box on
2026-12-09 (DE + NL + BE + LU, with the registers, format 2): 88 min in all, 14 min of
Photon downloads, 5 min of registers, 69 min of import at its low CPU weight (18–24 min on
an idle desktop); the import's own memory peaked at 4.1 GB (RSS with the mapped files
5.2 GB, its container with cache 5.5 GB). With format 3 on 2026-12-11 (dumps already
there): 68 min of import, 4.3 GB of its own memory (RSS 5.3 GB). The builder of 2026-12-23 uses
all its threads in every phase: 10.4 min and 1.7 GB of its own for all seven countries on a GitHub
runner with 4 vCPU ([research](research/2026-12-search-index-europe.md)), not measured on the box
yet. The home machine then neither downloads the dumps nor builds the index, and its peak drops
from ~18 GB to the routing graph's ~12 GB.

- **Same scripts, served binary.** This checkout's `import-geocoder.sh`, `check-search-index.py`,
  `download.sh`, `download-addresses.sh` (with the register parsers) and `regions.sh` go to
  `data/jobs/search-scripts`; the index is built with the image the box's geocoder runs (the
  running container's image, else `OWM_IMAGES`/`OWM_VERSION` from its `infra/.env`;
  `SEARCH_IMAGE` overrides), so the restarted geocoder reads its format. A served geocoder
  from before the register house numbers (no `geocoder conflate`, e.g. ec4292f) can't add
  the registers: the phase then refuses to start, before any download, since the swap would
  quietly replace a live index that has them. Deploy a newer version first,
  or set `SEARCH_OSM_ONLY=1` for OSM's house numbers only.
- **No Node on the box:** `download-addresses.sh` runs in a `node:24-bookworm` container
  (Node, curl and unzip; `ADDRESSES_IMAGE`), as the user that owns the data, within 3 GB
  with a 2.5 GB Node heap. The converter keeps duplicate keys in a temporary SQLite
  database under `data/addresses`. A register that fails keeps its previous conversion
  on the box. When it has none, a German state's that can't be downloaded comes from Overture
  ([addresses.md](data-sources/addresses.md#a-portal-that-doesnt-answer)); for any other the job fails
  before the import and the live index stays, for the same reason as above: the index would
  be staged without that register's house numbers and pass the swap's check (2026-12-11:
  Berlin's, [addresses.md](data-sources/addresses.md#production)).
  `ADDRESSES_ALLOW_MISSING=1` builds without it.
- **The live services first:** detached (log in `data/jobs/search.log`). Before the import it
  checks the disk (2× the live index + 6 GB + `DISK_MARGIN_GB` when it is of format 3, 5×
  for format 2, whose build needed ~2.8× its index of temporary files: the temporary files,
  the new index, an OSM-only index to compare the registers with when the live one can't be
  read, dumps and registers; once the dumps are downloaded it checks again from their size,
  3× them for format 3, which is what counts when the region grew since the live index
  was built) and the memory (`SEARCH_MIN_MEM_GB`, 7 GB available). Its
  containers run with `--cpu-shares 128` (the live services have the default 1024) and in the
  idle I/O class (`ionice -c 3` inside: `nice`/`ionice` on the script wouldn't reach them,
  Docker starts their processes; the box's disk uses mq-deadline, which serves idle I/O last
  with an aging limit); the comparison with the registers and the build each within
  `GEOCODER_BUILD_MEMORY` (6g; `SEARCH_BUILD_ENV="GEOCODER_THREADS=4
  GEOCODER_BUILD_MEMORY=5g"` to change it). The downloads run with `nice`/`ionice` too.
- **Not next to the timetable import:** the daily transit refresh peaks at 8.4 GB, the
  import at ~4 GB of its own plus its cache; next to the stack (~5.5 GB) they don't fit
  together in 16 GB without swap. The register conversion and the import therefore run under
  `data/transit/.lock` (the phase waits up to 2 h for a running transit job; the memory
  check comes after that wait). `refresh-transit.sh` skips its run while that is
  held, so when the timer fired meanwhile the phase starts `owm-transit-refresh.service`
  right after the import.
- **Coverage before staging.** `import-geocoder.sh` requires documents for every country
  in `regions.sh` and at least 90 % of the live document total. New builds record
  `country_docs` and `country_housenumbers` alongside `country_codes` in `meta.json`.
  Once the live index has these counts, the new one must supply them too and keep
  at least 90 % of each count per configured country. `GEOCODER_ALLOW_SHRINK=1` waives
  the percentages for an intentional reduction. For example, `SEARCH_OSM_ONLY=1`
  or `ADDRESSES_ALLOW_MISSING=1` may drop enough house numbers to trip this check.
  With `SEARCH_ON=serve`, pass the override via `SEARCH_BUILD_ENV="GEOCODER_ALLOW_SHRINK=1"`.
  The counts cover all input sources together. Check
  [search recall](development.md#search-geocoder) separately.

  With `SEARCH_ON=build`, the comparison uses the build host's index. The swap
  compares only the document total on the serve host. To check each country of a
  transferred index there between `fetch` and `swap`, use the region configuration for that build.

  ```bash
  source scripts/data/regions.sh
  python3 -I scripts/data/check-search-index.py data/geocoder/index.next/meta.json \
    data/geocoder/index/meta.json "${OVERTURE_COUNTRIES[@],,}"
  ```

- **Staging.** With `GEOCODER_STAGE=1` the importer also checks a search and reverse
  lookup before renaming the index to `data/geocoder/index.next`. It leaves the live
  index and the running geocoder alone. The swap is `swap-staged.sh search` as for a fetched index: a
  `restart` of the geocoder (its image and limits stay), a real search as the check, the
  previous index back if that fails. A failed import keeps the live index. In parallel
  mode the other swaps go ahead. In either mode the offline build is skipped.
- **Run again:** the job records which build it staged (`data/jobs/search.staged`, the
  directory's inode, which the renames keep, and a hash of the requested inputs and
  settings). After repairing an interrupted swap it checks the document count against
  the restored live index. Swap follows a matching running import, swaps that
  build when it is staged (if from the last 7 days) or a swap of it was cut off, does
  nothing when it is live already, and stops when it failed its check after a swap
  (`index.failed`) or the import failed (run the `search` phase again for a new one). A
  running import's scripts are never replaced under it. By default dumps and registers
  are reused while fresh (7 / 30 days).

**Page cache.** The kernel charges a file's cached pages to the cgroup that read or wrote
them first; a hit by another cgroup doesn't move the charge. Measured on the box on
2026-12-09 (before any import there, `scripts/dev/page-cache.py` and the cgroups'
`memory.stat`): 2.34 GB of the 5.69 GB index were in the page cache, but the geocoder's own
container held only 0.5 MB of file cache. The rest is charged to whoever wrote the files:
the rsync of the upload (`user.slice`). So the geocoder's 1280 MB limit has never bounded
its cache, and its hits don't depend on where the pages are charged. An import on the box
writes the new index from its container, so its pages are charged to that container (they
stay cached after it exits, until they are reclaimed), as they were to the rsync before.
While the import runs, its 6 GB limit (process + cache) is what it can take from the other
services' cache. The first import on the box (2026-12-09, staged only, no swap) took the
available memory from 9.0 GB down to 4.0 GB at the lowest; in the page cache the live index
went from 2.30 to 1.53 GB and Valhalla's tiles from 4.09 to 2.05 GB, and the load peaked at
10 on the 8 vCPU. No container was OOM-killed or restarted, and searches answered in 4–180
ms right after it (11–74 ms before), routes in 0.24 s (0.25 s). Another thread's Valhalla
benchmark (2.5 GB) ran on the box at the same time, so part of the drop is its share. The
cache refills from the live requests; to see how fast, run
`page-cache.py data/geocoder/index data/valhalla/valhalla_tiles.tar` a day later.

### Closed areas and borders

OSM often doesn't say that a border is closed: the roads over it have no access tag, or one that lets cars through.
So `scripts/data/regions.sh` lists the lines that no route may cross, and `download.sh osm` leaves the roads, paths and
ferries over them out of the routing graph (`closed-lines.ts`). Map and search keep everything. An entry does nothing until its country is served.

| Setting | What it closes |
|---|---|
| `CLOSED_FERRIES="cy-tr"` | the ferries between two countries |
| `CLOSED_AREAS="ge:2"` | the outlines of the areas in a country that OSM tags `status=partially_recognized_state` |
| `CLOSED_BORDERS="am-az:3"` | the border from one country to another, and the lines around the neighbour's enclaves in it |
| `CLOSED_BORDERS="am-az:3:trunk:1"` | the same, but roads of this class and above run on through the enclaves; one of them has such a road |

- **The number** is how many areas or enclaves OSM had at the last look, and the last one how many enclaves a road stays open in. With any other, or an outline with a gap, the build stops.
  Then look at what changed in OSM, decide, and correct the number. It doesn't notice another road of that class through the same enclave, or an open road
  that lost its class at one end: after each build, ask for Ararat – Yeghegnadzor by car (75 km over the M2, 91 km without it), and look in the log of `download.sh osm`
  whether still 2 ways "stay open" at the enclaves.
- **Only the ways over the line go.** The roads inside a closed area stay in the graph, so a stop there is put on one of them and the router finds no way,
  which every app version says. Without them the router would put it on the nearest road outside and lead people there.
  The enclaves are the exception: they have so few roads that the router takes the closest one outside anyway. The apps know their outlines for that,
  but an app version without them shows a route that ends there (1 to 2.4 km away in our tests), or one into the enclave where its main road is open.
- **The apps** know the outlines of the areas and enclaves too (`packages/shared/src/closed-areas.ts`) and say that a stop is outside the area with routes, without asking the router. After a change of
  `CLOSED_AREAS` or `CLOSED_BORDERS`, or when an outline changed: `node scripts/data/closed-areas.ts`. With `:trunk:1` the enclaves stay on their list: a route may lead through on the open road, but not to a stop
  in there. While navigating, the driver's own position is no stop, so a driver on that road gets a new route.
- **To open one:** take it out of the list, then a new graph.

**Before every data update, look at each entry again** and write the date here. The build can't notice that a border opened or closed:

| Entry | Last look | Source |
|---|---|---|
| `cy-tr` ferries | 2026-12-26 | the owner's decision of 2026-12-25; entering Cyprus through the north still counts as illegal ([gov.uk](https://www.gov.uk/foreign-travel-advice/cyprus/entry-requirements)) ([Türkiye](rollout-europe.md)) |
| `am-az:3:trunk:1` Armenia – Azerbaijan, and the roads through its three enclaves in Armenia, except the main road M2 through Karki (Tigranashen) | 2026-12-26 | The British and the Canadian government say that this border is closed ([gov.uk](https://www.gov.uk/foreign-travel-advice/armenia/regional-risks), [travel.gc.ca](https://travel.gc.ca/destinations/armenia), of 2026-05-27; for Azerbaijan [gov.uk](https://www.gov.uk/foreign-travel-advice/azerbaijan/regional-risks), of 2026-12-22) and advise against the M16/H26 from Ijevan to Noyemberyan (in OSM it runs close to it and through an enclave), so that road stays closed. **The M2 is open by the owner's decision of 2026-12-25:** it is Armenia's main road to the south. In OSM it is the only road of class `trunk` or above over the line of any of the three enclaves (2 ways, 2026-12-26). **Watch it:** in August 2026 Armenia's prime minister said that this village isn't Armenian territory by the maps for the new border ([Armenian Weekly, 2026-08-27](https://armenianweekly.com/2026/08/27/pashinyan-brands-himself-judge-of-the-opposition/)). No handover or closure of the road was found |
| `am-tr:0` Armenia – Türkiye | 2026-12-27 | closed, say the [British](https://www.gov.uk/foreign-travel-advice/armenia/regional-risks) and the [Canadian](https://travel.gc.ca/destinations/armenia) government. **The bridge at Margara could open any day:** both sides say that it is ready ([Türkiye's transport minister, 2026-11-11](https://www.hurriyetdailynews.com/turkiye-says-preparations-complete-to-reopen-border-crossings-with-armenia-229283), [Armenia, 2026-12-09](https://www.turkishminute.com/2026/12/09/armenia-expects-turkey-border-to-reopen-as-us-backed-transport-project-advances/)), and on 2026-12-17 Armenia's prime minister spoke of an agreed roadmap, without a date ([MassisPost](https://massispost.com/2026/12/armenia-and-turkey-have-agreed-on-roadmap-for-border-opening-pashinyan-says/)). No report of an opening was found on 2026-12-27. Until then it only opened for some days for aid, last in June 2026. OSM lets cars over it already (`motor_vehicle=yes`) |
| `ge:2` Abkhazia, South Ossetia | 2026-12-26 | the owner's decision of 2026-12-25; the British government [advises against all travel](https://www.gov.uk/foreign-travel-advice/georgia/regional-risks) there, and so does the Canadian ([travel.gc.ca](https://travel.gc.ca/destinations/georgia), of 2026-12-18) |

### Building on your own machine

```bash
scripts/data/remote-build.sh local owm@maps.example.org
```

The build runs in this checkout and **fetch pushes** the results to the serve host over your
own ssh connection (same rsync steps, same `X.partial` → `X.next` renames and
`.incoming-tiles`), so the serve host never needs to reach your machine behind its router,
and no key is added anywhere. `push` and `seed` are skipped: the build reuses the downloads,
terrain and elevation tiles already in your `data/`.

- **Your local data changes.** `update-region.sh` swaps the new overlays (and with
  `TILES_ON=build`/`SEARCH_ON=build` the tiles and the search index; a running local geocoder
  is recreated then) into your `data/`; the routing graph stays in
  `data/valhalla-next` and the MOTIS build in `data/transit/build` until you swap them in
  yourself (`build-routing.sh swap`, `import-transit.sh`) or the next build replaces them.
  With `TILES_ON=serve` your own basemap and terrain stay as they were: refresh them with
  `scripts/data/download.sh tiles` / `download-terrain.sh` when you want them (e.g. after a
  new Protomaps schema).
- **RAM:** the build peaks at ~12 GB (the routing graph), ~18 GB with `SEARCH_ON=build`
  (the search import next to it). Next to a running local stack (up to ~11 GB with
  `compose.12gb.yml`) a 32 GB machine needs swap or zram, or stop the stack for the build
  (`docker compose -f infra/docker-compose.yml stop`).
- **Disk:** the new versions are built next to the old ones (graph ~10 GB plus Valhalla's
  loose tiles while it builds, MOTIS ~2 GB, the new OSM download; with `SEARCH_ON=build`
  also the index ~5.5 GB and the Photon dumps).
- **Upload:** a full update sends ~8 GB to the box (~10 GB with the MOTIS data; with
  `TILES_ON=build` and `SEARCH_ON=build` ~25 GB, ~27 GB with MOTIS); at 40 Mbit/s that is
  ~30 min (~1.5 h).
  `RSYNC_OPTS="--bwlimit=3m"` keeps the line usable meanwhile.
- **Restarts:** the build and the transfer run detached and survive a closed terminal, not a
  reboot (`update-region.sh` keeps the machine from suspending while it builds; the
  transfer doesn't). An interrupted build has to run again (`... local <serve-host>`); after
  a finished build, start at the transfer, and rsync resumes where it stopped:
  `STEPS='download tiles terrain overture worship facilities search routing overlays'
  scripts/data/remote-build.sh local <serve-host> fetch swap`. The `STEPS` are
  `monthly-update.sh`'s: without them `transit` is in it too, and an old import on this
  machine would replace the box's daily timetables.

**A new serve host** also needs the map fonts once (the sprite is part of the web app):
`scripts/data/download.sh assets` (a git clone into `data/assets`, served under
`/map-assets`). The swap warns when they are missing.

**Moving from Photon to the geocoder** (an existing setup): the old `photon` container still
holds `127.0.0.1:2322`, which the geocoder now uses. Build the geocoder index first
(`scripts/data/import-geocoder.sh`, or a `remote-build.sh` run), then stop the old
container (`docker compose -f infra/docker-compose.yml stop photon && docker compose -f
infra/docker-compose.yml rm -f photon`), or recreate it as the fallback on 2323 with
`--profile photon up -d photon`, and only then `up -d` the rest.

Free GitHub Actions runners (public repos: 4 vCPU, 16 GB RAM, 14 GB SSD) could run each build
as its own job, but the disk is too small for most of them without cleanup, and the results
would still have to be pushed to the box with rsync; the hourly server is simpler. The daily
transit import is the exception: it fits a runner
([Transit imports from GitHub Actions](#transit-imports-from-github-actions)).

## Growing

1. **More regions**: add extracts to `scripts/data/regions.sh`. Disk and RAM grow roughly
   with the OSM extract size.
2. **More traffic**: more API replicas behind the gateway. Valhalla replicas each need their
   own `traffic.tar`; the planned approach is that the traffic service publishes the merged
   edge-speed table (a few MB) and each replica runs a tiny writer sidecar. Not built yet.
3. **Separate regions per server** (e.g. Europe / North America) with the gateway routing by
   bbox — the usual way to keep RAM per box bounded.

## Legal checklist before going public

- Imprint (Impressum) and privacy policy: static pages of the web app
  (`apps/web/public/impressum.html`, `datenschutz.html`, and in English `legal-notice.html`,
  `privacy.html`), served by the gateway as `/impressum` etc. and linked from the settings of
  the web app and the Android app (the build's server). The privacy policy for Google Play:
  `https://openwebmap.org/privacy`. **Keep the privacy pages in step with the code**: they
  promise no access log, the limiters' salted hashes in memory only (gone minutes after a
  bucket is full again, an hour after the last note, review or live share:
  `packages/shared/src/limits.ts`, `apps/places/src/notes.ts`), container logs capped at 30 MB
  per service, the services fetching media for the browser, notes to OSM and reviews to
  Mangrove, and netcup as the processor. A new request to a third party, a log line with an
  IP, a CDN in front (Cloudflare sees everything) or another host means updating both
  languages. The address `hello@openwebmap.org` must forward somewhere (Porkbun's email
  forwarding).
- Attribution: OpenStreetMap (ODbL), Protomaps, each traffic publisher (the app shows them).
- Licences of the libraries we ship (MIT, BSD, ISC and Apache want their notices in every
  copy, minified or compiled): the web build writes `third-party-licenses.txt` from the
  bundled packages' LICENSE files (`apps/web/third-party-licenses.ts`; a package without one
  fails the build), linked from the settings and the imprint. The Android app lists its
  libraries under Settings → Open-source licences (AboutLibraries at build time,
  `apps/android/app/build.gradle.kts`; a library under a licence not in
  `app/aboutlibraries/licenses` fails the build).
  The terrain and imagery attributions link into this repository (public since 2026-12-05).
- Check traffic source terms (see the open questions in `data-sources/traffic.md`).
- Name/trademark: "OpenWebMap" had no conflicting project as of 2026-11-19. On 2026-12-04
  DPMAregister (DE, EU and international marks) and the BOIP register (Benelux) had no mark
  "OpenWebMap" or "open web map". The nearest live marks are OpenWeb Technologies' "OpenWeb"
  logo marks (IR 1539680 and 1553347, EU protection until 2030, classes 9/35/38/41/42/45):
  don't shorten the name to "OpenWeb" or use a similar logo. `openwebmap.org`, `.com`,
  `.net`, `.eu`, `.de`, `.nl`, `.be`, `.app` and `.io` were all unregistered that day:
  register the domain before announcing.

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
Docker bridge address) and share one limit. Serve IPv6 straight to the gateway instead:
enable IPv6 in Docker with `"userland-proxy": false` (and `ip6tables`) in
`/etc/docker/daemon.json`, so the real client address reaches Caddy. (`network_mode: host`
does that too, but Docker then refuses the gateway's `sysctls`: the override would have to
clear them with `sysctls: !reset {}` and the host set them for everything on it.)
