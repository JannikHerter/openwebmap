# 0013 — Native Android app with Android Auto (apps/android)

Status: accepted (2026-11-27)

## Context
OpenWebMap is web-first, and the installed web app covers phones for looking things up. For
driving it falls short: a browser cannot run navigation in the background, cannot speak when
the screen is off, and cannot appear on a car's screen. Android Auto only shows native apps
built with the AndroidX Car App Library.

The roadmap named "MapLibre Native + Ferrostar" for mobile apps.

## Decision
A native Android app in `apps/android`: Kotlin, Jetpack Compose, MapLibre Native. It is a
second client of the same gateway (no new backend, no new API) and of one deployment: the
server address is a setting, since the project is self-hosted.

1. **The web app's logic is ported, not replaced.** `core/` is plain Kotlin and follows the
   web modules file by file (search merging, the Valhalla client, the traffic client, snapping
   to the route, when to speak, when to reroute, when to take a faster way). The web tests
   are ported with it. A query or a trip gives the same result in the browser, on the phone
   and in the car. We did not take Ferrostar: its guidance rules would differ from the web
   app's (announcement distances, the live-traffic checks, closures), and keeping two
   behaviours in step is more work than keeping two ports of one.
2. **One navigation session** (`core/nav/NavigationSession`) for the phone UI and the car
   screen, held by the application, fed by a foreground service of type `location`. A trip
   started on the phone shows in the car and the other way round.
3. **Map style and icons come from the web app's sources.** `apps/web/scripts/export-native-style.ts`
   writes the styles from `map/style.ts` (with placeholders for server and label language),
   `export-native-icons.ts` writes vector drawables from the same Lucide and custom icons. A
   test in `pnpm test` fails when the exported styles are stale.
4. **Android Auto** through the Car App Library's navigation templates. The map is the same
   `MapController` as on the phone, drawn into the host's surface through a virtual display.
5. **No Google Play Services.** Position from the platform's `LocationManager` (fused provider
   on Android 12+, high accuracy), speech from the platform's text-to-speech with voices that
   run on the device only. The privacy rules of ADR 0004 hold: no account, saved places in the
   app's private storage and out of cloud backups, requests only to the configured server.

## Consequences
- Rules live twice (TypeScript and Kotlin). A change to navigation or search ranking has to
  be made in both; the ported tests catch a port that drifts. (Since then navigation's rules moved to one
  copy in Rust, [ADR 0025](0025-shared-logic-in-rust.md).)
- The app started without public transport, intermediate stops in the UI, offline areas,
  place photos and reviews, the map layers beyond traffic and satellite, and live location
  sharing. The first four have been added since. What is still missing is listed in
  [docs/android.md](../android.md#not-in-the-app-yet), not here.
- Android Auto apps for navigation need Google's review before the Play Store offers them
  to cars. Until then a real car only shows the app when Play installed it (an internal
  testing track): Android Auto's "unknown sources" setting doesn't cover Car App Library
  apps, and only the Desktop Head Unit takes a sideloaded APK
  ([docs/android.md](../android.md#real-cars)).
- iOS/CarPlay would be a third port; nothing here prepares or prevents it.
