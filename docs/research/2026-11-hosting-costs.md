# Hosting: options and costs (2026-11-26)

What it takes to run the public OpenWebMap (DE + NL + BE + LU) and what it costs at today's
prices. Prices are excl. VAT unless marked; a private customer in Germany pays 19 % on top.
Server prices rose two to three times in 2026 (DRAM), so re-check before ordering.
(Corrected 2026-11-26: the netcup prices were first copied with VAT included; they are net
now.) A cheaper serve-only setup with builds elsewhere: `2026-11-cost-reduction.md`. Facts
marked _(verify)_ come from secondary sources.

## What production needs (measured)

Measured on the local stack on 2026-11-26 (`docker stats`, `du`):

| | RAM | Disk |
|---|---|---|
| Valhalla | 1.2 GB idle, ~5 GB under load (mmap) | 6.5 GB tiles + 0.6 GB traffic.tar + 2.3 GB elevation |
| Photon | 0.5 GB idle, heap up to 4 GB | 14 GB index |
| MOTIS | 4.5 GB | 8.4 GB (`transit/live`) |
| traffic | 1.0 GB | 0.2 GB |
| places | 0.2 GB | 0.1 GB now, imagery cache up to 4 GB |
| gateway | 0.1 GB | — |
| Tiles | — | 11.2 GB (basemap 9.4, terrain 1.5, overlays 0.3) |
| **Total** | **~11.5 GB, plan 16 GB peak** | **~50 GB** |

Monthly updates need extra room on the same box: a second Photon index and a second
`transit/build` next to the live ones (atomic swap), plus the OSM PBF (7 GB) and the Valhalla
build itself. Plan **~150 GB disk** and **32 GB RAM** to serve and rebuild at the same time;
with 64 GB the rebuild never competes with serving.

**Tile traffic per session** (from `pmtiles show`): basemap tiles average 6.4 kB (9.4 GB /
1.46 M tiles), terrain tiles 66 kB. A typical session with some panning is ~100–200 tile
requests, **~1–3 MB**. So 10,000 sessions/day ≈ 0.5–1 TB/month; 100,000/day ≈ 5–10 TB/month
(~25 Mbit/s on average, a few hundred Mbit/s at peaks).

## Finding: the Cloudflare cache won't cache our basemap

`docs/hosting.md` planned basemap in R2 "behind a custom domain so Cloudflare's cache serves
most tile requests". That doesn't work as written:

- Cloudflare's cache holds files up to **512 MB on Free/Pro/Business** (5 GB on Enterprise).
  `basemap.pmtiles` is 9.4 GB, `terrain.pmtiles` 1.5 GB. `.pmtiles` is also not in the default
  cached extensions (needs a Cache Rule). The new "Origin Range Requests" feature (Cache Rules,
  2026-09) fetches large files in cache-aligned ranges; whether it lifts the 512 MB limit on the
  free plan is not documented _(verify by testing `Cf-Cache-Status`)_.
- Without the cache, **every tile is an R2 GetObject**: free up to 10 M/month, then $0.36 per
  million, and Protomaps warns of **500 ms or more** latency from R2.
- Protomaps' recommended way is a **Worker that serves `/z/x/y.mvt`** from the archive, which
  the cache can hold. Workers free: 100,000 requests/day; paid: $5/month incl. 10 M requests,
  then $0.30 per million. Workers run before the cache, so cache hits are billed too. This
  would mean changing the app from `pmtiles://` URLs to a z/x/y tile source.

**Conclusion:** for our size, serving the tiles from our own server is simpler, faster and
free (Caddy already serves `/tiles` with range requests, from local NVMe). It also keeps a
third party out of the request path, which matters for ADR 0004/0009: whoever serves tiles
sees which area a user looks at.

## Server offers (checked 2026-11-26 on the providers' pages)

