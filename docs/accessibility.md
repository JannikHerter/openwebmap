# Accessibility: the map by keyboard and screen reader

The panels, search and controls are ordinary HTML with labels. The map is a WebGL canvas, and a
screen reader gets nothing from a canvas. This page covers how the web app makes the map itself
usable without a mouse or without sight, why it was built this way, and what is still missing.
Code: `apps/web/src/map/MapKeyboard.tsx` (DOM, events), `mapA11y.ts` (pure, unit-tested),
`ui/ShortcutsDialog.tsx`; tests in `map/MapKeyboard.app.test.ts`, and one journey in a browser,
`apps/web/e2e/keyboard.e2e.ts`.

## What the web app does

- **Role and instructions.** The canvas (focusable, made by MapLibre) is `role="application"`,
  named "Map", and described (`aria-describedby`) by short instructions in the UI language.
  `application` matters: in a `region`, NVDA/JAWS/Orca stay in browse mode and use the arrow
  keys for their reading cursor, not for the map. Google Maps uses the same role for the same
  reason. Only the canvas is an application; panels stay normal documents.
- **Numbered things in view.** While the canvas has keyboard focus (`:focus-visible`, or after
  a key press), the traffic reports, saved places, POIs and (when zoomed out, without POIs) towns drawn in
  view get numbered badges 1–9. They are nearest to the visible centre first, with reports
  ahead of places at about the same distance. Only what a sighted user can see counts: symbols
  MapLibre actually placed (`queryRenderedFeatures`) that no panel or control covers
  (`elementFromPoint`). A number key "clicks" the thing: a synthetic `MapMouseEvent` at its
  screen point goes through the same handlers as the mouse (place card, traffic popup). It
  needs no second code path, and it can't drift from what a click does.
- **Centre.** A ring marks the middle of the part of the map no panel covers. **Enter** clicks
  there (place or "what's here" pin); the **Menu key / Shift+F10** opens the right-click menu
  there (directions from/to here, measure, report a problem). With the centre covered (a tall
  sheet on a phone) both say so instead of acting on a spot nobody sees.
- **Spoken summary.** After the map stops moving (`idle`, not during the move, as Azure Maps
  advises), a polite live region says the street under the centre, the town, the zoom and
  the numbered list: "Centre: Pariser Platz. Zoom 17. 9 shown: 1: Commerzbank; 2: Berlin
  Tourist Info, Information; …". **I** says it again.
