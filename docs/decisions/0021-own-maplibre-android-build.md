# 0021 — The Android app uses its own build of MapLibre, with a few patches

Status: accepted (2026-12-21)

## Context
Since MapLibre Android 13 the default library draws with Vulkan. It kept no compiled shaders on
the phone: every start of the app compiled all of them again before the first frame. With the
terrain layer on, it compiled the same ones again for each new terrain tile while the map moved.
Neither can be fixed from the app's side.

Measured on a Galaxy A52s (120 Hz, Android 14, debug APK, 13.8.0, the same gestures, alternating
order, 2026-12-20 and 21). "Patched" is our build with patches 0001 to 0003:

| | Vulkan | OpenGL ES | Vulkan, patched |
| --- | --- | --- | --- |
| start, from the controls until the map is drawn (median, 11 to 24 starts) | 1.10 s | 0.60 s | 0.60 s |
| the same until anything is drawn (the road numbers come before the map) | 0.77 s | 0.57 s | 0.58 s |
| new terrain under the finger: pauses over 33 ms, longest | 18 to 20, 93 ms | 0, 26 ms | 0 to 2, 62 ms |
| new terrain: screen refreshes missed | 13–15 % | 3 % | 2–3 % |
| zooming: screen refreshes missed | 7–9 % | 15–17 % | 6–9 % |
| simulated drive, from its 15th second: frames per second | 111–112 | 96–98 | 111–112 |
| memory, tilted 3D view (8 runs each without and with patch 0003, in turn: 379 and 380 MB on average) | 360–403 MB | 443–450 MB | 366–410 MB |
| GPU work, simulated drive | 1 | 0.56 | 1 |

Options looked at:
1. **MapLibre's OpenGL ES library** (`android-sdk-opengl`, one line): starts as fast, but zooming and
   driving drop more frames and 3D needs about 70 MB more. It stores each letter's corners four times
   where Vulkan stores them once, and spends about twice the CPU time on issuing draw calls.
2. **Wait for MapLibre to fix it**: no upkeep, but no date either. The terrain half is known there
   (maplibre/maplibre-native#5191). For the start nothing was found.
3. **Our own build with patches** (chosen).

## Decision
- `apps/android/maplibre/patches` holds the patches, plain diffs against one MapLibre release, applied
  in the order of their names. `apps/android/maplibre/build.sh` builds the library from MapLibre's
  source with MapLibre's own Gradle build, and with its NDK and, except for patch `0020`, its flags.
- The version (`<release>-owm.<hash>`) is a hash of the release's commit, the patches and the build steps.
  CI (`maplibre.yml`) builds each version once and publishes it as the pre-release `maplibre-<version>` in
  this repository. Building it in every CI run would add about half an hour to each.
- The app names the version in `gradle/libs.versions.toml` and the archive's SHA-256 in
  `maplibre/archive.sha256`. Gradle (`settings.gradle.kts`) downloads that archive, refuses one with
  another checksum, and uses it as a Maven repository. A library built locally wins.
- A patch is only for something MapLibre doesn't have. It is written so that MapLibre could take it,
  and goes away with the release that has it. With no patch left, the version goes back to a plain
  number and comes from Maven Central.

## Consequences
- Upgrading MapLibre takes longer than changing a number: the patches have to apply to the new release,
  and what they change has to be measured again (docs/android.md#our-maplibre).
- The library's makers don't know our build. A bug in the map has to be tried with the plain release
  before it is reported there.
- F-Droid takes prebuilt libraries only from repositories it trusts, such as Maven Central. Ours isn't
  one: its recipe has to run `maplibre/build.sh` first, which needs the NDK and adds about half an hour.
  Gradle then uses that build and downloads nothing. The same version built on two machines gave the
  same native library byte for byte. The Java part changes with the JDK, CI's is 17.
- Shaders are kept in the app's code cache directory (about 0.4 MB), which Android empties when the app or
  the system is updated. The first start after that is as slow as before.
