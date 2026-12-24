# 0025 — Logic that both apps need is written once, in Rust

Status: proposed (2026-12-24)

## Context
The web app and the Android app work out the same things twice: `core/` of the Android app is a port of
the web app's TypeScript, 27,000 lines of Kotlin with 22,000 lines of tests, and every change of a rule
goes into both. Where a port was too much work, Android had less: it showed opening hours with holidays,
weeks or sunset only as they are written, because the web app leaves them to a JavaScript library
(`opening_hours`, 121 kB of Brotli) that has no Kotlin counterpart.

Opening hours were the trial: used by both apps, asked for whole lists at a time, with time zones, holidays
and 14 languages around them, which is what makes such a module large.

Looked at:

1. **Rust** (chosen): WebAssembly in the browser, a native library on Android (and later iOS), and the servers'
   language for search already.
2. **Kotlin Multiplatform**: Android's code would stay, but Kotlin/JS and Kotlin/Wasm bring a runtime of their own to
   the browser, and it is no language of our servers.
3. **The web app's JavaScript in an engine on Android** (QuickJS): another runtime in the app, and an interpreter is slow
   where it matters (navigation asks several times a second).

## Decision
- **`engine/crates/owm-core` holds the rules, `owm-ffi` is the only door to it**: `owm_call(kind, request)` answers
  bytes with bytes. The hosts are small: `apps/web/src/engine/core.ts` and `core/engine/Core.kt`.
- **The core knows no clock, zone, language, file or network.** The host passes the local time and gets
  numbers back, and formats them with what its platform has (`Intl`, `java.time`). A time zone database, Unicode tables and
  translated texts would each be larger than the logic, and browsers and phones have them anyway.
- **A module per area, loaded when it is first needed.** The first load of the web app gets nothing heavier.
- **Nothing built lies in git.** `engine/build.sh` compiles for one target and keeps the result under a hash of
  the sources; the apps' builds call it. Without Rust installed it runs in Docker. Chosen over a committed
  file (three binaries for Android with every change, which nobody can review) and over a CI artifact (a job that others
  wait for queues twice, and a local change of the Rust code would need CI).
- **An area moves in one pull request**: the Rust code with the tests of both old copies, both apps on it, both
  copies deleted. No third implementation next to the two. Navigation took two that follow each other: a mistake there is
  noticed on the road, so the first came with a switch between the old rules and the shared ones, for comparing them.
- **What is asked again and again is kept** (`owm_keep`, `owm_ask`, `owm_drop`): a drive remembers its route, stops and what was
  said. For the longest route measured (972 km, 11,360 points) a position takes 3 µs that way and 1,900 µs with the route in every request.

## Consequences
- Opening hours: 20 kB of Brotli instead of 121 kB in the browser, and Android understands the whole syntax with the
  holidays of the countries we cover. Compared with the library over the values in the search index of six countries
  (work and numbers: the pull request), 99.5 % of the places in Germany have the same state, next change and week; the rest is mostly
  sunset a minute apart.
- Known to be lost: hours on a twelve-hour clock ("9am-5pm") show as they are written, the library could read
  them. Two places in the six countries have such a value. Britain or Ireland would need it.
- The library stays as a development dependency: the tests compare with it, and `scripts/data/holidays.ts` takes the
  holiday calendars from it.
- The gateway's content security policy allows `'wasm-unsafe-eval'` for the app (not for the embed): it lets a page compile
  WebAssembly, not run text as JavaScript.
- Without the module (a failed download) the web app shows hours as they are written.
- The Android app grows by about 0.2 MB per processor type, most of it Rust's own base, which the next
  areas share.
- Whoever changes shared logic writes Rust.