- **Focus.** A card opened by keyboard takes focus on its heading; Escape closes it and focus
  returns to the map (not to the search box, as after a mouse click). A traffic popup gets
  focus on its × (MapLibre's `focusAfterOpen`). Escape closes popups and the context menu,
  and focus goes back to the map. Late content (a report that loads, a lazy card) doesn't
  pull focus back from where the user has gone meanwhile. The canvas has a 3 px focus ring
  inside its edge.
- **Shortcuts.** On the map, **?** opens a dialog that lists all shortcuts and **/** jumps to
  the search box. If you press Escape before clicking or leaving the field, you return
  to the map. MapLibre's own keys still work: arrows pan, +/− zoom, Shift+arrows
  rotate/tilt. Held keys don't repeat (no 30 clicks a second).
- **Stable numbers.** A number opens what was shown and announced, where it is now (also while
  the map moves; out of sight it says so). If the numbering changes without a move (a traffic
  report comes or goes), the new list is announced. Things drawn on top of each other get one
  number, the topmost: a click there only reaches that one. Only what a click at its point
  really opens is numbered (by the click handlers' own rules: no POI under a route overlay),
  and that is checked again when the key is pressed.

All strings are in `i18n.ts` in four languages.

## Approaches considered

| Approach | Used by | Verdict |
| --- | --- | --- |
| Mirror rendered features into positioned, focusable `<button>`s | mapbox-gl-accessibility (unmaintained "work in progress", Mapbox GL ≤ 1) | Every POI becomes a Tab stop (60+ at zoom 17), focus is lost when a move removes the focused button, and the buttons are rebuilt on every move. Fine for a handful of markers, not for a basemap. |
| Numbered "feature index" + number keys + live region | Google Maps ("Get details about a place by pressing its corresponding number key"), MapML.js Feature Index (1–8, 9 = more) | **Chosen.** One Tab stop for the map, the same numbers for sighted keyboard users and screen reader users, at most 9 to listen to, nothing to rebuild while moving. |
| Arrow keys move between markers | Google Maps JS API (advanced markers), Leaflet (markers are Tab stops) | Our arrow keys pan the map (MapLibre default, users expect it). |
| Text alternative only (list of places) | Accessibility guides (MN.IT, BOIA) | We already have one: categories ("Nearby") and search are lists. It's not enough on its own: what's *drawn* (traffic reports, POIs without a category chip) stays out of reach. |
| A plugin | — | None exists for MapLibre GL JS 6. The Mapbox one is unmaintained and has the problems above. Our code is about 400 lines and needs no dependency. |

WCAG 2.2 criteria this covers: 2.1.1 Keyboard (POIs and reports were mouse-only), 1.3.1/4.1.2
(map role and name), 2.4.7/2.4.11 Focus visible / not obscured (canvas ring; the badges
don't cover focus), 4.1.3 Status messages (summary in a live region), 3.3.2/3.3.5 Help
(instructions, shortcut list). Single-key shortcuts (2.1.4) are fine: all of them (digits, Enter, I, ? and
/) only work while the map has focus, the exception the criterion allows.

## Verifying

- `pnpm exec vitest run --project @openwebmap/web MapKeyboard`: numbers open a card and a traffic
  report, Escape returns to the map, Enter and Shift+F10 at the centre, the summary after
  zooming, I, a number with nothing behind it, ? and /, and a mouse click.
- `pnpm --filter @openwebmap/web test:e2e e2e/keyboard.e2e.ts`: Tab to the map and a drawn place
  by its number in a real browser, and no badges after a mouse click.
- axe-core (WCAG 2.2 AA + best practice) on the home view: production has 1 moderate finding
  ("region": the `h1`, scale bar and attribution outside landmarks). The branch has the same
  one, nothing new. Tab walk: every focused element shows a focus indicator.
- Screen reader: not yet tested with a real one. Orca isn't installed on the development PC.
  Playwright checks the accessibility tree Chromium hands to screen readers (role,
  name, description), and the live region text. To try it: install `orca`, start it
  (Super+Alt+S), Tab to the map. You should hear "Map, application" and the instructions,
  then the summary. NVDA and JAWS should switch to focus mode on the application by
  themselves.

## Not done yet

- **Routes.** Route lines and alternative routes aren't numbered: the directions panel lists
  them already. Transit stops and street-photo lines aren't numbered either.
- **More than nine.** Like Google, only nine at a time: zoom in for others. MapML's "9 = more"
  paging could follow.
- **Traffic popup content.** Focus lands on the ×, so the screen reader reads "Close" first and
  the report after it (Shift+Tab or browse mode). A popup with a heading that takes focus would
  be nicer; it would replace MapLibre's popup for reports.
- **"What changed."** The summary lists what's in view after each move. It doesn't say what's
  new compared with before.
- **Nothing at the centre.** Enter on an empty spot zoomed far out (below 9, where the map
  doesn't drop a pin) does nothing and says nothing yet.
- **Click modes.** In directions or while measuring, a number does what a click on that place
  does there: it fills the next waypoint with the place, or adds a measuring point.
- **Navigation.** While navigating the numbers are still shown and read, but clicks (and so
  they) do nothing.

## Wheelchair routes: what they check and what they don't

"Wheelchair: avoid steps" on the Walk tab asks Valhalla for its `wheelchair` pedestrian type. It
gives steps a penalty of 600 s, so a route can still have some: both apps then ask for a way round
and say so when there is none. It knows nothing about kerbs
([valhalla#5228](https://github.com/valhalla/valhalla/issues/5228)), its slope check is commented
out, and widths aren't used. So the option isn't called "accessible", and the route always says
that kerbs, width and slope aren't checked. **Don't drop that line or soften it** until a route
really checks them: someone who trusts it and meets a 12 cm kerb is stranded. An unknown value
must never look like a good one.

Sometimes the nearest path to the start or destination is itself a staircase or an escalator.
If excluding it leaves no route, both apps try once more at the same pin, allowing a path
within 5 m and dropping the extra penalty for lifts. They check the returned line against both
the pin and the old endpoint (at most 5 m from each), keep all other stops where they were and
reject directions that still use steps or escalators. Paths that close can be on different
floors, so both apps name the affected stop and ask to check the entrance and floor beside Start
and during guidance. A reroute can need this path too.

## Android (TalkBack)

The app's map is a MapLibre Native `MapView` with `contentDescription` "Map" (`MapSurface.kt`).
For TalkBack it's one opaque view. To match the web:

1. An `ExploreByTouchHelper` on the `MapView` (Android's standard way to expose parts of a custom
   view). Its virtual views are the same items as `collect()` on the web: event points, POIs,
   towns from `map.queryRenderedFeatures(visibleRect, layers)`, each with its screen rect and
   label. Exploring by touch then reads the POI under the finger. Swipe right/left steps through
   them (nearest to the centre first). Double-tap calls `MapController.hitTest(point)` →
   `onTap`, the same path as a tap. The order and labels port from `mapA11y.ts` to `core/`
   (the web/Android rule in AGENTS.md).
2. Panning under TalkBack takes two-finger swipes. Zooming works through the labelled + and −
   buttons (`Chrome.kt`). Custom accessibility actions on the map view ("What's here",
   "Directions from here", "Measure") stand in for the long-press menu, which TalkBack users
   can't reach.
3. After a move, `announceForAccessibility` is deprecated: set a polite live region
   (`accessibilityLiveRegion`) on a small hidden text view with the same summary.
4. Hardware keyboards and Chromebooks: `onKeyDown` with the same keys as the web (digits,
   Enter, ?).
5. Test with TalkBack on the A52s and with Accessibility Scanner.
