# AGENTS.md

Instructions for AI coding agents (and humans) working on OpenWebMap.

## What this is

OpenWebMap is an open-source, web-first alternative to Google Maps built on OpenStreetMap.
Its differentiator is **live traffic from public open-data feeds**: road-authority data
(DATEX II national access points, motorway operators) is matched onto the OSM road network
and fed into the router, so routes avoid closures and jams.

Current region: **51 countries of Europe**, all but Belarus, Russia and Ukraine
(see `scripts/data/regions.sh` and docs/rollout-europe.md#which-countries).

## Repository layout

```
apps/web                 Web app (Vite + React + MapLibre GL). No backend of its own. Our own map
                         style in src/map/basemap (ADR 0015, docs/map-style.md).
apps/traffic             Traffic service (Node + Hono): polls feeds, map-matches them,
                         writes live speeds into Valhalla's traffic.tar, serves /v1 API.
apps/places              Places service (Node + Hono): photos (Commons, Panoramax), descriptions,
                         travel guides (Wikipedia, Wikivoyage) and reviews (Mangrove) for place
                         cards, via a signed, caching image proxy; aerial imagery tiles from
                         whitelisted government WMS/WMTS (ADR 0008); rain radar (DWD); live EV
                         charging, weather warnings and air quality (polled feeds); the
                         end-to-end encrypted live-location relay (ADR 0009, in memory only);
                         the Android app's offline region files, assembled from recipes of
                         the main archives (ADR 0018); shared place links' previews in
                         messengers (a page with Open Graph tags and a map image it draws).
apps/geocoder            Search (/api/search): our geocoder in Rust on tantivy with Photon's HTTP
                         API (ADR 0011), built from the Photon dumps; eval/ compares it with
                         Photon per category (TypeScript). The ranking itself is in
                         engine/crates/owm-search, which reads an index through a trait. Also `geocoder limits`,
                         what one client may ask of routing, search and tiles (ADR 0030), a container of its own.
apps/tiles               `owm-tiles` (Rust): makes downloaded PMTiles archives smaller, tile by tile. `slim`
                         leaves out of the basemap what no app reads, by the rules in keep.json
                         (docs/map-style.md#slim-tiles), `terrain` coarsens the terrain's height
                         steps. The data scripts run it in a container (scripts/data/convert-tiles.sh).
apps/transit             Public transport plans (/api/transit/v6/plan, Node + Hono): walks and
                         shared bikes/scooters/cars (GBFS) to and from the stops, and drives to
                         park-and-ride car parks at the start, via Valhalla, handed to MOTIS as
                         offsets; MOTIS has no street graph (ADR 0012). replay/ (Rust, research, built in Docker:
                         see its README) sends travellers through past days to compare ways to plan. Also where designed
                         Tours start and hikes by public transport (Stages of hiking routes).
apps/archive             Records the traffic and realtime feeds for good (ADR 0031): asks the traffic and
                         transit services over the local network, writes data/archive. Never put
                         anything about a person or a vehicle into it (docs/data-sources/archive.md).
apps/signs               Lists the roads whose speed limit is probably wrong on the map: road signs in open
                         street photos (Panoramax) and Flanders' sign register against the router's
                         limits. By hand, no service; the web app's layer "Speed limits to check" asks
                         people about them (src/signs). docs/data-sources/street-signs.md.
apps/android             Android app with Android Auto (Kotlin, Compose, MapLibre Native; ADR 0013):
                         a second client of the gateway. `core/` ports the web app's search,
                         routing, traffic and navigation logic; docs/android.md.
engine/                  Rust that apps and server share. `owm-core`: logic that both apps need (opening hours,
                         alternative routes, fares; navigation is moving), behind `owm-ffi`, WebAssembly in the web app and a native
                         library in the Android app; their builds compile it (build.sh, ADR 0025). `owm-store` reads packs,
                         static files of blocks, by byte range; `owm-search` is the search's ranking; `owm-graph` is the
                         road graph in cells of a pack, which tools/graph-pack makes from Valhalla's graph;
                         `owm-route` finds routes in it (ADR 0026, docs/engine-routing.md);
                         `owm-map` is the basemap's tiles in little more than half of gzip's size, which
                         tools/map-pack makes and checks;
                         `owm-heights` makes terrain tiles from heights stored near their source's resolution,
                         in packs that tools/height-pack makes and checks (ADR 0026).
                         `tools/owm-living` (ADR 0028, not in use yet): OSM as a store that takes its
                         changes, and the map tiles made from it.
packages/shared          Types shared by the apps (traffic + places API contracts).
packages/valhalla-traffic  Reader/writer for Valhalla's live traffic archive + GraphId utils.
infra/                   docker-compose (Valhalla, geocoder, MOTIS, transit, Caddy gateway, traffic,
                         …), memory limits per box size (compose.8gb/12gb/16gb.yml), TLS
                         (compose.tls.yml), images from CI (compose.images.yml), Dockerfiles.
scripts/data/            Downloading and preparing map data (OSM, Photon dumps → geocoder index,
                         PMTiles, terrain, fonts).
docs/                    Architecture, data sources, hosting, decisions (ADRs), research.
data/                    Downloaded/generated data. Git-ignored. Tens of GB.
```

Read `docs/architecture.md` before larger changes.

## Commands

```bash
pnpm install            # Node >= 24, pnpm 12
scripts/dev/setup-worktree.sh   # a fresh git worktree: pnpm install + links to the main checkout's data/
pnpm check              # lint + typecheck + unit tests — run before every commit
pnpm lint / pnpm fix    # Biome (lint + format)
pnpm typecheck
pnpm test               # Vitest (all workspaces)
pnpm exec vitest run --project @openwebmap/web <file>   # web tests, the whole app included (*.app.test.ts)
pnpm dev:web:agent      # interactive agent work only, closes after 10 idle minutes
pnpm dev:web            # web app on http://localhost:5173, in a git worktree on its own port
                        # (needs the gateway on :8080)
pnpm --filter @openwebmap/web dev-url   # this checkout's dev server URL
pnpm dev:traffic        # traffic service on :8090 with file watching
pnpm dev:places         # places service on :8091 with file watching
pnpm dev:transit        # transit service on :8096 (needs Valhalla :8002 and MOTIS :8095)
pnpm infra:up           # Valhalla, geocoder, MOTIS, transit service, gateway in Docker
pnpm translations       # what the languages that may miss texts miss (docs/i18n.md)
pnpm --filter @openwebmap/web test:e2e     # Playwright e2e (needs the running stack)
pnpm --filter @openwebmap/web screenshot <url> <out.png> [--mobile] [--dark]
pnpm --filter @openwebmap/web speed [<A> <B>] [--only=load]   # is my build slower than main, and where? Counted, right on a busy machine too (docs/development.md#is-my-build-slower)
node scripts/bench/waits.ts --to live=https://openwebmap.org --out <f.json>   # how long people wait for search, routes, trips …; --compare two runs (docs/development.md#what-do-users-wait-for)
pnpm --filter @openwebmap/web perf [firefox|zen]   # map frame times in a real Firefox-engine browser
pnpm --filter @openwebmap/web bench <urlA> <urlB>   # the same in real time, only for drawing and frame times and on a quiet machine (docs/development.md#in-real-time-bench)
scripts/dev/bench-gateway.sh start [--dist <dir>]   # a production gateway for a build, to bench it
pnpm --filter @openwebmap/web build && pnpm budgets   # bundle sizes, style size/layers vs. their budgets (CI's budgets job)
scripts/data/update-region.sh   # refresh/extend map data: tiles + search + routing in parallel
scripts/data/region-update.sh   # the monthly update on the serve host: built on GitHub Actions (region-data.yml), fetched, checked, swapped in (docs/hosting.md)
scripts/data/import-geocoder.sh # (re)build only the search index (data/geocoder/index)
scripts/data/build-shields.sh   # the road shields' tiles from the basemap (download.sh tiles runs it)
scripts/data/refresh-transit.sh # public transport timetables: download + import (daily: install-transit-timer.sh)
node scripts/data/transit-credits.ts   # the publishers the apps credit, after a change of transit-feeds.jsonl or of `TIMETABLES` in regions.sh
node scripts/data/terrain-credits.ts   # the terrain's publishers on the legal pages, after a Mapterhorn release (download-terrain.sh warns)
scripts/data/build-offline.sh   # the regions the Android app downloads for offline use (map, routing, search)
node scripts/data/warning-areas.ts      # the outlines of districts and regions that weather warnings name, when a country's districts change (docs/data-sources/weather.md#outlines-from-openstreetmap)
node scripts/data/place-kinds.ts <dir>   # the kinds of place the search knows, for web and Android, after a change of place-kinds-list.ts (docs/development.md)
node scripts/data/time-zones.ts <zip>   # the time zone borders of web, services and Android, when a border or a country's clock changes (docs/data-sources/time-zones.md)
(cd engine && cargo test)     # the shared logic's tests (rustup); the apps' builds compile it themselves, in Docker without Rust
pnpm --filter @openwebmap/geocoder test:rust   # the geocoder's Rust unit tests (in Docker)
pnpm --filter @openwebmap/web export-native-style   # the Android app's map styles, after a style change
pnpm --filter @openwebmap/web basemap-keep          # what the basemap must carry (apps/tiles/keep.json), after a style change
node apps/web/scripts/first-map.ts                  # the map the page brings with it (src/first/overview.mvt), after a change of the default view or of the style at zoom 5-7
pnpm --filter @openwebmap/web build-sprites         # POI icons + shields sprite, after a POI/shield/colour change
pnpm --filter @openwebmap/web reference-views <label> [--only=a,b]   # map style screenshots (docs/map-style.md)
(cd apps/android && ./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug)   # Android app (CI runs it on every PR that changes it)
apps/android/scripts/core-test.sh [<test class or folder> …]   # core/ tests without Gradle, compiles only what changed (docs/android.md#core-tests-without-gradle)
apps/android/maplibre/build.sh [version|source|archive]   # our MapLibre: its release with maplibre/patches (docs/android.md#our-maplibre)
apps/android/scripts/light-avd.sh                  # prepare the small OWM_Light_API_30 phone for the Device panel
apps/android/scripts/connected-test.sh <serial>     # its device tests on one device or emulator
apps/android/scripts/dhu/dhu.sh start <serial>     # Android Auto's desktop head unit for a real phone
apps/android/scripts/emulator-test.sh phone|phone-13|tablet [<Class>[#<method>]]   # the device tests on an emulator of their own, as CI runs them
node apps/geocoder/eval/run.ts --queries data/geocoder-eval/queries.jsonl \
  --engine new=http://localhost:2322 [--engine photon=http://localhost:2323]   # search quality
scripts/dev/heavy-lock.sh -- <command>   # shared queue, bounded web jobs may overlap (docs/development.md)
scripts/dev/wait-stack.sh [service …]    # wait until the Docker stack answers (exit 0/1 timeout/2 failed)
scripts/dev/update-stack.sh              # the shared Docker stack to origin/main, CI's images (docs/development.md#the-docker-stack)
scripts/backup.sh server|key|check|restore   # encrypted copy of the few files that can't be rebuilt (docs/hosting.md#backup)
scripts/dev/stack-version.sh             # which commit the stack runs, how far behind origin/main
scripts/dev/wait-device.sh <serial>      # wait until an emulator/device has booted
scripts/dev/wait-log.sh <file> <regex>   # wait for a line in a running job's log (--fail, --pid)
scripts/dev/wait-http.sh <url>           # wait until a dev server answers
```

First-time data setup is described in `docs/development.md`. `scripts/quickstart.sh <country>` does it for one
country; never run it on this machine, it is for a computer without a stack (`quickstart.yml` runs it on GitHub).

In a fresh git worktree run `scripts/dev/setup-worktree.sh` first: it installs the
dependencies and links the big `data/` folders to the main checkout's, so the data stays
shared. Don't copy data from the main checkout, and run the data scripts (download, import,
build, update-region) only there: through the links they change what the Docker stack serves
(docs/development.md#worktrees).

## Conventions

- TypeScript everywhere, strict mode, `noUncheckedIndexedAccess`. Node runs `.ts` files
  directly (type stripping), so **only erasable syntax**: no `enum`, no `namespace`, no
  constructor parameter properties. Import local files with the `.ts`/`.tsx` extension.
- Logic both apps need goes into `engine/crates/owm-core` (Rust, ADR 0025) once its area has moved there
  (opening hours, alternative routes, public transport fares; navigation is moving: `nav/`): change it there, never in an app. Its rules: docs/development.md#shared-logic-engine.
- The one exception is Rust: `engine/`, `apps/geocoder` (ADR 0011) and `apps/tiles`. The last two build in Docker
  (`rust:1-slim-bookworm`, `infra/geocoder/Dockerfile`, `infra/tiles/Dockerfile`, which also runs
  the unit tests of `apps/tiles`), no local toolchain needed. After a geocoder
  ranking change, rerun its eval against Photon: every category must stay at least as good
  (Photon's index isn't kept locally: build it first, docs/development.md#search-geocoder).
  The Android app's offline search is a port of `owm-search`'s `search.rs` (ADR 0014,
  `core/offline/search`): port a ranking change there too, and compare the two on a region
  (`OfflineEvalServer`, docs/android.md#offline).
- The other exception is `apps/android` (Kotlin, ADR 0013). Its `core/` package follows the web
  app's modules file by file (each file names its original): change search ranking,
  navigation rules or the traffic checks in both, and port the test with it. Its lint treats
  warnings as errors. Strings live in `res/values*/strings.xml`: a new one needs English, German,
  Dutch and French.
- Formatting/linting is Biome. Don't add ESLint/Prettier.
- Name an action in a workflow by commit, with the version as a comment
  (docs/development.md#pinned-actions). Dependencies are updated by one Dependabot pull request a week.
- Keep dependencies few. Every new dependency needs a reason (bundle size matters for the web
  app; the traffic service should stay small).
- Feed parsers are **pure functions** with unit tests against fixtures in
  `apps/traffic/test/fixtures` (real, trimmed samples of the feeds; hand-written in the feed's
  structure when its licence doesn't allow republishing, see the fixtures README).
- No rules for single places: no OSM ids, Wikidata ids, names, coordinates or URLs of one place
  in production code or hand-made tables. An example in a task (Berlin Zoo) shows the problem,
  the solution has to work wherever the data exists. If there is no general data, say so instead
  of building it (#500, #523). Fine: real places in tests and docs, and a server-side adapter
  for one publisher's feed that maps the feed's ids.
- Texts from external feeds are untrusted: never render them as HTML (use `textContent`).
- Attribution lines that name a licence go through `LicensedText` (web) / `licensed()`
  (Android): CC BY and Datenlizenz Deutschland ask for a link to the licence, and both link the
  licence names `@openwebmap/shared/licenses` knows. A new licence goes into its table (and the
  Kotlin port, `core/text/Licenses.kt`).
- The web app stores user data (saved places, history) only in `localStorage`. No accounts,
  no tracking, no third-party requests at runtime — external media goes through
  `apps/places` (ADR 0005), never straight from the browser.
- UI strings go through `t()` (`tn()` for counts) in `apps/web/src/lib/i18n.ts`, with the texts
  in `apps/web/src/lib/locales/<lang>.json` (English, German, Dutch, French, Turkish,
  Arabic) — the `Dictionary` type makes a missing translation a type error, so a new text
  needs all six (machine translation is fine, docs/i18n.md). Leave the other languages (es it pl
  pt cs da sv, web and Android) alone: a text they miss is English there, and `pnpm translations`
  lists it (docs/i18n.md#languages-that-may-miss-texts). The legal pages exist in all six
  languages too (`apps/web/public`, German is binding): change them together. New CSS uses
  logical properties (`inset-inline-start`, not `left`): Arabic is right-to-left.

## Writing tests

Tests run on a shared machine that is often overloaded (load averages of 50–100 on 12 cores),
next to other worktrees' runs. A test that depends on how fast the machine is fails there, and
then every thread pays for reruns and a fix of its own.

- **Web tests go into Vitest, not into a browser.** `openApp()` (`apps/web/src/test/app.tsx`)
  renders the whole app in a light DOM with a stub map and stubbed services, in ~0.1 s:
  requests, answers, texts, URL and Back, saved data, focus, GPS, speech, and what the map is
  given. Write `src/<folder>/<topic>.app.test.ts`. A new test in `apps/web/e2e` (2–10 s of a CI
  runner, on every run) needs a sentence in the PR on what only a browser can show: layout,
  what the map draws or a real tap hits, a worker, the service worker, the production build, or a
  service of ours that no other e2e test asks. Add it to a journey that opens that view already
  if there is one, and tag it `@desktop` unless the phone's layout is the point (`@phone` when
  it is only that; docs/development.md#web-tests).
- The web's test files share worker processes, each with a fresh page, modules, React and globals
  (`apps/web/scripts/vitest-setup.ts`). An app test starts with `// @vitest-environment page`. If one
  fails only in a full run, compare with `--isolate` (docs/development.md#web-tests).
- No wall-clock limits (`expect(ms).toBeLessThan(…)`) in unit or e2e tests. To guard against
  slow code, count the work instead: property reads, requests, candidates looked at
  (`apps/web/src/map/basemap/basemap.test.ts`, `apps/transit/test/gbfs-store.test.ts`).
  Measuring speed is the job of `speed`, `bench`, `perf` and the Android benchmarks, not of a test.
- No fixed sleeps to wait for something (`sleep 2`, `waitForTimeout`, "look again after
  300 ms"). Wait for the thing itself: an element, a log line, `mapIdle()`, or a lock the test
  holds until the code says it is waiting (#259, #262). When a test moves time, use a fake clock
  (`page.clock`, Vitest's fake timers; `scripts/dev/test/fake-clock.sh` for a bash script that
  sleeps in a loop) and let pending timers run before the jump (#165).
- A test that is slow by nature (big fixtures, a generator) sets a generous timeout of its
  own (60 s, like `basemap.test.ts` and the scripts project) instead of Vitest's 5 s default.
- Web e2e specs import `test` and `expect` from `./fixtures.ts`, never `@playwright/test`:
  the fixture waits until the dev build's lazily loaded code is there (#189).
- Web e2e tests don't draw the map: they ask MapLibre (`queryRenderedFeatures`). Tag one that
  looks at its pixels (a screenshot, `toDataURL`) `@draws`, and let it check them
  (docs/development.md#the-map-in-the-e2e-tests). Don't return the map from `page.evaluate`
  (`() => map.stop()` does): Playwright would serialize all of it
  (docs/development.md#what-makes-an-e2e-test-expensive).
- Android UI tests go into `AppFlowTest`, which runs on the JVM at a phone's and a tablet's
  width (a third of a second per test). Only what needs the drawn map, a real keyboard or
  Android itself goes into `AppDeviceTest` on the emulator, where a test costs 6 to 10 s
  (docs/android.md#where-a-ui-test-runs). Type with `enterText`. Don't assume a control is on
  screen: phone and tablet lay out the sheet differently (#115); tap panel controls with `tap`,
  which scrolls and opens the sheet first.

## Verifying changes

- `pnpm check` must pass — run the full command, not only the tests (Biome catches things
  Vitest doesn't).
- Linux worktrees share successful package checks and test bundles. `pnpm check` records which
  files a check reads and reuses its pass until one of them changes
  (docs/development.md#shared-machine). Use `OWM_CACHE=0 pnpm check` to diagnose a cache
  issue. CI and standalone `pnpm test` always run the tests.
- Web app changes: `pnpm check` runs the app tests. Run only the e2e specs your change touches here
  (`OWM_E2E_WORKERS=1 pnpm --filter @openwebmap/web test:e2e e2e/<file>.e2e.ts [-g <name>]`).
  The whole suite (desktop + mobile) is CI's `web-e2e` job (`web-e2e.yml`), against
  openwebmap.org's backend. It runs on the merge train, or on your PR with the `ready-to-merge`
  label (see [Merging](#merging)): read its result and its `web-e2e-report` artifact (traces) on
  your PR, or in the run that the status `merge train` or the train's comment links. Run the whole suite here only when the change needs a backend that isn't deployed
  yet.
- Web speed: to see whether a change makes the app faster or slower, run
  `pnpm --filter @openwebmap/web speed` (`--only=load` and so on for less, `--scenario=<file>` for
  a flow of your own), not `bench` and not a browser script that times things: it costs a
  fraction of the CPU, and other threads' load doesn't change its answer. `bench` and `perf` are
  for what it doesn't see: drawing, the GPU, frame times
  (docs/development.md#is-my-build-slower). CI's `web-perf` job ("Web speed", `web-perf.yml`,
  advisory) times the PR's build against main's on one runner and fails when it is clearly
  slower. Its summary has the table (docs/development.md#measuring-speed). CI's `android-perf` job ("Android speed",
  `android-perf.yml`, advisory) does the same for the Android app's host benchmarks of
  `core/` (docs/android-performance.md#on-ci-the-android-perf-job). Both run when
  a PR gets the `perf` label, not on pushes: add it when the change could affect speed, not by
  default (CI runs 20 jobs at once, docs/development.md#ci-runners).
- In dev builds of the web app the map instance is available as `window.__owmMap` for debugging.
- Transit service: compare plans with the old setup on the same data before changing how
  walks or rides are computed (`docs/data-sources/transit.md#streets`): per-stop walking
  times and earliest arrivals must stay at least as good. The old setup isn't kept: see
  that section before building it.
- Traffic service: run it against a local Valhalla (`pnpm infra:up`, then `pnpm dev:traffic`)
  and look at `GET http://localhost:8090/v1/sources` (per-source status, match counts, live
  traffic write stats).
- Live traffic in routing: compare `/route` with and without `speed_types: [... "current"]`
  on a road with an active closure (see `docs/data-sources/traffic.md#verifying`).
- Android app: the three Gradle tasks above are CI's `android` job, on every PR that changes the app.
  Don't queue them on this machine: push to your PR (a draft PR if it isn't ready) and read
  CI's result; use `core-test.sh` for `core/` while you work. Run Gradle here only to debug
  a failure CI reported or a UI test you are writing, and then only that task or test class.
  The UI tests on the JVM are part of that job; its `android-ui-screens` artifact has the
  layouts: look there first. On a pull request it runs them at a phone's width only, on the merge
  train and main at a tablet's too: after a change to a wide layout, run `--tests '*AppFlowTabletTest'`
  of `:app:testDebugUnitTest` here (through `heavy-lock.sh`), or the train sends it back. The few that
  need a device (docs/android.md#where-a-ui-test-runs) run when `apps/android` changes: on phones with Android 11
  and 13 and a tablet on the merge train, and on main after a merge by hand; on the one with Android 11 on your PR with the
  `ready-to-merge` label ([Merging](#merging)); use the Android UI workflow's `test` input for a class or
  method. For the map on a wide screen, and for alarms, notifications, services or permissions, run all on your branch before you merge by hand
  (`gh workflow run android-ui.yml --ref <branch>`); on a device of your own use `connected-test.sh`, always with a
  serial: without one Gradle runs on every connected device, a personal phone included. Try
  navigation with Settings → "Simulated drive". Android Auto: `docs/android.md#android-auto`.
- Performance budgets: CI's `budgets` job compares sizes and counts (web bundle, map style,
  APK) with `scripts/ci/perf-budgets.json` and lists each against main. Over budget: shrink
  it, or raise the budget in a commit of its own with the reason in the PR
  (docs/development.md#performance-budgets).
- Run `test:e2e` directly, not `playwright test`: it starts and stops its own server inside
  the slot, in a network namespace of its own (`scripts/dev/own-network.sh`, needs `pasta`),
  where other worktrees' Docker containers can't make Chrome drop requests. For manual
  agent work use `pnpm dev:web:agent`, close it when done, and open http://localhost:5173 (in a worktree: the URL `dev-url`
  prints). Add `?simulate=1` to the URL to simulate driving along a route in navigation mode.

## Merging

**Merge with the merge train** (docs/development.md#merge-train). When the change is finished and
reviewed, the specs it touches pass here, its required checks are green and you may merge it:
`gh pr edit <n> --add-label merge-train`. The train tests up to six pull requests together on top of main,
UI tests included, and merges them. Then wait for the merge (`watch_pull_request` in T3 Code): often 10 to
20 minutes, an hour or more when CI is busy. The status `merge train` says where it is.

- The pull request must not be a draft (`gh pr ready <n>`): the train ignores those without a word. One that
  builds on another open pull request waits for it: the status says for which.
- If the train can't take or merge it, it loses the label and gets a comment with the reason: solve that and
  set the label again. If it still has the label after a failed train, it is tested again automatically.
  If the status stays at "waits for its own run" and that run was cancelled: `gh run rerun <id>`.
- **To change something, take the label off first** (`--remove-label merge-train`). It stays on after a
  push, and the new commit is merged once its CI is green. A push during a train also stops the train for all.
- If your change touches the `paths:` of `region-data.yml`, `transit-import.yml` or `dev-routing.yml`, the
  train needs their trial build: set `ready-to-merge` first and `merge-train` when it has passed.

By hand (`gh pr merge <n> --merge`) go only:

- a pull request that changes `.github/workflows` (the train can't);
- the fix while main is red;
- one whose UI tests can't pass before its own backend change is deployed: run them here against
  the local stack and explain the failure in the pull request. Merge it only when the backend can be
  deployed right after: until then every train with a web change fails.

For those, and for one that waits for the user's decision, set `ready-to-merge`: it starts the UI tests
(`web-e2e`, `android-ui`) and the trial builds on the pull request, then and on every later push. **Don't
merge before they have finished on the last commit**, and explain or fix each failure: they aren't
required, so GitHub would let you. When the user agrees to one that waited, set `merge-train` (or merge it
by hand if it is one of the three above). Don't set either label to get an early look (docs/development.md#ci-runners).

Main requires the `check`, `geocoder`, `android`, `images` and `budgets` jobs of `ci.yml` to
pass, not an up-to-date branch. If you merge by hand and main changed the code your PR builds on since
its CI ran, `gh pr update-branch <n>` and wait for CI before merging. While main is red, merge nothing
but its fix (`merge-train` may be set: the train waits). Never `--admin`
(docs/development.md#merging).

After merging a PR that touches `apps/geocoder`, `apps/places`, `apps/traffic`,
`apps/transit`, `engine/crates/owm-search`, `infra` or `packages`, run `scripts/dev/update-stack.sh` (from any checkout;
it waits for the heavy-lock queue), so the shared stack doesn't run old code.

## Adding a traffic source

1. Add a fixture of the real feed to `apps/traffic/test/fixtures/` (hand-written if the licence
   doesn't allow republishing) and list it in that folder's README.
2. Write a pure parser + tests, then a `TrafficSource` in `apps/traffic/src/sources/`.
3. Register it in `apps/traffic/src/sources/all.ts`, add its id to `SourceId` in `packages/shared`.
4. Read whether its licence lets us keep the data, and add it to `apps/archive/src/sources.ts`
   (`null`: not recorded) and docs/data-sources/archive.md.
5. Document it in `docs/data-sources/traffic.md` (publisher, licence, refresh rate,
   location referencing, quirks).

## Things to be careful about

- Only write to `traffic.tar` through `TrafficArchive` — the file is memory-mapped by running
  Valhalla processes; its size must never change.
- **One traffic service per `traffic.tar`.** On startup the writer takes a lock
  (`traffic.tar.lock`, heartbeat every 30 s) and resets the archive (the tiles whose header
  says they may hold speeds, see `TrafficArchive`). A second instance
  (e.g. `pnpm dev:traffic` while the Docker `traffic` container runs) refuses to start —
  stop the other one first. A stale lock is taken over after 90 s.
- The basemap has only what the styles, the released Android apps and the other readers need. A
  style change that reads something new needs new tiles on the server **before** its deploy
  (docs/map-style.md#slim-tiles).
- Edge ids (GraphIds) are only valid for one build of the routing graph. The match cache
  (`data/traffic/match-cache.sqlite`) is tied to Valhalla's `tileset_last_modified` and is
  cleared automatically after a rebuild.
- URL paths: `/assets/*` is Vite's app bundle, map fonts are `/map-assets/*`, the style's
  sprite is `/map-sprites/<version>/*` (part of the web app). Check
  production changes with `pnpm --filter @openwebmap/web build && scripts/ci/smoke-gateway.sh`
  and `test:e2e:prod`.
- **Git worktrees.** Each checkout has its own Vite port (`apps/web/dev-server.ts`: 5173 for
  the main checkout, 15200–15999 from the path for a worktree, `OWM_WEB_PORT` overrides).
  `test:e2e`, `screenshot`, `reference-views` and `perf` use it and refuse another checkout's
  server (a URL given to a script isn't checked). `vite preview` likewise: 4173, in a worktree
  the path's dev port + 1000 (`--port` overrides). The gateway on :8080 is shared: it serves
  the web app built into its image (`update-stack.sh`: main's), or the `apps/web/dist` of the
  checkout that started it without `compose.images.yml`, so **`test:e2e:prod` from a worktree
  tests main's build, not yours**.
- **The machine is shared** with other agent threads (docs/development.md#shared-machine).
  Run heavy jobs (Gradle builds and tests, Rust builds in Docker) through
  `scripts/dev/heavy-lock.sh --`, never a `flock` of your own. Run `test:e2e`,
  `connected-test.sh`, `emulator-test.sh` and `core-test.sh` directly. They take a slot themselves
  (`core-test.sh` only when it has to compile everything). A job is stopped after 90 min in its slot
  (30 focused, 60 web; web tests also after 20 idle): ask for more with `--max-hold MIN`
  (docs/development.md).
  Run focused web tests directly with
  `OWM_E2E_WORKERS=1`. Never classify Android, Docker or mixed batches as bounded jobs.
  Prefer the dev-routing workflow for data trials or a separate build host for full regions
  (docs/development.md#shared-machine). Research data builds and long benchmarks go through
  `heavy-lock.sh --profile research`, which refuses on hosts with 16 GiB of RAM or less:
  never start them there another way (a `systemd-run` unit, a container). Batch related checks that need the same device into one
  script and one slot. If the script starts an emulator, keep startup and shutdown inside
  that slot. Leave to CI what CI runs. `pnpm check`, Biome and single Vitest files need
  no slot. A job that ends with 75 (no slot within the hour) or is killed while
  waiting keeps its place for 15 min: start it again from the same checkout. Start
  emulators with `-gpu host -feature VulkanAllocateHostMemory` and close the ones you started.
  Prefer the smaller `OWM_Light_API_30` for phone checks when free. In T3 open it via the Device panel and
  use `device_close` with `shutdown: true` when done, including on failure. Never `./gradlew --stop` or
  `pkill java`/`gradle`: that kills other worktrees' builds; stop only your own daemon, by
  PID. Don't put big copies or build outputs in `/tmp` (it is RAM).
- **Experiments on GitHub's runners** (a trial workflow on your branch) share a few slots, so that
  they don't hold up the pull requests' checks: start the workflow with `experiment-slots.yml`
  and give each job its slot (docs/development.md#experiments-on-githubs-runners).
- **Waiting**: no hand-written `until …; do sleep …; done` loops. Run a command that should
  finish in the background; wait for a condition with `scripts/dev/wait-stack.sh`,
  `wait-device.sh`, `wait-log.sh` or `wait-http.sh`, started in the background or with
  Monitor (exit 0 ready, 1 timed out, 2 failed for sure).
- Don't hammer public feeds. Respect each source's update interval (see `pollIntervalS`).
  The same goes for the imagery publishers: keep the per-publisher limits in
  `apps/places/src/imagery-cache.ts`, and check a new source's licence first
  (`docs/data-sources/imagery.md`).
