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
and `RouteReplay.kt` from the candidate's `androidTest` sources, and `Fakes.kt` from its
`uiTest` sources. Include the `androidTest` asset registration and the `uiTest` source folder
in `app/build.gradle.kts` and the three scripts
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

With `--json`, the output ends with one line that holds every median and sample. CI's job
reads it. `core-test.sh --bench-build <folder>` only builds them: `<folder>/run` starts them
with the same JVM settings and takes the same arguments.

## On CI: the android-perf job

`.github/workflows/android-perf.yml` (“Android speed”) times a PR's host benchmarks against
main's and fails when the PR is clearly slower. It is advisory, not a required check. It
runs when a PR gets the `perf` label and once more when it gets `ready-to-merge`, if it changes `core/`, `map/StyleLayers.kt`, the benchmarks or
the job itself ([why not on all](development.md#ci-runners)), and by hand (Actions → Android
speed → Run workflow: a branch against its merge base with main). A Kotlin or library update
in `libs.versions.toml` doesn't start it: run it by hand for one. A run takes about 18
minutes on one runner. A push doesn't start it: to time a later commit, take `perf` off and set it
again.

How it measures (`scripts/ci/android-bench-ab.sh`):

- **One runner, two jars.** The job checks out main (the merge commit's first parent) next
  to the PR and builds each with `core-test.sh --bench-build`. The Kotlin compiler and the
  libraries come from the `android` job's Gradle cache (`setup-gradle`, read only). Gradle
  doesn't run.
- **The PR's benchmarks for both.** Both jars hold the PR's `benchmarks/` and
  `RouteReplay.kt`, built by the PR's `core-test.sh`. Only `core/`, `StyleLayers.kt`, the
  assets and the fixtures are each build's own. So a PR that changes what a scenario does,
  or how `Runner.kt` measures, isn't called slower for that, as in the web job, whose
  `bench.ts` comes from the PR too. When the PR's benchmarks don't compile against main's
  `core/` (the PR changed an API they use), main runs its own, and the summary says so. An
  operation whose work changed then shows as a change of time.
- **Rounds in turns.** Each round starts each jar in a JVM of its own, main first in odd
  rounds and the PR first in even ones, 10 rounds. A round runs every operation as
  `core-test.sh --bench` does: 2 s of warm-up, then the median of 15 batches. The rounds
  are compared in pairs, so a slow minute of the runner slows both alike.
- **Verdict** (`apps/android/scripts/host-bench-verdict.ts`, on the web job's `compare()` in
  `apps/web/scripts/bench-verdict.ts`). An operation is *slower* only when the median of
  the paired differences is above both its limit in percent and its limit in time, and the
  PR was slower in enough rounds (one-sided sign test, p < 0.05: 9 of 10).

The limits come from 11 A/A jobs: main against main, 10 rounds each, 2026-12-18 (a 12th
failed before it measured). The absolute times differed by a factor of two from runner to
runner (`map.style`: 0.72–1.68 ms), and single rounds by up to 17 %, so the job compares
only within a run and only the paired median. That stayed within 2.5 % for most operations.
The searches, a few dozen µs each, varied most. A limit is about twice the largest change in
percent and 1.5 times the largest in time:

| operation | A/A max | limit |
| --- | ---: | ---: |
| map.style | 0.9 %, 15 µs | 5 % and 25 µs |
| map.layers | 2.1 %, 96 µs | 5 % and 150 µs |
| map.contours | 1.7 %, 48 µs | 5 % and 75 µs |
| routing.alternatives | 1.9 %, 119 µs | 5 % and 200 µs |
| navigation.drive | 1.7 %, 7.6 µs | 5 % and 12 µs |
| navigation.traffic | 1.8 %, 3.5 µs | 5 % and 6 µs |
| search.typing | 4.8 %, 5.5 µs | 10 % and 8 µs |
| search.suggestions | 7.9 %, 14 µs | 15 % and 20 µs |
| search.nearby | 1.1 %, 0.5 µs | 5 % and 1 µs |
| search.offlineRank | 2.5 %, 1.3 µs | 5 % and 2 µs |

None of the A/A jobs called an operation slower, and none had one slower in more than 8
of 10 rounds. A new operation is shown but not gated until it has a limit in
`host-bench-verdict.ts`.

In the proof run (PR #423), `parseQuery` ran its scan twice: `search.typing` took 163 µs
instead of 72 µs (+128 %), slower in 10 of 10 rounds, and the job failed. The other nine
operations changed by 1.1 % or less. The limits let a change of a few percent pass: the
job catches a hot path that got clearly slower, not a 2 % drift.

The job's summary shows each operation for main and the PR, the change and the verdict.
The artifact `android-perf-<n>` holds the raw numbers: each round's JSON line and log
(`rounds/`) and the `run` scripts of both builds.

To measure the noise again, for example after a change to `Runner.kt`, run the workflow by
hand with `aa` checked and `repeats` set to `[1,2,3,4,5,6]`. Download the `android-perf-*`
artifacts and run `node apps/android/scripts/host-bench-compare.ts android-perf-*/`. It
prints the noise table for those runs.

What it can't see: the UI, MapLibre's drawing, the app's start and Android itself (the
device benchmarks above), and a phone's slower CPU and its ART runtime instead of the JVM.
The proposal behind the job, and why the device benchmarks don't run on CI, is in
[research/2026-12-android-perf-ci.md](research/2026-12-android-perf-ci.md).
