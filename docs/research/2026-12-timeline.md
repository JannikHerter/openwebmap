# On-device timeline for the Android app (research and design, 2026-12)

Google Maps' Timeline lists, for each day, the places you visited and your trips between them
(walk, car, train …), with distances and a map of the day. You can edit wrong visits, and there
are yearly summaries. Since 2024 Google stores it on the phone, with an optional encrypted backup.
It isn't on the web.

OpenWebMap had nothing comparable. A browser can't record in the background
([feature gap](2026-11-feature-gap.md): "background location is native only"), so this is an
Android-only feature. This note covers the options, the design we chose and the privacy rules.
The prototype is on branch `t3/android-on-device-timeline`.

## Principles

- **Off by default.** Nothing is recorded until the user turns it on (Settings → Timeline). Before
  anything is recorded, a dialog says what will happen: "all day, also while the app is closed,
  only on this phone".
- **Nothing leaves the phone on its own.** The data isn't sent to the server or to anyone else.
  Naming places and snapping trips use what is already on the phone (saved places, the
  downloaded regions' search index and routing tiles). The timeline's own lookups go through a
  connection that refuses every server request (`PhoneOnly`), so a bug there fails instead of
  leaking. The one exception is a tap: "Look up on the server" on a visit the phone has no name
  for sends that one point to the server's reverse search ("Naming visits" below).
- **The user owns it.** Export a day (GPX, GeoJSON) or everything (GPX). Delete a day or
  everything. Deleted rows are overwritten in the file (SQLite `secure_delete`).
- **No new dependency, no Google Play Services** (ADR 0013).

## Getting positions without Google Play Services

| Source | What it gives | Use |
|---|---|---|
| `LocationManager.FUSED_PROVIDER` (Android 12+) | The platform's own fused provider: GPS, Wi-Fi and cell, chosen by the requested quality. On phones with Google services Google backs it; on others it's AOSP's. | Main source from Android 12 |
| `GPS_PROVIDER` | Precise outdoors, costly, nothing indoors | Before Android 12, while moving |
| `NETWORK_PROVIDER` | Cheap, 20–2000 m. Missing on phones without Google's or microG's network location | Before Android 12, while still (if present) |
| `PASSIVE_PROVIDER` | Positions other apps asked for, at no cost | Always on, while recording |
| `Sensor.TYPE_SIGNIFICANT_MOTION` | A one-shot, low-power, wake-up trigger when the phone starts being carried or driven | Wakes the recording while still |
| Batching (`setMaxUpdateDelayMillis`) | The GNSS chip buffers fixes and delivers them together, so the main processor sleeps | While moving (60 s) |
| Activity recognition | **Play Services only.** There is no platform API. `TYPE_STEP_DETECTOR` needs the `ACTIVITY_RECOGNITION` permission and only tells walking apart. | Not used: speeds give the mode |

Open-source trackers do much the same:

- [GPSLogger](https://github.com/mendhak/gpslogger) (GPL-2.0+) uses `LocationManager` (GPS,
  network, passive, fused on 12+) with an optional significant-motion gate.
- [μlogger](https://github.com/bfabiszewski/ulogger-android) (GPL-3.0+) uses `LocationManager`
  with time and distance filters.
- [OpenTracks](https://github.com/OpenTracksApp/OpenTracks) (Apache-2.0) uses platform
  location and needs "all the time" to record while on standby.
- [OwnTracks](https://github.com/owntracks/android) (EPL) has an `oss` flavour without Play
  Services.

None of them detects visits on the phone. That happens on servers they upload to:

- [Dawarich](https://github.com/Freika/dawarich) (AGPL-3.0)
- [Reitti](https://github.com/dedicatedcode/reitti) (AGPL-3.0; it was MIT before v5)
- GeoPulse (BSL 1.1, not open source)

We copied no code (licences, and none of it is Kotlin for this purpose). The stay detection
below is the textbook algorithm those servers build on.

### Battery: the recording policy (`core/timeline/Recording.kt`)

Without activity recognition, the phone's own positions tell whether it moves:

- **Moving:** high accuracy every 10 s, delivered in batches of up to 60 s.
- **Still:** after 4 min within 50 m (plus the fixes' error), switch to one low-power position
  every 3 min and arm the significant-motion sensor. If the phone has no such sensor, those rare
  positions are GPS ones.
- **Moving again:** when the motion sensor fires, or a position is more than 120 m away (and
  more than twice its error) from where the phone stayed.
- **No usable position for 5 min while moving** (indoors on a phone without network location,
  where GPS finds nothing; a cell's 2-km guesses don't count): still where the last position
  was, so GPS rests until a position from elsewhere or the motion sensor. The 5 min are an
  alarm (`AlarmManager`, inexact, allowed in doze), not a timer: a timer doesn't count the time
  the phone sleeps, and with the screen off and no fix coming it sleeps nearly all the time.
- **Kept:** positions better than 500 m, at most one a minute while standing, nothing out of
  order.

A day of 2 h moving and 22 h still is about 720 + 440 positions. At about 40 bytes a row that's
roughly 50 KB a day, under 20 MB a year.

What it costs: GPS only while moving (navigation runs it at 1 Hz all trip; this is 0.1 Hz and
batched). While still, the cost is close to that of the passive listener and the motion sensor.

**Measured on a Samsung Galaxy A52s (Android 14, 2026-12-09).** One hour on a desk, screen off,
the app in the background, the battery reported as unplugged (`dumpsys battery unplug`) and
`batterystats` reset; for the last 40 minutes forced into deep doze
(`dumpsys deviceidle force-idle`).

- The service ran all hour, also in deep doze. "Still" came after 4 min, the motion sensor was
  armed (`dumpsys sensorservice`), and a position came every 3 min throughout. They were Wi-Fi
  positions (accuracy 20–100 m); no GPS was asked for while still.
- `batterystats` put the app at 3.1 mAh for the hour (its power model: the phone was charging,
  so the real drain can't be read). 2.7 mAh of that was GPS in the first 4 minutes (app open,
  then "moving" until "still"). Still costs about 0.4 mAh an hour (Wi-Fi scans for the rare
  positions, wake locks, CPU): about 10 mAh a day, 0.2 % of the 4,500 mAh battery.
- Moving costs about 45 mAh per hour of GPS by the same model, so a day with 2 h on the way
  is roughly 100 mAh, about 2 %.

Not measured: a day carried around, which is where trip starts (the motion sensor) and the
real drain show (open question 1).

**What the emulator showed (Pixel_9_API_37, Android 17, 2026-12-06).** The emulator has no
significant-motion sensor. A scripted day ran: 6 min at a place, 3 min driving with the app
sent to the background, then a stay.

- The service started from Settings, in the foreground with type `location`, and kept recording
  with the app off the screen.
- The policy went to "still" after about 4 min.
- **The drive was missed:** with no sensor, departure was noticed by the next rare GPS position
  6 min later. From then on, positions came every 10 s.
- The day view then showed a visit and an unknown way to the new place (after a fix to the mode
  guess: it had said "walk", from the wobble at the place reached).

On phones without the sensor (rare, but some cheap ones), and when the sensor doesn't fire, a
trip shorter than the still interval can be lost, and the first minutes of any trip are a
straight line. Options:

- a shorter still interval when there is no sensor (costs battery)
- keep GPS on a little longer before going still
- accept it and show the way as unknown, as now

The A52s has the sensor (`android.sensor.significant_motion`); trip starts with it still need a
day carried around.

## Background rules (Android 14–17, Play, F-Droid)

From the Android developer pages (read 2026-12-06):

- **A location foreground service needs** `FOREGROUND_SERVICE_LOCATION`, location switched on,
  and the coarse or fine permission. It "cannot be created while the app is in the background
  unless … `ACCESS_BACKGROUND_LOCATION`".
- **Started while the app is visible**, a `location` foreground service keeps location access
  while it runs. That is how navigation already works here (`NavigationService`).
- **Boot:** Android 15 forbids starting `dataSync`, `camera`, `mediaPlayback`, `phoneCall`,
  `mediaProjection` and `microphone` services from `BOOT_COMPLETED`, but not `location`. The
  while-in-use rule still applies, though: without "all the time" a service started at boot gets
  no positions. The same goes for a `START_STICKY` restart after Android ended the process.
- **Android 17** changes nothing for location (its foreground-service change is background audio).

Two ways follow from that:

| | A: foreground service, "while in use" only (**built**, the default) | B: also ask for "all the time" (**built**, optional) |
|---|---|---|
| Permission | Precise location, which the app already asks for | Plus `ACCESS_BACKGROUND_LOCATION`, granted only in the system settings on Android 11+ |
| After a reboot or process kill | Paused. A notification says "open the app to go on", and opening the app resumes. The day view shows the gap. | Resumes by itself |
| Play Store | All-day recording is likely to count as background location anyway. Play's policy lists "passive tracking of routes" as not exempt, and wants a foreground service ended right after the user's task. So it needs the location permissions declaration, a video and the in-app disclosure (the disclosure is built). | The same declaration |
| F-Droid | Fine: no anti-feature, nothing is sent | Fine |

Built: A, plus B as an option. The timeline records with A. Under its switch, "Resume after a
restart" (Android 10+) explains why, then asks for "all the time" (on Android 11+ that request
opens the system settings page, where the user picks "Allow all the time"). With it:

- `TimelineBootReceiver` starts the service on `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED` (an app
  update ends the service too). Both broadcasts are exempt from Android 12's ban on starting
  foreground services from the background, and Android 15's boot ban doesn't cover `location`.
- the service goes on after Android restarts it (`START_STICKY`) instead of pausing. That is up to
  Android: on an Android 12 emulator a crashed service came back after 1 s and recorded on (and
  without "all the time" it paused, as meant). On the A52s (Android 14, One UI) a killed process
  was not restarted at all within the 3 minutes watched; the recording notification stayed
  meanwhile. Opening the app resumes it.

Without it nothing changes from A: a notification says the recording is paused.

### Distribution: Play and F-Droid (both planned)

The app is distributed through GitHub releases today (docs/android.md#publishing-a-release).

**Google Play** needs, with B's permission in the manifest:

1. *App content → Sensitive permissions → Location*: the background location declaration. It
   asks what the feature is, why it needs the background, and for a short video. The video shows
   the in-app disclosure (the switch's dialog and "Resume after a restart"'s dialog), the
   system's permission screen, and the day view. Play's policy allows background location for a
   feature "clearly beneficial to the user and relevant to the core functionality"; a map app's
   timeline is that (Google Maps has one), but review can still say no.
2. *Foreground service types* (target SDK 34+): `location`, for navigation, the live location and
   the timeline, each with a sentence and a video. Navigation already needs this.
3. *Data safety*: positions processed only on the phone don't count as "collected". The visit
   lookup and the app's normal search and routing send points to our server, which keeps no
   access logs (the Caddyfile has no `log` directive; the geocoder logs only parameter names).
   They are "shared with the developer's server, not stored".

If review refuses background location, a Play build without `ACCESS_BACKGROUND_LOCATION` (a
manifest overlay in a `play` flavour) falls back to A. Not built: no need until a refusal.

**F-Droid**: no anti-feature. The app has no tracking, no non-free dependency and no Google
Play Services. F-Droid lists the permissions, the background location among them; that is
information, not a flag. Its build server builds from source, so a release needs the
`fdroiddata` metadata (not part of this change).

## Visits and trips from positions (`core/timeline/Timeline.kt`)

Stay-point detection (Li et al. 2008, "Mining user similarity based on location history"):

1. Grow a cluster from each point while the next one lies within 100 m of the cluster's middle
   so far. (The middle, not the first point, so one early outlier doesn't decide.)
2. A cluster that spans 5 min or more is a **visit**. What lies between visits is a **trip**,
   with the last point of one visit and the first of the next at its ends.
   A cluster grown this way also swallows the last 100–190 m of the way there and the first of
   the way on. Its edges are trimmed back to the positions within 30 m (or their error) of the
   visit's middle, recomputing the middle until it holds. Otherwise trips come out 20–30 %
   short.

   The middle is **time-weighted**: each position counts for as long as the phone stayed until
   the next one, up to 5 min. Positions come every 10 s while moving and minutes apart while
   still, so a plain mean leans about 50 m toward the way there, and trimming then eats the real
   stay.
3. Fixes worse than 150 m are left out.
4. A time without positions:
   - Up to 12 h at the same place, it counts as part of the visit (the phone was off overnight).
   - More than 15 min while moving, it's a **gap**, not a straight line.
5. Two visits at the same place with a trip of 3 min or less between are merged. Indoors a fix
   jumps a few hundred metres and back.
6. **Mode** comes from the median and the 90th percentile of the speeds:

   | Mode | Median | 90th percentile |
   |---|---|---|
   | Walk | ≤ 7 km/h | ≤ 11 km/h |
   | Bike | ≤ 23 km/h | ≤ 32 km/h |
   | Plane | | > 360 km/h (an ICE or Thalys at 300–320 km/h stays a vehicle) |
   | Vehicle | everything else | |

   Car, bus and train overlap in speed, so the UI calls the vehicle mode "car, bus or train"
   instead of guessing wrong.

Only raw positions are stored. Visits and trips are computed when a day is shown (a few
thousand points, milliseconds), so better rules apply to the whole history at once and there is
nothing derived to keep in sync. A day is computed from 12 h before midnight, so a night at
home is one visit that the view starts at 00:00. It is then cut at the day's edges.

All of this is plain Kotlin with JVM tests on synthetic days: a commute, an indoor jump, the
phone off overnight, recording off on the way, a traffic light, midnight, and the policy feeding
the segmentation.

## Naming visits (`core/timeline/VisitNames.kt`)

1. **A saved place** within 120 m (or within the visit's spread) of the visit's middle. Home and
   work win ties.
2. **A name asked for before** at the same place (the same reach), from another day too.
3. **The phone's search index** (ADR 0014): a reverse search over the downloaded regions, through
   a `Geocoder` whose connection is `PhoneOnly`.
4. Otherwise **coordinates**, and a **"Look up on the server"** button under them. A tap sends
   that one point to the server's reverse search (the same request as a long press on the map).
   The answer is kept in `timeline.db` (`name` table, keyed by the visit's start), so the place is
   asked about once. Deleting the day deletes it too.

The server is never asked on its own: a list of the coordinates where someone stayed *is* the
history. The switch's dialog says that names come from the phone, and that the user can ask the
server, one place at a time.

Possible later: let the user type a name.

## Snapping trips (not built)

`Router.trackRoute` (Valhalla `trace_route`) already runs on the phone over a downloaded
region's routing tiles (`RoutingHttp` with the phone's engine). For the timeline it would need
a `RoutingHttp` over `PhoneOnly` with `offlineFirst = true`, so it never falls back to the
server:

- costing by mode: `pedestrian`, `bicycle` or `auto`
- the snapped shape cached per trip, since the raw points stay the truth
- no snapping without a region

A vehicle trip that `auto` can't match but that runs along rails is a train. That distinction is
the main thing snapping would add to the mode guess. Left out of the prototype: raw tracks are
honest, and the cache adds a second table to keep in sync.

## Storage

The prototype uses a platform SQLite `timeline.db` in the app's private storage, with one table
`point(t PRIMARY KEY, lon, lat, acc, speed)`. It isn't Room: one table doesn't justify Room
plus KSP (annotation processing the app doesn't have). The app already uses
`android.database.sqlite` for the offline search index.

Protection:

- **File-based encryption.** Private storage is encrypted with a key tied to the screen lock.
  It's mandatory since Android 10, so a switched-off phone or one that hasn't been unlocked since
  boot reveals nothing.
- **Not in any backup.** The cloud backup excludes the `database` domain, and the
  device-to-device transfer includes only `places.json` and the settings
  (`data_extraction_rules.xml`, `backup_rules.xml`). The timeline's switch is not among those
  settings (`device.xml`): on a new phone it is off until switched on there, after its dialog.
- **Deletion overwrites** (`PRAGMA secure_delete`, and no write-ahead log, where copies of deleted
  rows would stay). "Delete everything" also runs `VACUUM`. Positions taken before a deletion
  that reach the store after it (a batch on its way) are dropped, and so is a server name that
  answers after its day was deleted.
- **The map of a past day.** Opening a day moves the map there, and its tiles (and live traffic)
  come from the server as for any place looked at, unless a downloaded region covers it. The
  server keeps no access logs. The app doesn't save that view as where to open next time: when
  the timeline closes the map flies back to where it was before.

What file-based encryption doesn't cover: an unlocked phone that is compromised (root, a
forensic tool after first unlock). Options for an extra layer, not built:

| Option | Cost | Protects |
|---|---|---|
| SQLCipher (`net.zetetic:sqlcipher-android`, BSD-style) with a Keystore-wrapped key | Several MB of native code per ABI | Only a copy of the file; the key is usable whenever the app runs |
| **Hybrid encryption.** The recorder encrypts each batch to a public key, and the private key sits in the Keystore with `setUserAuthenticationRequired`. Opening the timeline asks for the screen lock or biometrics. | No dependency, about 150 lines. Day views need an unlock. | Reading the history while the app isn't unlocked, even on a rooted or extracted phone |

If the user wants more than file-based encryption, the hybrid scheme is the one worth building.
It is what "encrypted" can honestly mean while recording runs without the user present.

**Is it worth it now? Not yet.** Who it protects against:

- *Someone holding the phone unlocked* (a partner, a family member, a phone lent for a minute):
  the most common real threat for location history. A simple "unlock to open the timeline"
  gate (`BiometricPrompt` with the device credential, no cryptography) covers it for about 40
  lines. The hybrid scheme covers it too.
- *A forensic tool on a phone unlocked once since boot* (police, border checks, a thief with an
  exploit). Only the hybrid scheme helps here, and only for positions written while locked …
  the recorder holds recent positions in memory either way.
- *A copy of the file, a backup, a server*: file-based encryption plus no backup plus no server
  already covers these.

Its costs are real: Android deletes a Keystore key that requires authentication when the user
removes the screen lock, so the whole history becomes unreadable. Unlocking for every export
and day view is friction too. Google's on-device Timeline doesn't have it either (only its
optional backup is end-to-end encrypted). Recommendation: build the unlock gate when users ask
for it; keep the hybrid scheme for a later "high protection" option.

## Export and deletion

- **Day:** GPX (visits as `wpt` with name and times, trips as `trk` with timed `trkpt`) or
  GeoJSON (points and lines, ISO times, the mode, `coordTimes`). Dawarich, Reitti, OsmAnd and
  Organic Maps read these.
- **Everything:** GPX, one track per day, raw positions.
- **Delete:** a day, or everything (each with a confirmation).

Not built:

- import (from Google Takeout's Timeline JSON, GPX)
- automatic retention ("keep 3 months / 1 year / forever")
- yearly summaries
- editing visits

## Comparison with Google's Timeline

| | Google Maps | OpenWebMap prototype |
|---|---|---|
| Per-day visits, trips, distances, map | yes | yes |
| Mode | walk, bike, car, bus, train, plane … (activity recognition, transit data) | walk, bike, vehicle, plane (speeds) |
| Place names | Google's place database | saved places, offline index, else coordinates and a per-visit server lookup |
| Edit a visit or trip | yes | no |
| Yearly summaries | yes | no |
| Storage | on the phone, optional encrypted cloud backup | on the phone only, export to a file |
| Resumes after a reboot | yes (Play Services) | with the optional "all the time" permission |

Matching it fully needs activity recognition (Play Services) and a commercial places database.
The open alternatives are speed heuristics plus snapping, and OSM names from downloaded regions.

## Decisions (2026-12-09)

1. **Battery and trip starts on a real phone:** tested on a Samsung A52s (see Battery above).
2. **Encryption beyond file-based encryption:** not now (see Storage); an unlock gate first if
   asked for.
3. **Play and F-Droid are planned:** option B built as an option; the Play steps are above.
4. **Naming without a region:** a per-visit "Look up on the server" button.

## Open questions

1. **A whole day on a phone that is carried:** trip starts with the motion sensor, and the
   battery share over a normal day.
2. **The Play declaration:** the video and texts, when the Play listing is set up.
