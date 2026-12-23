# All of Europe on one machine: everything together (2026-12-23)

Can the serve host (netcup VPS Lite 3: 8 vCPU, 16 GB, no swap) serve all of Europe with every
service running at once under the memory limits of `infra/compose.16gb.yml`, as well as it serves
today's seven countries? The parts were measured one by one before; this is the first time they
share one machine and one page cache.

Measured with the "Serving load test" workflow (`docs/development.md#serving-load-test`) on GitHub
runners, unless marked _(estimate)_.

RESULTS

## Load

What production gets was read from its logs and cgroups on 2026-12-23 (nothing was sent to it).
Valhalla logs every request, so for 08:49–13:50 UTC:

| In the busiest minute | Requests |
|---|---|
| `/route` | 57 |
| `/trace_route` (lanes) | 17 |
| `/expansion` (walks to stops, two a plan) | 5 |
| `/trace_attributes` (the traffic service's road matching, speed limits) | 282 |
| all together | 297 |

In the whole five hours: 1,608 routes, 446 lane lookups, about 5,300 road matchings, 230 walking
trees, 22 each of isochrones, matrices and optimized routes. Busiest second: 14 requests. Valhalla
used 1,159 CPU seconds, 6 % of one core. These visitors are probably mostly our own tests.

"1×" is that busiest minute, every minute:

| Stream | A minute | From |
|---|---|---|
| routes, lanes, speed limits, isochrones, matrices | 91 | the log: 57 + 17 + 17 |
| road matching (straight to Valhalla, as the traffic service asks) | 265 | the log: 282 − 17 |
| public transport plans | 3 | the log: 5 walking trees |
| departure boards | 3 | _(estimate)_: as many as plans, not logged |
| searches (typing rounds of up to 4 requests, reverse lookups) | 120 | _(estimate)_: about 10 trips a minute, each types two places in 6 rounds |
| map tiles | 500 | _(estimate)_: 10 sessions, 50 tiles each |

10× and 30× are there because one busy minute of a site with few visitors says little about a site
for all of Europe. They aren't a forecast. Requests arrive independently of each other and of the
answers, so a queue shows up as latency instead of slowing the test down. They are drawn from a
seed: 110 cities in 42 countries, the large ones more often, routes of the shares above (bike and walking
routes included, 1 in 100 a car route of 600–1,400 km), plans of which 60 % stay in a city, 30 % go
30–300 km and 10 % go 300–900 km (our own shares, plans aren't logged by distance).