| Provider / plan | CPU | RAM | Disk | Traffic | €/month | Notes |
|---|---|---|---|---|---|---|
| **Hetzner EX44** (dedicated) | i5-13500, 14 cores | 64 GB | 2 × 512 GB NVMe | unlimited, 1 Gbit/s | **59.00**, no setup | no minimum term, FSN or HEL |
| Hetzner AX41 (dedicated) | Ryzen 5 3600, 6 cores | 64 GB DDR4 | 2 × 512 GB NVMe | unlimited, 1 Gbit/s | 59.00, no setup | older CPU, same price |
| Hetzner AX42 (dedicated) | Ryzen 7 PRO 8700GE, 8 cores | 64 GB DDR5 ECC | 2 × 512 GB NVMe | unlimited, 1 Gbit/s | 99.00 + 49 setup | ECC |
| Hetzner CX53 (cloud, shared) | 16 vCPU | 32 GB | 320 GB | 20 TB | 29.99 | **shown "not available"** on the page |
| Hetzner CAX41 (cloud, ARM, shared) | 16 vCPU | 32 GB | 320 GB | 20 TB | 41.49 | also shown unavailable; ARM images needed |
| Hetzner CPX62 (cloud, shared) | 16 vCPU | 32 GB | 640 GB | 20 TB | 130.49 (NBG) / 110.99 (HEL) | |
| Hetzner CCX33 (cloud, dedicated) | 8 vCPU | 32 GB | 240 GB | 30 TB | 138.99 (NBG) / 117.99 (HEL) | |
| netcup VPS 4000 G12.5 (shared) | 12 vCore | 32 GB | 512 GB | included | 38.12 (12-month term) | netcup shows 45.36 incl. 19 % VAT |
| netcup VPS 8000 G12.5 (shared) | 16 vCore | 64 GB | 1 TB | included | 56.39 (12-month term) | 67.11 incl. VAT |
| netcup RS 4000 G12.5 (dedicated cores) | 12 | 32 GB | 512 GB | included | 65.40 (12-month term) | 77.83 incl. VAT |
| OVH VPS-4 | 8 vCore | 24 GB | 200 GB | unlimited, 3 Gbit/s | from 23.75 incl. VAT | 24 GB is too tight for rebuilds; 2026 table also lists a 48 GB VPS-4 at €36.99 _(verify)_ |

Hetzner's server auction (no setup fees) starts at €80.70/month, so it no longer undercuts the
EX44/AX41. Hetzner Storage Box (backups, data staging): 1 TB for €3.20/month.

**The 2026 oddity:** after the price rises, Hetzner's cheapest dedicated servers (EX44, AX41:
64 GB, unlimited traffic, €59) cost less than its 32 GB cloud servers with good availability
(CPX62, CCX33: €110–140). A dedicated box has no snapshots or hourly billing, but our data is
reproducible from public downloads, so that matters little.

## Recommendation

**One Hetzner EX44 (or AX41) runs everything, tiles included: ≈ €60/month excl. VAT
(≈ €71 incl. VAT), plus a domain (~€10–15/year).**

- 64 GB RAM: the stack uses ~11.5 GB, so monthly rebuilds (Valhalla graph, Photon import,
  MOTIS import) run on the same box without a separate build server. 512 GB usable (RAID 1)
  covers ~150 GB of data and staging with room for more countries.
- Unlimited traffic at 1 Gbit/s covers the tiles up to roughly 100,000 sessions/day. Above
  that, the port at peak times is the first limit, not money.
- Valhalla, Photon and MOTIS are CPU-bound per request; 14 cores is enough for tens of route
  requests per second _(not load-tested)_.
