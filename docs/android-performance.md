# Measuring Android performance

Use a **test emulator**. The connected tests install the debug app and remove it and
its data when done. The server on this machine needs the map archives and fonts for Köln.
All searches, traffic and routes use the same checked-in responses on each run. These
numbers measure the Android client under controlled conditions. They cannot tell you
how long a live server or a mobile network will take.

## Compare two builds

Both builds need the same benchmark code and fixtures. If the original revision
predates the harness, apply only the test changes to a clean copy of that revision.
Copy `PerformanceBenchmark.kt`, `NavigationBenchmark.kt`, `OfflineSearchBenchmark.kt`,
`RouteReplay.kt` and `Fakes.kt` from the candidate's `androidTest` sources. Include the
`androidTest` asset registration in `app/build.gradle.kts` and the three scripts
`light-avd.sh`, `connected-test.sh` and `compare-performance.ts`. Check that the
recorded responses in `app/src/test/resources` match in both builds. Verify that
`git diff --exit-code HEAD -- apps/android/app/src/main` is clean on the original.

Run the following at the repository root on the first revision, then repeat on the
other revision with a different log name. Use the same emulator, graphics driver, data
and thermal conditions. Stop other heavy work while measuring. The `bench` runs take the
`research` slot profile: they don't start on hosts with 16 GiB of RAM or less
(docs/development.md#shared-machine).

```bash
mkdir -p .bench
OWM_BENCH_RUNS=9 apps/android/scripts/light-avd.sh emulator-5586 bench > .bench/before.log 2>&1
# On the second revision
OWM_BENCH_RUNS=9 apps/android/scripts/light-avd.sh emulator-5586 bench > .bench/after.log 2>&1
node apps/android/scripts/compare-performance.ts --rounds=9 .bench/before.log .bench/after.log
```

Choose a free even port for the emulator. With an already running test device use
`apps/android/scripts/connected-test.sh <serial> bench` instead. Set `OWM_BENCH_PORT`
if the local gateway listens on a port other than 8080. The output includes one
unscored warm-up (round 0) and seven measured rounds by default. Check for a successful
test and all rounds in each log. The comparison rejects unequal lengths, missing
measurements and duplicate entries. Set `--rounds` to catch two logs cut short at the
same point.

For a stronger comparison, repeat in reverse order. For example, run the original
build, the changed build twice, then the original again. Pass the logs in pairs,
original first in each pair. The script pools all measured rounds for each build
before taking medians. Keep each run's log separate so that warm-ups stay identifiable.

```bash
node apps/android/scripts/compare-performance.ts --rounds=9 \
  .bench/1-before.log .bench/2-after.log .bench/4-before.log .bench/3-after.log
```

## What counts

The comparison uses each metric's median across measured rounds, divides the new time
by the old one, then takes a geometric mean within each row and across the six rows.
Each row has the same weight. A result of −30% means the combined time ratio is 0.70.
The second overall figure sets the repeat-search ratio to one to show how much
the result depends on the in-memory cache. The separate p95 figures show the long
gaps between frames.

Report the waits alongside the score. Two of the three navigation metrics time
computations in isolation. For example, spending 1 ms instead of 8 ms on a GPS
fix saves CPU time but need not change how often the screen updates. Compare
the whole elapsed sequence separately when reporting the effects of animations,
network delays or other work between those waits. Keep debug and release builds
separate.

The **sum of map-to-route waits** gives another view in milliseconds. It adds the
median delays for opening the map, settling after a pan and a zoom, typing a new
query, opening a place and getting the first route. It excludes the programmed
animations, time between actions and repeat searches. This sum illustrates the
combined waits and has no weight in the six-area score.

| Area | Timed work |
| --- | --- |
| Loading | Open the activity to a settled map with warm caches, load traffic data for a new view, resolve a tapped tram stop with media metadata and a forecast, open an offline SQLite index. |
| Pan | Mean spacing of rendered MapLibre frames while panning at zoom 13, then time to settle on returning directly to the starting view. |
| Zoom | Mean frame spacing while zooming from 13 to 16.8, then time to settle on returning directly to the starting view at 13. |
| Search | From the last key in a burst to a result, repeat after clearing, and eight offline searches with a typo and an address plus a reverse lookup in Tübingen. |
| Routing | First usable route from the cathedral to Rudolfplatz, and computing the extra alternatives from three recorded probes for Geisingen to Reutlingen. |
| Navigation | Frame spacing during a 50° tilted pan without guidance, processing 90 GPS fixes in the first 1.25 km of a 40 km route with two incidents, and deciding whether to switch between two recorded routes given a ten-minute delay. |

The frame measurements use MapLibre's own callbacks during 1.2 s of camera motion.
Only gaps between those callbacks count. A stall before the first frame or after
the last frame will not show up in the frame times. After a pan or zoom the test
waits for a fresh, fully rendered frame before timing the return. After moving
the camera it lets the render thread and the UI process outstanding callbacks,
then asks MapLibre to repaint and waits for idle. This prevents a delayed idle
notification from the previous view from ending the timer. Direct moves have no
programmed animation duration. Both return to tiles already
seen during that round. At zoom 13 the test checks for visible roads and road
shields. It also checks offline results and route alternatives. Search, place
details and the first route call the view model directly. Once the data is ready,
the test requests the next frame callback. Timing stops when the test resumes
on the main thread. This can include other work on that thread during the frame.
It includes the app's typing delay, processing and the UI tests' simulated latency
(30 ms for search, 300 ms for the first route). The original typing delay was
250 ms. From three characters onward the app now waits 120 ms and keeps request
starts at least 250 ms apart. A complete repeat can come from the same search
field's cache for up to a minute. The test skips keyboard input and cannot
tell when the panel appeared. The place fixture supplies no photo bytes.
Traffic timing starts when the test calls `TrafficFeed.onView`. It includes the
delay for combining successive camera stops, shortened from 300 to 80 ms, and
30 ms per simulated request. It ends when events and speeds are ready to draw.
The routing fixture always returns the same full trip, including for a mode estimate
that only asks for the summary. The replay therefore cannot measure the smaller reply
or the server time saved by skipping turn instructions. The separate alternative
and GPS replays exclude network time.

The offline batch includes the first lookup on the freshly opened index. To check for
work moved from opening to searching, `Offline open + queries` adds
`loading.index` and `search.offline` within each round and reports the median. The opt-in
[`OfflineRoutingTest`](android.md#offline) checks that the downloaded region's own
router gives the same travel times with and without turn instructions.

For a larger offline search check, use a downloaded region and the same query file
in both builds. [OfflineSearchBenchmark](../apps/android/app/src/androidTest/java/org/openwebmap/app/OfflineSearchBenchmark.kt)
shows how to copy them to the debug app's private directory, including on devices
that block writes to `Android/data`. This separate test reports percentiles across
the prefixes typed and separately across reverse lookups. Check that the counts and the SHA-256 of all ordered
responses match before comparing times. Hashing runs outside the timers.

## Investigate a slow operation

```bash
apps/android/scripts/core-test.sh --bench
apps/android/scripts/core-test.sh --bench navigation search.typing
```

These host JVM timings use the compiler setup of the [core tests](android.md#core-tests-without-gradle).
Each operation warms up for 2 s, then runs in 15 batches of at least 200 ms. The output
gives the median milliseconds per operation, a result to compare for correctness and
the individual samples. Use them to find expensive Kotlin work. Host timings do not
enter the Android score.

There is no CI job for these yet. A proposal to time them A/B on CI, as the web app's
`web-perf` job does, is in [research/2026-12-android-perf-ci.md](research/2026-12-android-perf-ci.md).
