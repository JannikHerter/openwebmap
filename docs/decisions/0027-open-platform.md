# 0027 — Other websites may use our map and services, also with code written for the Google Maps JavaScript API

Status: proposed (2026-12-24). Nothing is open yet: the owner decides that.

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
- No request ever goes to Google, also not for marker pictures a site names there: ours stand in for them.
- It says "compatible with the Google Maps JavaScript API" and lists what is missing. It isn't called a clone,
  and no name, path or package has `google` or `gmaps` in it.

**The interfaces** (`apps/platform`)
- `/v1/search`, `/v1/reverse`, `/v1/route`, `/v1/route/optimized`, `/v1/matrix`, `/v1/isochrone`, `/v1/transit/plan`,
  `/v1/status`. The answers keep open forms that have clients already (Photon's, Valhalla's, MOTIS's).
  Whoever leaves us can take their code along.
- Only GET, no cookies, and only documented parameters go on to our services. Each answer names who has to be credited.
- The answers don't say who computed them. The engine on the visitor's own device (ADR 0026, proposed in #803)
  can answer the same questions instead of the server: the layer asks through one function (`services/api.ts`).

**A host name of its own**, given by whoever runs it, apart from the app's. It can move to another server or
behind a CDN alone, and nothing of the app shares an origin with other sites.

**Versions.** The number is in the address (`/v1/…`, `/compat/v1/…`). Within one, things are only added. A
new number runs beside the old one. We say so 12 months before an old one ends, if we can keep the server
running that long: a hobby project can't promise more, and says that.

**Limits instead of keys.** A key means an account, a form and somebody's data, and it is public in the page's
source anyway. We count instead, in memory, until midnight UTC:

| What | Free for each site and day | For all sites together |
|---|---|---|
| first map views | 20,000 | 500,000 |
| questions, in points: search 1, route 5, transit plan 25 | 5,000 | 500,000 |

- A site is the `Origin` the browser sends. A script in a page can't change it, a program outside a browser can.
  That one runs into the limit per visitor (60 points at once, 2 a second, 2,000 a day: less than a site has, so one
  address can't use up somebody's site) and the one for all sites.
- Few questions of other sites run at the same time (16 searches, 2 routes, 1 plan), so our own visitors come first.
- The operator can give a site more or block it (`OWM_PLATFORM_SITES`).
- A site that needs more takes its own server: the same images, the same data files, one more line in its page.

**Privacy.** We learn which site asks and count that. We write down no address of a visitor, nor what they look for,
and never put a visitor and a site together. No cookies, no storage. The page itself isn't sent (`Referrer-Policy`).

**Off unless switched on, piece by piece:** the host (a compose file), each interface, the layer, and live
traffic in others' routes. The layer can go without the interfaces if somebody objects to it.

**Licence of the layer: Apache-2.0** _(proposed, the owner decides)_. Under the AGPL a company's lawyer would
have to ask whether the page's own code is covered. The server stays AGPL. Until then the package says
AGPL, because its engine still takes the map style from `apps/web`: the style has to move into a package of
its own first.

## Consequences
- What is served to other sites is a promise. A change of an answer's form in our services now also has to keep `/v1`.
- Two implementations of the same behaviour: each new part of the interface needs a test, and the
  comparison with the published types (`conformance.test.ts`) lists what we lack.
- Not offered, because their terms don't allow handing them on or are unclear: Swiss charging stations, MeteoAlarm,
  closures of the Autobahn GmbH, aerial images. `satellite` shows the road map.
- Outside our countries a site gets a coarse map without search and routing.
- Before opening: a lawyer's answers to the [open questions](../research/2026-12-open-platform-law.md#ask-a-lawyer-before-going-public),
  terms, and the privacy page's part for visitors of other sites (with the hash kept up to a day after heavy use).
