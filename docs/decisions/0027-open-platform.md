# 0027 — Other websites may use our map and services, also with code written for the Google Maps JavaScript API

Status: proposed (2026-12-24, smaller since 2026-12-26). Nothing is open yet: the owner decides that.

## Context
A website that shows a map has three ways today: pay a large company, whose script also sees every visitor,
frame our `/embed` ([0016](0016-embeddable-map.md)), or build something of its own from open parts.
Most sites already have code for the Google Maps JavaScript API. If it ran on our map unchanged, they
could switch by changing one address.

Three questions could kill the idea: whether real sites' code runs on a rebuilt interface, whether we may
do that, and whether one small server can carry it. They were tried first
([research](../research/2026-12-open-platform.md), [law](../research/2026-12-open-platform-law.md)).

Options for the layer:
1. **Translate a site's code** (a tool that rewrites it for MapLibre): every site is a project of its own, and
   plugins from a CDN can't be rewritten.
2. **Shims over MapLibre's own markers and popups:** small, but MapLibre's objects behave differently in the
   details plugins count on (panes, pixel projection, events, when things exist), and nothing works until a
   megabyte has loaded, while old pages use the objects in the line after the script.
3. **The interface rebuilt on its documentation, MapLibre only for the ground** (chosen).

## Decision

**The layer** (`packages/compat`)
- One small script defines `google.maps` at once. Markers, windows, shapes and overlays are its own HTML and
  SVG, placed by plain Mercator arithmetic. MapLibre with our style is a second file, loaded behind it when a
  page shows a map. A page keeps its markers even where the ground can't be drawn.
- Built from the published types (MIT), the documentation (CC BY 4.0) and Google's open examples (Apache-2.0).
  Nobody who works on it loads or reads Google's script, uses a key, or copies its look. The pin,
  colours and controls are ours. [`packages/compat/SOURCES.md`](../../packages/compat/SOURCES.md) keeps the list.
- The layer itself never asks Google for anything: where a site names a marker, glyph or cursor picture there, ours stands in.
  What a page or its plugins load past the layer (fonts, an old clusterer's pictures, tiles, HTML of their own) still goes
  where the page says.
- **It says no where it doesn't know.** Public transport, "open now", prices, ratings and unknown kinds of place are refused
  with `REQUEST_DENIED` and a line in the console, never answered with something else. What a place's data lacks stays unset.
- **First only the map:** maps, markers, windows and shapes. Search and routes (the interfaces below) stay switched off until a few
  sites have used the map. Without them the layer answers `REQUEST_DENIED`, which pages know how to handle.
- It says "compatible with the Google Maps JavaScript API" and lists what is missing. It isn't called a clone,
  and no name, path or package has `google` or `gmaps` in it.

**The interfaces** (`apps/platform`)
- `/v0/search`, `/v0/reverse`, `/v0/route`, `/v0/route/optimized`, `/v0/matrix`, `/v0/isochrone`,
  `/v0/status`. The answers keep open forms that have clients already (Photon's, Valhalla's).
  Whoever leaves us can take their code along.
- No public transport for now. A plan makes up to six searches of its own at the router, past the places kept for
  our own visitors, and hundreds of publishers of timetables would have to be credited.
- Only GET, no cookies, and only documented parameters go on to our services. Each answer names who has to be credited.
- The answers don't say who computed them. The engine on the visitor's own device (ADR 0026, proposed in #803)
  can answer the same questions instead of the server: the layer asks through one function (`services/api.ts`).

**A host name of its own**, given by whoever runs it, apart from the app's. It can move to another server or
behind a CDN alone, and nothing of the app shares an origin with other sites.

**Versions.** The number is in the address (`/v0/…`, `/compat/v0/…`). 0 means a trial: anything may still change. It
becomes 1 when a few real sites have used it, because from then on addresses, ids and behaviour have to stay for people we
don't know. Within 1 things are only added, a new number runs beside the old one, and we say so 12 months before
an old one ends, if we can keep the server running that long: a hobby project can't promise more, and says that.

**Limits instead of keys.** A key means an account, a form and somebody's data, and it is public in the page's
source anyway. We count instead, in memory. Two kinds of limits:

*Hard ones, which no name changes:*

| | One address | All other sites together, a day (UTC) |
|---|---|---|
| the map's files and the layer | our apps' limits ([0030](0030-limits-per-client.md)); 200 MB at once, 1 MB a second, 3 GB a day; only pieces up to 4 MB | 500 GB (the small script a tenth more, because pages break without it), and 128 downloads at a time |
| questions | our apps' limits and prices; 100 points at once, 2 a second, 2,000 a day | 500,000 points, and 2 searches and 2 routes at a time |

- One address has one amount for our apps and for other sites, counted by the same service. Without that service other sites
  get no answers, while our apps go on.
- Routes of other sites take the places of our apps' searches that nobody waits for, so two of the router's six threads stay free
  for whoever does wait. `scripts/ci/smoke-platform.ts` lets both loose on the real gateway.

*An estimate, for fairness between sites:* 20 GB and 5,000 points a day for each site. A site is the `Origin` the browser sends. A script
in a page can't change it, but a program outside a browser can write any name there, and each subdomain counts for
itself. So nobody gets *more* by a name (there are no larger shares), and somebody with three addresses could use up a
site's share for the day. The same holds for blocking a site (`OWM_PLATFORM_BLOCKED`): it works for
its visitors' browsers, which is what a site is.

A site that needs more takes its own server: the same images, the same data files, one more line in its page.

**Privacy.** We learn which site asks and count that. We write down no address of a visitor, nor what they look for,
and never put a visitor and a site together: the counters are apart, and the gateway's error log leaves the request out
(`log` in the Caddyfile). No cookies, no storage. The page itself isn't sent (`Referrer-Policy`).

**Off unless switched on, piece by piece:** the host (a compose file), each interface, the layer, and live
traffic in others' routes. The layer can go without the interfaces if somebody objects to it.

**Licence of the layer: Apache-2.0** _(proposed, the owner decides)_. Under the AGPL a company's lawyer would
have to ask whether the page's own code is covered. The server stays AGPL. Until then the package says
AGPL, because its engine still takes the map style from `apps/web`: the style has to move into a package of
its own first.

## Consequences
- From version 1 on, what is served to other sites is a promise. A change of an answer's form in our services will also have to keep `/v1`.
- Two implementations of the same behaviour: each new part of the interface needs a test, and the
  comparison with the published types (`conformance.test.ts`) lists what we lack.
- Not offered, because their terms don't allow handing them on or are unclear: Swiss charging stations, MeteoAlarm,
  closures of the Autobahn GmbH, aerial images. `satellite` shows the road map.
- Outside our countries a site gets a coarse map without search and routing.
- Before opening: a lawyer's answers to the [open questions](../research/2026-12-open-platform-law.md#ask-a-lawyer-before-going-public),
  terms, and the privacy page's part for visitors of other sites (with the hash kept up to a day after heavy use).
