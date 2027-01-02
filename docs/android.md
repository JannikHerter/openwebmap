# Android app (`apps/android`)

A native client of the same gateway as the web app: map, search, place cards, directions by
car, bike and on foot, live traffic, turn-by-turn navigation with voice, saved places, and
Android Auto. Kotlin, Jetpack Compose, MapLibre Native; no Google Play Services
([ADR 0013](decisions/0013-native-android-app.md)).

Minimum Android 8.0 (API 26), built against Android 17 (API 37).

## How it is put together

```
app/src/main/java/org/openwebmap/app
  core/        plain Kotlin, no Android classes: ports of the web app's modules
    geo/         distances, snapping to a line, polylines, the region
    api/         Http (the one I/O seam), Geocoder, Router (Valhalla), TrafficApi
    nav/         NavigationSession (progress, voice prompts, rerouting, live traffic)
    text/        formatting, incoming links (geo:, google.navigation:, shared text)
    model/       Place, Route, TrafficEvent, saved places
  data/        Settings (SharedPreferences), PlaceStore (JSON file), OkHttp client, strings
  location/    LocationProvider: the platform's LocationManager; HeadingSource: the compass
  nav/         NavigationController, the foreground service, text-to-speech
  offline/     the service that keeps a region's download going in the background
  map/         MapController: our layers on a MapLibre map (phone and car)
  ui/          Compose screens, AppViewModel, the layout rules for phones/tablets/foldables
  car/         Android Auto: session, screens, the map on the car's surface
OwmApp.kt      AppContainer: everything that lives as long as the process
```

- **`core/` follows the web app file by file.** Each file's header names the TypeScript
  module it ports. A change to search ranking, to when an instruction is spoken, to
  rerouting or to the live-traffic checks belongs in both; the unit tests are ports of the
  web tests and tell a port that drifted.
