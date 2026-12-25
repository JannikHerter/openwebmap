# 0024 — The page brings a map with it, before any app code

Status: proposed (2026-12-24)

## Context
On a phone with 1.6 Mbit/s and 150 ms round trip, the first visit showed a search box after 2.7 s and
a map after 8 s: the app and MapLibre are 600 kB, and the map starts after them (`speed`, simulated).
The page itself is there after 0.5 s and was empty until then. Smaller or later files can't change the order.

Looked at:

1. **A picture of the map in the page.** Needs one per theme, language, screen size and pixel ratio,
   can't be zoomed, and its names would be pixels.
2. **SVG in the page.** One per theme, about twice as large as a tile, and slow to move.
3. **MapLibre first, the app after it.** Its 300 kB alone take 1.5 s on that line.
4. **A map tile in the page and a small renderer of our own** (chosen): the data once for all
   languages, themes and screens.

## Decision
- `index.html` carries one vector tile of the view the app opens with (`src/first/overview.mvt`,
  50 kB with Brotli, made by `scripts/first-map.ts`), our map style for both themes and the
  code that draws it on a canvas (`src/first`, 10 kB together). It runs while the page
  still loads.
- **It evaluates our real style**, with a small interpreter of the expressions the style uses. A
  test compares each of them with MapLibre's result. So there is no second style to maintain, and
  the app's map appears in the same place with the same colours. Icons, road shields and
  street names along lines are left to the app.
- **It scrolls, it isn't moved by JavaScript.** The app's start keeps a slow phone's main thread
  busy for up to a second at a time. The map is a canvas 200 px larger than the screen
  in an element that scrolls, which the browser does without the page. In Chrome on an Android
  emulator all touches got through while the page was blocked.
- **The processor draws it, not the GPU** (`willReadFrequently` on the canvas). On a Galaxy A52s
  Firefox 150 left areas out when the GPU drew them, another part each time: of four drawings of the
  same view one was right, the others had 13 to 22 % wrong pixels. Smaller paths, only the shapes on
  the screen, or drawing in stripes didn't cure it. The processor was right six times out of six, in 52 ms
  instead of about 110 ms.
- **The app's map takes over** (`src/first/handover.ts`): invisible at first, it follows the start
  map's camera, and appears once it has drawn the same view, also under a finger. The search
  box hands over its text and cursor once somebody has left it, or 2 s after the last key if it shows
  no results. On the phone the key that came as the boxes changed was lost, and a tap on a result could
  have hit the app's different list.
- **The app starts after the start map's first frame** (`startApp` in `first-plugin.ts`, a file of
  200 bytes). On a reload its files are on the phone already: it started right behind the drawing, and
  the browser showed the finished map only when the app was done.
- **Only where it is right for sure:** on phones, in and around the default view, with the
  normal base map. For another view or base map the page shows the search box over an empty map,
  and the app's map from its first tile on: never a picture of another place. A place, a route or a
  tilted map opens as before.
- **The view comes from the address in the browser** (`#map=…`), or from the last visit
  (`src/map/openLastView.ts` puts it into the address first). The server doesn't see it and
  isn't told: the page is the same file for everyone, so it stays cacheable and private.
- **The inline scripts are allowed by their hashes** in the Content-Security-Policy, not by
  `unsafe-inline`. The build writes them to `first-csp.txt`, which Caddy puts into the header. If
  the file is missing the scripts are blocked and the app starts as it did before.

## Consequences
- First visit on that line: search box 2.74 → 0.52 s, map 7.96 → 1.37 s. Reload: map 1.81 → 0.9 s. For
  the start map this is the first frame that shows it, for the app's map its first tile, a little
  before it shows.
- The page has 65 kB instead of 2 kB, so the app itself is there about 0.3 to 0.5 s later on
  that line. A page that hasn't changed is answered with 304.
- Drawing twice costs processor time. The simulated phone draws the canvas in software: 0.47 s of
  the 1.37 s. How long a cheap phone's GPU takes for it is not measured yet.
- Without WebGL the start map goes when the app says so: it couldn't show what somebody looks for.
- `src/first/first.css` repeats what `styles.css` says about the search box. `e2e/first.e2e.ts`
  compares the two in a browser.
- A new style expression that the interpreter doesn't know fails `src/first/style.test.ts`.
