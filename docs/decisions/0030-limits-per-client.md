# 0030 — Routing, search and tiles have a limit per client

Status: accepted (2026-12-24)

## Context
Traffic, places and public transport limit each client themselves. Routing, search and the map's
tiles had no limit: they are Valhalla, the geocoder and files, behind a Caddy without a rate limiter. One
script that asks for long routes without a pause keeps all six of the router's threads busy, and then
nobody gets a route.

What a limit has to do here:
- count *work*, not requests. A route across the city takes the router 0.1 s, an area of an hour or a
  matrix of 200 trips many times that.
- never hit people, also when many share one address (a mobile network, a school).
- keep the promises of the privacy page: no address stored or logged.
- run next to everything else on one server with 16 GB, and never be the reason that the map is down.

Options looked at:
1. **Cloudflare's rate limiting**: one rule on the free plan, counts requests only, and Cloudflare sees all
   traffic.
2. **A Caddy module** (`caddy-ratelimit`, or our own): counts requests only, or is Go code of ours. Either way
   we would build and update our own Caddy, on every development machine too.
3. **In places or transit** (Node): their event loops block for tens of ms on large jobs, and every tile would
   wait for that. A Node service of its own takes 45–70 MB.
4. **A small program the gateway asks first** (chosen): in Rust, a second command of the geocoder's
   binary, whose HTTP server it uses. 3 MB of memory, 11 MB with 100,000 clients at once.

## Decision
- **`geocoder limits` runs as a container of its own** (`limits`, `apps/geocoder/src/limits.rs`). Before the
  gateway passes on a request to `/api/route`, `/api/search` or `/tiles`, it asks this service with the
  client's address and what the price depends on: the question to the router, the length of a line to
  follow, or a tile's byte range, and whether the app marked it as a search nobody waits for. Not what somebody searches for.
- **A client has three buckets of points**, one each for routing, search and tiles. A request takes out its
  price, and points come back every second:

  | | at once | back per second | prices |
  |---|---|---|---|
  | routing | 3,000 | 100 | a route 5, 25 for 300 km by car, 19 for 100 km by bike and 370 for 440 km, 42 for 100 km on foot; an area 10 per 15 min; a matrix 10 per 25 trips, times the distance; following a line 5 per 32 KB |
  | search | 2,400 | 80 | 1; all places along a route 50 |
  | tiles | 10,000 | 200 | a tile 1, larger pieces 1 per MB, a whole archive 50 |

  A point of routing is about 20 ms of one thread of the router. By bike and on foot the work grows with the
  area and not with the length, so the price does too ([measured](../research/2026-12-long-routes.md)). A ride that the router has no
  [lower bounds](0023-lower-bounds-for-long-routes.md) for costs up to five times as much as others: one much slower or faster than usual, or weighed another
  way. A question the service can't read costs 1,000, so that there is no cheap way round the price.
- **Searches nobody waits for** (`X-Owm-Lane`: the times on the other tabs, other ways to ride, the minutes that stops along the route cost) leave a third of the
  routing points for the ones somebody does. A long ride at a rider's own speed costs up to 670, and the app asks for up to
  five more in the background.
- **Above that the answer is 429** with `Retry-After`, from the gateway, before the router hears of it. The
  apps say that there were too many requests from this connection, not that the service is down. Pieces of the
  map wait the time the server names and are then asked for again.
- **A client is an IPv4 address or an IPv6 /64.** It is kept as a hash with random keys of the process, in memory only,
  until its buckets are full again (at most 50 s after its last request, and the minute's round). The log has numbers only: how
  many requests of each kind were refused in the last minute, and to how many clients.
- **Settings for following a line (`trace_options`) are refused** at the gateway: with them a short line can be a search over
  a whole country. The apps don't send any; our traffic service does, but it asks the router itself.
- **Any answer but 429 lets the request pass, and so does none** (300 ms to connect, 500 ms to answer): with the
  container stopped, stuck or missing the map works as before, without limits. (400 and 431 don't: a request with
  headers the service can't read must not be free.)
- **Questions to the router go in the body of a POST only**, as the apps send them. Valhalla also reads them from the address
  and then ignores the body, which is what the price is made from.

## How we know that people don't hit it
`journeys_stay_far_below_the_limits` replays what the web app really asked during visits to openwebmap.org
(`apps/geocoder/testdata/limits`), with a clock of its own:

| | fullest bucket |
|---|---|
| one person who plans without a pause for an hour | 6 % (routing) |
| one person who plans rides of 160 km without a pause for an hour | 13 % |
| one person who drives with navigation and leaves the route again and again | 1 % |
| 15 people behind one address who never pause | 23 % |
| 20 people behind one address, all starting within a minute | 48 % |

`scripts/bench/limits.ts` lets a script with 150 connections loose on the real gateway and the real service, in front of a
stand-in for the router (six places, 0.2 s for a drive of 500 km, 3 and 13 s for a ride of 290 km with and without lower
bounds), while 20 people behind one address use the map. On a GitHub runner (2026-12-25):

| somebody else's short route | without limits | with |
|---|---|---|
| before the script | 0.1 s | 0.1 s |
| its first 15 s | no answer in 15 s | 0.1 s (95 %: 0.4 s) |
| after that | no answer in 15 s | 0.1 s |

The script got 119 routes and 57,653 refusals, and none of the 20 people's 2,042 requests was refused. A tile took
0.61 ms without the question to the limits and 0.59 ms with it: no difference that can be measured.

## Consequences
- A script still gets a lot: all of the router for its first seconds (3,000 points are 60 s of one thread), then a
  third of it. Three such clients at once still make routing slow. The limits can be changed without a new
  version (`LIMIT_ROUTE`, `LIMIT_SEARCH`, `LIMIT_TILES`, `LIMIT_PACKS`).
- The price is an estimate from the question. Where a car's destination can't be reached (closed off, a private road), the
  router looks at up to 500,000 roads before it gives up ([ADR 0023](0023-lower-bounds-for-long-routes.md)), which takes 0.5 to 3 s of a
  thread _(estimate)_ and costs as little as any short route. One script that builds
  such questions on purpose can still take routing down for everybody. That has to be solved in the router, for example with a patience that grows with the distance.
- This isn't protection against an attack from many addresses, or with thousands of open connections.
  There is no limit on how many downloads one client runs at the same time either.
- Behind a proxy the gateway doesn't trust, or Docker's userland proxy, all visitors would share one client's
  limits ([hosting.md](../hosting.md#client-addresses-behind-a-cdn)).
- Every tile, search and route asks one more question inside the server.
- When a client asks something new of Valhalla, its price has to be written in `limits.rs`.
- Where one of several requests is refused in the background (the order of stops, a meeting point, the car's
  spoken search), the apps still show their general message.