- **Car alternatives are our own.** Valhalla answers one route when a departure time is sent
  (`date_time`), which both apps do for live traffic; `Router.moreAlternatives` asks again with a
  spot of the best route excluded. Which spots, and which answers are a real choice, is decided in Rust for
  both apps ([shared logic](development.md#shared-logic-engine)). The phone adds them to the list when they arrive;
  the car screen waits for them (rows added later would count as another step of the task).
  A car trip planned ahead asks them at that time, as its route; none when its planned
  closures are avoided, nor for a followed track or with charging stops (two points only).
- **One navigation session** for the phone and the car (`AppContainer.navigation`). The
  foreground service (`nav/NavigationService`, type `location`) keeps positions coming while
  the app is not on the phone's screen and shows the next turn in its notification. It runs
  during a trip by GPS until the arrival, and for as long as a car screen is connected
  (Android counts an app that is only on the car's screen as in the background, where it gets
  no positions without such a service). A simulated drive needs none.
  On the phone, **Steps** in the turn banner lists the remaining maneuvers with the live
  arrival time. The first distance counts down to the next turn, the others run from one
  turn to the next. Back returns to the map. The list closes when the banner loses its
  live turn, including during rerouting.
- **Map orientation during guidance.** By default the camera looks along the route.
  Settings → Navigation → "Keep north at the top" switches the phone and Android Auto
  to a flat map centred on the position. The vehicle still points along the road.
  Moving the map pauses following. Recentring resumes it with the saved orientation.
  3D in the Layers menu changes the phone's tilt for the rest of the trip.
  On the tilted vector map, the phone and Android Auto look closer as a motorised
  vehicle approaches a turn. A white arrow follows the bend. The ribbon stops before
  the next instruction, including where the turn lane begins far ahead of the junction.
  `core/nav/Drive3d.kt` samples the local stretch once per turn and retains it through
  the exit. A missing fix, rerouting and leaving the route remove it. Buildings and
  trees near the vehicle fade in the shader. The banner names the street, so duplicate
  street labels, shields and POI icons disappear until the driver looks around again.
  The POI tiles stay available for spoken landmarks.
- **The vehicle is shown where it is now** (`map/RidePath.kt`). Positions come about once a second,
  and each is already a little old. From the last one the vehicle goes on along the route as fast as it was, getting
  faster or slower as before, and turns with the road. If the next position says otherwise, the difference
  goes away within a second or two, without a jump. Without a new position it normally stops after two seconds.
  On a drive into a mapped tunnel the phone, Android Auto and web map follow the route up to the exit.
  The last fix must be in the tunnel or within two seconds of the entrance (at least 15 m of leeway).
  The estimate uses the last speed, capped by the lowest posted limit ahead in the tunnel, or the limit
  alone if speed is unknown. A stopped car stays put. Only the map moves. The GPS warning, guidance
  and arrival still depend on real positions.
  After hard
  braking it stands a few metres too far ahead (up to 9 m in an emergency stop from 50 km/h) and
  waits there: it doesn't drive backwards. Whoever misses a turn sees the vehicle turn
  for two to four seconds: the first positions past the corner still look like the turn (`MissedTurn`).
  Slower than 3 m/s it waits at the corner until the route counts as left.
  On a simulated drive with braking and errors of the positions it was 0.9 m off on average, the latest position 8 m.
  The camera is set at every refresh of the screen (`MapController.lead`): MapLibre's own moves
  can't be joined without a jerk. The vehicle stands still on the screen, as a view over the map
  (`map/VehicleView.kt`): drawn on the map it would have to be laid out anew for every frame.
  The phone and Android Auto use the same path and vehicle view. Panning returns the
  vehicle to a map symbol, as on a walk with the compass beam. Recentring resumes the ride.
- **The locked phone** shows the trip, as Google Maps does: until the arrival the navigation
  screen shows over the lock screen (`setShowWhenLocked` in `MainActivity`; while it does the
  app shows nothing but the navigation, and ending the trip brings the lock back), and the
  trip's notification is on a channel of its own that isn't silent (`trip`: no sound, no
  vibration), with the turn public. Android hides silent notifications on the lock screen and
  in the status bar.
- **Positions have an age.** A route starts from a position at most a minute old (else the
  app waits for a new one: the phone may have last been used at home), navigation follows
  only positions younger than 10 s and better than 200 m (`location/LocationSource.kt`).
  After 15 s without one the trip counts as without a position: no new route is asked for
  from the old spot and no faster way is taken. The phone's banner, the car's screen and the
  notification (which feeds Android Auto's rail) follow one rule (`NavState.turnShown`): a
  turn with its distance only while positions come, the last one is on the route (within
  50 m), and the route is the one being driven.
  Without a position for a while they say so and tell the turn of the last position (if
  that was on the route) as words, without a distance (a fork may follow a tunnel before
  the signal is back); the car's instrument cluster gets no step. A good position beside
  the route (the start of a trip in a car park) shows "Make your way to the route on the
  map" instead of a turn. While a new route is asked for, no turn of the old
  one is shown or spoken.
- **The way the phone points** (only here: the web app has no position dot outside
  navigation). Outside navigation and while walking a cone beside the dot shows it, from the
  rotation vector sensor (`location/Heading.kt`): flat, where the top of the screen points; held
  upright, where the back camera looks; turned to true north for the map. Someone on foot stands
  still and turns round, so walking navigation keeps the dot (the arrow only without a compass).
  Driving or cycling, the arrow points along the route instead (a phone in a holder says nothing
  about the vehicle's direction). The sensor runs only while the dot is on the screen (not under
  a full-screen panel, nor with the app in the background).
- **Leaving the route and coming back.** Three positions off the route ask for a new one,
  in the direction the car drives (Valhalla's `heading`: no route that starts with a U-turn
  or on the opposite carriageway). Until it is there, nothing of the old route is spoken,
  and its traffic report and speed limit are not shown: a detour may cross the old route.
  Five positions back on it call the reroute off, each within 20 m of its line, in its
  direction (within 30°: not across it), on one side of it (not wandering across, as a road
  does that crosses at a shallow angle), onwards along it and not past a stop still to
  come; together they must show the car driving along the route (a direction of travel, or
  15 m of way: standing at a red light where the detour crosses the old route shows
  neither). The old route then holds again, also when the router never answers (no
  network). Short of that, the router's answer is taken; if the car is not on it, the next
  positions ask again. No arrival is announced while a new route is asked for, nor for a
  position that is not on the route. A car that stands beside the road its route begins on
  (a square, a large car park) is not sent a new route again and again from the same spot.
- **Turning round on the route's road.** Five positions in a row on the route but driving
  against it (a direction of travel more than 135° from the route's) ask for a new route
  in the car's direction, as leaving the route does. A stop the car has reached stays
  reached: what is still ahead is counted from as far as the car got on the route, not
  from where it is after turning round.
- **A route that turns back at a stop** (out to it and back the same road): which of the
  two the car is on is decided by the direction it moves (the device's, else that of its
  last 10–100 m, a move larger than twice the position's error), but only near the stop,
  from where it counts as reached: a car that turns round long before it stays on the way
  out (and turns round on the route's road, above), and one with no position near the stop
  (a gap at the turn) too. Near a stop, positions are matched only up to where the next
  stop's reach begins (the way back beyond a later stop on the same road is not that stop's
  turn); of two stops close together, the later one whose reach the car is in decides. The
  web app does the same with the direction of its last moves.
- **Driving away from a stop still to come** on such a route does not reach it. A new route
  begins where the car was when it was asked for (not at its nearest spot, which may be on
  the way back). And a spot beyond a stop that isn't reached is not taken when the route
  passes the car's last spot again on the way there (within 40 m, and within half the
  distance from that spot to the stop): the car got there directly, not by way of the stop.
  On a loop the way back can be another street. If the new spot is less than half as far
  from the last one as the stop is, it counts only if it is more than 100 m away and the
  car is heading along that street in the right direction. A shorter move could just be
  a driver correcting a wrong start. If the match is rejected, the car stays on the way
  out or goes off the route and gets a new route to the stop. The same in the web app.
- **After kilometres without a position** (more than 2 km along the route: a tunnel, the
  browser in the background) several parts of the route can fit about equally well. The car is
  on the first one ahead of its last spot, so not beyond a stop it may not have got to, unless
  it drives along a later one, beyond the stop. Until its direction shows which one, that is a guess, and the next position is
  matched from the last spot before the gap again. The same in the web app.
- **"Were you at the bakery?"** Without a position the app can't always tell whether the car was at
  a stop, so it asks, on the phone, aloud and in Android Auto (from car API 5), and keeps the stop in
  the trip until the driver answers, is at the stop or at a later one, or arrives
  (`core/nav/StopsInDoubt.kt`; the same in the web app's `nav/stopsInDoubt.ts` and the shared rules'
  `owm-core/src/nav/doubt.rs`). It asks in two cases:
  - The route has the stop behind it, but no position was within 100 m of it along the route, and the
    car may have got there directly: the way there passes the same spot (within 40 m), or the way by
    the stop is at least 1.5 times as long as the straight line. On a route that leads on past the
    stop the stop just counts. "Yes" goes on, "No" asks for a new route to the stop. Until the answer
    no faster way is looked for: it would lead back to the stop.
  - The car needs a new route within 500 m of where a gap of at least a minute ended, and in that time
    it could have been at the next stop (at 180 km/h in a straight line). The new route goes to the
    stop, "Yes" asks for one without it.
- **A street the route used before a stop the car has reached** is not on the route any more: a
  wrong turn onto it after the stop, or turning round and driving back on it, gets a new route,
  not the way to that stop again. The same in the web app.
- **A faster way** found while driving is only taken while the car has a position, is on the
  stretch both routes share, onwards from the car, and the turn-off is at least as far ahead
  as a turn is first told (400 m, or 25 s of driving): time to hear of the change and to
  change lanes. Being near the other way is not enough: a ramp runs beside the motorway long
  after its exit (`canStillFollow`, the same in the web app). In a city, where the next
  junction is closer than that, a faster way is therefore rarely taken; the next check
  (every three minutes) asks again from the new position. A way round a closure that was
  turned down for this is asked for again after 30 s.
- **Back to the old route**: the notice of a faster way (30 s) has a button for it, on the phone and on
  the car's screen, for as long as both routes go over the same road for at least another 150 m or 10 s.
  The app does this around the drive's rules (`core/nav/OldRoute.kt`, web: `nav/oldRoute.ts`): it keeps
  the route it had, cuts it off where the car is and takes the rest as any other route. The rest
  counts as an alternative the driver chose, slower by what the switch had saved. So the rule for those
  keeps the same faster way from being taken again at the next look; a way that gains more than that
  still is. No button when the old route is closed ahead.
- **Roads closed to cars at this hour** (a pedestrian zone with delivery hours): the router
  only finds such a route when it ignores the time. The previews warn; navigation never
  switches to one as a "faster way"; if a reroute has no other way, it takes it, says so and
  keeps the warning on the screen. The web app has the same rule for faster ways.
- **Closures with no way round** (roadworks on the only road into a village): when the router
  finds a way without the time (it ignores live closures then, too), it is asked again with
  `ignore_closures` (timed, so the jams count). A route it gives is taken before the one
  without the time, and marked `passesClosure`. It is handled like the above, with its
  own warning ("There is no way round a road closure").
  The same applies when the router moves a stop past a closure
  ([architecture.md](architecture.md), "Cut off by a closure").
  Valhalla lifts all closures at once. If the route crosses several, both apps try to
  allow just one and exclude the others. They try the two reports nearest a stop in turn,
  with five seconds in total for the lookup and detours. They check that the new line
  still reaches the stops and avoids the other closures reported within 100 m of the
  original line. A detour can meet a closure farther away. If the lookup or both attempts
  fail, the original route through the closures keeps its warning.
- **Places no car gets to** (the Stephansdom in Vienna: the nearest road is a driveway 1.5 m
  high): without a way even without the time, the router may put the stop on another road
  within 150 m, not in a tunnel or on a motorway. Only the stops that need it: the others, and
  one that is just closed now, stay where they are (`Router.unreachableStops`). The route has
  no note, like any other that ends on the road nearest to a place. A truck's stops are tried
  on a road nearby first, before the two cases above. The same in the web app, and offline
  (the phone's router gets the same requests).
- **Where the web app differs for now:** it does not call a reroute off when the driver is
  back on the route (its routes are loaded by the directions state, not by navigation), so
  its banner keeps the old route's next turn while a new route is on its way; it asks for a
  new route without a direction of travel and does not notice a car that has turned round
  on the route's road (its positions carry no direction of their own; the one of its last
  moves only decides near a stop); it counts no stops while a new route is on its way (a
  stop reached on the detour before the answer comes is reached again on the new route, and
  its retry rebuilds the trip as it is); and beside the route it shows the
  nearest turn where the Android app says "make your way to the route". Without a
  position, and for what is spoken, it follows the rules above.
- **Pinch to zoom.** MapLibre can ignore a steady pinch below its minimum speed. The
  app lowers that speed in `map_gestures.xml`. For slow touches, `MapSurface` waits
  for more movement between the fingers so that tilting or rotating does not also
  zoom. Quick pinches keep the original distance threshold. MapLibre also takes a pinch
  of under 150 ms for a two-finger tap, which zooms out by a level, because it only
  compares each touch event with the one before. `MapSurface` rules the tap out once the
  distance between the fingers has changed by 5 dp since they landed. Run `MapOverlaysTest`
  after upgrading MapLibre. Its four gesture tests use Android touch events with
  explicit pressure, which the scale detector checks. In MapLibre 13.8 the private
  `maplibre_minimum_scale_speed` dimension is read through the library's own
  `R.dimen` in `MapGestureDetector`. App lint cannot see that use. The override
  and the unused-resource exception apply only to that dimension.
- **Requests stay on the configured server**, the map's own too: MapLibre gets an HTTP
  client that follows no redirects and refuses other hosts (`data/OkHttpApi.kt`).
- **A data update on the server doesn't break the map** (`map/ArchiveVersions.kt`). MapLibre
  caches each byte range of a tile archive under the archive's URL. It hands out expired
  entries before it asks again, and its PMTiles reader keeps the first header it got until the
  app ends. After the server replaced `basemap.pmtiles`, 0.5.0 read the new file with the old
  one's header: garbage tiles ("unknown pbf field type") and an empty map until the next start.
  So each archive's URL in the style names its build (`basemap.pmtiles?v=<token>`; the server
  ignores the query), and the map's HTTP client compares the ETag of each success or 304
  with the build the token stands for. A smaller archive can return 416 for an old tile.
  The client checks its ETag only when `Content-Range` confirms the request starts past
  the end of the file. Other error pages cannot trigger a style reload with their ETags.
  An answer from another build is refused, so it never lands among the
  old build's cache entries. The archive gets a new token and the maps load their style
  again. The web app does the same in its range reader (`apps/web/src/map/pmtiles.ts`).
- **Map style and icons are exported from the web app** and checked in:
  - `pnpm --filter @openwebmap/web export-native-style` → `app/src/main/assets/style/*.json`
    (run after changing `apps/web/src/map/style.ts` or `src/map/basemap/`; a test
    in `pnpm test` fails while they are stale). The app replaces `https://owm.invalid` with its
    server, `name:xx` with the label language, and `"owm:region"` and `"owm:camera"` with the
    server's region (`core/geo/ServedRegion.kt`, [the region](architecture.md#the-region)).
  - `pnpm --filter @openwebmap/web export-native-icons` → `app/src/main/res/drawable/ic_*.xml`
    (the list of icons is in the script).
- **Texts** are Android string resources in English, German, Dutch and French
  (`res/values*/strings.xml`), started from the web app's dictionary. Spanish, Italian, Polish,
  Portuguese, Czech, Danish and Swedish follow and may miss texts. `pnpm translations` lists
  missing and outdated texts. `pnpm translations apply <lang> <dir>` writes the files in
  `src/main/translations` ([translation guide](i18n.md#languages-that-may-miss-texts)).
  Placeholders use `%1$s` and numbers go in as text.
- **Directions** have four tabs: car, bike and walking (the router, with stops on the way —
  each a `break`, where turning round is allowed, as in the web app; navigation places them
  by the router's leg ends and counts them as reached in order: on the route from 40 m
  before one (never before the middle from the stop before), or close to it in a straight
  line (off the route, or on it within 150 m before the stop; the first stop of the planned
  trip only from half the way from its start, of a reroute's trip from 40 m; only from a fix
  more precise than 50 m, which also is the only kind that moves the car's spot along the
  route, and so a last stop just before the destination is not said for a vaguer fix that
  arrives); "stop reached" is said for that count and a reroute leaves out exactly those — and,
  for bike and walking, the heights along the route: a finger on the chart shows the distance
  and height there, with a dot at that point on the map, as the web app's `ElevationChart.tsx`)
  and public transport (the transit
  service's plans, `core/api/Transit.kt`, a port of the web app's `transit/motis.ts`: leave
  now, at a time or arrive by one, step-free walks, local and regional transport only, earlier
  and later connections; an open one follows its trains,
  [An open connection](data-sources/transit.md#an-open-connection)). A walk of
  a step-free plan that has steps, or that the service couldn't check, says so. Plans,
  connections and departure boards name the timetables' publishers and licences
  as the server names them with the answer (`TransitCredits`) and link to its page with all of
  them. `TRANSIT_CREDITS` is for a server that doesn't name them (`core/api/TransitCredits.kt`,
  generated from the feed list by `scripts/data/transit-credits.ts`). A
  connection is read, not navigated. Changing an option or the mode, or the order of the
  stops (dragged, moved or optimised), keeps the routes on the screen, dimmed, until the new
  ones arrive (also while a position is waited for first).
  Switching back to a walk or bike ride within 30 seconds of requesting it can restore the
  whole choice immediately. The open planner keeps only complete server answers for the
  same two points, options and language, with Valhalla's own alternatives, elevations and
  road labels. Refresh, a new position, a change of server or going offline starts over.
  Weather warnings are fetched again. Driving, transit and guidance requests stay live.
- **Stays at the stops** (`core/api/Visits.kt`, a port of the web app's `directions/visits.ts`,
  and `ui/StopTimes.kt`): how long the trip stays at a stop, when it leaves at the earliest and
  when it has to be there, with the arrival and departure at each stop and a warning when it is
  too late or the place is closed then. What is asked of the router for it, and what it doesn't
  know, is the same as [on the web](architecture.md#web-app-appsweb). Guidance and
  Android Auto count the stays ahead in the arrival time. A pinned shortcut keeps the stays,
  not the times on the clock.
- **Moving a pin on the map** (web: `map/Markers.tsx`, draggable in the directions view): a
  long press on the start, a stop or the destination picks it up, and the trip goes to where
  it is let go (named after the address there if one is within 60 m, as the web app's
  `placeAt`). A long press, not a plain drag as with a mouse, so that panning the map past a
  pin does not move it; a long press elsewhere still drops a pin.
- **Route options** (as the web app's `RouteOptionsForm`): the vehicle on the car tab (car,
  motorcycle, moped, truck with its height and weight: Valhalla's costing of each, kept on the
  route for what is asked about it after), fuel-saving (at most 100 km/h), the kind of bike, a
  route for a wheelchair on foot (asked again around steps and escalators, said when there is
  no way round; it always says that kerbs, width and slope aren't checked,
  [why](accessibility.md#wheelchair-routes-what-they-check-and-what-they-dont); the same setting
  as step-free walks in public transport). A car route shows a
  rough [fuel and CO₂ estimate](#car-energy-estimates) for petrol, diesel or a petrol hybrid, or the
  energy of an electric car with its range: then fast chargers to stop at when its charge
  doesn't cover the trip (numbered on the map in the order they come), added as stops with one tap (`core/api/Ev.kt` and `Charging.kt`,
  the web app's `directions/ev.ts` and `charging/charging.ts`). With two stops or more,
  "Optimise stop order" (Valhalla's `optimized_route`).
- **Time to the first route**. The app asks for the selected route first. It can show
  the route with its turns and start guidance while the extra road labels and usual
  travel time are still loading. The other modes' times and the traffic comparison normally use
  Valhalla's `directions_type: "none"`, which keeps the line, length and time. A custom
  motorway speed still needs the individual turns to adjust their times.
  When comparing a drive of at least 20 km as the crow flies, the Bike tab can ask for
  the whole ride with its time. If the tab stays closed, this costs
  extra data that grows with the distance: about 35 KB for 40 km and 65 KB for 150 km.
  Android must report a validated, unmetered connection of at least 10 Mbit/s with
  Data Saver off. Trips from “Your location” keep the small request because each new
  GPS position changes the start. So do trips with stops, a planned time or a
  downloaded region or route area covering the trip.
  The first tap within 30 seconds of the request uses the answer only if it is complete and
  the request is identical. A tap while it is pending asks for directions immediately.
  Road labels and any extra detours wait for the tap.
- **Avoided closures**. When the live drive differs from the usual route, the phone checks
  for an active, blocking closure along the usual route and off the live one. Only if keeping
  live speeds and lifting closures (`ignore_closures`) puts the drive back on that stretch in
  the same direction does its card explain the detour and any known cause. Point reports alone
  cannot establish direction. The footer gives warnings and restrictions priority.
- **A car trip planned ahead** (leave at or arrive by a time, as in public transport): the
  usual traffic of that time instead of today's (Valhalla's `date_time`), the roadworks and
  closures scheduled then on the route, and "route around planned closures" (the closures the
  router applies then left out of the route, `exclude_locations` in their direction; said when
  there is no way round). The web app's `closuresToAvoid` and `PlannedWorks`.
- **Compare departure times** in Steps keeps the selected drive first. Opening it asks the
  same server for three route summaries, 30, 60 and 120 minutes after the departure shown
  then. With “Leave now”, the selected trip and its stops follow the clock, including on
  return to the app. The later estimates keep their requested times. When the first is due,
  the comparison closes. Opening it again asks for fresh estimates.
  Only “Leave now” uses available live traffic. Later routes may differ and use typical speeds
  without congestion forecasts or current or planned closure feeds. If the router cannot
  find a route at that time, the row says so. If a request fails, tap “Try again” or reopen
  the comparison. Steps repeats only the failed requests at their original departure times.
  Steps hides the comparison if the selected drive has a warning about a closure, a time
  restriction or incomplete live traffic.
  The comparison also requires online directions without a fixed track, a custom motorway
  speed or planned closure avoidance. The last two would require extra lookups.
- **Trip tools** (a card opened by the "Trip tools" chip beside "Options"; the web app's `trip/`, ported to
  `core/trip/`): a round trip of a chosen length from the start (three stops on a circle, a
  new direction each time), a bike or walking trip by junction numbers (fietsknooppunten,
  Knotenpunkte, using the same [junction files](data-sources/map-layers.md) as the web app,
  with directions through each number from `Router.junctionRoute`), a fair place to meet for the trip's places (cafés and
  restaurants around the middle, ranked by the longest trip of anyone: the router's
  `sources_to_targets`; numbered on the map as in the list; kept with the places and the mode they
  were found for, as the web app's `key`, so a moved pin or another mode hides them) and following a GPX file (`Router.trackRoute`, map matching).
- **What a route is made of** (`Router.roadBreakdown`, `core/api/RoadBreakdown.kt`, the web
  app's `directions/RoadBreakdown.tsx`): way types (and surfaces by bike and on foot) as a bar
  with a legend, and the traffic lights on the way, as traffic-light icons on the map from zoom 13
  (`map/Sketch.kt`, what tools draw on the map). A car route names the low-emission zones it
  passes through and what they ask (`core/api/Lez.kt`, the web app's `lez/`: the server's
  `/tiles/lez.geojson`, German sticker zones not counted on motorways).
- **Lane guidance** (`Router.lanes`): the router's lanes at each turn (Valhalla's
  `trace_route` in OSRM format on the route's shape, as the web app's `directions/routeDetails.ts`), shown
  from 2 km before a turn where some lanes don't lead on, on the phone and in the car (the
  step's lanes and their image).
- **Shared bikes and scooters in public transport** (the web app's `TransitOptions`, MOTIS'
  `RENTAL` modes through the transit service's GBFS feeds): before, after or instead of the
  connections; a rental leg names the system, the station and opens the operator's page; the
  feeds' credits under the plan. Not with step-free walks. Kept in links (`rent=1`).
  For a trip now, **Rent a bike or scooter** in Bike or Transit asks separately for direct
  rides up to an hour including both walks (`directModes=RENTAL`, empty pre/post modes).
  It shows each operator returned by the gateway without changing the saved sharing option.
  The plan has no vehicle counts, remaining ranges or prices.
  With shared vehicles on, a search has two steps as in the web app (`core/api/TransitSharing.kt`,
  [Trips in two steps](data-sources/transit.md#trips-in-two-steps)). Usually the trips without rentals show first.
  When rentals come first, the trips without them that are missing follow below. The line above the connections
  leads to the second list. `SharedTrips.from` records that somebody went there and Back clears it first
  (`AppViewModel.back`).
- **Traffic sources** (the layers menu; the web app's `traffic/TrafficPanel.tsx`): each feed
  the traffic service polls, how fresh it is, how many reports it has and how many of them
  are on the road network, its publisher and licence, and how many road segments live speeds
  and closures put into routing (`/api/traffic/v1/sources`, asked again every 30 s while
  open).
- **Landmarks at turns** (`core/nav/Landmarks.kt`, the web app's `nav/wording.ts` and
  `useLandmark`): a named fuel station, church, supermarket … within 40 m of the next turn,
  from the map's own POIs on the screen (the basemap's and our extra POIs, `pois_extra`: the
  phone's or the car's map, `map/MapPois.kt`), is shown under the instruction ("at Aral"), added to the car's step and
  said after the turn prompt ("Near Aral."). Without a map drawn (no tiles loaded around the
  turn) there is none.
- **Along the route** (`core/api/AlongRoute.kt`, the web app's `directions/alongRoute.ts`):
  eleven kinds of place, a chain or a name near the planned route, each with the minutes it adds
  (`core/api/Detours.kt`); one picked is added as a stop where it comes on the way. One question
  to the search server covers the whole route (docs/architecture.md, "Along a route"). An older
  server, or the phone's own search without a connection, is asked around 14 points of it, and
  the list says when that leaves gaps. Android Auto offers the first of these kinds during
  guidance too, for the part still ahead.
  On the phone, while stopped on a drive, tap the magnifying glass beside the map credits
  and search by name. Up to four places within 6 km of the remaining route show the change
  in driving time compared with the current ETA, excluding time spent at the new stop.
  Only **Add stop** switches guidance to that route. Moving or losing GPS closes the search.
- **Place cards** show what OpenStreetMap has (the kind of place and its cuisine, features such
  as vegan, outdoor seating or card payment from the web app's `place/attributes.ts`, opening
  hours with "open now" on the place's clock and, on a tap, as a week from today on; phone, website, the menu: `website:menu`, or at a restaurant, café or bar without
  one "Add the menu", which sends its link as a note to OpenStreetMap's mappers, as the web
  app's card does). Food places with a dedicated OSM [reservation link](https://wiki.openstreetmap.org/wiki/Key:reservation:website)
  (`reservation:website`, `website:reservation`, `website:booking`) show the destination host and
  open it only on a tap. The tags come from the search index (`EXTRA_TAGS`), offline regions get
  them with their next build, and few places have one ([coverage](research/2026-12-menus.md)). The app shows reservation policy, never live availability.
  The opening hours are worked out by the logic both apps share, in Rust ([Shared logic](development.md#shared-logic-engine)):
  a night belongs to the day it begins on ([why](data-sources/opening-hours.md)), holidays and school holidays are those of the place's country and state,
  and what it can't read is shown as written. And what our servers know: departures and arrivals at stops
  (`ui/DepartureBoard.kt`, by time, kind and line as on the web,
  [Stop boards](data-sources/transit.md#stop-boards); asked again every minute while the card is on the screen,
  only those still to come, and marked when they could not be updated; which places are stops follows
  the web app's `transit/stops.ts`), photos and a description (through the places service's image proxy, never from a third
  party; each photo with its credit), the weather (a tap opens the next 24 hours with rain and wind,
  `core/model/ForecastHours.kt`), official weather warnings (DWD, KNMI, GeoSphere Austria, MeteoLux;
  the publisher's texts when they are in the UI language; elsewhere MeteoAlarm's, with the service, the time of issue
  and its disclaimer) and the air quality of the nearest
  measuring station (`ui/Weather.kt`, the web app's `weather/`), the lines of a travel guide
  (Wikivoyage) and open reviews (Mangrove, `core/api/Reviews.kt`). A review is written without
  an account: the phone signs it with its own P-256 key (`data/ReviewKeys.kt`), as an ES256 JWT of
  the same shape as the browser's; the places service checks it as it does the web app's. With the
  key it can be edited and deleted, and the key can be backed up in the settings
  ([places.md](data-sources/places.md#editing-and-deleting)). The card's footer reports a problem as an
  anonymous OpenStreetMap note through the places service (ADR 0006), opens the object in
  OpenStreetMap's editor, and links to it. "Add a missing place" (a dropped pin's card, the end of the
  search results) sends such a note with the place's name, kind and suggested tags
  (`ui/AddPlaceUi.kt`, `core/text/MissingPlace.kt`, the web app's `ui/AddPlacePanel.tsx`); a
  tap on the map moves its pin. Directions show the warnings
  along the route (60 points of it, as the web app's `samplesAlong`).
- **Admission** on attraction cards comes from OpenStreetMap (ODbL) via Photon
  (`core/place/Admission.kt`, web: `place/admission.ts`, change both). A single mapped EUR or CHF
  amount is a guide. Conditional fees show as variable. The row links to the mapped tickets
  (`website:booking`, `reservation:website`), or else to the venue's own website for its prices.
  Mappers add both links, so the text names the site instead of calling it official. Existing
  indexes have `fee` and `website`. The next search import and offline export also keep `charge`,
  the `:conditional` tags and the ticket links. Saved and recent places keep the tags they had
  when stored, so their prices can be older than a fresh search result.
- **Rain radar** (layers menu): DWD's frames of the last hour and two hours of forecast, one
  image over the radar's area (an `ImageSource` under the labels) and one of Europe's rain
  around it, with a time bar to pick or play the frames; asked again every five minutes (web:
  `weather/RadarLayer.tsx`).
- **Air quality** (layers menu): a dot per measuring station in the index colour (UBA,
  IRCEL, EEA and [other networks](data-sources/weather.md#national-and-local-air-measurements), `/api/places/v1/air/stations?eea=1&national=1&sensors=1`), faded where the reading is over two hours old, a
  legend below the radar's bar, and a tap on a dot opens what was measured there. Asked again
  every 15 minutes, not offline (web: `weather/AirQualityLayer.tsx`, `core/model/Air.kt`).
  Purple dots are [indicative PM2.5 sensors](data-sources/weather.md#outdoor-sensors-in-armenia).
  They have their own legend and never supply a place rating.
- **Weather warnings** (layers menu): their areas in the colour of the severity, now and for the
  next two days, countries without areas hatched; a tap zoomed out shows what holds there.
  Asked again every 4 minutes while the app is on the screen, not offline and not while
  navigating (web: `weather/WarningsLayer.tsx`; `ui/WarningsLayer.kt`,
  `core/model/WarningsMap.kt`, [weather.md](data-sources/weather.md#on-the-map)).
- **Wind and temperature** (layers menu, one at a time): the forecast of the next five days as colours
  under the roads and numbers under the names, with a time slider. Both come from the same picture
  (`ui/ForecastLayer.kt`, `map/ForecastOverlay.kt`, `core/model/ForecastMap.kt`; web:
  `weather/ForecastLayer.tsx`, [weather.md](data-sources/weather.md#wind-and-temperature-on-the-map)).
- **Legends and states of the map layers** (`ui/LayerLegend.kt`, `ui/MapLegends.kt`,
  `core/model/LayerState.kt`): a card for each layer that is on, with its colours and why the
  map shows nothing of it, foldable to a button; the web app's parts, described in
  [map-layers.md](data-sources/map-layers.md#legends-and-states).
- **Map layers** (layers menu: a sheet from below on the phone and in tabletop, a menu at the
  button beside a side panel; `core/model/MapLayers.kt`, `map/StyleLayers.kt`; the web app's
  `map/layers.ts`): relief (hillshade), public transport lines over a dimmed map (web:
  `map/transitLayer.ts`; its badge image is drawn by `MapController.transitBadge`, and the POI
  filter it needs travels in the POI layer's `metadata["owm:transit-filter"]`), hiking and cycle
  routes, indoor maps with a floor picker
  from zoom 17 (the floors drawn where no panel covers the map, the map dimmed off the ground
  floor, the basemap's shops on other floors hidden: `otherFloorPois`; web: `IndoorLevels.tsx`), aerial photos of an earlier year (the Dutch
  archive), and "3D", which tilts the map so the buildings stand up (a building with
  `building:part`s is drawn by its parts, its outline flat, marked with feature-state as in the
  web app's `map/buildings3d.ts`: see [3D buildings](#3d-buildings)). The web app also hides the
  POIs that stand behind a 3D building (`map/labelOcclusion.ts`, feature-state again, left out
  of the export): the app doesn't yet, its labels stay drawn over the buildings. The exported
  styles hold
  every optional layer, tagged with its group (`metadata["owm:layer"]`, see
  `export-native-style.ts`); the app drops the groups that are off before it loads the style, so
  each sits where the web app puts it. Offline only the region's map is drawn. A tap on a
  hiking or cycle route, or a transit line, lists the routes or lines there with their network (`core/model/WaymarkedRoutes.kt`,
  web: `map/RoutePopups.tsx`); on the satellite map a line beside the ⓘ button names the
  publishers of the aerial photos in view for 5 seconds when the layer comes on, the app starts
  or a publisher comes into view that it hasn't named since (then they are behind the button;
  `CreditLine`), or says to zoom in or that the area has none. While navigating or previewing a turn
  the publishers are only behind the button. When the server can't say who they are, the line is a
  general one that links to [their list](data-sources/imagery.md)
  (`core/api/ImagerySources.kt`, web: `LayersPanel.tsx` `ImageryCredit`).
- **3D terrain** (online, on the phone or tablet). Turn on Terrain and 3D in Layers, in either
  order. The full-screen viewer opens where the map is, anywhere in the served region
  (`core/geo/ServedRegion.kt`), with as much room around it as in the web app on a phone.
  Switch between the map and satellite imagery, pinch to zoom, rotate or tilt with two fingers.
  Close or Back returns to the native map at the last viewpoint. Search, route pins, live overlays and navigation stay
  on the native map. Tilting that map by gesture shows the [native scene](#3d-buildings).
  MapLibre Native 13.8 supports hillshade but cannot raise the ground
  ([upstream work](https://github.com/maplibre/maplibre-native/pull/4190)). For this view
  Gradle packs the web app's MapLibre GL JS version and its worker from Maven Central into
  the APK. The style export also writes `app/terrain.json`, the edits to those two modules
  that add the web map's models, lighting and building-part matching. Gradle checks both
  inputs and both results by SHA-256. After changing the web renderer or its MapLibre
  version, run `pnpm --filter @openwebmap/web export-native-style` and check both terrain
  styles. `ui/TerrainViewer.kt` runs the result in a WebView with network and file access turned
  off. `map/TerrainClient.kt` serves the app's styles, sprites and fonts and answers tile
  requests via the app's map HTTP client and PMTiles reader. Hillshade and elevation
  can request the same tile, as can successive zoom levels. `map/TerrainTiles.kt` shares
  those reads within one viewer. It keeps up to 4 MiB (64 tiles at most) and reuses
  fresh, public tiles for up to a minute. Closing the viewer drops the tiles. A change of server
  or archive version invalidates them even before the view closes. The viewer uses the same
  Terrarium elevations and 1.3× height scale as the web map. On devices without usable
  WebGL the app falls back to native tilt.
- **Contour lines** (layers menu; `core/contours/`, `core/geo/PmTiles.kt`, `map/ContourSource.kt`):
  computed on the phone from the same terrain tiles as the hillshade, as the web app does with
  maplibre-contour (`map/contours.ts`): the app reads the tiles out of the server's
  `terrain.pmtiles` with range requests (`Http.getRange`, a port of the pmtiles library's
  reader), decodes the terrarium WebP, and runs maplibre-contour's `HeightTile` and marching
  squares (ported with their tests). The result is a vector tile, as on the web. MapLibre
  Native has no custom protocols, so an ordinary vector source asks for the tiles at an
  address that does not exist and the map's HTTP client answers them itself (`ContourCalls`).
  Its custom sources crash or lose tiles when the map changes (see `ContourSource.kt`). Same
  intervals per zoom (50/250 m at zoom 11 down to 5/25 m from 14), index lines and labels as the web app. Not offline: the regions carry no
  terrain.
- **The phone's sheet** (`ui/Sheet.kt`): dragged anywhere on it, following the finger, it rests
  at its first rows, at half the screen or at all of its content (up to 88 %, then it
  scrolls); drawn up, its list moves the sheet before it scrolls, drawn down at its top, the
  sheet folds. A flick goes on to the next stop; a tap on the grip unfolds it, opens it
  all the way from the middle stop when content is cut off there, and folds it otherwise
  (TalkBack: a collapse action where the tap expands). Keyboard focus or a card that
  opens below the edge raises the sheet. Panels open at half; directions further when their
  stops need it (all down to the chips and the top of the first route, up to 2/3 of the
  screen). The map buttons fade out when a high sheet pushes them under the status bar.
  Directions pin the chosen route's duration, distance and arrival with Start and Steps
  to the bottom of the sheet or side panel. On narrow panels the summary and buttons wrap.
  If space runs short, the details scroll above the buttons with the most pressing warning
  in view first. Warnings include a part closed at this time, steps
  on a step-free walk, planned closures that can't be avoided, a closure reported near the
  route, that a wheelchair walk's kerbs, width and slope aren't checked,
  an electric car's charging (no charger, or the stops suggested), incomplete live traffic,
  a drive calculated on the phone without live traffic, a border crossing, a motorway
  despite the preference to avoid them, traffic reports or planned works, the charger
  lookup on its way or failed, or a low-emission zone
  (`ui/FooterWarning.kt`, unit-tested). The footer stays visible when the sheet folds. The map
  keeps clear what the sheet takes once it rests. Panels fade in, the search bar slides away
  and back, list rows and route results animate.
- **Directions** (`ui/DirectionsPanels.kt`, `ui/WaypointList.kt`): one row per point, its dot
  like the point's marker on the map. With three or more points each has a handle: dragged,
  the point moves (the others make room); tapped, a menu moves it up or down (TalkBack: the
  same as actions). "My location" stays the start: it has no handle and nothing goes above it
  (a stop has to be a place; a shared link leaves the user's position out) (`ui/Waypoints.kt`,
  unit-tested). The swap button beside two points becomes "Reverse the trip" in the panel's
  header with stops (endpoints and the stops' order); both are off when "my location" is the
  start and there is no position to make it the destination. Under the mode tabs one row of pill
  chips, each opening its card below (one at a time): "When" by car and public transport (a
  menu: leave now, depart at, arrive by; then a date chip), "Options" (its count when some are
  on; the chips wrap inside the card, none is out of sight) and "Trip tools". On public
  transport the third chip is "Modes". The phone puts trips using any preferred mode
  (metro, tram, train or bus) first, keeping mixed trips and alternatives in the results.
  The choice stays on the phone and leaves the plan request unchanged.
- **Undo**: removing a saved place, deleting a list, putting two lists together or clearing
  the recent places can be taken back from the snackbar. It takes back only that change
  (`withUndone`): what was saved since stays.
- **Lists of saved places** (`ui/SavedUi.kt`, `core/model/Lists.kt`; the web app's
  `place/SavedPanel.tsx`, [stored form](architecture.md)): the star in the search bar opens all
  lists, and a list can be renamed, given an emoji, shared or deleted with or without its
  places. The card puts a place on several lists and gives it the user's own label ("Mum"),
  which the shortcuts, the search, the car's destinations and the timeline then use.
  The eye beside a list takes its places off the map or puts them back
  ([how they are drawn](architecture.md)); the map in the car doesn't show them.
- **Tapping the map** (as the web app's `map/MapInteractions.tsx`): a labelled place opens its
  card, a town's name the town, an empty spot (zoomed in from 9) a pin with its address; a
  long press drops a pin anywhere. While a route is planned the card opens over it: the
  route stays on the map, "Add stop" puts the place where it comes along the way, and Back
  returns to the trip. Beside a side panel it is a small card on the map (`TripCard`), so the
  directions stay in view; "Details" opens the whole card in the panel. A place tapped low on the map is moved above the opening sheet.
- **Reachable area and measuring** (the web app's `reach/` and `measure/`): every card has
  "Reachable within" (`Router.isochrone`, `core/api/Isochrone.kt`: the area reachable in 10,
  15, 30 or 60 minutes by car, bike or on foot, with the route options and, by car, live
  traffic; by public transport `core/api/TransitArea.kt`, 30 to 90 minutes from a time one chooses, in three
  labelled steps: [an estimate](data-sources/transit.md#where-one-gets-to-in-time)); a pin's card also has "Directions from here" and "Measure distance" (what the web
  app's map menu offers at a spot: the phone's long press opens that pin's card). While
  measuring, drag the map to preview the total distance to the target. "Add point" fixes
  that point on the dashed line. Tapping the map adds a point directly. Undo removes the
  last point and Done returns to the pin.
- **Street photos** (Panoramax and Wikimedia Commons through the places service, online):
  the layer shows Panoramax sequences as blue lines from zoom 10. From zoom 16, dots
  near the map centre open individual photos and rings open panoramas, even without
  a sequence. The [search limits](data-sources/places.md) can hide some photos in dense
  areas. Guidance pauses these searches. Only the chosen image is downloaded. A tap on a
  line or the place card's "Street photos" chip opens the nearest photo full screen (`PlacesApi.streetPicture`): a
  panorama scrolls sideways, prev/next walk along the sequence, the author, licence and a link
  to the photo below. The invisible wide line that takes the taps is drawn with a tiny alpha:
  MapLibre Native doesn't render a line of alpha 0, and doesn't find it in
  `queryRenderedFeatures` either.
- **Around a place**: on a phone the search bar and the category chips stay over the map while
  a place card is open, and look around that place ("Search near Nordsee", supermarkets
  there); a wide screen has the chips in the card. Back from a result goes to the list, back
  from the list to the place. A word for a kind of place in the search ("Metzger",
  "Apotheke") or a question for one ("pizza near me"; `parseQuery` in
  `core/model/QueryIntent.kt`, the web app's word lists) puts "Butchers nearby" first.
  Butchers, bakeries, hairdressers, doctors, banks, museums and bars are such search-only
  categories (no chip). Some 245 more kinds ("Spielplatz", "dentist") come from the table shared
  with the web app (`core/model/KindData.kt`, generated; `PlaceKinds.kt`), and "Köln Apotheke" looks
  around Köln (`core/api/TownGuess.kt`). A category list with fewer than three places widens its
  radius up to 25 km.
- **What a route says about traffic and coverage** (`core/model/TrafficSummary.kt`,
  `core/api/TransitCoverage.kt`, `countryAt` in `core/geo/Countries.kt`; the web app's
  `DirectionsPanel.tsx`, `transit/coverage.ts`, `lib/region.ts`): under a car route the delay,
  or "No delays known" only where a working traffic feed covers every country the route
  crosses (else "No live traffic data for part of this route"); a public transport trip that
  starts or ends in a country without timetables here says so. The mode tabs say how long the
  trip takes each way. A tab says "Part way" if the route misses the start, a stop or the
  destination by at least 200 m, and "–" if there is no route. Public transport shows the
  quickest connection of the next half hour (web `useModeDurations`, `fetchModeDuration`).
  A route leaving now says when it arrives. With "avoid motorways" a route that still takes
  one says so (Valhalla's avoid is a preference). A traffic
  report's card has the web popup's facts: in force now or scheduled, average and maximum
  speed, delay, cause, advisory, whether routing avoids or hasn't placed it, its times and
  when it was updated (web: `TrafficLayer.tsx` `eventPopup`, `traffic/labels.ts`).
- **Several categories at once** (the chips in the "nearby" list; `categoryOf` in
  `core/model/Categories.kt`; web: `CategoryPanel.tsx`, `toggleCategory`): restaurants and cafés
  in one list, each row with its kind's icon, asked in one search; the plug filters apply to
  the charging stations only, and with none chosen the list says to choose one.
- **Live charging and parking** (`core/api/Charging.kt`, `Parking.kt`, `ui/LiveInfo.kt`; the
  web app's `charging/` and `parking/`): the charging and parking lists add the stations of the
  NL and LU feeds and the car parks with live counts that the search index doesn't have, and
  show "2 of 4 free" or "12 spaces free" under each row; a card asks again every minute
  (chargers) or two (car parks) while it is on the screen. All nearby lists filter by "Open now"
  or a day and hour in the coming week on the place’s clock. Both require opening hours the
  app can read. The selected time stays on the phone. If the nearest 50 places have fewer
  than three matches at that hour, the app asks once for the nearest 100 within that
  radius, also offline. It also looks for less common kinds separately, e.g. takeaways
  among restaurants. Charging stations also filter by plug and fast charging
  (`core/model/ChargerFilters.kt`, the web app's `charging/filters.ts`), and offer "Search this
  area" once the map was moved by hand.
- **The parked car** (`core/nav/ParkedCar.kt`): a car or motorbike trip that arrives, or is
  ended within 300 m of its destination, remembers where the car is (on the phone and in the
  car alike). "I parked here" sets it by hand: from the blue dot, a dropped pin or a car park's
  card. A chip on the home screen and a blue "P" on the map open its card (`ui/ParkedUi.kt`, the
  web app's `parking/`), which moves it, keeps a note and the end of the parking time, and leads
  back on foot. The card asks the server nothing about the spot.
  - The reminder (`parking/ParkingReminder.kt`) comes 10 minutes (5 to 30) plus the walk back
    before the end. It is an alarm of Android's, so nothing runs until then. `ParkingReceiver`
    sets it again after a restart or an update, without building the rest of the app.
  - The walk back is estimated on the phone (one and a half times the straight line, at 4.5 km/h) from
    where the app last saw it. The app doesn't ask for the location in the background for this,
    and its card says so.
  - Exact alarms need the user's permission from Android 14 on. Without it the card says that the
    reminder can be late, and the alarm is set 10 minutes earlier.
  - The web app has all of it but the reminder, and says so: a browser may stop a page, and Web
    Push would need the parking time on a server.
- **Tap the blue dot** to inspect the phone's latest fix (at most a minute old). The
  coordinates stay fixed while the dialog is open, even if the phone moves. Downloaded
  regions can supply a nearby address. Asking the server for one takes a separate tap.
  "Share this location once" opens Android's chooser with just a pin link (a `geo:` URI
  without a server). Live sharing still requires choosing a duration and starting it.
- **Live location sharing** (`core/live/`, the web app's `live/`; ADR 0009): Settings → "Share
  your live location" for 15 min, 1 h or 4 h. The phone makes the key, encrypts each position
  (AES-GCM, the same blob and link as the web app, so a browser watches a phone and the other
  way round) and sends it to the relay at most every 10 s or 25 m, and "still here" every
  minute. Unlike a browser tab it goes on in the background: the navigation service runs while
  a share does, its notification says so and has "Stop". A share survives the app being
  closed, and a stop the relay hasn't confirmed is retried (also after a restart) until the
  share would have expired anyway. Watching: a live link shared to the app ("Share" → the app),
  or opened with it, shows the blue dot and follows it until the map is moved. While the app is
  off the screen it asks the relay nothing; back on it, it reads the latest position at once.
  Links of another server than the configured one are not followed (the app talks to its own
  server only) and say so.
- **Exchanging saved places** (`core/text/Exchange.kt`, `Transfer.kt`; the web app's
  `lib/exchange.ts` and `lib/transfer.ts`): Settings → "Your data" saves them as GeoJSON or GPX
  through the system's file picker, and "Send to another device" shares a link with the
  places in its `#import=` part (compressed, never sent to a server). A link of that kind, from
  the phone or a browser, asks "Add 3 places?" when the app opens it or it is shared to the app.
  The web app's QR code for it is left out: the phone shares the link instead. A saved place's
  lists, label and private note go along in the files and links. A full list takes no new place, and a full disk
  is said too (`PlaceStore.notStored`); a `places.json` it can't read is kept as
  `places-unreadable.json`.
- **Importing places** (`core/importer`, `ui/ImportUi.kt`; the web app's `src/importer`, whose
  fixtures its tests read; docs/architecture.md "Importing places" has the rules): Google
  Takeout, KML/KMZ, GPX, GeoJSON and CSV files, with a review before anything is saved.
  For a single GPX with tracks or routes and no places, the map shows all the original
  segments locally, as in Trip tools. If the user asks for directions, they choose a mode
  and, for independent tracks, a section (see docs/architecture.md, “Trip tools”).
  A ZIP is read as a stream, from the start to the
  end, since a file from the picker may have no other access. Reading one with many photos
  takes a while and can be cancelled. If the ZIP reader throws on an entry, the review
  warns that places may be missing. Android tries to reopen the ZIP, read the central
  directory at the end and use its offsets to read later entries independently. It keeps
  the earlier places even if the picker refuses another read, the directory is damaged
  or too large (allow 2 MiB including the comment), or the archive needs ZIP64.
  To check a Takeout export locally with its owner's permission, compare the review of
  the ZIP with that of its individual place files together. Compare the lists, counts in
  each group and the warning, then cancel both reviews without looking up or saving places.
  Only made-up exports belong in the tests.
- **Shared lists** (`core/text/SharedList.kt`, the web app's `place/sharedList.ts`; research:
  `docs/research/2026-12-shared-lists.md`): the share button of a list in Saved places (for the
  places on no list, the one beside their title) shares it read-only as a `#list=` link, compressed in the
  link's fragment and never stored on a server; home and work are left out, notes only with
  "Include my notes". A list link, from the phone or a browser, opens its own panel with the
  places as purple dots on the map; a dot or row opens the place (the user's own saved one, if
  it is saved), "Save a copy" adds the new places to a list of its name and never pushes out
  the user's own when they are full (3,000). A list of more than 200 places doesn't fit into a
  link, and the dialog says so. Back closes the list. The web app's QR code is left
  out (the phone shares the link), and the list isn't kept when Android ends the app.
- **Layout** (`ui/Layout.kt`, unit-tested): a sheet at the bottom on phones; a side panel
  from 600 dp width; on a foldable held like a book the panel on the left page and the map on
  the right; half-opened like a laptop the map above the fold and the panel below.

### 3D buildings

The phone, tablet and Android Auto use the same native renderer. Above 20° of tilt
the vector map switches from flat fills to shaded walls, roofs, trees and railways.
The Vulkan patch `0025` works from the basemap tiles on the tile worker. It keeps
MapLibre's original geometry for courtyards, irregular footprints and tile cuts.
Inside a tile it can add a ridge, church spire or station canopy. Heights from the
map take priority. Addresses, nearby buildings, the shape of the footprint and
POIs help choose a fallback for a house, outbuilding or shop. These are estimates.
A church marked only in the overlay tiles can appear after the map settles.
Keep at most 128 such hints and update the worker only for new sites.

Trees use two triangles each. A grid of 72 × 72 cells per tile bounds the work
in a forest. Leave holes for roads, water and buildings. The day and night shaders
use the same buffers as the solid extrusions. Fields, water, street markings,
windows and rails use procedural shading. There is no model download.
Only while browsing online on unmetered Wi-Fi from zoom 16.5 can aerial
[ground colours](data-sources/imagery.md#ground-colours-in-3d) show beneath
the vector map. The publishers appear with the map credits. Navigation, Auto
and offline maps skip this layer. Satellite imagery keeps its simple buildings.

The tiles don't say which outlines have `building:part`s. Check each part's centre
against the outline and count a repeated tile copy just once. Replace the outline
only if a part starts at ground level and the parts together account for at least
half its area. A solitary porch or roof should leave the main building standing.
The web app
compares all parts with all outlines (`map/buildings3d.ts`). MapLibre Native answers questions
about its tiles on the main thread only, and copies every feature of an answer into Java
objects there, so the app asks for less (`map/BuildingParts3d.kt`, the logic without a map in
`core/geo/BuildingParts.kt`):

1. When the map comes to rest with other tiles in view than before and all of them are drawn, it
   asks for the parts alone (`querySourceFeatures`): a few hundred in a big city, where there are
   thousands of outlines. In navigation the camera hardly ever rests, so MapLibre's "did become
   idle" (a few times a minute) starts a scan there.
2. It puts the parts into groups (cells of about 100 m) and asks for the outlines drawn around
   each group (`queryRenderedFeatures`, which uses the tiles' index), those on the screen first,
   from its middle outwards. After about 4 ms it lets the input and the next frame in. What it
   found holds as long as a tile of zoom 15 with the part is loaded, so moving the map on costs
   only the new parts. Parts of zoom 14 are looked up each time: some are at the very same place
   at zoom 15, in outlines with other ids.
3. It marks the outlines it found with feature-state (`hasParts`), those on the screen all at
   once and then the rest (each change sends the tiles' heights to the GPU again), and the style
   draws those flat, with the web app's expression. A new expression for the extrusion's height
   with the ids in it would do the same, but then MapLibre lays out every loaded tile again,
   with all its layers.

What to know before changing it:

- An answer waits for the frame being drawn (8 ms at 120 Hz), and takes 0.5–1 ms without one.
  Don't wait for a quiet moment, though: MapLibre often draws for another 300 ms (the labels'
  fade) right after "did become idle", and in navigation it nearly always draws.
- MapLibre looks in the tiles of its last frame, which can be a little behind a moving camera. So
  that a part has no outline is only believed when the camera has stood still for 500 ms with
  all tiles drawn. Until then it is asked about again.
- The first frame with all tiles comes about 300 ms before "did become idle". The old zoom's tiles
  still fade out then, and MapLibre answers from them too. Their outlines' ids can be other
  buildings' in the new tiles (see below), so after zooming past 15 the app scans again when idle.
- Larger groups are slower, not faster: each outline MapLibre returns costs more than a question.
- MapLibre can't find what lies behind the camera (parts of a tile near the bottom edge, close
  up and strongly tilted). Those groups wait until the map has turned or moved.
- The marks belong to MapLibre's renderer. Android takes it away in the background, so
  `onNewRenderer` sends them again. They have to be taken off again too: the tiles up to zoom 14
  merge their buildings into a few big outlines, whose ids are ordinary houses' at zoom 15.
- `BuildingPartsTest` checks the lookup against "every part with every outline",
  `BuildingParts3dTest` (on a device) that MapLibre really draws a marked outline flat.

### Car energy estimates

[Own vehicles](data-sources/charging.md#own-vehicles) (`core/model/OwnVehicle.kt`) fill these options in.
Under **Car → Options → Engine**, petrol is the default. Each device remembers the fuel
locally. Changing between fuels, or an electric car's range and charge, updates the estimates without requesting a new route,
changing its speed cap or reordering alternatives. With several routes, `routeEnergy`
(`core/api/RouteEnergy.kt`, web `directions/routeEnergy.ts`) compares them with the
selected one and points out the one that uses least. Shared links still carry an electric
range when set, and its charge at the start. Electric takes precedence over the stored fuel. Its kWh and
charging stops also count the climbs and the temperature on the selected route, as a range
([what a trip uses](data-sources/charging.md#what-a-trip-uses), `core/api/EvUse.kt`). The heights are from the same
answer as the road types (`AppViewModel.roadBreakdown` asks once for both).

A car's litres or kWh are also shown as [money](data-sources/fuel.md#trip-cost) (`core/api/TripCost.kt`).

Android's `core/model/Fuel.kt` and the web app's `directions/fuel.ts` use each manoeuvre's
distance and time to look up consumption at its average speed, then sum the amounts.
They model a typical mid-size car. For diesel and hybrid engines we estimate
litres relative to that petrol curve.

- **Diesel** uses 20% fewer litres, within the 15–30% reduction described by
  [Natural Resources Canada](https://natural-resources.canada.ca/energy-efficiency/transportation-energy-efficiency/personal-vehicles/factors-affect-fuel-efficiency).
- **Petrol hybrid** assumes a full hybrid without plug-in charging. We use 35% less fuel
  at 30 km/h and below and 10% less at 90 km/h and above, interpolating in between.
  Slow traffic is a proxy for more opportunities to recover braking energy and avoid
  idling. As a scale check, the [US DOE/EPA 2023 Corolla ratings](https://fueleconomy.gov/feg/bymodel/2023_Toyota_Corolla.shtml)
  include 32/41 mpg city/highway for petrol and 53/46 for the hybrid. That works out
  to about 40% and 11% fewer litres per kilometre. The factors and speed thresholds
  are modelling choices. Average speed alone cannot tell how often a driver brakes.

Tailpipe CO₂ uses 2.31 kg per litre for both petrol engines and 2.64 for diesel, consistent
with the premium petrol and diesel CO₂ column in [New Zealand's Ministry for the Environment
guide, table 4](https://environment.govt.nz/assets/publications/Measuring-emissions_Detailed-guide_2024_ME1829.pdf#page=29).
The estimate excludes fuel production, electricity generation and vehicle manufacture.
Fuel blends, terrain, weather and the individual car can change actual results.

## Server

The app talks to one OpenWebMap server (the gateway), set under Settings → Server. https, or
http for this device and private addresses (a home server). Debug builds start with
`http://localhost:8080`, which reaches the stack on the development machine through

```bash
adb -s <serial> reverse tcp:8080 tcp:8080
```

on emulators and phones alike.

From Android 17 a server in the home network (a private address, a `.local` name, or a name
that resolves to one) needs the "devices in your network" permission (`ACCESS_LOCAL_NETWORK`):
without it the connections just time out. The app asks when such a server is set and when
it comes to the screen while the permission is missing (once per server until it is
restarted), and says why nothing loads when it was refused. Allowed later in the system
settings, the app notices on return. `localhost`
(the `adb reverse` above) needs none.

A release build talks to `https://openwebmap.org` until the user enters another server. A
self-hoster builds it for theirs with `./gradlew :app:assembleRelease
-Powm.serverUrl=https://maps.example.org` (`-Powm.serverUrl=` for none: the app then asks for
one). Settings → About links to that server's imprint and privacy pages (`/impressum` and
`/datenschutz` in German, `/legal-notice` and `/privacy` otherwise; `docs/hosting.md#legal-checklist-before-going-public`).

### Library notices

Settings → Open-source licences reads the AboutLibraries plugin's `res/raw/aboutlibraries.json`.
Maven metadata names the libraries and licences. The build is offline and takes the licence
texts from `app/aboutlibraries/licenses`. For a new licence also add its id to
`allowedLicenses` in `app/build.gradle.kts`. For MIT and BSD, copy the project's own notice
and terms under a line with its Maven id and version. `LicencesTest` checks these against the
generated resource. Keep any credits within a notice, including those of earlier projects.

The MIT and BSD headings include the versions checked against these sources.

- [Valhalla Mobile](https://github.com/Rallista/valhalla-mobile/blob/0.6.6/LICENSE.md) and
  [both models](https://github.com/Rallista/valhalla-openapi-models-kotlin/blob/0.6.0/LICENSE.md)
  have identical notices. Brotli's Java source JAR has Google notices in its file headers
  and refers to [Brotli's licence](https://github.com/google/brotli/blob/4363f2d74b8af198f78b08e10cd0b3ead48af590/LICENSE).
  Checker Qual has `META-INF/LICENSE.txt` and OkHttp has `okhttp3/internal/publicsuffix/NOTICE` in their JARs.
- [MapLibre Native](https://github.com/maplibre/maplibre-native/blob/0e98316e4da449236147ed563e61593661fe83f7/LICENSE.md),
  [Gestures](https://github.com/maplibre/maplibre-gestures-android/blob/0.0.4/LICENSE.md),
  [OSRM models](https://github.com/stadiamaps/osrm-openapi/blob/v0.0.10/LICENSE) and
  `LICENSE.txt` in the MapLibre GL JS WebJar (also in `assets/terrain`).
- The ports in `app/aboutlibraries/libraries` have their originals' notices in
  `core/text/PlusCode.kt` and `packages/shared/src/place-kinds.LICENSE.md`.

Check what comes inside a library on an update. `app/src/main/assets/notices` has the
additional texts the screen shows after the parent library's terms. Each file names its
sources. The release APK includes the following native libraries for each of `arm64-v8a`,
`armeabi-v7a` and `x86_64`.

| Library | Source and what to check |
| --- | --- |
| `libandroidx.graphics.path.so` | `androidx.graphics:graphics-path` 1.1.0, Apache 2.0 in the AAR's `META-INF/androidx/graphics/graphics-path/LICENSE.txt`. |
| `libmaplibre.so` | Our Vulkan build. Compare `LICENSE.md` and `LICENSES.core.md` in the Maven archive with the revision in `maplibre/build.sh`. Keep the core bundle intact, including its licence examples. Check the vendor targets in `CMakeLists.txt` and `platform/android/android.cmake`, including ICU and public-domain SQLite in the source tree, and the MapLibre Tile decoder, JNI, Vulkan, glslang, PMTiles and unordered_dense submodules. FreeType 2.13.3's README gives 2024 for the credit. |
| `libowm.so` | Our own `engine/crates/owm-ffi`, with Rust's standard library (Apache 2.0 or MIT, `app/aboutlibraries/libraries/rust-std.json`: keep its version as in `engine/rust-toolchain.toml`). `cargo tree -p owm-ffi -e normal --no-default-features --features core,plan,nav` in `engine` shows other crates: today none, a new one needs its notice. |
| `libvalhalla-wrapper.so` | [Valhalla Mobile's CMake build](https://github.com/Rallista/valhalla-mobile/blob/0.6.6/src/CMakeLists.txt), its pinned Valhalla submodule and the vcpkg baseline in `src/vcpkg.json`. Check the date library's individual file headers too. |

For the terrain viewer, take the packages in the two production `.mjs.map` files in
the WebJar, resolve them in that release's upstream `package-lock.json` and use the npm
archives' licence files (the README licence for murmurhash-js). The web app's dependency
versions can differ. The app ships neither the source maps nor the development modules.

After `assembleRelease`, run this in `apps/android` with that build's APK (Node and unzip):

```bash
node scripts/check-notices.ts app/build/outputs/apk/release/app-release-unsigned.apk
```

It checks the final native file list and compares the packaged resource and notice assets
with their inputs. AboutLibraries includes dependencies even if R8 removes their last use.

### Release signing

Release builds are signed with the project's release key when
`~/.config/openwebmap/android-signing.properties` exists (another file with
`-Powm.signing=<file>`):

```properties
storeFile=/home/<you>/.config/openwebmap/android-release.p12
storePassword=…
keyAlias=openwebmap
keyPassword=…
```

Without it (CI, other machines) `assembleRelease` makes `app-release-unsigned.apk` as before.
The key (made 2026-12-05: RSA 4096, PKCS12, `CN=OpenWebMap, O=OpenWebMap`, valid until 2056)
lives only on the maintainer's PC, outside the repository. **Back up both files** with
`scripts/backup.sh key` (encrypted, [hosting.md](hosting.md#backup)) and keep a copy on a second
device: an app can only be updated with the key it was first published with.
Its SHA-256 fingerprint
`F6:57:F4:C4:3B:0B:B6:13:42:32:F7:82:7E:56:89:6A:4C:15:9E:A8:ED:47:3A:F1:F8:BA:A1:1F:86:8D:45:48`
is `OWM_ANDROID_CERT_SHA256` on openwebmap.org (`infra/.env`), so the server vouches for the
app's links: a signed release installed on an emulator showed `openwebmap.org: verified`
(`adb shell pm get-app-links org.openwebmap.app`). Check an APK with `apksigner verify
--print-certs`. With Google Play App Signing, Google signs what users get with a key of its
own: its fingerprint (Play Console → App integrity) has to go into `assetlinks.json` as well,
which then needs a second entry (the gateway serves one fingerprint today).

### Publishing a release

Releases are GitHub releases tagged `android-v<version>` with the signed APK attached
(`OpenWebMap-<version>.apk`). The web app's Settings → "Android app" shows the version and
links to the matching APK from `/api/places/v1/android/release`. If that lookup fails, the
button falls back to the redirect at `/api/places/v1/android/latest`.

Both use the same release. The places service looks up the newest published `android-v*`
release (pre-releases count, drafts don't) in GitHub's API at most once an hour and takes its
first `.apk`. Our MapLibre builds are releases of the same repository, so it reads the list in
pages of 100 until one has an app release, up to the newest 1000 releases. While GitHub can't
be reached or lists no app release, it keeps the last APK it knew. With none known yet the
redirect sends the browser to the releases page with the search `?q=apk`. GitHub searches the
notes, so an app release's notes have to mention its APK, or it is missing there.
A new release is offered within about an hour (plus the 5-minute browser cache),
with no change to the website. Another repository's releases:
`PLACES_ANDROID_REPO=owner/name`.

Build the APK for a GitHub release with `-Powm.updater=true` (next section):
`./gradlew :app:assembleRelease -Powm.updater=true`.

### Updates

The services and map data support Android app **0.8.0 and later**. Keep the update
check and APK download available to earlier releases too. A phone upgrading directly
from one of them can still have saved places, keys and offline files from that version.

The APK from GitHub tells its users about a new release itself; builds for F-Droid or Google
Play leave this out, since those stores update the app, and Google Play forbids an app to
install its own updates (its Device and Network Abuse policy, and `REQUEST_INSTALL_PACKAGES`
may not be used for it). F-Droid allows it only with the user's consent.

- **Only with `-Powm.updater=true`.** The flag sets `BuildConfig.UPDATER` and merges
  `app/src/updater` (the `REQUEST_INSTALL_PACKAGES` permission, a `FileProvider` for the
  downloaded APK) into the build's manifest. Without it the APK can't install anything, and
  the update check never runs: every entry point of `update/AppUpdater.kt` returns at once.
  The code itself is in every build, so CI compiles and lints it.
- **The check.** When the app comes to the screen and the last check is 20 hours ago or more,
  it asks the server the build was made for (`-Powm.serverUrl`, not the one set in the app:
  the release belongs to whoever built and signed the APK) at
  `/api/places/v1/android/release`: the newest release's `version` (from its tag) and `url`
  (its APK on GitHub), 404 while none is known. A version later than the app's
  (`core/update/Releases.kt`, compared as numbers) gets a notification "OpenWebMap 0.5.0 is
  available", once per version. No connection: it asks again the next time.
- **The update.** A tap on the notification opens the app, which downloads the APK from
  GitHub (`cacheDir/updates`, with a progress notification) and opens Android's installer.
  The installer asks the user, the first time also whether OpenWebMap may install apps (a
  switch in the system settings), and installs an update of the app only when it is signed
  with the same key. The notification's tap carries a secret of the app's own (MainActivity is
  exported: another app can't start a download), and the download follows no redirect between
  https and plain http. If the app is no longer on the screen when the download ends, a notification "ready to
  install" opens the installer. The APK is deleted when the app next starts after the update.
- **Settings → Updates** has the switch (on by default) and, while a newer version is known, a
  button to update. That's the way in when notifications aren't allowed: the app doesn't ask
  for that permission just for updates.

The download goes to GitHub, the only request of the app that isn't to its server; it is made
only on the user's tap. To try it: build a debug APK with the flag, install it, and let the
places service (or any server on the app's address) offer a later version of the same build
(`versionName` raised, signed with the same debug key).

### Links

The web app's links open in the app: places (`/?place=…`), trips (`/?dir=…&mode=…`, with
their route options and time), live locations (`/?live=…#k=…`), saved places from another device
(`/#import=…`) and shared lists (`/#list=…`). The directions panel shares its trip as such a link and saves the route as a
GPX file (`core/text/Share.kt` `directionsLink`, the web app's `RouteActions`).

The link's route options belong to that trip. If you turn on **Avoid tolls** on a shared
truck route, the phone remembers that choice and keeps your own car for the next trip.
Editing another vehicle's range, engine or dimensions leaves your named vehicle alone.
You can still choose or edit one of your own vehicles.

On supported launchers, **Add route to home screen** asks Android to pin the trip. The
launcher gets the destination label, mode icon and a random ID. The trip link stays in private
preferences excluded from backup. OpenWebMap plans the trip again with the saved mode and
stops, leaving now. “Your location” as the start stays empty in the link, so the phone uses its
location when the shortcut opens. A track's exact path and “Your location” as the destination
can't be represented by a trip link, so those trips have no shortcut.

For public transport, `reg=1` in a link or shortcut means local and regional transport only.
Without it, even an older link allows long-distance services for that trip. The phone's
excluded modes still apply, and opening the link leaves its “Regional only” setting unchanged.

Links from other apps arrive in two ways:

- **Opened** (a tap on a link): an intent filter for the server the build is made for (its
  host from `-Powm.serverUrl`; debug builds: `localhost`, for `adb shell am start -d
  "http://localhost:8080/?place=6.9583,50.9413&name=Dom"`), path `/`, with
  `android:autoVerify`. Android opens them in the app without asking only when that server
  vouches for the app: the gateway serves `/.well-known/assetlinks.json` with the fingerprint
  of the key the app is signed with, from `OWM_ANDROID_CERT_SHA256` in the compose
  environment (empty by default: no app is named and the links stay in the browser). Without
  that, Android asks or opens the browser. A server under a path (`/owm/`) is not covered.
- **Shared to the app** ("Share" → OpenWebMap): any server's links, for self-hosted servers
  that the release wasn't built for, or one whose fingerprint doesn't match (a self-built APK
  on a public server). Place, trip and import links carry their data and open from any server; live
  links are followed for the configured server only.

Chosen over one filter per server (impossible: the hosts are fixed when the app is built) and
over a custom scheme (`owm://`: browsers and messengers don't make it clickable, and other
apps can claim it). A self-hoster who builds the app for their server sets
`-Powm.serverUrl` and `OWM_ANDROID_CERT_SHA256` to their own key's fingerprint
(`keytool -printcert -jarfile app-release.apk`).

You can also share an explicit Google Maps directions URL (`https://www.google.com/maps/dir/?api=1&…`)
as text to OpenWebMap. The app reads `origin` (current location if omitted), up to eight
`waypoints` separated by `|`, and `destination` in order. Coordinates are latitude, longitude.
For each name, pick a match in the usual search or edit the words. Back cancels the import.
Directions opens in the requested mode (driving by default, walking, bicycling or transit).
Transit only supports two endpoints. The app does not register for Google domains, follow
links or send the URL to search. Only the place names go through the normal search path.

## Building and running

Needs the Android SDK (platform 37.2, as the SDK manager lists it: `platforms;android-37.2`;
build tools; the NDK `ndk;29.0.14206865`, only to strip the debug symbols off Valhalla's
native code, which is 127 MB per processor type otherwise) and a JDK 21 with its compiler. Gradle
finds the JDK among the installed ones, or through `JAVA_HOME`, and the SDK
through `apps/android/local.properties` (`sdk.dir=…`, Android Studio writes it) or, when
that file is missing (a fresh worktree), through `ANDROID_HOME`.

```bash
cd apps/android
./gradlew :app:assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:testDebugUnitTest      # JVM tests: core, layout, Android Auto screens
scripts/core-test.sh NavigationSessionTest   # one core test without Gradle (#core-tests-without-gradle)
./gradlew :app:lintDebug              # warnings are errors
adb -s <serial> install -r app/build/outputs/apk/debug/app-debug.apk
```

Settings → "Simulated drive" makes navigation drive the route by itself (4× the route's
speed), to try it at a desk.

The release build is minified (R8). To try one without a release key, sign it with the debug
key: `zipalign -f 4 app-release-unsigned.apk owm.apk && apksigner sign --ks
~/.android/debug.keystore --ks-pass pass:android owm.apk`.

### Sparing a warm phone

By default the map draws every refresh of the screen. On a screen with 110 Hz or more it draws every second one
while it follows a drive by itself **and** battery saver is on or the phone is warm (`ui/FrameLimit.kt`). That is
about half the work for the graphics chip. With a finger on the map, or after moving it away, it draws every frame.
The map and the vehicle move the same way with fewer frames.

- **Warm** is Android's thermal status "light" or higher (`PowerManager`, API 29 on; before that only battery saver
  counts). On a Galaxy A52s that is about 38 °C at the skin sensor (the next status, "moderate", came
  at 40 °C). Ten minutes of a simulated drive indoors reached 35.4 °C, so a normal drive stays below it.
- **Cool again** counts after three minutes below that status, or the map would switch back and forth.
- **Battery saver** switches the A52s' whole screen to 60 Hz by itself, so the limit has nothing to do there. It is
  for phones that keep 120 Hz.
- The limit has to come from MapLibre: apps can't switch an A52s to 60 Hz (`Surface.setFrameRate` and
  `preferredRefreshRate` do nothing there).

To try it: `adb -s <serial> shell cmd thermalservice override-status 1` (back with `cmd thermalservice reset`), and
`cmd power set-mode 1` (back with `0`). To see whether the steps are even, compare the time each frame's camera
stands for with the time it is shown: the distance has to stay the same, an average frame rate hides uneven steps.

### Cheap builds

Many agents build on one machine, so `gradle.properties` is set for little CPU time and memory:

- **C1 and the serial collector** for Gradle and the Kotlin compiler. Java's optimising compiler
  (C2) and its parallel collector work on threads of their own, for a gain that a build of a
  minute doesn't live to see. Medians of 3 runs in turns (2026-12-23, desktop with 12 threads), with new
  daemons / with the daemons of the build before:

  | One UI test or core test after | CPU s before | CPU s now | peak memory before | now |
  |---|---|---|---|---|
  | an edit in `ui/` | 86 / 37 | 38 / 16 | 2.2 / 2.5 GB | 1.7 / 1.9 GB |
  | an edit in `core/` | 90 / 35 | 33 / 12 | 1.8 / 2.2 GB | 1.5 / 1.6 GB |
  | both | 106 / 56 | 50 / 22 | 2.5 / 3.0 GB | 1.8 / 1.9 GB |
  | nothing built yet, no build cache | 366 | 146 | 3.7 GB | 2.7 GB |

  It holds for daemons that live long, too: the eighth edit in a row took 29 s before and 16 s now. A
  release build takes half the CPU time (890 and 427 s) in the same 2.5 min. Only a build that
  compiles everything takes longer on the clock when the machine is idle (103 and 121 s).
  The APKs are the same byte for byte, debug and release, and the same tests pass.
- **CI's `android` job keeps C2 for Gradle.** Lint analyses the app inside Gradle for minutes, and
  took 1.6 to 2 times as long without it. For a full run with lint on a machine of your own:
  `./gradlew -Dorg.gradle.jvmargs="-Xmx4g -Dfile.encoding=UTF-8" :app:lintDebug …`.
- **Idle daemons exit after 5 min**, not 30. An idle pair held up to 4 GB. The daemons' logs of 469
  builds (8 to 23 December, desktop) say how far apart builds are: with 30 min 12% of them had to start a
  daemon, with 10 min 23%, with 5 min 31%, with 3 min 36%. A start costs about 20 s of CPU time. In
  return daemons idle for 16 hours instead of 52.
- **One JDK**, 21, named in `gradle/gradle-daemon-jvm.properties`. Builds share a daemon only on
  the same JDK with the same settings: with `java` 27 in some shells and `JAVA_HOME` 21 in others
  two pairs ran side by side. A machine without a JDK 21 gets an error that says so.

### Our MapLibre

The app's MapLibre is MapLibre Native's release 13.8.1 with a few patches (ADR 0021). They are in
`maplibre/patches`, applied in the order of their names:

| Patch | What it does |
| --- | --- |
| `0001-vulkan-share-offscreen-render-pass` | the terrain layer doesn't compile its shaders again for each new tile (maplibre/maplibre-native#5191) |
| `0002-vulkan-no-shader-debug-info-in-release` | release builds leave debug info out of the shaders |
| `0003-vulkan-keep-compiled-shaders-on-disk` | the map appears sooner from the second start on: compiled shaders stay in the app's code cache directory (`code_cache/maplibre-shaders`) |
| `0004-symbols-match-only-new-labels` | from zoom 16 on, a frame no longer matches all labels of a tile again because one of them is off the screen |
| `0005-symbols-upload-only-changed-letters` | the letters of hidden labels aren't written and uploaded again in every frame |
| `0006-symbols-cheaper-placement` | choosing which labels fit, every 0.3 s while the map moves, takes half the time |
| `0007-symbols-share-draw-calls-without-overlap` | moving the zoomed-out map (zoom 5–9) is smooth: a tile's place names are one draw call for the halos and one for the letters, not two per name (as in MapLibre GL JS) |
| `0008-pmtiles-load-each-tile-once` | a map tile is downloaded, unpacked and prepared once instead of twice, and its download stops when the tile isn't needed any more (maplibre/maplibre-native#5192, with the tile loader's cache and network steps kept apart) |
| `0009-pmtiles-share-directory-requests` | tiles that need the same directory of an archive wait for one download instead of starting one each |
| `0010-fills-skip-invisible-layers` | dragging the zoomed-out map is smoother: areas that fade in further down aren't drawn while they are still transparent (as in MapLibre GL JS). They can still be queried, which finds a building's floors (`owm-indoor-hit`) |
| `0011-expressions-read-values-in-place` | preparing a tile takes less CPU: the style's expressions read their lists and strings where they are instead of copying them for every feature |
| `0012-symbols-less-work-per-tile` | the same: features are sorted once instead of on every insert, finished labels are moved instead of copied, a layer without labels in a tile makes nothing (that part: maplibre/maplibre-native#5130) |
| `0013-symbols-draw-only-shown-letters` | the graphics chip no longer works through the letters of hidden labels in every frame, in a city most of them (94 %) |
| `0020-android-compile-for-speed` | preparing tiles takes about half the CPU time, drawing a frame 7–16 % less: compiled for speed (`-O2`), not for the smallest code (`-Oz`). The names of its internal functions are left out, so the library is smaller than before all the same (12.4 instead of 13.2 MB for arm64, 2.4 MB less in the APK) |
| `0021-storage-save-access-times-together` | the map appears sooner when its tiles are stored on the phone: reading a tile no longer waits until the phone has saved when the tile before it was used (backport of maplibre/maplibre-native#4748) |
| `0022-no-frames-without-a-change` | the map stops drawing when nothing moves: a moving location dot or a turning compass takes one frame, not up to 300 ms of them |
| `0023-android-even-frame-limit` | a frame limit (`setMaximumFps`) moves the map in even steps (maplibre/maplibre-native#4617): on a warm phone it draws every second refresh of a 120 Hz screen during navigation |
| `0024-symbols-names-keep-their-direction` | in navigation names of roads that run straight up the screen, such as the one being driven on, no longer turn over and back: a name keeps its direction until it reads more than 20° past the vertical or the zoom level changes (part of maplibre/maplibre-native#4904). The web app has the same rule: map-style.md#names-keep-their-direction |
| `0025-vulkan-detailed-tilted-map` | [Tilted vector map](#3d-buildings) on the phone and Android Auto, with the view ahead of the vehicle kept clear during guidance |

`0004` to `0006` are about navigation, where the map is drawn at zoom 17 from tiles made for zoom 15. On a
Galaxy A52s (120 Hz), simulated drives out of the middle of Stuttgart went from 50–64 to 83–98 frames per
second in their first 15 seconds and from 88–100 to 108–113 over the first minute: with fewer labels around,
the map was fast before too (ADR 0021's drive is measured there). The drives show the same labels at the
same places. When two labels of equal rank want the same spot, now and then a different one gets it than in
plain MapLibre: there, labels with the same text close together can swap their ids when a tile is matched
again, and a tilted map places labels with a new id before the hidden ones. With `0004` labels keep their ids.

`0013` helps where labels are dense: tiles for zoom 15 carry many more than find a place. On the same phone,
drives through Stuttgart need 31 % less work of the graphics chip per frame (4.2 → 2.9 million clock cycles;
7.8 → 5.9 ms, at a lower clock), and 37 % less with the map seen from straight above. On the motorway, with
few labels, it is 3 %. Leaving out the roads, areas and buildings beside the screen was measured too: it saves
7 to 19 % at best, with every triangle checked, so there is no patch for it.

With `0007`, two names that lie on top of each other for a moment (while zooming, tilting or fading) both
show their letters, as in the web app. In plain MapLibre the outline of the upper name covers the lower one.

With `0008` and `0009`, opening the map over Cologne, panning and zooming (empty cache) takes about 3 MB instead
of 5 and 93 requests instead of 119 on a 20 Mbit/s connection, and the tile workers 2.0 s of CPU time instead of
5.6 s (Galaxy A52s, medians of three). Of the lower zoom levels only the one four below is still downloaded just in
case, not those in between: zooming out over a slow connection (3 Mbit/s, 300 ms) shows less of the map in the
first seconds, but all of it after 6 instead of 12.

With `0010`, dragging the map over southern Germany on the same phone went from 111 to 120 frames per second at
zoom 5 (the screen's maximum), from 91 to 97 at zoom 7 and from 95 to 109 at zoom 9.

`0011` and `0012` save CPU in the threads that prepare tiles, the prepared tiles are the same byte for byte. On
a Galaxy A52s, the tiles of a drive take 25 % less with 3D buildings and 29 % less without, those of zooming in over
a city 15 % less (there, a quarter of the work is cutting areas into triangles). In the app, these threads used 20 %
less CPU while zooming over Stuttgart (the whole app 7 %) and 14 % less in a simulated drive, where they are only about
3 % of the app's CPU.

`0020` changes only MapLibre's build files. On the A52s, five alternating runs (13.8.0 with `0001` to `0007` and
the patch that loads each tile once): the tile workers' CPU time went from 355 to 178 ms at the app's start,
from 2.7 to 1.6 s in 7 s of zooming in and out, and from 1.2 to 0.6 s in 9 s of a simulated drive through
Stuttgart, which ran at 96 instead of 84 frames per second. `-O3` was only 1 % faster than `-O2`, and a build
guided by a recorded profile at best 6 %.

`0023` is for a phone that gets warm on a drive, see [Sparing a warm phone](#sparing-a-warm-phone).

Building the app needs none of this: Gradle downloads the finished library from the release
`maplibre-<version>` of this repository, checks it against `maplibre/archive.sha256` and keeps it in
`~/.gradle/owm-maplibre`.

**Changing or adding a patch**

1. `maplibre/build.sh source` fetches MapLibre with the patches applied and prints where. Change the
   source there (the patches are staged, so `git diff` shows only your change) and save the result as
   a patch file: a few lines on what and why, then the diff.
2. Try it on a phone: `OWM_MAPLIBRE_ABIS=arm64-v8a maplibre/build.sh` builds only for its processor
   (through `heavy-lock.sh`, `JAVA_HOME` a JDK 17 or 21). Put the output of `maplibre/build.sh version`
   into `gradle/libs.versions.toml`. The app's Gradle build then takes the local library from
   `maplibre/build/repository`. Delete that folder afterwards: it wins over the published one.
   To compare without one of the patches, copy the others into a folder and set
   `OWM_MAPLIBRE_PATCHES` to it.
3. Push. The job "MapLibre for Android" builds all processors, publishes the release and
   shows the checksum in its summary: that line goes into `maplibre/archive.sha256`. Until then the
   other Android jobs fail, because the library they need isn't there yet.

**How long CI's build takes:** about 10 minutes for a small patch, about 20 for one that changes the headers of
the labels, 30 to 55 if everything has to be compiled (GitHub's machines differ in speed). Each release also has
`ccache.tar`, the compiled files of its build ([ccache](https://ccache.dev)). The next build takes over those
whose source, headers and compiler flags are the same, from the last version in the history of the branch's
`libs.versions.toml` (its own or main's), or else from the newest release. The job's summary says from which one,
and how many files it could take over.

The files only save time: if they are missing or damaged, everything is compiled again, and the same library
comes out. The one gap ccache documents: it doesn't notice a new header that hides another one of the same name.
So check the library without the cache after an upgrade of MapLibre, or whenever you suspect the cache: started
by hand, the job builds a published version again too, and fails if the result differs from the published
library. If it does, delete that release and its tag, start the job again with `cache=false` and update
`archive.sha256`.

```bash
gh workflow run maplibre.yml --ref <branch> -f cache=false   # compiles everything, and renews the version's ccache.tar
gh workflow run maplibre.yml --ref <branch>                  # with the compiled files of an earlier build
```

**A new MapLibre release:** set `upstream` and `commit` in `build.sh`, and drop the patches the release
has. If one no longer applies, `build.sh source` stops at it. Then measure again what the patches are
for: the start, new terrain, zooming, the simulated drive (ADR 0021 has the numbers of 13.8.0).

**Crashes in native code:** the release also has `symbols-<version>.tar.gz`, the same libraries with
their symbols, for `ndk-stack` and simpleperf. The app's own copy has none: in a crash report from a phone,
MapLibre's functions are only addresses until you run it through `ndk-stack`.

## Tests

New UI tests go into `AppFlowTest`, on the JVM ([why, and which don't](#where-a-ui-test-runs)).

| What | Where | Needs |
|---|---|---|
| Core logic, clients against recorded answers, navigation scenarios on virtual time | `app/src/test/…/core` | JVM |
| Layout rules, server address | `app/src/test/…/ui`, `…/data` | JVM |
| Android Auto screens (every template in every state), trip reporting, intents | `app/src/test/…/car` | JVM (Robolectric) |
| Offline regions: the list, the downloads, which region answers a trip, server or phone | `app/src/test/…/core/offline`, `…/data/OfflineStoreTest` | JVM (Robolectric) |
| Offline search: names, addresses, typos, reverse, categories, Wikipedia texts over a real region file (`fixtures/offline/tuebingen-mitte.search.sqlite`); when search asks the server or the phone | `app/src/test/…/core/offline/search/OfflineSearchTest`, `…/core/offline/SearchHttpTest` | JVM (Robolectric) |
| The compass: the phone's direction in each posture and screen rotation, smoothing | `app/src/test/…/location/HeadingTest` | JVM (Robolectric) |
| Recorded drives: a drive as planned but for a red light, a new route, a recording cut off; the store | `app/src/test/…/core/nav/DriveComparisonTest`, `…/data/DriveStoreTest` | JVM |
| Timeline: visits, trips, gaps and modes from synthetic days, the recording policy, GPX/GeoJSON export, visit names; the store (positions, names asked for) | `app/src/test/…/core/timeline`, `…/data/TimelineStoreTest` | JVM (Robolectric for the store) |
| Main journeys: search, save, directions (stops, public transport, a changed option), place cards, the offline screen, simulated drive to arrival, links from other apps, back, panel placement (phone, tablet, folded), the first start's card | `app/src/test/…/AppFlowTest`, again at a tablet's width in `AppFlowTabletTest` | JVM (Robolectric) |
| The navigation banner in each state (turn, no position, new route on its way, the question after arrival), and other single parts of a screen | `app/src/test/…/NavigationBannerTest`, `SheetTest`, `WeatherLegendTest`, … | JVM (Robolectric) |
| What only a device shows: taps on what the map draws, its layers, a real keyboard, turning the phone, one trip to its arrival | `app/src/androidTest/…/AppDeviceTest`, `MapOverlaysTest` | a device or emulator (CI: emulators) |
| The car screen's map drawn into a surface, as Android Auto hands one over | `app/src/androidTest/…/CarMapSurfaceTest` | a device or emulator (CI: emulators) |

Fixtures are real answers of a local stack, trimmed (`app/src/test/resources/fixtures` with
a README, `app/src/androidTest/assets/fixtures`, which the UI tests on the JVM read too).

For repeatable map frame timings, search, routing, loading and navigation replays, see
[Measuring Android performance](android-performance.md).

### Core tests without Gradle

For the inner loop on `core/` (change a line, run its test), `scripts/core-test.sh` compiles
core/ and the chosen tests with the Kotlin compiler from Gradle's cache and runs them with
JUnit, without starting Gradle.

```bash
apps/android/scripts/core-test.sh NavigationSessionTest          # a class (or org.openwebmap.app.core.nav.NavigationSessionTest)
apps/android/scripts/core-test.sh app/src/test/java/org/openwebmap/app/core/nav   # a folder or file
apps/android/scripts/core-test.sh                                # every core test that runs here
```

Run the script directly, also in several worktrees at once. After an edit it compiles only
what the edit affects, without queueing: about 10 s of CPU time and up to 0.5 GB with the
tests of a class.

- **What it continues from.** Worktrees of one clone share compiled classes in the common Git
  directory under `owm-cache/core-test-classes`, one folder per set of sources. When yours
  aren't there, the script starts from a copy of the one that differs least (in a new
  worktree that is mostly main's) and compiles only the difference on top, through Kotlin's
  Build Tools API as Gradle does (`scripts/core-test/CoreCompile.java`). A finished folder is
  never written to again, and a failed compile keeps nothing. A folder holds two archives,
  about 5 MB. Unpacked they are 2500 small files, too many to keep for each set of sources
  (they fill up btrfs' metadata), so the script unpacks them in `/tmp` while it compiles.
- **What it never mixes.** Compiler, libraries, options, Java version and the script itself
  are part of the folder's name. After a change to one of them the first run compiles
  everything.
- **When it queues.** Compiling everything (about 60 s of CPU time, 1 GB) takes an
  [Android slot](development.md#shared-machine). That happens when there is nothing to
  continue from, or when more than a quarter of the code differs. A waiting run looks again
  when it gets its slot.
- **In doubt**, `OWM_CORE_TEST_FULL=1` compiles everything from scratch and replaces the kept
  classes. `OWM_CORE_TEST_DEBUG=1` prints why the compiler looks at which file.
- The 60 folders used last are kept, those of an older compiler or script for a week.

On CI (`CI` is set) and without `kotlin-build-tools-impl` in Gradle's cache or a `javac`, it
compiles everything with the plain compiler.

JUnit always runs, against the current checkout's resources. The script
compiles the test packages the chosen tests are in and `testing/`. Files
that import Android (Robolectric tests such as `OfflineSearchTest`) or the app's other
packages (`ui`, `data`, …) are left out, and the script names them: those run only with
Gradle. Versions come from `gradle/libs.versions.toml` and the jars from `~/.gradle/caches`;
after a dependency update, run a Gradle build once so the new ones are there. The
dependencies of the compiler and the libraries come from their POM files. Gradle's cache
cleanup drops POMs it doesn't read (CI's cache has none of them), so the script fetches a
missing one from Maven Central, Google's mirror first, into the clone's
`.git/owm-cache/poms`.

It doesn't replace the full check: `./gradlew :app:lintDebug :app:testDebugUnitTest
:app:assembleDebug` stays that (it also builds against Android's classes, runs lint, and the
tests above). CI's `android` job runs it on every PR that changes the app; on the shared machine don't queue it
yourself (docs/development.md#shared-machine).

### Where a UI test runs

On the JVM, unless it needs one of the things below. There a test of the whole app takes about
a third of a second, on CI's emulator 6 to 10 s, and it is part of the required `android` job.
`AppFlowTest` runs the real activity, view models, screens and services under Robolectric, with
the server's answers from recorded files (`FakeHttp`). `AppFlowTabletTest` runs the same tests in
a 960 × 600 dp window. A test for another window: `resizeMap(width, height, fold = …)`.

On a device (`AppDeviceTest`, `MapOverlaysTest`, `BuildingParts3dTest`, `CarMapSurfaceTest`,
`TripServiceDeviceTest`) belongs what the JVM leaves out:

- **What the map draws.** On the JVM MapLibre's Java half runs, and `uitest/FakeMapLibre.kt`
  stands in for its native one: a camera, sources and layers, but no tiles, no pixels, and no
  feature under a tap. To test what a tap on the map leads to, call the view model
  (`vm().onMapTapped(…)`).
- **A real keyboard**, and touches that go through Android's input.
- **A WebView** (the terrain viewer): on the JVM it opens and loads nothing.
- **Android itself**: turning the phone, recreating the activity, and older versions (the JVM
  tests run on the newest one only, CI's phone has Android 11).
- **Native routing** (`OfflineRoutingTest`, `PackedRoutingTest`).

To run one test: `../../scripts/dev/heavy-lock.sh -- ./gradlew :app:testDebugUnitTest --tests
'*AppFlowTest.aGeoLinkOpensThePlace'` in `apps/android`.

Things to know when writing one:

- **Time stands still until the test waits.** `waitForTag`, `compose.waitUntil` and `settle` move
  the app's clock (animations, every `delay`) as fast as the computer can, so a 90 s drive takes
  half a second, and the test does the same on a busy machine. The test runs on the main thread:
  whatever blocks it (`Thread.sleep`, a `CountDownLatch`) stops the app. `runBlocking` in these
  tests is `AppTest`'s own, which keeps the app going.
- **Exceptions the app only logs fail the test** (`nothingUnexpected`).
- **Pictures.** `saveScreen("name")` (or `keepPicture`, for a part of the screen) writes to
  `app/build/outputs/ui-screens/<class>/`, with real fonts and colours and a blank map. In CI they are the `android-ui-screens` artifact
  of the `CI` run: look there first for a changed layout (a pull request's run has the phone's
  only, main's also the tablet's). Pixels are drawn only for
  `captureToImage` (`uitest/ShadowScreen.kt`). The ripple of a click stays on the JVM and tints
  the colours of what was clicked.
- **A timeout says what was on the screen instead**: the tags and texts, in the failure's message.
- **A test that takes over 3 minutes ends its whole process.** The log then has the test's name and
  where it was stuck, and Gradle says that a test process ended early (`uitest/JvmComposeRule.kt`).

### On a device or emulator

The device tests answer the server from recorded files, so they need no stack. Two tests,
the landmarks at a turn (the basemap's and ours), need the gateway's map tiles and run only
with `live`.

CI runs them with `apps/android/scripts/emulator-test.sh` on three emulators: a small phone on
Android 11, the same phone on Android 13 (`phone-13`: some of Android's rules hold on neither 11 nor the newest) and
a small tablet (960 × 600 dp) on the target Android, with Google APIs images and
software rendering. The script creates the emulator, boots it while Gradle builds the APKs, and
throws it away afterwards. The
workflow (`.github/workflows/android-ui.yml`) runs only for changes under `apps/android`: the
phone on Android 11 on a pull request with the `ready-to-merge` label, all three on the merge train and on main ([why](development.md#ci-runners)).
To run all on a branch, for a change to the map on a wide screen, to alarms, notifications, services or permissions, or outside `apps/android`, start it under Actions →
Android UI tests. The same works locally, and can't reach a connected phone:

```bash
apps/android/scripts/emulator-test.sh phone                          # or phone-13, tablet
apps/android/scripts/emulator-test.sh tablet CarMapSurfaceTest       # one class, or Class#method
```

The first run downloads the system image into the SDK (3 GB for a phone, 5 GB for the tablet, unpacked). The report is in
`app/build/reports/androidTests/connected/`; in CI it is the run's `android-ui-<device>`
artifact, with car map screenshots. Look there before queueing a local emulator.
The phone job also publishes `android-debug-apks` for three days. Its app and test APKs
share a debug signing key for that run. Use a disposable emulator for installation, since
a different run or local install may use a different key.

For a focused run on all three, push the branch and select the class or method under
Actions → Android UI tests → Run workflow, or use

```bash
gh workflow run android-ui.yml --ref "$(git branch --show-current)" \
  -f 'test=AppDeviceTest#tappingTheBlueDotSharesOnlyTheFixAtTheTap'
```

Omit the package prefix `org.openwebmap.app.`. A filtered job checks that its test ran.
Leave the field empty to run the full suite.

For a smaller local phone run `apps/android/scripts/light-avd.sh` from the repository root.
It needs `ANDROID_HOME`, the SDK command-line tools and the API 30 Google APIs x86_64 image.
It creates `OWM_Light_API_30` with a 720 × 1560 display at 300 dpi, two cores, 2 GiB,
host GPU and Quick Boot snapshots. Existing profiles are left alone. In T3 use the Device
panel to start it if free and shut it down when done (T3 Code needs
[the emulator arguments](development.md#shared-machine) in its environment). Use the usual wide device as well
when testing responsive layouts.

From a terminal, `apps/android/scripts/light-avd.sh emulator-5580` (choose a free even port)
takes a heavy slot, starts the phone, runs the connected tests on that serial and shuts
down its own process even if the tests fail. Append `live` for the local stack.

On a device or emulator of your own:

```bash
apps/android/scripts/connected-test.sh <serial>        # one device, always named
apps/android/scripts/connected-test.sh <serial> live   # against the local stack instead
```

Never run `./gradlew connectedDebugAndroidTest` without `ANDROID_SERIAL`: it runs on every
connected device, a personal phone included.

The JVM tests give the screen its fold themselves, so none reads a real hinge from Android
(`MainActivity`). After a change there, open the app on a foldable emulator in each posture
(`adb emu posture 1|2|3`: closed, half-opened, opened): the panel must stay clear of the hinge.

Emulators without GPS (the Pixel Tablet profile has `hw.gps=no`) never get a position: the app
then asks for a start. That is the behaviour of a Wi-Fi tablet, not a bug.

### Writing a device test

Most UI tests don't need one ([where a UI test runs](#where-a-ui-test-runs)). The app's tests on
a device failed now and then for three reasons, fixed one test at a time until they were fixed
where every test goes through (the helpers in `AppTest`, `src/uiTest`, which the JVM tests share):

- **No keyboard.** A real keyboard is another app: on an emulator drawing in software it opens
  seconds late and resizes the window under a tap the test aimed elsewhere, or takes the tap
  itself. `KeyboardRule` selects `NoKeyboard`, a keyboard of the test APK that never opens, and
  gives the device its own back afterwards. Text goes in through the fields' semantics
  (`enterText`). Only a test about the keyboard asks for the device's with `@RealKeyboard`.
- **Every screen size.** On a phone the sheet clips what lies below its edge, so a control CI's
  phone shows can be out of reach on a taller or shorter one. Click with `tap(tag)` and assert
  with `scrollToInSheet(tag)`: they scroll to the control and open the sheet when needed, as a
  user would. Not `performScrollTo().performClick()`.
- **Time.** Compose's clock moves only while the test waits through Compose: `Thread.sleep`
  stops the app's frames and effects. Wait for a condition (`waitForTag`, `compose.waitUntil`),
  or let time pass with `settle(ms)`. Tap the map with `tapScreen` at
  `dotOnScreen`, which waits until the map has drawn the feature and stopped moving there. Not
  with `sendPointerSync`: it waits for other apps' window animations too, and the late touch
  turns into a long press.

### When a device test fails

Things that cost runs before:

- **"No compose hierarchies found"** on a phone: its screen is locked. Unlock it, or run the
  suite on an emulator. (Agents: don't unlock the developer's phone; use an emulator and say so.)
- **`connectedDebugAndroidTest` exits 0 without running anything** when the APK can't be
  installed, e.g. "device is still booting". Check `tests="N"` in
  `app/build/outputs/androidTest-results/connected/**/*.xml`, not only the exit code, and wait
  until a freshly started emulator has booted: `scripts/dev/wait-device.sh <serial>`.
  `emulator-test.sh` does both itself.
- **"UiAutomationService … already registered"**: Compose tests and agent-device's `snapshot`
  helper both use UiAutomation. After a `snapshot` on that device, run
  `adb shell am force-stop com.callstack.agentdevice.snapshothelper` first. For the same reason,
  tests don't use UiAutomator or `GrantPermissionRule`.
- **"Detected multithreaded access to SnapshotStateObserver"** now and then: the test uses
  the old Compose rules (`androidx.compose.ui.test.junit4.createComposeRule`, deprecated). They
  continue a screen's coroutine on the thread that resumed it, e.g. after
  `withContext(Dispatchers.IO)`, so the screen gets laid out from two threads. Use the `v2` rules
  (`androidx.compose.ui.test.junit4.v2.*`): they run it on the main thread, as the app does.
- **A test fails only on the small phone**: suspect a snackbar first. They sit at the bottom
  edge, where `performScrollTo()` leaves the target, and swallow the click.
- **"keyboard … not selected"** or **"Android doesn't list the keyboard …"** at a test's start: the
  device wouldn't select the test APK's keyboard (`ime set`, `KeyboardRule`), or didn't notice it
  within 30 s. Check `adb shell ime list -a` for
  `org.openwebmap.app.debug.test/org.openwebmap.app.NoKeyboard`.
- **The web e2e suite's public-transport tests time out** while an emulator and Gradle run at
  the same time: rerun them on an otherwise idle machine before believing the failure. Emulators
  rendering in software cause most of that load: start them with `-gpu host` (and
  [the switch against spikes](#spikes-from-the-3d-buildings-on-an-emulator)), and run heavy
  jobs through `scripts/dev/heavy-lock.sh` (docs/development.md#shared-machine).

#### Spikes from the 3D buildings on an emulator

Black, yellow or green spikes and faces over the tilted map, while labels and flat layers stay right:
that is the emulator's fault, not the app's or MapLibre's. Seen with `-gpu host` on an NVIDIA card (emulator 37.3.10, driver 620.85, Intel CPU).

MapLibre writes vertices into memory that Vulkan calls *host coherent*: what the CPU wrote, the GPU
sees, without a flush. In this emulator some of it stays in the CPU's cache, and the GPU reads what an
older buffer left there, e.g. a colour (61162) as the height of a building of 8 m. Probably because KVM
on Intel caches the guest's memory as write-back whatever the driver asked for.

Measured in December 2026 with a MapLibre that let the GPU copy each new vertex and index buffer back
and compared it with what was written:

| | buffers | wrong |
| --- | --- | --- |
| as it is | 177,222 | 1,360 |
| the CPU's cache flushed after each write | 44,604 | 0 |
| in the emulator's *cached* coherent memory | 26,288 | 0 |
| emulator started with `-feature VulkanAllocateHostMemory` | 81,613 | 0 |

In the same runs MapLibre bound no freed buffer, no outdated descriptor and nothing beyond a buffer's
end. Vulkan requires a phone's driver to keep this memory coherent, so we don't expect it there, but
didn't try one. In the same tests the emulator sometimes died with `VK_ERROR_DEVICE_LOST`
(`journalctl -k | grep Xid`). Whether that has the same cause isn't known.

So start emulators with `-gpu host -feature VulkanAllocateHostMemory`, as `light-avd.sh` and
`emulator-test.sh` do. It still draws on the GPU. We saw no spikes with it: if you do, or see them on a
phone, look into it.

Driving the app by hand with agent-device (the device tool):

- `swipe` is a very fast fling; a finger-like drag is `gesture pan <x> <y> <dx> <dy> <ms>`.
- `keyboard dismiss` hangs for ~90 s on emulators without a soft keyboard: don't script it.
- `settings clear-app-state` also resets the app's language: run
  `adb shell cmd locale set-app-locales …` after clearing, not before.
- Position: `settings location set <lat> <lon>`; send it again once the app listens. An
  emulator's GPS never goes quiet, so "no position for a while" can't be produced by hand;
  `NavigationBannerTest` and the session tests cover it.
- Foldables: `fold open|half-open|closed` (after installing and opening the app once).
- Screen recordings: some phones' encoders fail at full resolution
  (`Encoder failed (err=-38)`), and the device tool's `record` has no size option; use
  `adb shell screenrecord --size 720x1600 …` there. Check animations with recordings, not
  screenshots.
- The compass: `adb shell dumpsys sensorservice` lists the last rotation-vector values and when
  the app registered (+) and unregistered (-) the sensor. Landscape without touching the phone:
  `settings put system accelerometer_rotation 0` and `user_rotation 1` (put back `0` / `1`
  after). Work out the expected angle on its own: `ROTATION_90` means the phone is turned
  anticlockwise, with the device's +X edge on top.

## Android Auto

Run on the Desktop Head Unit with a real phone on 2026-11-28 (one with a current
Android Auto). What worked there: the map on the host's surface (also in the split
view and after day/night changes), destinations and nearby categories, the route preview,
a trip to its arrival (the car's simulated drive), starting and ending a trip from the phone
and from the car, and the location service starting when the car opens the app while it is
in the background. **Not tried on a host yet:** voice commands, typing a search on the car's
keyboard, starting a trip with the phone locked, guidance audio on a car's speakers, a real
car. Beside that, every screen's template in every state and the trip reporting are unit
tests (Robolectric), and the map drawn into a surface is a device test.

Category navigation, Car App Library 1.7, minimum car API level 2 (map buttons on the route
preview need level 4, alerts level 5; both are guarded). Screens: map, search, destinations
(home, work, saved, recent, nearby categories), route preview with up to three routes, and
navigation (with lanes, and "along the route" to add a stop). Spoken directions come from the
shared session. The car's map shows live traffic beyond the route (speeds and reports of its
view, `map/TrafficFeed.kt`, shared with the phone's map) unless traffic is switched off on the
phone or the app is offline.

The preview flags routes beyond an electric car's range. "Charging stops" routes through the
same fast chargers the phone would suggest (web: `EvStops.tsx`). It checks each leg again
and offers more stops if a detour to a charger puts the next one out of reach. The trip
duration includes charging. A short summary underneath shows the stop count and estimated
charging time in place of road and station names to leave room for Start on small displays.
The map still numbers the stops, and the estimate uses their positions along the new route.
It counts the speed on each road and the forecast (waiting two seconds for it at most), but not the
climbs: their heights would take a request to the router per route.

To try it without a car, use the Desktop Head Unit (DHU) with a real phone (the emulator
images only carry a stub of Android Auto):

1. Phone: Settings → Android Auto → tap "Version" until it offers developer settings.
   In the ⋮ menu: Developer settings → "Unknown sources" on; then "Start head unit server".
   (With the device tool, Android Auto's settings open with `open
   com.google.android.projection.gearhead --activity
   com.google.android.projection.gearhead/.companion.settings.DefaultSettingsActivity`.)
   Switch the phone's location on for the run.
2. `sdkmanager --channel=3 "extras;google;auto"`, then
   `apps/android/scripts/dhu/dhu.sh start <serial>`. It forwards port 5277 and starts the DHU
   with the workarounds below. Commands for the DHU's console go in with
   `dhu.sh cmd tap 400 300` (also `screenshot <file.png>`, `day`, `night`); `dhu.sh log` shows
   its output, `dhu.sh stop` ends it.

Three obstacles met on Linux (`dhu.sh` handles the first two):

- The DHU builds the SDK manager offers (2.0 and 2.1, both from 2022) carry a certificate
  that has expired: the phone refuses with "car cert expired". The DHU needs an earlier clock:
  `dhu.sh` builds a small `LD_PRELOAD` shim (`scripts/dhu/timeshift.c`, needs a C compiler)
  that starts its clock at 2025-07-01.
- The DHU binary needs `libc++.so.1` and `libc++abi.so.1`, which many distributions don't
  install. `dhu.sh` uses the system's, or else looks for a matching pair under `/opt` and
  `/usr/lib` (set `OWM_DHU_LIBCXX_DIR` to choose one).
- Android Auto on the phone must be up to date; an outdated one stops at "Update required"
  or connects without a picture. Check it before a run:
  `adb shell dumpsys package com.google.android.projection.gearhead | grep versionName`.

The host hides the buttons of a map screen until the screen is touched: the first tap only
shows them.

To [simulate navigation](https://developer.android.com/training/cars/apps/navigation#simulating-navigation),
start a trip in Android Auto, then run the command for your build in a terminal on your
computer. Replace `SERIAL` with the phone's serial. The Linux DHU 2.1 console doesn't
recognize `auto drive`.

- Release build — `adb -s SERIAL shell dumpsys activity service org.openwebmap.app/.car.OwmCarAppService AUTO_DRIVE`
- Debug build — `adb -s SERIAL shell dumpsys activity service org.openwebmap.app.debug/org.openwebmap.app.car.OwmCarAppService AUTO_DRIVE`

What to try on a run: start a trip in the car and end it on the phone (and the other
way round); resize the DHU window during a trip (a new surface); "navigate to …" while a trip
runs; switch to another app on the car's screen during a trip (the next turn should show in
the rail, from the notification's `CarAppExtender`); lock the phone, then start a trip from
the car; let the simulated trip run until the arrival screen appears.

If Android refuses the location service (started from the background, phone locked), the log
says "navigation service not started", the car shows a toast and a line beside the arrival
asking to open the app on the phone, and opening it there starts the service
(`NavigationController.retryService`). On the run above the service started from the car
with the phone unlocked; with a locked phone it is untested.

### Real cars

A real car shows the app only when Google Play installed it. "Unknown sources" is not
enough: it lets media, messaging and parked apps into a car, not apps built with the Car App
Library, as Google's [testing guide](https://developer.android.com/training/cars/testing)
says. Checked on 2026-12-12 with Android Auto 18.2 (its log tag `CAR.VALIDATOR`, and the
check in its code). For a car app, Android Auto asks Google Play whether Play installed it
("Finsky.IsValid"), or accepts Play as the app that started the install
(`InstallSourceInfo.getInitiatingPackageName`). `adb install -i com.android.vending` doesn't
pass that check, because Android records the shell as the app that started the install.
An APK from GitHub or F-Droid is refused with "Package DENIED; failed all other checks"
(Organic Maps from F-Droid too).

The DHU skips this check: a head unit that reports itself as Google's "Desktop Head Unit"
takes any installed app. That is why a sideloaded APK runs there, but that run doesn't show
that it would run in a car.

Play's internal testing gets the app into a car without Google's review for navigation apps
([testing guide](https://developer.android.com/training/cars/testing), "Test in real
vehicles"): `./gradlew :app:bundleRelease`, upload it to an internal testing track, and
install it from the track's opt-in link on the phone.

## Privacy and permissions

- Location: while the app is in use; during navigation and while the live location is shared,
  through the foreground service and its notification; and while the timeline records (off
  until switched on, its own service and notification, see [Timeline](#timeline)). Never in the
  background otherwise. The app asks for location "all the time" only for the timeline's
  optional "Resume after a restart", after saying why.
- Devices in the network (Android 17+): only asked when the server is in the home network
  (see [Server](#server)). The app looks for no other device.
- Notifications (Android 13+): asked when navigation starts, for the notification with the
  next turn, when a region starts downloading, for its progress, and when a trip by public
  transport is [followed](#following-a-trip). All work without. Also when
  the end of a parking time is set, for its reminder, which can't come without.
- Exact alarms (Android 12+): for that reminder, and on Android 12 and 13 for a followed trip. Android 14+ grants them in its settings, where
  the parked car's card leads.
- No account, no analytics, no crash reporting. Saved places and recent destinations are a
  JSON file in the app's private storage, excluded from cloud backups; from Android 12 they
  move to a new phone with a device-to-device transfer (older versions only have the cloud
  backup, so nothing moves there). Requests go only to the configured server; map tiles too.
- Settings → Navigation → Guidance voice lists installed offline voices for the app's
  language. Test voice speaks a fixed example even when directions are muted. The choice
  stays on this phone. If it disappears or the language changes, Automatic picks a
  compatible offline voice, preferring the app's region and then voice quality. Without
  one, the navigation banner and car screen warn that directions are silent, and the app
  asks the engine again every 5 seconds: a new phone may still be downloading its voice.
  Network voices would send street names to their maker, so the app never selects them.
  Samsung's engine names its voices with three-letter codes (`deu_DEU_f00`): compare a voice's
  locale only through `voiceLocale` (`core/text/VoiceLocale.kt`).
- Settings → Your data → “Remember recent places” is on by default. Turn it off to stop
  adding search selections and navigation destinations to Recent, including on Android Auto.
  Earlier entries stay until cleared. Saving places and recording a timeline work independently.
- Credits for the map are behind the ⓘ button on the map, also while navigating (with aerial
  photos: their publishers too), and under Settings → About. The car's templates leave no
  room on the map: it says "Map data © OpenStreetMap contributors" when it connects.
- Navigation needs the precise location. With only the approximate one the map and search
  work, and the navigation banner says what is missing.

## Following a trip

"Follow this trip" on an opened connection (part of the trial "95 % sure") shows the next step
of a trip by public transport, and another way only when one is needed. How it works and what the
service answers: [transit.md](data-sources/transit.md#following-a-trip). It goes by the clock and
the live times: no position is asked for or sent. `core/api/Following.kt` is the port of the web
app's `transit/following.ts`; `nav/TripFollower.kt` asks once a minute near a change and every three
minutes between, until half an hour after the last of its trains is there, also one that was missed on paper. It is kept in memory: when Android ends
the process, the trip is no longer followed.

In the pocket (`nav/TripService`): one notification stays, with the next step and a countdown,
also on the lock screen. A second one comes with a sound, once each, when they have to do something:

- three minutes before getting off;
- when a train is cancelled, will be missed or leaves out their stop, with the way to take instead;
- when another way has become clearly better;
- when their next train leaves from another platform.

Until 90 minutes before they leave it makes no sound, asks every half hour, and lets the phone sleep:
an alarm that may be some minutes late does (`setAndAllowWhileIdle`).

The phone sleeps, and with it every timer in the app. So an exact alarm (with a listener) wakes it
for the next question and the next step, and it stays awake until the answer is there, at most 30 s.
Android 12 and 13 want a permission for such an alarm (`SCHEDULE_EXACT_ALARM`; later ones don't for an alarm of a running app),
and end the app that sets one without it. Who takes that permission away keeps the phone awake
during the trip instead. A phone that has lain still for a while, on the table of a train,
holds back the alarms too (Doze). While it does, the service keeps it awake: Android honours the wake
lock of a service in the foreground. With notifications off the phone sleeps and
looks only now and then, and the page says so. Once they are allowed, it says what nobody has heard yet.
`TripServiceDeviceTest` shows it on Android 17's emulator; the one
of Android 11 has no motion sensor, and without one its sleep holds no alarm back. The service is of type `specialUse`: none of Android's own types
fits, and `dataSync` ends after 6 hours. Google Play asks for the type to be declared, with the
reason in the manifest.

## Timeline

Settings → Timeline → "Record a timeline" (off by default; design and privacy notes:
[research/2026-12-timeline.md](research/2026-12-timeline.md)). A dialog says what it means
before anything is recorded. Then the precise location is asked for if missing, and (Android
13+) notifications.

- `timeline/TimelineService`: a foreground service of type `location`, started from the app's
  screen. It runs `TimelineRecorder`: `LocationManager` (fused provider from Android 12), the
  passive provider, and the significant-motion sensor while the phone stays put. When to ask for
  what is `core/timeline/Recording.kt` (`RecordingPolicy`).
- Android may end it (a restart of the phone, an app update, a battery saver). Without location
  "all the time" it can't start again from the background, so a notification says the
  recording is paused, and opening the app resumes it (`TimelineController.onAppVisible`).
  With it ("Resume after a restart" under the switch, Android 10+), it starts again by itself
  after a restart of the phone or an update (`TimelineBootReceiver` on `BOOT_COMPLETED` and
  `MY_PACKAGE_REPLACED`), and when Android restarts the service it ended (if it does: on a
  Samsung A52s it didn't; the research note has the tests).
- `data/TimelineStore`: the raw positions in `databases/timeline.db` (platform SQLite), and the
  names the user asked the server for. It's in no backup and no device transfer, nor is the
  switch (`device.xml`, not `settings.xml`). Deleting overwrites (`secure_delete`, no WAL).
- Viewing a past day moves the map there: its tiles come from the server like any place looked
  at (unless a downloaded region has them).
- The day view (Settings → "Your timeline", or a tap on the notification) computes visits and
  trips from the positions (`core/timeline/Timeline.kt`). It draws them on the map and names
  visits on the phone (`VisitNames`: saved places, names asked for before, then the downloaded
  regions' search index). A visit still without a name has a "Look up on the server" button:
  that one point goes to the server's reverse search, only on that tap. It exports the day as
  GPX or GeoJSON or everything as GPX, and deletes a day or everything.
- No web counterpart: a browser can't record in the background.

To try it on an emulator, play a route with the emulator's extended controls (Location → Routes)
or `adb -s <serial> emu geo fix <lon> <lat>` every few seconds, then open the day view.

## Recorded drives

Settings → Navigation → "Record drives" (off by default) is for finding out why an arrival time was wrong.
From the next trip on, the app keeps every navigation by GPS, on the phone and on Android Auto, by car, by bike and on
foot. Simulated drives are left out: they go faster than planned on purpose.

"Recorded drives" below the switch lists them. Each shows planned and actual travel time, arrival and distance, the time
spent standing, how many new routes there were, and:

- a line of how late guidance expected to arrive during the drive. It rises where time was lost; a finger on it puts
  a dot on the map at that place.
- every step driven from its beginning to its end, with its planned and actual time. A stay at a stop counts
  to the step after it.
- on the map, the planned route (grey) and what was driven (blue).

What the numbers mean: the plan is what guidance showed at the start, with the live traffic of then, and its
clock runs from the tap on Start, not from when the car leaves. A drive ended before its destination is compared
by the arrival guidance expected last. Guidance counts an arrival up to 25 m before the end of the route, so the
time planned for that rest is added.

- `nav/DriveRecorder` listens to the navigation session, `core/nav/DriveLog.kt` turns its states into lines, and
  `core/nav/DriveComparison.kt` compares them.
- `data/DriveStore` keeps a JSON Lines file per drive (about half a megabyte an hour) in `no_backup/drives`: in no backup
  and no device transfer, and nothing is sent. They stay until they are deleted.
- "Export" saves that file. Lines: `start` (trip, options, planned arrival), `route` (the planned one and each later
  one: times, steps, shape as a polyline with 6 decimals), `position` (speed, place along and beside the route, expected
  arrival, speed limit), `status` (rerouting, no GPS), `switch` (a faster way taken, or one round a closure) and `end`. Times are epoch
  milliseconds. All positions of a trip: `jq -c 'select(.type == "position")' drive-….jsonl`.

## Offline

A region contains three or four files from the server, downloaded under Settings → Offline maps (or from the
card the map shows, zoomed in on a place a region of the server covers that is not on the
phone: "Herunterladen"; each region is offered in one run of the app only, the next start
doesn't show it again, and closing it hides it at once) and kept in
the app's folder on the shared storage (Android removes them with the app):

- `<id>.<build>.pmtiles`, the region's map (cut from the basemap, one zoom level below the
  server's). MapLibre draws it from the file (`pmtiles://file://…`) with
  [road shields](map-style.md#road-shields) derived from its roads, for the country in the
  middle of the map and up to three around it. Both online and
  offline the app supplies the sprite and every glyph range of the style's three fonts
  (`assets/offline`, copied by `scripts/copy-offline-assets.sh`, ~6 MB in the app).
  A missing range can hold up all the labels of a map tile.
- `<id>.<build>.pois.pmtiles`, the region's extra POIs (the offices and healthcare places the
  basemap leaves out and the Overture places OSM lacks, the style's `pois_extra`; cut from
  `data/tiles/pois.pmtiles`, 15.8 MB for Nordrhein-Westfalen, 2.5 MB of them OSM's), listed
  as `poisBytes`. Offline, the style's `owm-overlays` source reads
  this file instead of the server's overlays (`MapController.setStyle`); its other layers
  (routes, indoor maps) are off without a connection anyway. A build from before them has none:
  the map draws without them.
- `<id>.<build>.routing.tar`, Valhalla's routing tiles of the region. Valhalla itself runs on
  the phone (`io.github.rallista:valhalla-mobile`, Valhalla 3.9.2; 6–8 MB per processor type)
  and answers the same JSON requests as the server (`data/Offline.kt`, `core/offline`). It lacks our patches of the
  server's: a car's request gets `speed_penalty_factor: 0` for `infra/valhalla/speed-penalty.patch`.
  For `bicycle-ferry.patch` no option does the same, so a ride within one region may still take a needless ferry offline.
  The server sends `<id>.<build>.routing.tar.gz` (about 42 % of the tar).
  The app unpacks the tiles as they arrive ([below](#packed-routing-tiles)).
- `<id>.<build>.search.sqlite`, the region search index (ADR 0014): the server's search index
  cut to the region's box by `geocoder offline`, with Wikipedia's first sentences of its
  places. The app searches it with a port of the server's search (`core/offline/search`) and
  answers the geocoder's requests itself (`SearchHttp`, `OfflineGeocoder`). An index of a
  format the app doesn't read (`searchFormat` in the list) is not downloaded: the region's map
  and routes work, and its row says search needs an app update. A region downloaded before
  there were search indexes offers "Update", which downloads only the index, once the server
  has one for that build (`SEARCH_ONLY=1 scripts/data/build-offline.sh` adds the index to
  each listed build without one, cut with the build's own box; its map and routes stay).

The server builds them with `scripts/data/build-offline.sh` (regions in
`scripts/data/offline-regions.tsv`) into `data/tiles/offline`, which the gateway serves as
`/tiles/offline/` with the map. It cuts the search index with the geocoder's image (Docker)
from `data/geocoder/index` and adds the Wikipedia texts (`scripts/data/offline-wiki-texts.py`,
cached in `data/offline-wiki/`; the first run for a large region takes hours,
`OFFLINE_WIKI=cached` takes only what is cached and asks nobody, `OFFLINE_WIKI=0` leaves them
out). The map, POI and routing files are not copies but recipes
([ADR 0018](decisions/0018-offline-regions-as-recipes.md)): `<file>.virtual` names the byte
ranges of the basemap, of `pois.pmtiles` (both linked into `data/tiles/offline/.sources`) and of the
packed copy of Valhalla's tiles there ([below](#packed-routing-tiles)) that make the file, and the places service assembles it
when the gateway asks for it, byte for byte the file a cut would write, Range requests and all
(`apps/places/src/offline-files.ts`). A region's map and routing files cost a few hundred kB
and a second or two to build; it runs on the serving box. Run it again after the map or the
routing graph was rebuilt:
the app offers "Update" for a region whose build changed. On a development machine, set
`GEOCODER_IMAGE` (e.g. build `docker build -t owm-geocoder-offline:dev -f
infra/geocoder/Dockerfile .` first): without it, the script builds and tags
`openwebmap/geocoder:local`, the image the local Docker stack runs, and the next restart of the
stack would run that checkout's geocoder. The script is read by bash while it runs: don't edit
it in place during a run. `update-region.sh` does not run
it ([hosting.md](hosting.md#updating-data)). The gateway serves `regions.json` uncached
(`no-cache`), the files with the tiles' one-day lifetime (a build's files never change). A
region built with `REGION=…` (the test region below) stays in the list on later runs until
its two files are deleted. One of `offline-regions.tsv` that the live map no longer has, after going back to an older one, leaves it. Each build writes what it was cut with beside its files
(`<id>.<build>.json`: name and box); the list takes the box from there, and a build without
that record (of a run cut short) is not published.

After the next geocoder import, small regions use the server's zoom-12 grid to find
candidate places. Each street is also indexed in the other cells containing its house
numbers. The cutter still checks the exact coordinates and writes the same format-2
database. Older indexes and very large areas use the full scan. Map cuts select ranges
of tile IDs, and the Wikipedia step looks up only the region's keys in the shared cache.
An area without extra POIs has no POI download.

**A build's files never change.** `<build>` is the time of the build and a random part
(`20261128T130623Z3f9a1c0b`: no two servers' builds share a name), in the names on the server
and on the phone; the same server under another address (a domain instead of its IP) still has
the same builds, nothing is downloaded again (and a begun download goes on). A download that was cut off goes on by asking for
the rest of the same file (`Range`), which is therefore never another build's; the script
removes older builds once `regions.json` names the new one, so a download of an old build
ends with "failed" and starts over with the new one on the next tap (the app reads the list
again before every download, `OfflineStore.startNewest`, and shows the download's row from
the tap on; only the newest answer of the list removes anything; a "Delete", "Discard" or "Cancel"
tapped while that list is on its way takes the download back). When the list can't be read
then, the newest one there was of the same server decides; a region it doesn't offer is not
started, and nothing begun of it is removed; with none at all, the build tapped is
downloaded, and nothing begun of another build of it is removed. An update is downloaded beside the region in use, which is
replaced when both new files are complete and the list of regions on the phone
(`installed.json`, written beside the old one and renamed) names them: an update that fails
leaves the old region working, and needs room for both for that time. A start of the app
clears away region files the list does not name; what was begun of a download (of a new
region or of an update) stays, noted with the server it came from (`<id>.<build>.server`:
another server's list doesn't remove it; while another server is set it is listed as
"downloaded from another server", to be thrown away, until the server set lists that build:
then it is that server's (the same server under another address), to continue. Changing the server during a
download ends it with "failed" once the file it is on has arrived) and has a row of its own under "Begun downloads", to continue
or to throw away, also without a connection. Reading the server's list removes what was
begun of builds it no longer has; an answer that is no list (a Wi-Fi's login page) removes
nothing. Room for a
download is asked of Android first (`StorageManager.allocateBytes`, which clears other apps'
caches if needed): "Not enough space" rather than a download that fails halfway. A file
that turns out to be of another size than `regions.json` says is not written beyond that
size and not kept. Stopping a download and its last step (the files become the region)
exclude each other: whichever comes first happens.

**A second region can reuse the first one's map and roads.** On Download, the usual list
refresh can ask for `regions.json?layout=<id>`. Places derives just that build's offsets from
its virtual recipes and the packed tiles' index. Each file has an identifier for its immutable
source archive (path, size and time), shared even across different region build stamps.
The phone keeps the layout and checksums from installation in optional `.parts` files.
It sends no list of installed regions (the gaps it asks for do let the server guess that it
has a neighbour, as with route areas). It looks locally for matching offsets and lengths
from the same archive and server, checking each copied block or tile against its checksum.
The route-area downloader's range planner picks up to ten runs of at least 1 MiB per file.
Each gap comes from the requested region, with `X-Corridor-Layout` (as for a route's
area) binding the response to that file, archive and layout. The map header, tar end, extra
POIs and search index always come from the requested build. An archive lasts until the next
monthly update: a region from before it and one from after share nothing, but updating both
regions does.

The tap allows the whole region, over the network the Wi-Fi setting below allows. A missing
or damaged source can be replaced from the last checked position. A restart can still reuse whole chunks after the ordinary resume point,
but a file resumed without checksums for its prefix cannot supply another download (the
region's other files can: each index is written when its file is complete). Old
servers, static files and installations without indexes work as before. Room and progress
still count the full installed files. If the answer isn't the range asked for (a proxy
that drops the header), the same tap goes on with an ordinary download; a lost connection
fails as before, and the next tap still reuses. Deleting either region leaves the other usable.

Region downloads and manual updates default to unmetered Wi-Fi. Turn off “Download regions
over Wi-Fi only” in Offline maps to allow mobile data and metered Wi-Fi. If the connection
or setting changes during a download, the app stops a transfer that is no longer allowed.
Tap Download again to resume. The list of regions and the separate consent rules for areas
around routes are unchanged.

**Keep regions up to date** is off by default. Consent applies to this device and server.
Changing servers turns it off. With at least one installed region and offline mode off,
`offline/RegionUpdateJob` schedules a daily check that survives reboot. Android picks the time
while charging with unmetered connectivity and sufficient storage. The app compares the public
catalog locally, without recording usage or sending a list of installed regions. Only the
selected server receives the requests for updated files. Temporary areas around routes are
excluded, and so are [selected areas](#selected-areas): they are in no catalog, so a check
would send their cells to the server every day. Updates run one at a time, leaving 200 MiB
free without asking Android to clear caches. Only an update with room for it asks for the
layout of its new build, so regions updated in one check share data as above. “Wi-Fi only”
holds for these updates too, but a blocked or stopped check says nothing and waits for the
next one. A rollback or a build that would remove search or extra POIs needs a manual update.
Interrupted transfers can resume on the next check or by hand.

**Manual downloads** run in tap order. Tap more regions, updates or selected areas while a
download is running. Expand the queue to remove a waiting region. Stop skips the current
region, and Stop all clears the queue. A transfer failure, Wi-Fi restriction or lack of space
pauses the queue. With regions waiting, another download tap resumes the queue, giving
a new choice priority if storage ran out. With nothing waiting, tap the failed region to
retry it or choose a different one. Changing the server drops its waiting requests.

Download by country adds all offered regions of a split country except those installed,
downloading or waiting. The size is the sum of their installed sizes. Regions stay separate,
so an offline route still has to fit in one region. The catalogue names whole countries
only. After changing `scripts/data/offline-regions.tsv`, run
`node apps/android/scripts/offline-countries.ts` to update the groups, including islands
and regions shared by several countries.

`offline/OfflineDownloadService`, a foreground service of type `dataSync`, keeps the queue
running with the app in the background. The first tap starts it. Its notification shows
progress for the current region, the number waiting and a stop action for the whole queue.
The queue lives in the app process. Android 15+ gives such services 6 hours a day (`onTimeout`): after that
the download goes on only while the app is open. If Android ends the process anyway, what
arrived stays and the next tap goes on from there. Google Play asks for the `dataSync` type to
be declared (App content → Foreground service types), as for `location`.

When they are used: in offline mode (a switch), or by itself while Android reports no
connection. Offline mode covers the map and routes by car, bike and on foot; a trip that no
downloaded region covers is still asked of the server while there is a connection (and
public transport and departures always are). The phone's map then comes from the smallest downloaded region under the middle
of the view, the car's from the region the car is in; beyond every region, from the nearest
one (looking just past a region's edge must not take its map away: the server's would show
nothing). A route is asked of the server first
unless offline. The phone's Valhalla answers instead if **one downloaded region contains the
whole trip** (the smallest such region first; if its extract has no way, a larger one
around it) and the server gives no answer: no connection, none within 5 s (a dead zone
where the phone still counts as connected), a gateway whose router is down (5xx), or
something that is no router's answer (a Wi-Fi's login page, JSON without a route's line with
its length and turns, a stretch's time, a route's edges or a router's error code: `RoutingHttp.fromRouter`). After that the phone is asked
first for a minute for that kind of request of that server (`RoutingHttp`; another server set
is asked at once; a failed lookup of a route's road
names does not send routes to the phone). What the phone has no way for during that minute is
still asked of the server.

For a route the phone computed, the preview looks up the road names of each alternative
on the same downloaded graph first. This saves a second 5 s wait in a dead zone before
Android Auto can offer Start with the completed list. If the file is gone or the match
gives no usable names, the app still tries the server when online and can fall back to
another region covering the line. A complete match on unnamed roads respects the same
one-minute pause after a failed request. A walk's check for busy roads without a sidewalk
asks that graph first too: it runs before the first route is shown, and the walk's road
names come from its answer.

Road names and posted speed limits use the same endpoint. For the first car route, the
preview keeps its usual server request running alongside the phone lookup while the
driver chooses. A usable phone match can fill the list immediately. If the server times
out before Start, navigation knows to look up limits on the phone for the next minute.
Closing the preview cancels a pending request. A route failure alone says nothing about
the speed-limit endpoint, so it can still supply fresh limits. Server routes, live
traffic and lane guidance keep their usual behavior.

A route the phone computed by car says so on the directions panel and in the car's route preview
("without live traffic and closures", `Route.onPhone`; by bike and on foot, where live
traffic plays no part, nothing is said), is not compared with the server's
usual time ("slower than usual" needs two answers of the server), and navigation never
takes such a route as "faster": its time has no jams in it, the current route's has.

If the router fails while the phone still has a connection, the offline badge stays hidden.
The phone then shows the local route warning beside Start as well. During guidance the
turn banner shows it for the current drive, including after a reroute. More urgent warnings
take priority in both places.

Navigation keeps what it heard of the traffic for while it hears nothing (`KnownTraffic`):
the reports on the route, and the closures within 5 km of it (`/v1/events/along?closing=1`,
every ten minutes while online). Offline, a closure or roadworks still hold until their end
time (at most a day after they were heard of); a jam's report and the busy stretches of the
route line for a quarter of an hour, then they are hidden: they are not of now. The phone's
router avoids the closures known of on a route by a motor vehicle (the 40 nearest its start,
as `exclude_locations`, including long ones which the server only avoids where it can).
If that leaves no way, the phone checks which reports lie along the route without the
cached exclusions. It tries lifting just one of these, nearest a stop first, up to twice
before settling for the way through. It keeps the request's own exclusions
and marks the route `passesClosure` when it had to lift a report. Offline,
navigation looks for another way only round a closure ahead it knows of, never a "faster"
one. Navigation reroutes the same way, so a trip that began online goes on in a dead zone.
The map's traffic layer (phone and car) is still empty while offline. When the map centre falls outside the downloaded regions
while offline, the badge explains the gap for five seconds (longer if requested in Android's
accessibility settings), then shrinks to "Offline". It explains again after coverage returns
and is lost or a new offline session starts. With offline mode on and a connection, the
badge adds "Go online": a tap switches offline mode off, and a snackbar can undo it.

Sizes: routing tiles are large (a city region ~250 MB, a federal state 1–2 GB with its map).
Downloads resume where they stopped but run only while the app is open. Valhalla maps a
region's routing tiles into memory as one file: **untried on 32-bit phones**, where a
state-sized region may not fit into the address space (the route then fails with an error;
the map still works). `valhalla-mobile` brings Moshi with Kotlin reflection along, which is
part of what the app grew by.

Search works offline the same way: asked of the server first unless offline, answered by
the phone when the server gives no geocoder's answer (no connection, none within 5 s, 5xx,
something that is no FeatureCollection, or an error other than its 400 with a message), and
then by the phone first for a minute. The phone searches all downloaded regions together and
shows each place once. Names, addresses with house numbers, categories around a place, the
address of a pin, a tapped label and typos (a wrong first letter too) work; results say
"Offline results from saved maps". [Areas around routes](#areas-around-routes) can also
answer name searches. Without a download that can answer, a failed search offers a link
to Offline maps. A place card offline shows what the index has: name, kind, address,
position, its details (opening hours, phone, …) and Wikipedia's first sentences; no photos
or reviews.

On a slow connection, a place in a downloaded region shows this text while the server's answer
is on its way, labelled “Downloaded copy”. After 280 ms without a full answer, the phone looks in
one map cell for the same OSM object with the same article, in the app's language. The request
keeps running, and there is no second one. The server's article replaces the copy, and a full
answer without an article takes it away. A first photo, an answer that lacks a source
(`incomplete`) or a failed request leaves it there. Text that was there first stays above photos
that come later.

On the phone, if a typed search still has no rows 250 ms after the request starts,
the app also checks downloaded regions (`RegionSuggestions`). Where the server's last answer
took longer than 125 ms, it waits twice that time instead, at most a second: its rows are
about to come. It labels these suggestions while the online search continues. Only direct
name or address matches at the top of the regional results qualify. Short queries (under five
characters) and plus codes wait for the full answer. While the user types on, the suggestions
that still fit stay. The normal search replaces them as a unit once the user lifts their finger.
Its deadlines, the one-minute fallback and which results can be reused stay the same.

The phone's search is a port of the geocoder's (`engine/crates/owm-search/src/search.rs`): a ranking
change there is ported to `core/offline/search`. To compare the two on a region, serve the
phone's search over a region file and run the eval against both (the geocoder serving the
index the file was cut from):

```bash
docker run --rm -v "$PWD/data/geocoder/index:/index:ro" -v "$PWD/data/offline-search:/out" \
  openwebmap/geocoder:local offline --index /index --bbox 7.4,47.5,10.6,49.9 --region bw --out /out/bw.sqlite
printf 'index=data/offline-search/bw.sqlite\nport=2401\nminutes=60\n' > data/offline-search/eval-server.properties
(cd apps/android && OWM_EVAL_SERVER=1 ./gradlew :app:testDebugUnitTest --tests '*OfflineEvalServer*' --rerun) &
node apps/geocoder/eval/run.ts --queries <queries in the region>.jsonl \
  --engine server=http://localhost:2322 --engine phone=http://localhost:2401
touch data/offline-search/eval-server.stop
```

Not offline: public transport, live traffic, photos and weather, aerial photos, the world
overview outside the region, trips across two regions, places outside the downloaded regions. The routing engine on the phone is the server's of a
slightly older version (3.9.2 against 3.9.3); the device test `OfflineRoutingTest` routes on
real tiles and compares the three mode estimates with the routes the phone computes.
Run it after a Valhalla update on either side.

```bash
REGION=$'koeln\tKöln\t6.8,50.85,7.1,51.05' scripts/data/build-offline.sh koeln
cd apps/android && ANDROID_SERIAL=<serial> ./gradlew :app:connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=org.openwebmap.app.OfflineRoutingTest \
  -Pandroid.testInstrumentationRunnerArguments.owmOffline=true
```

### Selected areas

In Settings → Offline maps → Select an area, pan the map and change the width and height in
0.25° steps. The frame shows the whole cells to download (up to 256). The phone asks the
configured server for [the corridor](#the-area-around-a-route) of those cells. Only their
ids travel in the estimate request. The download size includes the packed routing tiles,
the storage figure the unpacked ones. Each selection has its own files, even where it
overlaps another download. The places service skips estimates for selections with no
local routing tiles. Along a border only the supported side may have local roads.
The “Download regions over Wi-Fi only” setting applies to selected areas too.

A rectangle has no holes. It works as a regular region for the map and routing, without a
search index or extra POIs. Its local id records the first cell, width and height so a
stopped download can ask for its estimate again. The phone keeps it until deletion, separate
from the temporary areas below.

### Areas around routes

A trip by car that no downloaded region covers would be lost once the connection goes: no
way round a closure, no way back to the route. So when such a trip starts (navigation, not a
simulated drive, not in offline mode), or the connection comes back during one, the app
downloads the area around its route: the map and routing tiles of the 0.25° cells within
5 km of the route, at most 256 cells (a straight route crosses a cell about every 12 km, so
that is some 2,500 km; a longer route gets the area of its first part). The server makes the files from its archives
([the area around a route](#the-area-around-a-route)). The code is in
`core/offline/RouteAreas.kt` (cells, which areas are kept) and `core/offline/RouteAreaStore.kt`
(downloads, the list).

- **Wi-Fi or mobile data.** On a connection Android calls unmetered (Wi-Fi), the area is
  downloaded without asking. On mobile data the app asks first and shows the size, which is
  the missing map bytes plus the missing **packed** routing tiles. A new area needs about
  4.5 MB of map per cell, and near Ulm about 18 MB for the main roads' tiles over the cells
  alone. If a local file disappears or fails its checksum, the app asks again before
  downloading the extra bytes. The same applies to a different build or server. After
  "Not now" (or "Stop" on a download) it asks again on the next trip, not when the
  connection comes back.
- **Overlapping trips.** When the new drive extends beyond a recent area, the phone can
  copy parts of its map and routing tar from that area. It still reserves space for both
  complete files. The new files stand alone, so deleting either trip leaves the other
  usable. The phone compares layouts locally. Only the new trip's cells and requests for
  bytes of its files go to the server.
- **Used like a region.** An area counts as a downloaded region for the map and the phone's
  routes (`AppContainer.offlineAll`), but it covers only its cells, not its box
  (`OfflineRegion.cells`). So a reroute without a connection works only while the detour
  stays near the route. Where a region and an area overlap, the region is used (all its
  roads, its extra POIs). A trip that a region or an area on the phone covers downloads
  nothing; an area counts as used then.
- **Kept: 3 areas, 8 days.** At most three areas are kept (a holiday's trips there and back
  home), each until 8 days after the last trip that used it. A fourth area replaces the one
  used longest ago. Settings → Offline maps lists them under "Around recent routes", with a
  "Delete" for each and a "Stop" for the download in progress. They live in their own folder
  (`areas/` beside the regions, with `areas.json`); the regions' store and list know nothing
  of them.
- **Not resumed across restarts.** A download runs while the app does (navigation keeps the
  process alive). The next start of the app deletes what was begun. During the trip, a
  download that was cut off (or a server that didn't answer) is tried again every minute
  and when the connection comes back, from where it stopped (in a dead zone, Android often
  still reports a connection). What the user said yes to goes on without asking again; a
  download begun on Wi-Fi asks for the rest once the phone is on mobile data. The trip's
  first route decides the area: a reroute doesn't make another one.

**Finding places by name.** With no connection, the phone also looks in these areas'
existing map files. It reads town labels at zoom 9 along the route, then named points in
the 5 × 5 zoom-14 tiles around the search position and a town named in the query. So
“Marienplatz München” works even with the map on Nürnberg. Towns also match translations
in the saved map, so “Marienplatz Munich” works too. Other places need the local name.
Only points in the downloaded cells count. The phone keeps recently read
labels in memory and needs no extra download,
including for areas already saved. Try moving the map closer or including the town name.
This is limited to map labels. Addresses, reverse lookup and category search still need a
region's search index for offline use (`core/offline/search/AreaSearch.kt`). With only a
route map and a connection, the configured server still answers queries the map cannot,
even with the offline switch on.

Public transport still needs a connection. The car's
"No offline map here" goes by the area's cells, not its box: on a diagonal route, much of the
box has no map.

### Packed routing tiles

Valhalla's tiles pack well (gzip: Bayern's 1,864 MB tar is 787 MB, 2.37×; the 17 regions'
15 GB about 6.4 GB), the map and the search index don't (the PMTiles' tiles are packed
already; a search index gets 13 % smaller, 20 MB for all regions: not worth a second file).
`build-offline.sh` packs the routing graph once (every tile as gzip members, in
`data/tiles/offline/.sources/<graph>.tar.packed`), and each build's `<files>.routing.tar.gz`
is a recipe of its tiles' members (ADR 0018; builds from before were packed one by one,
`scripts/data/pack-routing.py`). It lists it as `routingGzBytes`; the app
downloads `<files>.routing.tar.gz` where the list names it, else the tar.

- **Members of up to 4 MiB.** The packed file is gzip members one after the other, each of up
  to 4 MiB of the tar: of one tile (its header, bytes and padding; a larger tile has several),
  and the tar's end (`zcat` reads it like any other). The app
  unpacks it as it arrives (`data/Unpack.kt`, `OkHttpApi.downloadPacked`), checking each
  member's CRC-32 and length, into the `.routing.tar.part` that becomes the region's
  `.routing.tar`. `UnpackTest` compares the result with the input to the packer.
  `PackedRoutingTest` compares streaming and local unpacking on a device. No
  second copy on the phone, and the room asked for is the tar's.
- **Going on after a cut.** After each whole member the app notes how far it is in both files
  (`<part>.resume`: bytes of the tar, bytes of the packed file; written after the bytes,
  renamed into place). A download that was cut off cuts the part back to the note and asks
  for the rest of the packed file from there (`Range`): at most one member (~1.7 MB of
  download) comes again. The last note says the part is complete and checked; a part of
  full length without it (cut in the last member's checksum) gets its last member again. A
  part without a note, or longer notes than the part has, starts over; so does a part of
  the tar begun by an app before this (once, after the update).
  Notes go with their parts (deleted, pruned or completed); a start of the app removes notes
  whose part is gone.
- **Sizes on the screen** stay what the region takes on the phone (the tar's); progress counts
  bytes of the tar, so it moves faster than the network while the routing tiles come.
- **New builds** publish only the packed download. The build record stores `routingBytes`
  (the size after unpacking, including tar padding) so the region list can be rebuilt
  without a plain tar. Keep existing tar recipes until their builds are replaced.
- **Older servers** can still have static tars. `PACK_ONLY=1 scripts/data/build-offline.sh`
  adds a packed download to a listed build without changing its other files. If a
  previously listed packed file goes missing, rebuild the region.

Before the plain download was retired, we measured both downloads on a phone-sized emulator (Pixel 9, API 31, on a busy desktop;
`PackedRoutingTest` with `-e owmPacked <server>`, Bayern: 1864 MB of tar, 787 MB packed):

| | time |
| --- | --- |
| unpacking the packed file from the phone's storage, alone | 14.3 s (131 MB/s of tar, 55 MB/s ≈ 440 Mbit/s of packed input) |
| the tar downloaded as it is (emulator → local server) | 56.6 s |
| the packed file downloaded and unpacked on the way | 22.4 s |

Unpacking keeps up with ~440 Mbit/s, more than a phone's network, so on a real network it
hides behind the download, and what counts is the 1077 MB not downloaded: 7.2 min at
20 Mbit/s, 2.9 min at 50 Mbit/s, 1.4 min at 100 Mbit/s for Bayern (all regions: about 9 GB less,
of 15 GB). Both downloads gave the same file (same SHA-256).

### The area around a route

A trip that no downloaded region covers is lost when the connection goes: the phone can't
find a way round a closure, nor back to the route. The places service therefore also makes
the files of the area around a route, from the same archives as the regions
(`apps/places/src/offline-corridor.ts`, served under `/tiles/offline/corridor/`):

- **Cells.** The area is a set of 0.25° cells, Valhalla's level-2 tiles (about 28 × 18 km
  here; at most 256: a straight route with the cells within 5 km of it takes one about
  every 12 km, so some 2,500 km). Their file name is
  their ids in base 36, ascending, joined by `-` (one name per set of cells).
- **`<cells>.json`** says what they are made of now: `built` (a hash of the archives'
  names, sizes and times: another graph or map is another build), the cells' box, and
  `mapBytes`, `routingBytes` (the tar) and `routingGzBytes`. Never from a cache.
- **`<built>/<cells>.pmtiles`**, the basemap's tiles over the cells up to zoom 14: the same
  tiles, in the same order, as `offline-virtual.py map` takes for a box (a port of it; Node's
  zlib packs the directories into other bytes). About 4.5 MB per cell (Ehingen's four cells:
  17.9 MB, 1,145 tiles).
- **`<built>/<cells>.routing.tar.gz`**, the cells' routing tiles and the level-0 and level-1
  tiles over them (motorways and main roads are only there, 27 and 18 MB unpacked near
  Ulm), taken from the packed store as they are (each tile is a gzip member there, with its
  tar header), then the tar's end. It unpacks to the tar `offline-virtual.py routing` would
  write for the same tiles; only the packed file is offered.

A build's files never change; once the archives are replaced, a download of the old build
ends with 404 and starts over with the new one (as a region's does). Range requests,
If-Range and HEAD work as for the regions' files. The recipes are made on request (the map's
reads the basemap's directories, ~20 ms) and the last 16 maps' are kept.

With `?layout=1`, the JSON can also include `layout.map` and `layout.routing`. Each is a
flat list of triples in file order giving the offset in the build's source, length on
the wire and length on disk. A map range has the same length twice. A routing tile
includes its tar header and padding, packed as one or more complete gzip members.
Offset `-1` marks the map header and directories or the tar end, always downloaded.
File responses with the same query carry `X-Corridor-Layout`, the SHA-256 hex digest of
`<cells>.<built>.<kind>:<comma-separated triples>`. This lets the phone reject a range
whose layout differs from the estimate. Older servers and very fragmented maps omit
the layout, and the phone downloads the full files as before.

During installation the phone records a CRC32 per part as the bytes pass through
(`AreaFile.kt`). Its `.parts` file holds the layout and checksums. The entry in
`areas.json` binds it to the server and file name with SHA-256. For each file the
phone picks the recent area of the same build with the most matching bytes on the
wire. It copies at most ten runs of at least 1 MiB each, checking each part as it
goes. Each gap takes one sequential request, at most eleven per file. A retry checks
the partial file against the checksums kept in memory and resumes the map at the last
write and the routing tar at the last verified gzip member or copied tile.

The ranges have a way back. When three tries in a row bring nothing new of an area (a proxy
that drops the header, a fault in a layout), the app stops asking for its layout and
downloads both whole files from the start, as from a server without layouts. On mobile data
it asks again first, with the full size. It keeps to that for the area until it restarts.
Tries that get farther before the connection breaks don't count, nor does a lost Wi-Fi.

## Not in the app yet

Nothing the web app has, apart from what is left out on purpose.

### Left out on purpose

What the web app has that makes no sense in the app:

- **"Send to phone" and its QR code** (directions, saved places): the app is the phone. A
  route or the saved places are passed on with Android's share sheet (the same links).
- **Printing a route**: a printout of the page is a desktop browser's thing; the app shares
  the route's link, which opens it in a browser that prints.
- **The "Map detail" setting** (Full / Light): Light exists because a browser without a
  graphics card runs WebGL on the CPU. MapLibre Native always draws with the phone's GPU.
- **The globe**: MapLibre Native for Android (13.8) has no globe projection; zoomed out, the
  map stays flat.
- **Keyboard shortcuts** (Escape, Backspace while measuring …): the phone has the back button
  and the panels' own buttons (measuring has undo and done).
