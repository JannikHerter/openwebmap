# An A/B speed job for the Android app on CI (proposal, 2026-12-18)

Question: the web app has a CI job that times a PR against main on one runner
(`web-perf.yml`, docs/development.md#measuring-speed). Could the Android app get one too,
and from which benchmarks? This is a proposal only. Nothing here is built.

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
