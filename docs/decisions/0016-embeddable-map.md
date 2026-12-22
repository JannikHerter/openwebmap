# 0016 — An embeddable map as a page of its own

Status: proposed (2026-12-06)

## Context
Shops, clubs and event pages put a map on their website with an `<iframe>` (Google Maps:
Share → "Embed a map"). OpenWebMap had no such option, and couldn't: the gateway sends
`frame-ancestors 'none'` and `X-Frame-Options: DENY` for every page, so that no site can frame
the app and trick a visitor into e.g. "Start sharing" (live location, ADR 0009). The full app
(search bar, chips, panels) wouldn't suit a 600 × 450 frame anyway.

Options looked at:
1. **`?embed=1` on the app**: hides the UI with a flag. The gateway decides framing per path,
   not per query, so the whole app would have to become frameable, and the flag could be
   removed by whoever builds the frame. It would also load the whole app (React, state,
   service worker) for a map with a pin.
2. **A page of its own, `/embed`** (chosen): `embed.html` with its own small entry
   (`src/embed/main.ts`, no React), sharing MapLibre and the style code with the app.
3. **A static image** (a rendered PNG per place): no interaction, a server-side renderer to
   run and cache. Not needed: the tiles are already static files.

## Decision
- `/embed` takes the app's own link parameters (`place`, `name`, `osm`, `cat`; `dir`, `names`,
  `mode` and the route options; the `#map=` view) and two of its own: `shape`, the route's
  line as an encoded polyline (precision 5, simplified until it fits 2,000 characters), and
  `theme=light|dark` (left out: the visitor's `prefers-color-scheme`). "View larger map"
  opens the same parameters in the app, in a new tab.
- Only `/embed` may be framed: `frame-ancestors *` and no `X-Frame-Options` for that path;
  everything else keeps `'none'`/`DENY`. The page can only pan, zoom and open links in a new
  tab, so there is nothing to trick a visitor into.
- The route is drawn from `shape`, not asked from Valhalla on every page view: an embed on a
  busy page costs static files only, and the line doesn't change under the site owner.
- The embed writes no storage (it only reads the language a visitor may have picked in the
  app, through `lib/i18n.ts`), sets no cookies, registers no service worker (the app's
  worker leaves `/embed` alone) and makes no third-party requests (same CSP as the app).
  Browsers partition third-party storage per top-level site anyway (Chrome since 115,
  Firefox's Total Cookie Protection, Safari), so the embed could never see a visitor's saved
  places. A `sandbox` attribute without `allow-same-origin` isn't supported: the frame's
  origin is then opaque, and its scripts and tiles (CORS requests to us) don't load.
- Scrolling the host page isn't captured: MapLibre's cooperative gestures (Ctrl/⌘ + scroll to
  zoom, two fingers on touch screens), like other embedded maps.
- The app's place card and route actions get an "Embed" button: a dialog with size presets
  (400 × 300, 600 × 450, 800 × 600, custom), the colour choice, a live preview and the
  `<iframe>` HTML (`loading="lazy"`, no `referrerpolicy`) to copy.

## Consequences
- Load: every embed view downloads the style's tiles, glyphs and sprite from our box.
  Browsers partition their HTTP cache per top-level site too, so a visitor's cache from
  openwebmap.org doesn't help on a shop's page. A first 600 × 450 view is about 0.8 MB
  ([hosting.md](../hosting.md#embeds)), later ones on the same site mostly come from the
  browser's cache. `loading="lazy"` keeps a map further down a page from loading at all
  until it is scrolled to. There is no rate limit on
  `/tiles` today; a single very popular embed would show up as tile bandwidth, which a CDN or
  a per-IP limit on `/tiles` would handle (hosting.md).
- The snippet's route doesn't follow later road changes or live traffic; the larger map does.
- The snippet sets no `referrerpolicy`, so the browser's default
  (`strict-origin-when-cross-origin`) sends the embedding site's origin with the request for
  `/embed`, never the page's path. The gateway keeps no access log, so nothing is stored; but
  if one site's embeds ever load the box, a `header Referer` rule can limit or block that site,
  which `no-referrer` would rule out. A site owner can still add `referrerpolicy` to the
  snippet. Requests from inside the embed (tiles, fonts) send no referrer (`embed.html`).
- One more page to keep working: `pnpm --filter @openwebmap/web test:e2e` covers it
  (`e2e/embed.e2e.ts`, and `src/embed/embedPage.app.test.ts` in Vitest), `scripts/ci/smoke-gateway.sh` checks its headers.
- Not in the Android app: embedding is a website feature. The app's share links open the web
  app, where the Embed button is.