- Cloudflare in front is **optional**: useful for DDoS protection and its free rate-limiting
  rule, but not for tile caching (see above), and it sees all traffic. Without it, rate limits
  for `/api/route`, `/api/search` and `/api/transit` have to live in the gateway (they do since
  2026-12: [limits per client](../hosting.md#limits-per-client)) and IPv6 needs the Docker fix in `docs/hosting.md`.

**Cheaper, if available:** Hetzner CX53 (32 GB, €29.99) or netcup VPS 4000 (32 GB, €38.12 on a
12-month term). Enough to serve; rebuilds then compete with live traffic for CPU and RAM, so
either run them at night or build on another machine and copy the results over.

**Hosted on the web app's side:** Cloudflare Pages / R2 for the app bundle stays possible and
free, but splitting origins means the CSP and the "no CORS" design in the Caddyfile need
changes. One origin on one box is simpler.

## Cost by stage

| Stage | Setup | €/month excl. VAT |
|---|---|---|
| Launch (DE/NL/BE/LU) | 1 × EX44, own domain, optional Storage Box | **≈ 60–65** |
| Launch on a budget | 1 × CX53 or netcup VPS 4000, build elsewhere | ≈ 30–38 |
| Redundancy / more users | 2 × EX44 (second serves read-only replicas, DNS or Cloudflare failover); needs the not-yet-built traffic.tar sidecar for Valhalla replicas | ≈ 120 |
| + France / more neighbours | same box; +50–100 % disk and RAM, still fits 64 GB | ≈ 60–120 |
| Whole planet | 64 GB dedicated, builds on an hourly server (Valhalla ~100 GB disk, own geocoder ~36 GB index with little RAM instead of Photon's 64–128 GB, planet basemap ~120 GB) _(estimate)_ | ≈ 60–150 (e.g. EX44/AX41 €59; 128 GB only if Valhalla/MOTIS need it) |

Running costs besides servers are zero today: all feeds (Autobahn, NDW, Flanders, DWD,
Mobilithek, Commons, Panoramax, imagery WMS) are free, and nothing is billed per request.

## Operational costs that aren't money

- Monthly data refresh (tiles, Photon, routing graph) — `scripts/data/update-region.sh`.
- **Transit timetables cover 60 days from the import day** (last import 2026-11-25, so they run
  out around 2027-01-24); a scheduled `download-transit.sh` + `import-transit.sh` is needed
  before going public.
- Backups: only `data/traffic/match-cache.sqlite` and the places caches are state, and all of
  it can be rebuilt. A Storage Box for staging downloads is the cheap option.
- Legal: imprint and privacy policy (see `docs/hosting.md`).

## Update 2026-12-04

Re-checked on the providers' own pages (in a browser; Hetzner's prices from the price API its
website uses). Prices excl. VAT unless marked.

**Servers**

| Plan | CPU | RAM | Disk | €/month | Notes |
|---|---|---|---|---|---|
| netcup VPS Lite 3 G12.5s | 8 vCore | 16 GB | 320 GB SSD | 14.00 (16.66 incl.) | 2-month term, 1 Gbit/s; throttled to 100 Mbit/s while the 24 h average exceeds 100 Mbit/s; Lite plans have "reduced bandwidth" vs. the regular VPS |
| netcup VPS Lite 4 G12.5s | 16 vCore | 32 GB | 640 GB SSD | 25.93 (30.86 incl.) | 1-month term |
| netcup VPS 2000 G12.5 | 8 vCore | 16 GB | 256 GB | ~27 incl. (12 months) | the page's two prices didn't match |
| Contabo Cloud VPS 6 | 6 vCPU | 12 GB | 200 GB SSD / 100 GB NVMe | 6.00 for 24 months, then 7.50 | no setup fee |
| Contabo Cloud VPS 8 | 8 vCPU | 24 GB | 300 GB SSD | 11.20, then 14.00 | |
| Contabo Cloud VPS 12 | 12 vCPU | 48 GB | 400 GB SSD | 20.00, then 25.00 | enough to serve and build on one box |
| OVH VPS-3 | 6 vCore | 12 GB | 100 GB NVMe | 12.38 incl. | disk too small for the ~70–80 GB update peak |
| OVH VPS-4 | 8 vCore | 24 GB | 200 GB NVMe | 23.75 incl. | 3 Gbit/s |
| Hetzner CX43 | 8 vCPU | 16 GB | 160 GB | 16.49 | shown unavailable, like every Hetzner cloud plan that day |
| Hetzner AX42 (dedicated) | 8 cores | 64 GB ECC | 2 × 512 GB NVMe | 99 + 49 setup | cheapest dedicated; EX44/AX41 (€59) no longer listed; auction from 86.70 |

**Hourly build servers (32 GB)**

| Plan | vCPU | €/hour | Disk | Egress |
|---|---|---|---|---|
| Scaleway BASIC2-A8C-32G | 8 | 0.138 | extra (block storage) | no fees |
| Hetzner CPX62 | 16 | 0.178 (HEL) / 0.209 (DE) | 640 GB | 20 TB incl. |
| Hetzner CCX33 (dedicated vCPU) | 8 | 0.189 (HEL) / 0.223 (DE) | 240 GB | 20 TB incl. |
| Scaleway GP1-S | 8 | 0.191 | extra | no fees |
| OVH Public Cloud b3-32 | 8 | $0.24 | local | |
| DigitalOcean 32 GiB | 4 | $0.25 | 100 GiB | 6,000 GiB incl. |
| UpCloud 32 GB / 300 GB | 8 | ~0.29 (€192/month cap) | 300 GB | no fees |

A fetch moves ~27–30 GB out of the build host each month: at AWS/GCP egress (~$0.09/GB)
that alone is ~$2.50, which is why they aren't listed. Decision on 2026-12-04: build on the
owner's machine for now (`remote-build.sh local`, docs/hosting.md#building-on-your-own-machine).

**Domains** (per year after the first; first-year offers in brackets)

| Registrar | .org | .de | .eu | Notes |
|---|---|---|---|---|
| Spaceship | $11.39 ($6.65) | $3.95 | $5.68 | VAT at checkout not checked |
| Porkbun | $11.84 ($7.98) | $4.07 ($2.90) | $5.88 | VAT at checkout not checked |
| Cloudflare | $11.20 ($8.50) | — | — | no .de/.eu/.nl/.be; requires Cloudflare DNS |
| Namecheap | €14.48 (€8.48) | — | €8.98 (€4.98) | |
| Hetzner | €15.00 | €4.90 | €10.50 | VAT not stated |
| netcup | — | €5.04 incl. | €9.48 incl. | only as an add-on to a netcup product |
| INWX | €17.85 incl. (€11.31) | €4.65 (€5.97) incl. | €11.90 (€5.36) incl. | inwx.com shows USD without VAT ($18.00 for .org) |

All of `openwebmap.{org,com,net,eu,de,nl,be,app,io}` were unregistered (registry WHOIS/RDAP).

## Sources

- Hetzner cloud plans: https://www.hetzner.com/cloud/regular-performance/ ,
  https://www.hetzner.com/cloud/cost-optimized/ , https://www.hetzner.com/cloud/general-purpose/
- Hetzner dedicated: https://www.hetzner.com/dedicated-rootserver/ex44/ ,
  https://www.hetzner.com/dedicated-rootserver/ax41/ , https://www.hetzner.com/dedicated-rootserver/ax42/ ,
  https://www.hetzner.com/dedicated-rootserver/matrix-ax/ , https://www.hetzner.com/sb/
- Hetzner 2026 price rounds: https://trackvps.com/hetzner-price-increase ,
  https://webhosting.today/2026/05/29/hetzner-has-now-raised-prices-three-times-in-2026-this-one-is-different/
- netcup: https://www.netcup.com/en/server/vps , https://www.netcup.com/en/server/root-server ,
  https://netcupvoucher.com/blog/netcup-g12-5-price-increase-2026
- OVHcloud: https://www.ovhcloud.com/de/vps/ ,
  https://blog.ovhcloud.com/en/posts/pricing-evolution-of-public-cloud-bare-metal-and-vps-at-ovhcloud/
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Cloudflare Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare cache size limits: https://developers.cloudflare.com/cache/concepts/default-cache-behavior/ ,
  https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/
- Origin Range Requests: https://blog.cloudflare.com/origin-range-requests/
- Protomaps on Cloudflare and cost calculator: https://docs.protomaps.com/deploy/cloudflare ,
  https://docs.protomaps.com/deploy/cost
