# An A/B speed job for the Android app on CI (proposal, 2026-12-18)

Question: the web app has a CI job that times a PR against main on one runner
(`web-perf.yml`, docs/development.md#measuring-speed). Could the Android app get one too,
and from which benchmarks?

**Built (2026-12-18):** the host benchmarks part, as CI's `android-perf` job
(`android-perf.yml`, docs/android-performance.md#on-ci-the-android-perf-job). Where it
differs from the proposal below:

- Both jars hold the PR's `benchmarks/` and `RouteReplay.kt`, built by the PR's
  `core-test.sh`. Only `core/` and what it reads differ. A scenario the PR changes would
  otherwise look like a slowdown. The web job does the same: its `bench.ts` comes from the
  PR. Main runs its own benchmarks only when the PR's don't compile against main's `core/`.
- The benchmarks didn't compile on main: `ContourLine` had changed, and nothing built
  them. The job builds them on every PR that touches `core/` now.
- A round takes about 100 s, not a minute: each build's JVM runs for about 50 s (10
  operations × 5 s and the start). 10 rounds and the builds take about 18 minutes.
- The Kotlin compiler comes from the `android` job's Gradle cache as proposed, but that
  cache holds almost no POM files (Gradle's cache cleanup drops the ones it doesn't read).
  `core-test.sh` fetches the missing POMs from Google's mirror of Maven Central: Central
  itself answered six parallel jobs with 429.
- The noise is small: over 11 A/A jobs, the paired median of 10 rounds changed by at most
  2.5 % for most operations and 4.8–7.9 % for the two shortest searches, although absolute
  times differed by a factor of two between runners. The limits are 5 % for most
  operations, 10 % and 15 % for those two (docs/android-performance.md has the table).

## What exists

- **Host benchmarks** (`apps/android/benchmarks`, `core-test.sh --bench`): pure Kotlin
  from `core/` on the JVM, without an emulator. They build the map style and layers,
  contours, route alternatives, a navigation drive, traffic along a route, and search
  (typing, suggestions, nearby), all from checked-in fixtures. Each operation warms up for 2 s and then
  runs 15 batches of at least 200 ms. The output is one line per operation with the
  median and the samples. No network is involved.
- **Device benchmarks** (`connected-test.sh <serial> bench`, docs/android-performance.md):
  the app on an emulator against a local server with recorded responses, with loading,
  pan, zoom, search, routing and navigation. Two revisions run one after the other, and
  `compare-performance.ts` compares the logs.

## Proposal: the host benchmarks, A/B on one runner

This works like the web job:

1. Check out main (the merge commit's first parent) next to the PR, and compile each
   one's `core/` and `benchmarks/` into a jar with `core-test.sh`'s compiler setup. This
   needs a new option there that only builds the jar. The Kotlin compiler comes from
   Gradle's cache, which the `android` job already restores (`setup-gradle`).
2. Run the two jars **in turns**: A B B A …, one JVM per round, 6–10 rounds. Each round
   gives one median per operation from each build, and the rounds are compared in pairs
   with the same verdict as the web (`apps/web/scripts/bench-verdict.ts`: a limit in percent
   and in ms, plus the sign test). For that, `Runner.kt` would print a machine-readable line
   (JSON) next to its table.
3. Calibrate with A/A runs, as for the web: six jobs of main against main, then limits
   above the largest paired change.

Why this first: it is cheap. There is no emulator and no APK, and a round should take about a
minute (15 operations × 2 s warm-up + 3 s batches; not measured yet). It doesn't depend on
the network or a GPU. JIT and shared runners still make noise, which is why the builds take
turns. It would catch the regressions `core/` can have, such as search ranking cost, route
and traffic matching, and style building. It would also run on the same paths as the Kotlin
ports of the web app's logic.

What it can't see: the UI, MapLibre's drawing, start-up and Android itself.

Trigger: PRs that change `apps/android/app/src/main/java/org/openwebmap/app/core/**`,
`apps/android/app/src/main/java/org/openwebmap/app/map/StyleLayers.kt` or
`apps/android/benchmarks/**`, plus by hand. It should be advisory, like the web job.

## Not now: the device benchmarks on CI

The `android-ui` workflow shows that emulators run on hosted runners. They draw in software
there (`swiftshader_indirect`), so frame times say as little as the web's do on
SwiftShader. A job would need two debug APKs (two Gradle builds), an emulator boot, the
local server with its map archives (Köln), and 9 rounds of each build. Each round
reinstalls the app, because the harness compares revisions one after the other. That
adds up to well over 45 minutes per run, for loading and search times that the host
benchmarks partly cover already. Reconsider it if regressions on the device side show up
that the host benchmarks miss. Even then, run it by hand or on a label, not on every PR.
