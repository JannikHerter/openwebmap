# Architecture

OpenWebMap is a static web app plus a few self-hosted, open-source backend services behind
one gateway. We built our own code only where nothing suitable existed or the existing
option was too heavy: the web app, the traffic pipeline, the places proxy, search
(`apps/geocoder`) and the walks/sharing for public transport (`apps/transit`).

```
                    ┌────────────────────────────── one origin (gateway) ─────────────────────────────┐
 Browser            │                                                                                   │
 apps/web  ───────► │  /            static web app (apps/web/dist)                                       │
 (React,            │  /tiles/*     basemap.pmtiles, terrain.pmtiles (HTTP range requests, CDN-cacheable) │
  MapLibre)         │  /tiles/offline/* the app's regions; map + routing assembled by places (ADR 0018)   │
                    │  /map-assets/* fonts       /map-sprites/* the style's sprite (part of the app)      │
                    │  /api/search  ──► geocoder      (apps/geocoder: Rust + tantivy, Photon API)         │
                    │  /api/route   ──► Valhalla      (routing, map matching)                             │
                    │  /api/traffic ──► traffic svc   (apps/traffic)                                      │
                    │  /api/places  ──► places svc   (media, reviews, imagery, radar, EV, fuel, air, live)│
                    │  /api/transit/v6/plan ──► transit svc (walks, sharing: Valhalla) ──► MOTIS 2        │
                    │  /api/transit/v6/stoptimes ──► transit svc (departure boards) ──► MOTIS 2         │
                    │  /api/transit ──► MOTIS 2       (public transport: trips, stops)                   │
                    └───────────────────────────────────────────────────────────────────────────────────┘
                                                         ▲            │ writes live speeds (pwrite)
                                                         │ trace_     ▼
                       public feeds ──► traffic svc ─────┘ attributes  data/valhalla/traffic.tar
                       (Autobahn, NDW, CITA, …)                              (mmap'ed by valhalla_service)
```

## Components

### Web app (`apps/web`)

- **MapLibre GL JS** renders the vector basemap. Tiles come from a single
  [PMTiles](https://docs.protomaps.com/pmtiles/) file via HTTP range requests (and the road
  shields from `shields.pmtiles`, worked out from it ahead of time); it holds only what our
  apps read ([map-style.md](map-style.md#slim-tiles), `apps/tiles`); the style is
  our own (`src/map/basemap/`, [map-style.md](map-style.md), ADR 0015), with its own sprite of
  POI icons and road shields (light/dark follow the OS setting, or the choice in the
  settings, `src/lib/theme.ts`). MapLibre (~300 kB
  gzipped) is its own chunk, loaded next to the app (`src/map/gl.ts`): search, panels and
  chips work while it downloads; the views behind a click (directions, place card, settings,
  navigation …) are lazy chunks too (`src/lib/lazy.ts`); the place card and directions load
  in idle time after the map has drawn, so the first click doesn't wait for them.
- **The start map** (`src/first`, [ADR 0024](decisions/0024-start-map-in-the-page.md)): on a phone the
  page itself brings the default view's map and a search box that finds places, drawn before
  any file of the app has arrived. The app's map and search box take over in the same place
  (`src/first/handover.ts`). `first-plugin.ts` puts it into `index.html` and writes its scripts'
  hashes for the gateway's Content-Security-Policy (`first-csp.txt`).
- **Tile loading** (`src/map/pmtiles.ts`): every range request gets its byte range in the
  URL (`?r=<from>-<to>`). Chrome lets one request per URL at a time through its HTTP cache,
  so with one URL for all of the archive the tiles of a view loaded one after another. Above
  the archive's maxzoom MapLibre asks for the same tile once per zoom level it shows; tiles
  are shared while loading and kept (24 MB) so each is downloaded and decompressed once.
  `validateStyle: false`: the style is validated in the unit tests, not on every
  `addLayer` (a copy of the whole style each time).
- **Search as you type** (`src/search/PlaceInput.tsx`, `asYouType.ts`): a search starts on the
  first key and then at least every 300 ms while typing (120 ms after a pause), without
  cancelling the one before; an older answer never replaces a newer one, and the results
  shown are filtered by the letters typed since. Answers are kept for 5 minutes. A street
  offers "Add street number" (`streetNumber.ts`): it completes the text to "Hauptstraße |,
  10827 Berlin", with the cursor where the number goes.
- **State** is a single reducer (`src/state.tsx`): which panel is shown, the selected place,
  waypoints, routes. URL ⇄ state sync in `src/lib/url.ts` makes every view shareable.
- **Search** calls the geocoder (Photon's API) with a location bias towards the user's
  position while it is on the visible map, else towards the map's middle (`search/pivot.ts`,
  CoMaps' rule; the Android app does the same). A chain's name ("IKEA", "Aldi") offers
  "IKEA · All locations" and puts its nearest stores first (the geocoder's `/brand`), and
  leaves out what stands beside its stores and carries the name (a bus stop, car park, tower
  or land use called "IKEA"); everything else with the word stays, after the stores. The
  stores lead only when the nearest is within 15 km (and in view) or nothing in view but the
  chain's own places carries the word ("praxis" in Cologne: the doctors, not Dutch DIY stores
  70 km away, at any zoom), and only those up to 100 km beyond the nearest (`chainLeads`, `nearStores` in `search/photon.ts`).
  "Nearby" categories ask its tag search around the place; for charging stations the
  live feeds (docs/data-sources/charging.md) are added, since many stations have no name in OSM and are missing
  from the search index.
- **Kinds of place** ("Spielplatz", "apteka", "dentist"): `parseQuery` (`search/intent.ts`) has the
  words of the categories with an icon and a label of their own. The ~245 other kinds come from one
  generated table for web and Android, `packages/shared/src/place-kinds.json` (a chunk of its own
  here, loaded when the search field is focused; [development.md](development.md#the-kinds-of-place-the-search-knows)).
  Such a kind is known by its OSM tag, which is also its filter in the lookup. "Köln Apotheke"
  can be a pharmacy's name or a question: the client asks the geocoder for "Köln" as well, and
  offers the pharmacies there if it is a town and nothing found has exactly the name typed.
- **Routing** calls Valhalla's `/route` twice for cars: with live traffic
  (`speed_types` incl. `current`) and without, to show "X min slower due to traffic". The
  selected car route is coloured by traffic: one `trace_attributes` request per 150 km asks
  each road's live and usual speed (`edge.speeds_non_faded`: `current_flow` / `no_flow`,
  `src/directions/routeTraffic.ts`); stretches below 75 % of the usual speed are drawn
  yellow, orange or red over the route line.
- **Cut off by a closure** (web and Android): when a live closure shuts the only road of a
  village, Valhalla either finds no path or moves the trip's end, without a word, to the nearest
  road from which 50 junctions can be reached (`minimum_reachability`), perhaps kilometres away.
  So when a drive misses its start, a stop or its destination by 500 m or more, the app asks
  once more with `ignore_closures`. If that comes at least twice as near, the closure is why: the
  route goes through it and says that there is no way round, as after "no path"
  (`passesClosure`). Otherwise the route stays: the rest is a walk, and the apps say so (below). Why 500 m: of
  1,500 trips to random spots within 2 km of a real closure (2026-12-24), 167 ended 200 m or
  more away and 21 ended 500 m or more away. Those that a closure had moved by 200 to 500 m
  mostly had an open road about as near as the closed one, where the way through the closure
  would be worse. Closures of a trip planned ahead (`exclude_locations`) don't move an end:
  there the router says "no path".
- **Stops without a road** (web and Android): the router puts a stop on the nearest way within 35 km, and a ferry line counts as one. So
  6 km across Tenerife were 2,626 km by ferry while the map had no roads there. For routes, meeting points and the best order of stops the apps send
  `search_filter.exclude_ferry` with every stop, but not where someone is while on the way, nor where a detour leaves the route: that can be on
  a ferry. Detour matrices and isochrones go without it. And a start or destination outside the served countries (or far out at sea) that its route
  misses by 5 km or more (`NO_ROAD_M`) gets "no route", unless a closure is the reason: Kaliningrad was routed from a road 33 km away. In a
  served country the nearest road stays the answer at any distance: a hut, a glacier. So it does for a stop in between, with the note about
  its last metres below, and for a round trip's points, which can be at sea.
- **The last metres** (web and Android): the router ends a trip on the nearest way it may use. Where
  that leaves 200 m or more (`MISSED_STOP_M`) to the start, a stop or the destination, the
  directions say how far, and that the time doesn't include it, and the map dots the rest in a
  straight line, also during navigation and on Android Auto (`missedStops`). When the gap is
  at the destination, guidance ends at the last routable point. The screen and voice say how
  far away the destination is, and the apps skip the rating question. A round trip's points
  are left out: they are points on a circle, any way near them will do.
- When building the graph, [walking access](data-sources/walking-access.md) on German farm and
  forest paths is inferred even on unmarked tracks, subject to mapped restrictions.
- **Walking directions** favour footways, sidewalks and tracks over walking along a road
  (the wheelchair profile keeps its own defaults). Where that isn't enough, both clients look at
  the roads of each walk they get (`trace_attributes`, `busyRoads` in `valhalla.ts`) for
  stretches of at least 40 m along a trunk, primary or secondary road without a mapped
  sidewalk. They then ask once more with the middle of up to 20 of them excluded, and show that
  way if it has none left and fits the usual alternative time limit, otherwise an alternative
  that does, otherwise the original: there may be no other way to a stop. With more than 60 stretches they
  don't ask (0 of 11 such walks of 8 to 25 km got a way round). Alternatives take no
  more such stretches than the route shown. A check without an answer costs no route, but the
  web doesn't keep that walk for a return to its tab. Not checked: time estimates (mode tabs,
  place cards), walks over 40 km in straight lines between their stops, and a wheelchair's way round steps.
  Measured on 144 walks of 1.5 and 5 km around 36 small towns in DE, NL, BE, LU, AT and CH
  (2026-12-22): 34 km along such roads instead of 87, and 85 walks a median 38 s longer.
  Roads with a limit of 50 or less don't count: 4 to 41 % of their length has a mapped
  sidewalk, depending on the class, so a missing tag says little there; above 50 it is 0 to 3 %.
  With tertiary roads too, 80 instead of 52 walks asked for a way round, for 7 more that got one.
  The check costs one round trip before the first route shows (1 to 2 kB compressed; the road
  labels then need no request of their own) and on average 3 requests more per walk, most of them for alternatives.
- **Route alternatives** for cars are mostly our own (`engine/crates/owm-core/src/alternatives.rs`, for both apps).
  Valhalla answers a request with `date_time` (needed for live traffic) with its
  time-dependent one-way A*, which computes no alternates below `max_timedep_distance`
  (500 km); and where it does (bidirectional A*), it only finds ways through the spots where
  its two searches meet and drops one that shares more than 60–75 % of the best: Geisingen →
  Reutlingen over the Holzelfinger instead of the Honauer Steige never comes up, whatever the
  limits (tried with a patched Valhalla, 2026-12-04). So when the router gives one route, the
  app asks again after showing it, up to three times in parallel, each with one spot of
  the best route in `exclude_locations` (around the middle, a third and two thirds in; off the
  motorway and away from junctions where it can), and adds the answers that are a real choice:
  at most 25 % (or 2 min) slower, 15 % of their length (1–10 km) on roads of their own next
  to every listed route, and no stretch apart from the best route taking more than twice the
  time of the stretch it replaces (no loop round the spot). Not while navigating, nor for a
  planned trip that avoids its scheduled closures (they are only looked up along the best
  route). Bike and walking routes are asked without `date_time`, so Valhalla gives its own
  alternates where its searches find them (about half of the test trips); when it gives one
  route, the app asks with the same spots (kept nearer the ends and junctions) and with the
  trip weighed another way, two requests more: by bike along main roads (`use_roads` 1:
  Berlin → Potsdam "via B1", Google's other route) and on quiet ways (`use_roads` 0), on foot
  with a stronger preference for footpaths or sidewalks (`reweighed`). The same rules pick, on a finer scale: by
  bike at least 500 m of road of its own, on foot a fifth of the walk (300 m to 2 km).
  `use_hills` 0 changed no test trip. The answers are unnamed alternatives with "via"
  labels, as Google shows them, not "quietest" or "flattest": nothing checks that one is. In a
  wheelchair an answer over steps or an escalator is dropped, and none are asked when the
  best route keeps steps it couldn't go round or needs a [path beside them](accessibility.md#wheelchair-routes-what-they-check-and-what-they-dont)
  at the start or destination. Over 40 km these searches take seconds each:
  the app then marks them, like the Bike and Walk tabs' times, as something nobody waits for,
  and the gateway queues them so that other people's routes pass
  ([hosting.md](hosting.md#router-queue)). For driving, the web app, Android and Android
  Auto mark the fastest and shortest routes shown. The fastest is preselected using the
  final estimates, including the driver's motorway speed. Ties use the other measure,
  then router order. If the motorway speed adjustment failed on any stretch of a shown
  route, the first route stays selected and none is marked fastest. Distance alone decides
  the shortest route, with ties in router order. The list keeps the router's order. Its first
  route is compared with the best route without traffic. Selecting an alternative times its own
  roads without traffic (`trace_route`) once per preview. For the fastest alternative the
  apps use the quicker of the two times, so a detour around a jam counts too. For any
  other alternative they use only its own time, so a longer drive by itself adds no
  traffic delay. A later update to the road labels leaves the driver's choice alone.
  `node apps/web/scripts/alternatives-compare.ts [--mode=bicycle|pedestrian]` shows both on
  a few trips.
- **Stays at the stops** (`src/directions/visits.ts`, `StopTimes.tsx`): a stop can say how long
  the trip stays, when it leaves at the earliest and when it has to be there. That is `visit` on
  the place in the list of stops, so it moves with the stop, and it goes into links as
  `stay=1-45&after=1-…Z&by=2-…Z` (the stop's index in `dir`; older versions ignore them).
  `tripTimes` works out arrival and departure at every stop from the time of each leg, on the
  device. A trip with "arrive by" leaves early enough for the stays and for the stops'
  own times.
  - **One request still plans the whole drive.** Valhalla takes `waiting` (seconds) per location
    and moves the next leg's clock by it, forwards and, for "arrive by", backwards. So each leg
    gets the usual traffic and time restrictions of its own departure, and live speeds fade
    out within an hour (`LIVE_SPEED_FADE`). Live closures don't fade: the router avoids one of
    now also on a leg that starts hours later.
  - A stay costs no request more than the trip without it. A time on the clock ("leave after", or
    "be there by" on an "arrive by" trip) does, once: the wait depends on when the car gets
    there, so a short request (`directions_type: none`) asks for the legs' times first. Changing
    a time of the same trip takes them from the last answer. A reroute doesn't ask for them.
  - Bike and walking routes don't depend on the clock: no request at all.
  - Warnings: too late for a time, and a place that is closed on arrival or closes during the
    stay. Only places picked in the search have opening hours, a shared link's stops are bare
    coordinates.
  - For planned roadworks and closures both apps ask for all reports along the route. They
    check the schedule against the time the car passes the reported point or stretch. Each
    leg runs from departure after the stay to arrival at the next stop. Within it the apps
    estimate passage by distance, since the first route summary has no turn times. Each
    detour gets its own timetable and check.
  - While driving, the arrival time has the stays ahead in it, and so does the check for a faster
    way, on both routes it compares: a jam behind a long stay is gone by then. A stop reached
    counts as done.
  - "Optimise stop order" isn't offered with a time on the clock: it knows only distances.
- **The other tabs' times** come from a search of their own per tab, normally without the turns
  (`directions_type: none`, 1–5 kB). Each leg still has its line. If the route misses the start,
  a requested stop or the destination by at least 200 m, the tab says "Part way". Opening it
  shows the route's duration and the distance to the missed stop. The comparison then uses the
  full route. With the car tab open, a bike trip of 20 km or more (straight line) is asked for
  in full instead, exactly as the Bike tab asks when it opens: the router
  takes 0.3 s to a few seconds for it, and opening the tab then uses that answer, or joins the search while
  it runs (`sharedSearch.ts`, `fetchModeDuration`). A search over 40 km may still be queued at
  the gateway, so the opened tab then also asks without queueing, takes the first answer and
  cancels the other search (`openTabRide`). The answer stays as long as the tab shows
  its time, also when the car's options or the departure change: neither the time nor live
  traffic and closures change a ride. It is gone after a refresh or a change to the stops, and a
  change to the bike's options asks for time and route anew. Not for nearer trips (the search
  takes about 0.1 s, and the larger answer would cost every trip across town data), not on foot
  (with alternatives the search takes up to four times as long, and the tab's time with it),
  not when it would start while a walk or a train connection is shown (the larger answer could
  arrive before theirs on a slow connection), and not when the browser saves data or says the
  connection is slow (the tab's time would come a second later). A search that is already
  running goes on when another tab opens: starting over would delay the time by what it has
  done so far. A time found while a walk or train was shown isn't asked for again in full
  under the car tab: that would be a second search on every such trip.
- **A far ride or walk gets more time.** A bike or walking search over 100 km in a straight
  line may take 45 s instead of the 15 s other routes have: the opened route, a tab's or place
  card's time and the extra alternatives alike (`routeTimeoutMs` in `valhalla.ts`; Android marks the
  request with `SlowSearch`, and `OkHttpApi` sends it with that deadline for the call and for
  the read, whose 10 s ended every route that took longer). Alone on openwebmap.org a ride of
  300 km needed 13 to 16 s before the router had lower bounds for bikes ([ADR 0023](decisions/0023-lower-bounds-for-long-routes.md)), and longer while others search (`hosting.md`,
  "Speed of the cores"), so 15 s ended it with "Try again" or left the Bike tab without its
  time. Nearer trips and all car routes keep 15 s, so a lost connection shows as soon as ever.
  Only what nobody waits for (a tab's time, an extra alternative) gets 45 s from 40 km on, because
  it may queue at the gateway first. A ride beyond 300 km (the limit is 450) is only asked for by
  the opened Bike tab: the tab shows no time before, and there are no extra alternatives. Android marks that with `BackgroundSearch` instead, and sends
  it in slots of its own, so that it can't keep the opened ride waiting on the phone either.
- **Bikes on mountain paths.** Valhalla can send even a city bike along a ladder. For the
  selected ride, both apps use the same `trace_attributes` answer as the surface chart to warn
  beside Start about paths graded for mountain or alpine hiking (`sac_scale` T2–T6), however
  short. The warning gives the hardest grade and the chart shows the distances. The hiking
  grade says nothing about bicycle access, so the route stays available. A missing grade or
  an unanswered trace leaves the difficulty unknown. Android checks a ride found offline
  against the download that routed it. A ride through numbered junctions can span several
  downloads. Without a common graph for the whole line its difficulty stays unknown.
- **Bikes and ferries** (`infra/valhalla/bicycle-ferry.patch`): Valhalla makes a second on the road 2 to 3.3
  times as dear for a bike, for its stress and climbs, but not one at sea. So a ride went by ferry even where the
  road is shorter and faster (Bastia → Ajaccio: 519 km in 831 min instead of 150 km in 552). When a ride takes
  a ferry, our router now searches again with ferries 2.5 times as dear, and takes that route if it is faster.
  So no crossing gets lost that is needed or saves time, and other rides cost nothing more.
  - Compared on 2026-12-28 on the graph of 51 countries: 484 trips between coasts, lakes and rivers with each of the four
    bikes, 1,460 of 1,936 rides by ferry. 459 got faster, none slower. Rides that are longer and slower than one that avoids ferries: 21
    instead of 282, the worst round the Gironde (La Rochelle → Bordeaux, 99 min). A ride by ferry with alternatives takes
    0.6 s to compute instead of 0.3 (slowest 5 %: 2.9 s instead of 1.2, one GitHub runner).
  - The second search looks for one route only: with alternatives Valhalla stops a number of roads after the first route it finds, and
    that wasn't the best one for Bastia → Ajaccio. The apps then look for alternatives themselves, as whenever the router gives one route.
  - The request can't do it. `use_ferry` below 0.5 also adds up to six hours per boarding: at 0.45
    Amsterdam Centraal → Noord went round by 12.6 km instead of 3, and Bastia → Ajaccio still by sea. Dearer ferries in the
    only search made 62 of 1,936 rides longer in km and in time (Enkhuizen → Stavoren lost its ferry).
  - The time doesn't know when a ferry runs or how long one waits for it. A ferry that is a little faster stays,
    even if the road is much shorter (Genova → Livorno on a city bike).
- **Public transport** (`src/transit`) is a fourth travel mode: `motis.ts` calls MOTIS'
  `/plan` and `/stoptimes` (typed against a hand-written subset of its OpenAPI) and converts
  the responses into the app's own model; `TransitPanel` shows itineraries (lines in their
  GTFS colours, platforms, realtime delays), `TransitLayer` draws the selected one, and place
  cards of stations show the next departures or arrivals (`Departures.tsx`,
  [Stop boards](data-sources/transit.md#stop-boards)).
- **Traffic overlay** fetches `/v1/flow/speeds` and `/v1/events` for the visible bbox every
  60 s. The road shapes (`/v1/flow/shapes`, most of the bytes) are fetched once per view and
  kept, as encoded polylines (`format=polyline`, a third of GeoJSON's gzipped size); speeds
  refer to them by numeric id. Events come brief (`brief=1`: kind, flags, a line thinned
  for the zoom, no texts); a popup loads the one clicked (`/v1/events/:id`). All carry
  body-hash ETags, so unchanged data is a 304. Flow requests are snapped to a grid
  (`src/traffic/grid.ts`), so people looking at the same city ask for the same views, which
  the traffic service answers from memory until a poll changes them. A road has its colour
  for as long as the map draws it: the service sends the road classes the basemap has at that
  zoom (`maxRoadClassRankFor` in `apps/traffic/src/server.ts`: motorways at any zoom, side
  streets from 12), and the map keeps even sub-pixel stretches. "Traffic on this route" and the schedule of a
  trip planned ahead ask `/v1/events/along?line=<polyline>` for the events near the route
  only, not its bounding box. The Android app's navigation also asks `closing=1` (only the
  closures the router applies, up to 5 km around): its own router avoids those offline.
- **Area card** (`src/ui/AreaCard.tsx`, on the start screen from zoom 9): the town in view,
  the weather now with official warnings, and how the traffic is. It asks only after the map
  has settled, each part on its own grid (`src/ui/area.ts`): the name per ~2 km cell (one
  reverse geocode, kept in memory), the forecast per ~1 km (0.1° for a state), warnings at
  the centre (to ~100 m; only under a town's name, not a state's), and the traffic counts
  (`/v1/summary`, a few hundred bytes) per half map tile. How busy it is comes from the
  measured speeds that speak for the place in the middle: those of a feed of its own country,
  within 10 km of the centre or in the middle half of a wider view (`flowAtCenter`,
  `flowAt`). Aachen with Dutch motorways in view isn't measured, nor is Liège with Antwerp
  at the edge. Where no speeds are measured (most of Germany, Wallonia) it says so and shows
  only the reports; a tap opens the traffic panel with the jams, accidents and closures in
  view.
- **Navigation** (`src/nav`) snaps GPS fixes to the route, announces maneuvers with the Web
  Speech API (Valhalla provides the verbal instructions), reroutes after 3 off-route fixes,
  and keeps the screen awake with the Wake Lock API. A matched track (GPX, junction trip
  or Stage) keeps its path on both web and Android. Its two pins alone would lose the path.
  Off the track, guidance asks the user to rejoin it on the map and resumes turns on return.
  Traffic reports still apply, but automatic route changes for traffic skip matched tracks.
  By car it uses live traffic while
  driving (`src/nav/traffic.ts`): the traffic reports on the route are looked up again every
  2 minutes, the next one ahead (within 30 km) is shown and announced once at 2 km (not over a
  turn instruction); every 3 minutes one `/route` from the current position (live traffic, no
  alternatives) is compared with the rest of the route, and a way that is clearly faster
  (≥ 3 min and ≥ 10 % of the remaining time, beyond what an alternative the driver chose
  cost, and not ≥ 90 % the same roads) replaces it with a spoken notice; no tap needed.
  While both still go over the same road, the notice has a button back to the old route
  (`src/nav/oldRoute.ts`, docs/android.md).
  With a closure ahead (not one we are in) any route that doesn't run along it is taken,
  also in the last 5 km; for an open bridge (a point) that means not passing the spot where
  the current route comes closest to it, so the router, which knows the closed edges, tells
  the bridge's own carriageway from a road beside it. Open bridges are shown and announced
  as ahead only within 12 m of the route. The voice says "the road is closed" only for a closed
  carriageway the route drives along (`isClosedRoad`), once for all records of it; a slip road, a
  bridge, a suspended ferry or an advisory closure keeps the general sentence with its title. The
  route colours are refreshed every 2 minutes too.
  Only voices the browser marks as local speak (`src/nav/voice.ts`), and Firefox's Speech
  Dispatcher voices on Linux, which it wrongly marks as not local: an online voice would
  send street names to its maker. (Someone who sets up an online module in Speech Dispatcher
  sends them there; no browser tells a page.) Settings → Guidance voice picks and tests one per language;
  without one, also when the browser lists no voices, the banner says there is none.
- **Trip tools** (`src/trip`): round trips (three generated stops on a circle), a meeting
  point (search candidates around the middle, ranked with one `sources_to_targets` matrix),
  bike and walking trips by junction numbers (`data-sources/map-layers.md`) and following a
  GPX track. When the matrix has no meeting place everyone can drive to, both apps check
  up to three missing drives with direct routes. A place needs a journey for everyone,
  each starting and ending less than 200 m from its pins.
  “Original GPX track” draws each recorded segment as a separate line in file order,
  including overlaps. The distance sums those lines and excludes gaps. Viewing the file is local
  and has no routing distance limit.
  Only when the user asks for directions does the app match a track to roads (`trace_route`).
  Some planners write a journey as several named tracks, out of order. For directions the app
  follows their recorded direction and joins them when they form one chain within
  195 km. Ends can be up to 100 m apart. Where tracks share a stretch before a fork, three
  consecutive matching points in the second half of a section can identify the continuation.
  For separate tracks, ambiguous connections or a chain too long to follow, the user picks a
  section by name and distance. Routes are offered when there are no usable tracks.
  Valhalla splits a trace where two points are over 2 km apart. To fit a long track
  into 1,500 points, both apps keep the last point before each kilometre would be exceeded
  and sample the rest at regular intervals. This preserves the ends of sparse stretches
  without adding points across holes in the recording.
  Later parts of a split trace arrive in `alternates`. Both apps ask for a route across
  up to four gaps of at most 2 km each. A link may be at most 5 km long and must meet both
  matched ends within 20 m. A longer step in the file can be a single straight road, so
  between 2 and 5 km the router must reproduce the same step. It can round the ends
  within 1 m or repeat them in order. The apps refuse partial trips if any step over
  2 km is missing (including a skipped point between two such steps), any link fails
  or the match misses either end of the track by 200 m or more.
  Trips planned ahead list and optionally avoid scheduled closures (`/v1/events/along`, Valhalla `exclude_locations`).
- **Offline** (`public/sw.js`, `src/offline`): a service worker keeps the app shell and
  answers basemap range requests from areas saved in the Cache API (one cache per area; a
  range is stored as a 200 under a URL containing it). Live data is never cached.
  When offline or the geocoder fails, name search (`search.ts`) reads town and POI labels
  directly from each saved view's cache. The first search reads zoom 14 (or a lower zoom for
  wide or less detailed views). It also reads zoom 15 when saved and both levels together
  cover at most 128 tiles, since each level has names the other lacks. Later searches reuse
  those labels in memory. This also works for existing saves. The web app saves views
  manually, without Android's automatic route downloads or local router.
  Areas saved months apart can hold different versions of the archive, whose byte ranges don't
  fit together: the worker answers with one version, and the map reads a tile that version
  lacks from another one, with that version's own index (`savedTiles.ts`).
  Manual saves default to Wi-Fi only. The browser has to report Wi-Fi without Data Saver
  or a metered flag. When it cannot identify Wi-Fi, Settings lets the user allow any
  connection. A change that disallows the download pauses the save.
  Browsers cannot pin requests to Wi-Fi or reliably identify metered hotspots.
  A save survives closing the page (`unfinished.ts`): what is there stays in the cache, and the
  next visit goes on by itself, like after a lost connection. On connections the browser calls mobile,
  metered or data saving it waits for a tap on Continue. Settings says how much is missing. First
  it reads both archives' headers from the server. If an archive has another ETag than the
  interrupted save, all its pieces are deleted and downloaded anew, so two versions of the map
  never mix. Otherwise each piece's length and ETag are checked, and only missing or damaged ones are
  downloaded. The cache is called `owm-area-update-…`, which the map and the service worker leave
  alone until its `/__owm/complete` mark is there. A Web Lock lets one tab download, the others
  show its progress and take over when it closes. Cancel, or a full disk, deletes the cache.
  (Chromium writes localStorage to the disk after some seconds. A save that a crash made it forget
  before that is deleted when Settings opens.)
  Nothing downloads while the page is closed. Only Chromium has Background Fetch, wants to remove it
  ([intent](https://groups.google.com/a/chromium.org/g/blink-dev/c/CpXXaJh5Rq8), November 2025),
  and a site can't keep it off mobile data. An interrupted automatic update isn't resumed: it
  starts over, and the old map stays usable meanwhile.
  A connection can also be up but stuck. With a saved area, the page and the header of an
  archive wait one second for the server, together, then the saved ones open. The requests
  go on: a late page is cached for the next visit, and a map that turns out to be newer
  (another ETag) replaces the saved one on screen (`savedMap.ts`, which also checks for the
  server while a saved map is shown and says so). Ranges after the header come from an area
  with the same ETag, also on a good connection: they are the same bytes. If a tile still
  hasn't arrived after a second, the map looks for a whole tile in the saved areas too.
  A miss leaves the live request running. After using another area's tile the map reopens
  the archive on recovery even if the server still has the same header. To avoid restarting
  the same slow downloads every ten seconds, requests started in the first ten seconds
  after a swap try saved tiles only on failure. Later requests get the one-second fallback again.
  A street label can need characters missing from both the download and the fonts seen so far.
  MapLibre waits for those characters before it draws the whole tile. Over a saved area and in
  its preview, a font request that takes over a second fails so MapLibre draws the characters
  with local fonts. Even if the connection recovers, MapLibre can keep using those fonts until
  the page is reloaded. This deadline applies only to drawing. Saves and updates keep their own rules.
  Automatic updates have their own consent and network rule. With them enabled, a visible
  tab checks both archives' ETags daily. It skips known mobile, metered and data-saver connections. If the browser can't identify
  the network, the opt-in warns about mobile data before allowing updates on unknown networks.
  An update needs estimated browser quota for the changed areas plus 200 MiB. A Web Lock
  keeps two tabs from refreshing at once. The new caches replace the saved set together
  so that neighbouring areas don't show different versions. If the tab closes, becomes hidden
  or detects a loss of connectivity, it can retry after an hour. Other failures and manual
  cancellation wait for the next daily check. Saving or deleting an area doesn't stop a running
  update. The caches a killed tab leaves behind go when the app next opens online, also with
  updates switched off or no area left.
- **Live location** (`src/live`): positions are AES-GCM-encrypted in the browser; the key
  only travels in the link's fragment, the places service relays ciphertext (ADR 0009).
  Saved places move between devices in a link fragment, without a server. Saved places can
  be home, work or have a label of the user's own (one tap to directions from the home
  screen), carry a note and be on several lists; export, import and transfer keep these.
- **Lists of saved places** (`src/place/lists.ts`, `core/model/Lists.kt`): a list is its name
  and nothing else. It exists as long as a place carries the name, so there is no second
  record that could disagree with the places, and files, links and older versions need nothing
  new to know about it. Its icon is the emoji its name begins with ("🏖️ Holiday"). A place has
  its first list in `list`, which is all that the versions before December 2026 read, and any
  further ones in `moreLists`; `ownLabel` is the user's own label, instead of `label` (home or
  work). Data from before needs no conversion. An older version that changes a place on several
  lists changes only the first. The GeoJSON file and the transfer link carry all four fields.
  A shared list carries only its own name: never the places' other lists or labels.
  Importing (`mergePlaces`) finds a list by its words, whatever the case or a missing emoji
  (`listNamed`), and puts places that are saved already on the imported lists too.
- **Importing places** (`src/importer`): Settings → "Import places" reads a Google Takeout ZIP or
  its files, KML/KMZ, GPX, GeoJSON and CSV, in the browser. `readFiles.ts` looks at the content,
  not the file's name, limits what a file may unpack to (20 MB each, 100 MB in all, which stops a
  ZIP bomb while it unpacks; 10,000 places) and gives each file to its format's reader.
  When the user picks a single GPX with tracks or routes and no places, the map shows
  the original lines as in Trip tools. Only asking for directions sends a track to the router.
  A GPX with waypoints goes to the places review as usual. Everything in a file is text to
  show, HTML in a description included. Nothing is saved before the review
  (`ImportDialog.tsx`), which sorts the places into three groups:
  - *ready*: the file has the coordinates;
  - *only roughly known*: Takeout's lists have no coordinates, only a link with Google's id
    of the place, and the first half of that id is a map cell (S2) near it. For famous sights we
    measured 6 m to 3.4 km from the cell to the place, so it is a hint for a search, never a
    position: these are imported only if the user ticks them;
  - *without a position*: not imported, but listed by name.

  "Look up positions" asks our own search for the last two, after saying what is sent
  (`locate.ts`): the name near the hint, or the house of the address. A place counts as found only
  if nothing else of that name could be meant: not one of several branches, and not a quarter,
  which often shares its name with the sight in it (the Sagrada Família). Places with exact coordinates are not looked up at
  the import. The card of one asks the search when it is opened, and has the opening hours and
  the rest then. Our own GPX export keeps what GPX has no field for (further lists, home and
  work, the OSM id) in `<extensions>` as `owm:` elements, and the first list in `<type>`, where
  other apps look for it.
- **Saved places on the map** (`src/place/SavedLayer.tsx`, `savedOnMap.ts`; `MapController`,
  `core/model/SavedOnMap.kt`): from zoom 10 on, each as a disc with the emoji of the user's
  label or of its first list that is switched on, with its name from zoom 13. They are a
  symbol layer of our own over the basemap: its labels make room, and where two of the user's
  places overlap the first is drawn. An open list is seen from any zoom, with all of its
  places. No sprite has every emoji, so the app draws the ones it needs into images. The
  lists that are switched off are remembered by name on the device (`hidden-lists`,
  `Places.hiddenLists`), apart from the places: no file or link carries that. While navigating
  no saved place is shown.
- **Saved places are never dropped** (`src/place/savedStore.ts`, `core/model/Saved.kt`): at most
  3,000, and a full list or a full storage refuses the new one and says so. On the web they are
  one JSON array in `localStorage`, not in IndexedDB: writing 5,000 places took as long in both
  (50 to 90 ms), a write to `localStorage` says at once whether it worked, and older versions
  of the app read it too. 3,000 with all their tags (about 600 characters each) fit into the
  5 MiB of every browser; WebKit counts two bytes a character once one isn't Latin. The first saved
  place asks for persistent storage. WebKit deletes a site's storage after
  [7 days without a tap on it](https://webkit.org/tracking-prevention/), but not that of an app
  on the home screen (which starts empty, apart from Safari's): there the app offers a backup
  file. A transfer link carries about 1,000 places, a shared list 200: more go by file.
- **Link previews**: a shared place link (`/?place=…&name=…`) shows the place's name, address
  and a map in messengers like other map apps' links do. The app is a single page that sets
  its title only when it runs, and link-preview fetchers don't run it, so the gateway sends
  them (by User-Agent: WhatsApp, Signal, Telegram, iMessage, Slack, Discord, …;
  `@linkPreview` in the Caddyfile) to the places service instead: a small page with Open
  Graph tags, the address from our geocoder's `/reverse`, and a map image it draws itself
  from the basemap tiles in the light style's colours, with the app's pin, the name in the
  map's font and the OpenStreetMap credit (`apps/places/src/preview`: 1200 × 630, a palette
  PNG of 50–160 kB). Drawing and compressing a map takes hundreds of milliseconds, so one
  worker does it off the event loop that answers other places requests. Two drawings can
  overlap tile reads, 16 more can wait, and requests for the same image share one drawing.
  The worker exits after a minute idle. The service keeps the last 64 images keyed by the
  basemap file and the view. People and search engines get the app as before.
- **Languages**: English, German, Dutch, French, Turkish and Arabic, and seven that may miss a
  text ([i18n.md](i18n.md#languages-that-may-miss-texts)) (`src/lib/i18n.ts`, one
  JSON file per language in `src/lib/locales/`, loaded
  at startup; right-to-left layout for Arabic). Map labels, search, Valhalla's instructions
  and the voice follow the UI language where they have it ([i18n.md](i18n.md)).
- **Other apps** (`src/lib/incoming.ts`, `public/manifest.webmanifest`): the installed app is
  a share target (a shared Google/Apple/OSM link or coordinates open the place, a link of the
  app opens as that link, other text is searched), handles `geo:` links (`/?geo=`), and has
  shortcuts to directions and traffic. The service worker moves a share from the query into
  the fragment without a request: a shared private link's fragment (a live location's key)
  must not reach the server. An explicit Google Maps directions link (`/maps/dir/?api=1&…`)
  can also be pasted into search on desktop or mobile. Both entry points read the stops
  and travel mode locally. Each named stop goes through the usual place picker. The link
  itself is never fetched or sent to search, even if it is too short to identify a trip.
- **Embeddable map** (`/embed`: `embed.html`, `src/embed/`, [ADR 0016](decisions/0016-embeddable-map.md)):
  a page of its own for other websites' `<iframe>`s, with the app's link parameters (a place,
  or a trip with its line in `shape`) and a "View larger map" link. MapLibre and the style
  only, no React, nothing stored, no service worker; the only page the gateway lets be framed.
  The place card and the route actions have an "Embed" button with the snippet.
- **Rendering on the CPU** (`src/map/renderer.ts`): when WebGL runs in software, or with
  "Map detail: light", the style skips polygon antialiasing, small land use below zoom 11,
  extruded buildings and high-DPI. `pnpm --filter @openwebmap/web perf` measures frame
  times in a real Firefox-engine browser.

### Android app (`apps/android`)

A second client of the same gateway, for what a browser can't do: navigation that goes on
with the screen off, and Android Auto. Kotlin, Compose, MapLibre Native, no Google Play
Services. Its `core/` package is a port of the web app's search, routing, traffic and
navigation modules (same requests, same rules, the web tests ported with them); the map style
and the icons are exported from the web app's sources. One navigation session serves the
phone UI and the car screen. Offline regions bring their map, routing tiles (Valhalla runs on
the phone) and a region search index, which a Kotlin port of the geocoder's search answers
([ADR 0014](decisions/0014-offline-search.md)). See [android.md](android.md) and
[ADR 0013](decisions/0013-native-android-app.md).

### Traffic service (`apps/traffic`)

A small Node process, designed to run as a **single instance per routing graph**.

1. **Sources** (`src/sources/*`) poll their feeds on their own schedules and convert them
   to the shared model (`TrafficEvent`, `FlowSegment`). Parsers are pure and unit-tested.
2. **Matcher** (`src/matcher.ts`) map-matches each location (line or point) with Valhalla's
   `trace_attributes` and caches the result (edge GraphIds + shape) in SQLite. Implausible
   matches are rejected: shorter than 0.6× or longer than 1.6× the expected length.
3. **State** (`src/state.ts`) keeps the latest snapshot of every source; stale snapshots
   expire after 4 missed polls.
   Long loops of a poll (XML, 65,000 cached matches) let requests in every ~10 ms
   (`src/turns.ts`).
4. **Live traffic writer** (`src/live-traffic.ts`) runs in a thread of its own
   (`src/live-thread.ts` starts `src/live-worker.ts`): each write works on all live edges at
   once, which held up every request for 0.4 to 1 s, and for 3 to 10 s after a start. The
   thread keeps the sources' speeds (typed columns, `src/edge-speeds.ts`), merges them
   (closures win, otherwise the slowest speed) and writes only changed slots into
   `traffic.tar` via `packages/valhalla-traffic`. If it dies, the process ends and is started
   again. It writes the **shortcut edges** too:
   Valhalla's bidirectional A* (car routes over `max_timedep_distance`, 500 km) and its
   matrix route over shortcuts, which stand for a chain of regular edges on levels 0 and 1,
   and read only the shortcut's own slot. A shortcut is closed when one of its edges is,
   otherwise it gets the speed that keeps the travel time of its edges (live speed where
   there is one, the edge's default speed elsewhere). Which edges a shortcut stands for comes
   from Valhalla's tile extract (`ShortcutIndex`, a port of Valhalla's shortcut recovery that
   reads the frozen tile format). It is looked up per edge, the first time the edge has live
   data: a walk back along its road to where the shortcut over it begins (as Valhalla's
   `GetShortcut`), then that shortcut's recovery. So it costs what the feeds cover, not what
   the graph has: ~15 MB for the ~120 k edges with live data in DE+NL+BE+LU (a full index of
   all 724 k shortcuts over 6.7 M edges was 56 MB and 10–20 s at every start, and would grow
   with every country). The first write after a start looks up all edges (2 to 5 s);
   later writes only new ones. If the index and `traffic.tar` disagree on a tile's edge count,
   even regular edges are unsafe to write. The writer clears them and waits for a matching pair.
   On startup the writer resets what a crashed predecessor left in the archive. It reads only
   the tiles that may hold speeds: a tile's `last_update` is set before its first speed and
   cleared (with a mark in the header's unused `spare2`) once all its slots are 0 again, at
   the reset and at a clean shutdown. Valhalla reads neither field. A fresh archive is read
   whole once.
5. **HTTP API** (`src/server.ts`, Hono): `/v1/events` (`brief=1`, `at=`), `/v1/events/along`,
   `/v1/events/:id`, `/v1/summary` (counts in a view, for the area card), `/v1/flow/shapes`,
   `/v1/flow/speeds`, `/v1/sources`, `/health`. The two
   flow answers are kept per view, compressed, until a poll changes the data
   (`src/response-cache.ts`, about 24 MB of finished answers): a view over the Randstad
   costs 90–120 ms of the one thread to build (shapes) and under 1 ms from there on, a 304
   included. After a start it takes until the first polls are over (~45 s, longer with a new
   routing graph, when everything is matched again) before the service knows what is on the
   roads. Until then the views of a feed's country are a 503, not an empty
   or partial answer, which the apps would take for all there is. A feed whose first poll fails
   doesn't count as loading any more. Places and transit answer `/v1/sources` in the same shape
   for their feeds; the monitor reads all three and reports a feed that is too old
   ([hosting.md](hosting.md#feeds-that-are-too-old)).

### Feed archive (`apps/archive`)

Records what the feeds say, for weekly patterns ([ADR 0031](decisions/0031-feed-archive.md),
[format and licences](data-sources/archive.md)). A small Node process that nothing depends on: every 5 minutes it asks the
traffic service for all speeds and reports, every 2 minutes the transit service for the realtime feeds, and appends the
differences to files in `data/archive`.

### Routing: Valhalla

Chosen because it supports **live traffic without restarts**: `mjolnir.traffic_extract`
points at `traffic.tar`, a tar with one 8-byte `TrafficSpeed` slot per directed edge, which
`valhalla_service` memory-maps. Writing a slot changes routing immediately. See
[ADR 0002](decisions/0002-valhalla-for-routing.md).

Before forwarding a `/api/route/route` request, the gateway asks the traffic service
`GET /routing-traffic` without the route or client headers. It passes on
`X-Owm-Traffic-Missing`, the comma-separated country codes (lower case) of feeds that
are still polling or whose snapshot has yet to reach the **last completed write**
on this graph. A successful empty poll counts. As for the map, a failed first poll
or an expired snapshot leaves that feed unavailable without holding up its country.
`none` means loading is over, without any guarantee of coverage on a particular road.
`*` means the writer is unavailable or has no usable write yet, including during a reset.
Routing still works. For live drives the apps keep a warning on the affected routes,
even if the feeds recover while the directions are open. Only a fresh route can use
closures that arrived later. An older gateway without the header keeps its old behaviour.

### Public transport: MOTIS 2

Self-hosted [MOTIS](https://github.com/motis-project/motis) with the key-free GTFS feeds of
DE (DELFI), NL (OpenOV), LU (ATP) and CH + LI (opentransportdata.swiss) and their GTFS-RT
feeds, which MOTIS reads every minute
from the transit service: it fetches them from the publishers one at a time, keeps the last
good copy and so avoids OpenOV's rate limit (`src/realtime.ts`). MOTIS has no street graph of its own: **the transit service (`apps/transit`)**
serves plans in MOTIS' format, computes the walks to and from the stops (one Valhalla
shortest-path tree per side, `/expansion`) and the shared bikes, scooters and cars (it asks
their GBFS feeds while somebody plans near them, `src/gbfs/`), and gives MOTIS the times to the stops as offsets (`POST
/api/v6/plan`). See [ADR 0007](decisions/0007-motis-for-public-transport.md),
[ADR 0012](decisions/0012-transit-street-legs-via-valhalla.md) and
[data-sources/transit.md](data-sources/transit.md#streets).

- `src/departures.ts` removes duplicate DELFI trains from station boards for web and Android.
- `src/plan.ts`: the plan endpoint (parameters, offsets, MOTIS call, legs back in).
- `src/access.ts`, `src/tree.ts`: walking trees, placing stops on them, paths.
- `src/rental.ts`: walk → vehicle → ride → return → walk, start side, destination side,
  whole trip.
- `src/gbfs/`: GBFS v1–v3 parsers, poller (a worker thread), store with spatial queries and
  geofencing. It keeps every system compressed and builds those a plan comes near
  ([memory](data-sources/transit.md#bike-and-scooter-sharing-gbfs)).

### Geocoding (`apps/geocoder`)

Our own geocoder (ADR 0011) with Photon's HTTP API (`/api`, `/reverse`, `/status`, plus our
`/inside`: the
parameters and GeoJSON properties the web app uses, incl. `osm_tag` filters, `lang`,
`zoom`/`location_bias_scale`, `bbox`, `layer`). Photon stays available as the compose profile
`photon`; the gateway uses it only when the geocoder is down.

The ranking, how a query is read and Photon's JSON are in `engine/crates/owm-search`, without
files, threads or a clock. It asks an index through the trait `Index` (`src/index.rs`):
`apps/geocoder/src/index.rs` answers with tantivy.

**Index** (`scripts/data/import-geocoder.sh` → `data/geocoder/index`), built from the same
GraphHopper/Nominatim dumps Photon imports, so names, the address hierarchy and importance
are Nominatim's:

- Importance is Nominatim's Wikipedia importance (how many articles link to the place's
  article). Its table only holds Wikidata items of some kinds of place, so landmarks of other
  kinds have none (the Atomium, Berlin's Museumsinsel, the Völkerschlachtdenkmal: 0.0001, below
  a Stolperstein's). A place with a Wikidata or Wikipedia link, no importance and at least 4
  name translations (`name:xx` keys, regional variants included) gets 0.3, with 6 or more 0.4: about the lower quartile of
  linked places that have an importance and that many translations (medians 0.37 and 0.47).
  A link alone isn't enough: most linked places without importance are memorials whose
  Wikidata item has no article (and no translations). About 230 places in DE/NL/BE/LU.

- Named places, streets and postcodes are documents of a tantivy index: edge n-grams and whole
  words of all names (default, de/nl/en/fr, alt/old/…; more languages below) and of the address (street for POIs,
  district, city, county, state, postcode, country), tags (`kv:amenity=cafe`, type, flags)
  and map cells at z4/7/10/12/14. Unnamed shops, ATMs … with an address are documents too.
- Nearby also finds unnamed drinking water, toilets, playgrounds and ATMs without an address.
  `scripts/data/build-facilities.sh` extracts their points and access tags from OSM.
  `geocoder build --facilities` joins them to Photon by object type, id and category. The new
  documents have tag and map cell entries only. The apps show a translated label for their kind.
  [Access rules, rebuild and measurements](research/2026-12-nearby-facilities.md).
- Names in more languages: every place has its local name and `LANGUAGES` (de, nl, en, fr), plus
  the other languages spoken in its country (`languages` in `countries.json`: Swedish in
  Finland, Catalan in Spain). Towns, villages, regions, countries and well-known places
  (importance from 0.3) also have `PLACE_LANGUAGES` (`import-geocoder.sh`), the languages of
  Europe and of the apps: people look up "Kopenhaga" and "Viyana", but not a Danish bakery in
  Polish. A country's names in those languages aren't in its places' addresses (they would make the
  index a sixth bigger): the search takes "Yunanistan" off the end of a query and looks in Greece. Names in
  Greek, Cyrillic, Georgian or Armenian letters get a Latin spelling (`translit.rs`, name key `latn`,
  never shown), so "Ermou" finds "Ερμού".
- Abbreviations and official names (OSM's `short_name` and `official_name`, which Photon's dump
  has among a place's extra tags, not its names) are names to search by, name keys `short` and
  `official`, never shown: "KaDeWe" finds the Kaufhaus des Westens, "HHU" the university. A
  short name counts like the exact name. Only one of up to 4 letters that isn't typed in capitals
  counts like the start of a name, because "ber" or "tum" can be the start of a longer word
  (`rerank.rs`, `short_start` in the weights). A typo isn't corrected to them, only to names people
  see ("Verdun" isn't the town Verden (Aller), `short_name` "Verden"). The answer
  has them as `other_names`, because the apps put what is called as typed first (`mergeResults`):
  without them only the best-known place would come before those that show the abbreviation.
- House numbers are no text documents (in Photon they are 80 % of the index): they are
  records in `hn.bin`, grouped under their street and looked up by number once the street
  matched. A street whose houses name it but that has no named way of its own becomes a
  hidden street document. The OSM ways of a street (same name and city, touching) are merged.
- An address in the dump has the street name of its own `addr:street`, but the translated
  names (`street:de` …) of the street Nominatim put it under: another street when none nearby
  has that name (Photon shows the house on that street then). The name Photon replaced is in
  the address's context. When it, or one half of it ("Rue de la Gare - Stationstraat"), is one
  of the translations, and the address's street name is neither among them nor a half of it,
  the translations become context too: search terms of a place at that address, no longer
  shown, no longer a hidden street's names (`dump.rs`, `translations_of_another_street`:
  1,650 hidden streets and 2,100 places with an address in DE/NL/BE/LU). Real translations
  stay, those of the streets of Luxembourg, East Belgium and Brussels ("Rue du Noyer -
  Notelaarsstraat"), with two exceptions: 17 of 354,000 such addresses, and an address whose
  street name is spelt unlike its street's ("Dorpstraat" on "Dorpsstraat"), which looks like
  another street.
- Document ids are ranks by importance; besides tantivy everything is a fixed-size or offset
  table, all memory-mapped: `docs.bin` (32 bytes per document), `info.bin` (output fields as
  JSON, each record compressed on its own with zstd and a dictionary trained on the index's
  records, `info.dict`), `hn.bin` (house numbers in blocks of 16, each coded as the
  difference to the one before: ~11 bytes a house; their streets in `hnstreets.bin`),
  `rev.bin` (8-byte points sorted by z16 cell, coordinates relative to their cell's, for
  reverse geocoding; the cells in `revcells.bin`), interned address parts and the
  rescoring terms of an address (`terms.*`, shared by every place with that address): its parts, and
  the municipality of a village, which a dump names only in `other` (`other` has regions' codes, other
  streets' names and larger areas too: only the name of a boundary with the `admin_level` of the country's
  municipalities, `countries.json`, and only if the address's city isn't a municipality of its county
  itself). One called like its county or state (Antwerpen) is there twice, else it is only the county.
  Format version 3 (2026-12): 43 % of version 2's size with the same answers
  ([research/2026-12-search-index-size.md](research/2026-12-search-index-size.md)); the
  geocoder still reads version 2 indexes.
- House numbers OSM lacks can come from the official address registers (LU, BE, AT, CH,
  LI and five German states from the publishers, ten more and further countries through Overture's `addresses`
  theme; `docs/data-sources/addresses.md`): `geocoder conflate` skips what the index already
  has and writes the rest as dump lines under the address of the OSM street they belong to;
  the build reads them after the dumps and drops a register number its street has from OSM.
  They have no OSM id, and conflate doesn't count them, so the next import (which compares
  with the live index) writes them again. `import-geocoder.sh` does this when
  `scripts/data/download-addresses.sh` has fetched the registers.
- The shops, doctors and offices only Overture Maps knows (ADR 0020,
  `docs/data-sources/overture-places.md`) are dump lines too, without an OSM id, from
  `scripts/data/build-overture.sh`; their `overture:source` tag names the source on the card.
- Churches OSM has no name for take the one Wikidata or a monument list has
  (`docs/data-sources/worship-names.md`): `geocoder build --names` names them, and adds the ones
  the dumps leave out for having neither a name nor an address, with the town of the nearest
  place in the dump.
- A house number of a named place or of an unnamed shop (a café with an address) points to
  that place's document instead of carrying its own OSM id: an address search returns the
  café, once, as Photon does.
- The build streams the dumps through external sorts, every phase on all threads: parsing,
  merging the streets, the documents (records, dictionary compression and text index in one
  pass) and the reverse grid each work on ranges of the sorted records side by side
  (`build.rs`). The sort buffers and the indexing heap are fractions of `GEOCODER_MEM_MB`;
  what grows with the region is the distinct addresses with their names
  ([research/2026-12-search-index-europe.md](research/2026-12-search-index-europe.md)). Two
  builds of the same dumps give the same index files, with any number of threads and any
  memory setting (but for the build time in `meta.json` and the
  names of tantivy's files). A hidden street takes its names and address from the first of
  its houses in the dump. It fails on a truncated or broken dump (more than
  0.1 % unparseable or non-UTF-8 lines) and never writes into an existing index.
  `import-geocoder.sh` then checks the new index (document count at least 90 % of the live
  one, a test search and reverse lookup), swaps it in with one rename exchange, recreates the
  container, and puts the previous index back if the geocoder doesn't answer (with the
  previous image: a new binary may not read the old index's format); the previous index
  stays as `index.old`. The server checks file sizes and counts when it opens an index
  and reads every record through bounds-checked accessors.

**Search**: candidates come from cheap queries whose matches are read in id (= importance)
order and cut after a few dozen: all words as name prefixes, all as whole name words, every
word in name or address — each globally, in the 3×3 cells around the location bias and right
around the point — plus streets with house numbers for "street number" readings (a number
split by the query's word splitting is read whole too: "14/1", "15-17"; streets with all
the other words in their name are a pool of their own, so that "Rue de Strassen 14" isn't
lost among the town of Strassen's numbers 14, and so are streets with the words before the
number in their name and those after it in name or address: "Rue de Luxembourg 187,
Rollingen" finds a house whose address city isn't its street's, on a hidden street of its own
that would be cut as the least important of the town's streets). When none of them has the house, the
streets without any number in the index are asked for too, if their whole name was typed ("Wyssbach 9"
isn't in Wyssbachstrasse): the houses of "Reinach AG" are on a hidden street of that town, the street
shown is in "Reinach". Each number typed that a street has is a
candidate of its own ("Rue du 9 mai 1944 50B"); of one number, only its first reading the
street has ("12 a": 12a, not 12 too). A query
whose global matches are fewer than asked for skips its per-cell variants (they can't add
anything), which keeps full addresses fast. A name too common for the global cut
("Bahnhofstraße": thousands) with fewer than eight different matches in those cells is looked up in
wider blocks around the point (±15, ±40, ±60, ±110, ±300 km) until the nearest few are in.
The country at the map's centre (that of the nearest place or house) has a pool of its own: however
many countries the index has, their better-known places can't crowd out this one's.
Scoring is
Photon's in two steps: a selection score (BM25-like text + importance + location, weighted
like Photon's function score) keeps `limit × 1.5` candidates, which are ranked by text match,
Photon's reranker (ported), importance and its location-bias formula. A query that is the
place's own name (the one on the map, "Museumsinsel") is as exact for the reranker as its name
in the request language ("Museum Island"), only a tie goes to the name in the request language
(the city of Tournai before its district, "Dornick" in German, which would otherwise stand for
both; from nearby, the district's nearer centre still wins); another name typed whole counts more
than the start of this one ("Avenue Clemenceau" of "Avenue Clemenceau - Clemenceaulaan").
An address counts with whichever of its street's names explains the query best: the one on the sign
("Gedimino pr. 16") finds the house in every language, also where the street is shown translated
("Gediminas-Prospekt"). A former name doesn't count. The answer has the street's other names
(`street_names`): the apps put the address that was typed first, and compare it with them too.

An index of many countries needs five more rules, none of them about single places or countries:

- **Importance is levelled between countries.** It comes from Wikipedia, and the median village has
  0.56 in France, 0.52 in Spain, 0.23 in Germany, because bots wrote articles about every French
  village in dozens of languages. Where the median is above 0.37 (that of Switzerland, the highest
  without them), it counts as 0.37, and a place 0.12 above it, a city, keeps its own. Computed when
  the index is opened, so the index format is the same.
- **A place abroad loses up to 0.3 of its location score**, in full from 100 km on. Zoomed out, a
  "Saint-Denis" 200 km away counts as nearly as near as the one 20 km away.
- **What is far away loses up to 0.5 while the word may go on**, in part from 600 km, in full from 900 km
  on: a village of just the typed name ("Ton" in Italy, from Cologne: rather "Tongasse"), or, for up to four
  letters, one whose name begins so ("hno", Hnojné in Slovakia). What is in every town (a doctor, an office,
  a shop, a street: `geographic` says which isn't) loses it from 30 km on, also when its name only begins
  with the word: "aok" in the country is the next town's, not the one called just that in Berlin. At street
  zoom the location score alone can't say so, it is almost nothing from about 50 km on. A village, a sight
  or anything else `geographic` whose name only begins with the word loses it from 30 km on too when a shop, a doctor
  or the like within 75 km is called so (not a street or a hamlet): with an "HNO" in the next towns, Hnojice in
  Czechia comes after all of them. The price: with three to six letters typed on a map zoomed in, 2 % of the far
  villages and towns listed before no longer are (146 of 7,838); their full names find them as before. On a map wider than 30 km
  the distance grows with it, and with the continent in view names that only begin so lose nothing. Nor does
  anything in a city the query names ("aok hof").
- **The word for a kind of place asks for one around the map.** When the whole search is one ("kino", "hastane":
  `kinds.txt`, [the apps' table](development.md#the-kinds-of-place-the-search-knows)), whatever is called so loses 0.7
  each time its distance grows e-fold, from 40 km beyond the view on, however well known it is: 0.15 at 10 km, 0.9
  at 100 and 2.3 at 1,000 with a street in view. So the castle 19 km away comes before the best known one 115 km away,
  and with none near, one 100 km away before one 1,400 km away. A town of exactly that name (Radnice, "town hall") loses it from
  50 to 100 km away on, and up to 1.0 more from 600 km on; one whose name only begins so ("Kirchen (Sieg)") up to 1.0 from 30 to 330 km. A well-known town
  whose shown name begins so (Bergen, "berge") nothing.
  What is in every town (a bakery, a school, a hotel: `kinds::everyday`) counts with 0.3 of its importance, or a bakery with an
  article in Wikipedia would beat the one around the corner; a castle, a church or a museum keeps all of it.
  The candidates are also asked for by the kind's tags: among the best known of all that begins with "castle", streets and
  pubs included, the castle in the next town wasn't even looked at. Half of the places ranked in full are for those of the kind, too, or
  dozens of towns that begin with "Castel" would take them all. On 11,698 such searches in 13 languages the first place
  is of the kind and within 30 km in 74.1 % (67.3 % without the last two rules and with a loss from 30 to 330 km instead), and
  another of the kind is much nearer in 232 instead of 1,136. The price: far villages and hamlets called like a kind of place are found less
  often on a map zoomed in (983 instead of 2,275 of 4,826 searches from 200 to 500 km away), and "kale" can be the town in Turkey.
  The apps offer the kind itself first ("Hospitals nearby").
- **What isn't of that kind loses up to 1.2**, wherever it is, by the tags in `kinds.txt`: "airport" in the middle of
  Edinburgh is the airport, not the stops called "Airport (Stance 5)", and "kirche" the Lukaskirche, not the bus stop
  "Kirche". So much because a name that begins with the word has 0.42 more than one that ends with it, and an exact one
  0.72. Less for well-known places (nothing from importance 0.6), 0.6 for a mere `building=yes`, and nothing for a town
  called so within 50 km. With zoom 4 and below, where the apps ask what is meant anywhere, nor for one in the map's own country
  from importance 0.4 on: Çeşme in Turkey, but "stade" in France is no town in Germany. The apps show that one second.
  Not first: Burg and Radnice are as important as Çeşme, and there the castle or the town hall around is meant. A village or a suburb always loses all of it, however much its article is read: Piscina in Sardinia is
  no swimming pool. Among places of the kind it doesn't count where the word is in the name: "krankenhaus" is the next
  hospital, "SRH Krankenhaus Sigmaringen", not the one that begins so 48 km away. Words
  such as "kirche" or "mosque" are kinds for the ranking only: the index doesn't have a place of worship's religion, so
  the apps have no "Churches nearby".
- **Well-known places lose nothing for being abroad or far away** (less from importance 0.45, nothing
  from 0.6): "Lissabon" is found from anywhere. The two best-known places of exactly the typed name are
  always ranked, from importance 0.5 on, however many streets around the map are called so.

At zoom 4 and below a position gives no location score. It says the country (places abroad lose
0.25, well-known ones nothing) and how far away a short name is (the third rule). The apps ask their
"anywhere" request that way, with the map's centre to 0.1°.

A city that it has first leads the list. Photon has no type for the municipality of many cities ("other": most of
Poland's), while a village is a "city": the apps read such an area (`boundary=administrative`) as a city too, or
"Łódź" would be a village 290 km away.

The apps put its best-known answer first only when nothing near the map is called what was typed
(`mergeResults`). When its name only begins so ("hno" → Hnojné in Slovakia), anything called so within
100 km comes first ("HNO-Arzt Ehingen"); with none, it is the landmark being typed ("eiffelt"). The same
when the word is one of several in its name and it is something every town has ("kino" → Kino International
in Berlin), if one within 100 km leads the biased answer then; a sight keeps its place ("eiffel" → the Eiffel Tower).
When the query is the word for a kind of place, the geocoder's answer says so (`kind_word: true`, by the ranking's own list).
Then no far place comes first, neither the best-known one ("museum" → the Louvre) nor the airport the apps ask for
without a position ("airport" → Heathrow), nor the best known in the view: with a whole town on the map that was the bakery with an article.
The best known airport in the view leads only when the geocoder has none there.
Only a town of exactly that name in the view leads; one in the same country that the geocoder has first, anywhere or around the map, is second (Çeşme),
and the geocoder's order of the others stays: the apps don't know which are of the kind. A terminal it finds for "flughafen"
is shown as its airport, once, if that is within 5 km (`asAirport`).

Typos: like Photon's lenient retry
(fuzzy words, one word may be missing), when nothing matched every word with a good name match,
wherever it is (near the map is no criterion: on a wide view it is the whole region); a typo
result is reranked as if the query had been typed right, corrected by one of its names at a
time ("brandenburgr tor" by "Brandenburger Tor", not by the closest words of all names:
"brandenburg" from "Brandenburg Gate"). For an address ("Pfarrtsraße 19 Mariapfarr") it also
looks for streets with house numbers by the words besides the number, each with its typo in the
name or the address, and then for the house, but only when no such street has these words as typed:
a number missing there is no reason to answer with a similar street's. One of the words has to be in
the street's name ("B 96 Berln" is not every number 96 of Berlin), no longer word of the street typed
may be missing everywhere ("Rue des Capucins 54" is not Rue des Charretiers 54), and each letter to
correct costs 0.1.

On a city map (search zoom 13 or closer), a distant shop may have the exact spelling typed for a
nearby sight ("checkpoint charly" in Berlin). If nothing has a fair name match nearby and the
first result is a point at least 50 km away with importance below 0.3, keep it and check a three-letter
name prefix in the surrounding cells. Look at the first 12 matches by importance and add at most one
point per index within 10 km with importance at least 0.3, at the usual typo penalty. The whole
displayed or local name must be within one edit of the query (two from 14 letters on). This takes
at least eight letters, skips numbers, kinds and filtered searches, and never starts the fuzzy
word search.

Three things keep the typo search affordable on an index of Europe. The words within an edit or two
are found by walking the word list only where one can still follow; tantivy's own query also reads
all the places next to it, four times the work. The last words found are kept, as an address asks for
the same ones twice, for the house and for any place (`words.rs`). A last
word of three or four letters still being typed fits hundreds of thousands of words one edit
away ("tor": 283,000), so it is compared with the names of the places the other words found
(up to 4,000, then the word list after all). And of "at least two of three words" only the two
rarest are read, the common one is asked about their places (`at_least.rs`).
A street typed as one word after a stem ending in "-er" ("rastatterstraße", "bremerheerstraße";
the abbreviation "rastatterstr" too, in the last word or when nothing near the map matched as
typed) is searched written apart as well ("Rastatter Straße", as German writes streets named
after a place; the two words next to each other in the name, a complete street word as a whole
word, the last word as a prefix like every last word); those results rank 0.2 below the same
name as typed.
A sight can have the town in its address alone. For “Belfry of Bruges”, the name “Belfry”
and the city “Bruges” suffice. When no name contains all the words, one more bounded lookup
checks such a phrase, or a town with “castle” or “TV tower” in either order. These nouns can
also occur in a local language in the name (“Château de Vianden”). A whole name and the exact
city have to agree (`sight.rs`). A county or a street alone cannot stand in for the city.
How addresses are written differs by country and is one table,
`engine/crates/owm-search/src/countries.json`, a row per country: postcode patterns ("999 99", "a99 xxxx", "lv-9999"; their parts are no house numbers),
abbreviations ("bd" = "boulevard"), the words for each kind of street in the country's
languages (`kinds`: "Avenida" finds Barcelona's "Avinguda"), generic street words OSM leaves out ("ulica Długa" is
"Długa"), street words written in one with the name ("Vesterbrogade"), houses with two numbers
("1234/12", either is used alone), blocks ("бл. 62"), flats' own numbers (Norway's "H0201"), streets that have a number for a name
(`numbered`: in "1974. Sokak No:22" 1974 is no house number), the word after a quarter's name (`quarters`: "Kızıltoprak Mah." only says
which "1974. Sokak" of a town is meant, so it is searched without it too), the letters of a canton or the
country behind a town (`letters`: the AG of "Reinach AG" is Aargau, the FL of "Mauren FL" Liechtenstein,
never the other way round) and the order of the parts. Only the rows of
the countries in the index apply, so adding a country can't change what "110 00" means in a
region without Czechia. The query is searched as typed first. Only when nothing matched well, or
no house was found for a house number (or a street word was typed, see below), is it searched in other words (`Rules::rewrites`): in Latin letters, without the
flat ("Długa 5 m. 3", "Vesterbrogade 12, 2. tv"; "21/9" and "16-14" are tried as one house's number before
number 21 and 16), "no." and "s/n" and with either way to write
an abbreviation, without the generic street word, and with the street word joined to the name;
these results rank 0.2 below the same match as typed.
Streets are often asked for by their English name, and OSM has it only partly: Tbilisi's avenue is
"Shota Rustaveli Avenue" there, Athens' Ermou Street just Ερμού with the Latin letters "Ermou". So part
of a name in a language that isn't shown counts too, a tenth less than the same part of the name shown
(for the order only: it doesn't end the search, as a good match of the name shown does), and "Street" is a street word of Georgia, Armenia, Greece, Bulgaria and their neighbours in the Balkans (`omit`). If such a word was typed, the query is searched without it even when something matched well (a
"Street Coffee" in the street, or a street of the next town that does have its English name); from that search
only streets near the map count whose whole name was typed. A name OSM has in no language ("King Milan Street" for Краља
Милана) is not found. An offline region's file has the rows of its
countries, so the Android port has no table of its own
(`engine/crates/owm-search/testdata/address-vectors.json` compares the two).
While a word is being typed (no trailing space) it counts as a prefix even where it is a
whole word ("Haupt" in "Landpension Haupt" is no better than in "Hauptstraße"); names that
start with the query get a selection bonus like Photon's `name.prefix` field, a name that is
exactly the query a bigger one; and for a few typed letters near the map, importance counts a
quarter (except for exact names), so that nearby places come before well-known far ones.
Duplicates: Photon's `StreetDupesRemover`, the same OSM object under two tags, and ways or
areas of one feature (same name and class — street, waterway, railway, place/boundary, land
use, water …) within 1 km of each other or of the other's extent are shown once; further
candidates in selection order fill the freed places. A county, state or country and a town of its name in it
are two results (Pisa, the city and the province), unless the town fills the area. The town comes before the
county or state (`town_first`): the name means the city, and the middle of the province is 30 km away. Not one
that is much less important than the area: Doubs is the département, not a village on the same river. A street
merged from several ways is
shown at the way nearest to the map. A query that names the result's city, locality or
district, or the municipality of its village (not just its county or state), gives it a bonus
(for the municipality a smaller one: the house in the town itself comes first), and results of the
same name in the named city share their importance, so the nearest branch of a chain wins, also over
its head office (likewise, from zoom 13 on, the streets named exactly what was typed that are near the
map). Sights, stops and roads share it only with their own kind (`sort_of`), so that a sight
stays better known than the stops named after it. A place whose name is the typed address
comes before the bare house. When no address has every word, the last part may be a village
that only the registers and the post write ("Hendolfstraat 15 Steenhuffel" is in Londerzeel for OSM): the
house on the street of exactly that name nearest to the village, at most 10 km away (`near_village`;
not when a street with every word is there and only lacks the number). A house in the village's own
municipality comes before one in the next, and of villages with one name the one near the map and in its
country counts first. Address results carry the house's own locality and
district (`hnparts.*`), not the street's. Weights can be overridden for tuning:
`GEOCODER_WEIGHTS="text_idf=0.6,fuzzy=0.5"`; add `debug=1` to see score parts.

**Chains** (`brand.rs`, `/brand?q=&lat=&lon=&limit=`, our own endpoint; Photon answers it
with a 404, which the app takes as "no chain"): every document with an OSM `brand` gets a
`brand:<key>` tag term (key: folded words, apostrophes dropped, "McDonald's" = "mcdonalds").
Chain stores carry `brand` almost always (editors set it from the name-suggestion-index),
banks often don't (DE: 2,604 "Sparkasse" banks without it, 919 with), so a document named
like a big brand's key whose class is one of that brand's own (≥ 10 % of its ≥ 100 branded
documents, never a car park, bus stop, building or land use) gets a `brandname:<key>` term;
the classes are counted while parsing. A query names a chain when ≥ 20 documents are tagged
with exactly its key: many surnames and words are also the brand of a few bakeries or shops
("Wolf" 15, "Schmidt" 8, "Max" 9), and mean the local "Wolf Apotheke" far more often. The
longer keys it begins come along ("aldi" → Aldi Nord, Aldi Süd; "sparkasse" → Sparkasse
Koblenz), a word that only begins brands names none ("deutsche", "post"). `/brand` reads all
documents of those terms (Edeka, the biggest chain: ~5,000; 3–20 ms warm, up to ~0.4 s cold)
and answers the nearest of the class most documents of the exact brand have (Shell's fuel
stations, not its chargers; IKEA's stores, not its restaurants; "max": Max's shops, not Max
Mara's), a store mapped twice once (within 200 m), nothing for one site's brand (holiday park
chalets: all within 3 km), and nothing when the nearest store is over 150 km away: the name
means something else there (the Dutch DIY chain "Praxis" is 509 km from Munich; nowhere in DE,
NL, BE or LU is farther than 133 km from an IKEA).

**Along a route** (`along.rs`, `/along?line=&within=&osm_tag=&osm_extra=&q=&limit=`, our own
endpoint): the places of some kinds, of a chain or with some words in their name within `within`
metres of `line` (an encoded polyline with 5 decimals, at most 5,000 km). The z12 cells the line
runs through are asked row by row, by up to 8 threads (they mostly wait for the disk), and each
match is measured against the parts of the line near its cell, so the work grows with the length of
the route and nothing between two search points is missed. Hamburg–Barcelona (1,800 km, 12,092
restaurants) takes 0.1 s of CPU. Of more places than `limit` the answer has the closest to the line of each part of the
route, not the first ones, in the order they come. `total` says how many there are, `complete`
whether the time was enough for the whole line. The apps simplify the line until it fits into the
request, and ask with a wider `within` by as much as it may be off. A server without `/along`
(Photon, an older one) answers 404: then they search around 14 points of the route as before, and
say so when that leaves gaps.

For charging stations the apps also ask [the public feeds](data-sources/charging.md) through
`/v1/charging/along`, once per 25 km or in longer stretches to keep each search to 18 requests.
They keep the mapped station where the lists overlap and only add sites within 1.5 km of the
original route. The list shows up to 40 places spread over the route and credits the feeds it
uses. Android Auto searches the next 100 km first and only searches farther to fill empty rows.

What a stop costs comes from the router: one `sources_to_targets` matrix from a point of the route
15 km before a group of places to them and on to a point 15 km after them (less on foot and by
bike), minus the way without a stop. On walks up to 5 km the matrix uses the start and destination
of the walk, or the stops either side of the group. A stop can change the street for the rest
of the walk. Only the few places the matrix finds no way to (a tenth of the motorway service areas)
need a separate route.

**Reverse**: the points of `rev.bin` (documents and house numbers) are scanned in rings of
z16 cells around the point, nearest ring first, keeping only the `limit` nearest, until no
ring can hold anything nearer or the radius is exhausted (Photon's distance sort). With an
include `osm_tag` filter (other than `place:…`), or a `layer` without houses, the index's tag
or type terms in the 3×3 or 5×5 cells of the finest map level that covers the radius are used
instead (at most 50,000 matches, the nearest `limit` kept). Rings are capped (64 rings,
300,000 points), so a point near a pole or in an empty sea costs no more than one in a city.

For Nearby, `limit=50&radius=1&radius_steps=3,8,20&min_results=20` lets one tag request try up to
three larger radii. Each uses the usual cells and match cap. The server stops at the first
answer with enough raw hits and reports `radius_km`. The web app continues from the next
step if deduplication, filters or “open now” leave too few rows. An older server answers
only `radius`. If Photon rejects the new parameters, the app retries without them.
In both cases the app steps through the remaining radii itself. Searches split across
several tag requests always step together on the client.

Increasing the radius cannot help when the nearest 50 are all closed. If a full reply
has fewer than three confirmed open places, both apps ask once for the nearest 100 at
the same radius. They also try less common kinds separately, for example takeaways
among restaurants. The apps merge by place ID and check the time locally. Only
`/reverse` with `osm_tag` accepts a limit up to 100. Older servers may repeat the first 50.

`osm_extra=cuisine:pizza,italian` keeps only places
whose extra tag has one of the values (`|` between alternatives, e.g.
`diet:vegan:yes,only|cuisine:vegan`; repeated parameters all apply). It reads the stored
details, so it needs no other index, and it makes "pizza near me" the nearest pizza places
rather than the 50 nearest restaurants filtered down (`apps/web/src/search/intent.ts`). The
Android app's offline search answers it the same way (`OfflineSearch.kt` `ExtraFilter`).

**Limits**: radius ≤ 50 km (the app asks for at most 25), queries are cut at 200 characters
and 20 words, list parameters (`layer`, `osm_tag`, `osm_extra`) at 16 values, unknown layers and bad
`bbox`/coordinates are a 400. The HTTP server (own, HTTP/1.1 keep-alive) accepts only plain
GETs: request lines up to 8 KB (414), 100 headers of up to 8 KB (431), all headers within
10 s (408), and no request body, `Transfer-Encoding`, folded or duplicate framing headers
(400, connection closed), so nothing can be smuggled past the gateway. Idle connections close
after 15 s (the gateway reuses them for 10 s), at most 512 are open (then 503). At most one
request per core is worked on at a time (`--workers`; others wait up to 5 s, then 503), and
after 1.5 s (`--deadline-ms`) a request stops optional work (more candidate queries, the
typo search, wider rings) and answers with what it has. Slow requests are logged with the
path and parameter names only, never the query. `geocoder health` is the container's health
check; a missing or damaged index is a clear startup error.

**In memory**: the index is far larger than the memory, and the kernel keeps what was read. But its files
are mapped with `MADV_RANDOM` (otherwise every page read brings 128 KB), and for those the kernel
doesn't count which pages are used again. So the server keeps them itself (`keep.rs`, `--keep-mb`):
a page a search has touched is locked in memory, up to a limit
([hosting](hosting.md#search-memory)).

**From the disk** (`ahead.rs`): the index of 48 countries has 16 GB, the container 1.28 GB, so
what a new address needs is mostly on the disk: ~220 pages, and tantivy finds each through the
one before. These keep that from being 220 waits:

- The two large sorted tables (`revcells.bin`, `hnstreets.bin`) have a key per 32 KB in memory,
  read on start, where the binary search begins.
- Once a search had to wait for the disk, the ranking gets `Stop::Miss` for what isn't there,
  as on a device, where a read is a download. It goes on and asks for all it can, the
  geocoder reads that side by side (16 threads, `MADV_WILLNEED`) and lets it start again.
  A search that finds everything in memory asks the engine directly.
- `batches.rs` looks the documents of a rare word up in a common word's list, from the disk up to 256 at a
  time, in memory one by one. In memory it almost never needs a page that the batches didn't: with tantivy's own way,
  which reads others, an address asked again waited for the disk again.
- The typo search reads the word list a letter at a time: all nodes of that length at once.

The answers don't depend on it: the end-to-end tests ask every question both ways. When the time is over
between two rounds, the ranking goes on to its end with all that was read, but asks nothing new.

What a search uses is locked in memory (`keep.rs`), and with it neighbours (up to 64 KB) that are in memory
because they were asked for. That is why nothing is read ahead at the start. We tried it with the dictionary
(300 MB): it filled half of `--keep-mb` with pages no search had used and displaced better ones after a restart.

**At this place** (`/inside`, `venues.rs`): the shops, cafés and services inside a venue for
the place card. The venues' outlines (malls, stations, airports and terminals, museums, zoos,
hospitals, universities, exhibition centres, stadiums) come from the OSM extract
(`scripts/data/build-venues.sh` → `data/geocoder/venues.geojsonl`, read on start), not from
the dumps, which leave out unnamed objects such as the main buildings of Frankfurt, München
and Köln Hbf. A station mapped as a node finds the station building around it, joined with
the station buildings touching it; an airport lists its terminals. The places inside are the
index's own documents whose point lies in the outline, most important first
([data-sources/venues.md](data-sources/venues.md)).

**Offline regions** (ADR 0014): `geocoder offline` cuts the index to a box into one SQLite file
(`offline.rs`) for the Android app, which searches it with a port of `search.rs` and `town.rs`
(`apps/android/…/core/offline/search`). A change to the ranking here is ported there, and the
two are compared on a region with `OfflineEvalServer` and `eval/run.ts`.

**Measured** (2026-11-26, DE + NL + BE + LU; eval: `apps/geocoder/eval`, a tuning set of 3,177
queries and a holdout of 3,177 generated with another seed; geocoder in its 1.5 GB container
limit, Photon 1.3 with 4 GB heap and no limit):

| | Photon | geocoder |
|---|---|---|
| index on disk | 14.7 GB (+ 3.3 GB dumps) | 5.7 GB (format 2; format 3: ~43 % of it, measured on BE + LU) |
| memory | 2.6–3.8 GB process + 5–6 GB page cache for good latency | ~10–130 MB process, the rest of the limit is page cache |
| typing round (up to 4 parallel requests), 1 client, p50 / p95 / p99 | 12.6 / 32.1 / 48.3 ms | 3.9 / 15.1 / 33.9 ms |
| `/reverse` and nearby (`osm_tag`), 1 client, p95 | 9.8 / 9.4 ms | 4.6 / 6.0 ms |
| throughput, 8 clients | 413 req/s | 1,905 req/s (2,450–2,630 when its index stays in the page cache) |
| build (DE+NL+BE+LU; the builder before 2026-12-23, now see `import-geocoder.sh`) | ~55 min, 8 GB heap | 18–24 min, own memory 3.5–4.0 GB (`GEOCODER_MEM_MB=2500`; VmHWM, which counts mapped files too, 3.8–5.3 GB), ~16 GB temporary disk (format 2; format 3: ~0.3× its index, measured on BE + LU) |

Recall (R@1 / R@5, %), same queries and hit rules, tuning set | holdout:

| category | Photon | geocoder |
|---|---|---|
| full name | 80.5 / 92.8 \| 84.9 / 94.0 | 81.7 / 94.8 \| 84.9 / 96.0 |
| well-known place from far away | 88.0 / 93.0 \| 88.5 / 93.5 | 92.5 / 96.0 \| 89.0 / 97.0 |
| typed prefix, 3 characters | 11.0 / 29.5 \| 15.0 / 33.0 | 16.0 / 43.0 \| 15.0 / 44.5 |
| typed prefix, 5 characters | 30.5 / 60.0 \| 23.0 / 50.5 | 34.0 / 71.5 \| 27.0 / 65.5 |
| typed prefix, 8 characters | 50.5 / 71.5 \| 45.5 / 76.0 | 55.5 / 84.0 \| 51.0 / 81.5 |
| typed prefix, 60 % of the name | 57.0 / 77.0 \| 52.5 / 75.5 | 58.0 / 83.5 \| 56.5 / 81.5 |
| name + city | 95.6 / 99.2 \| 94.8 / 99.2 | 97.6 / 99.2 \| 96.0 / 99.2 |
| address with house number | 94.2 / 98.2 \| 94.0 / 99.5 | 95.0 / 99.0 \| 95.5 / 99.8 |
| postcode | 74.9 / 99.2 \| 76.1 / 98.0 | 99.6 / 100 \| 98.8 / 100 |
| name in another language | 77.5 / 91.1 \| 74.5 / 91.7 | 78.8 / 95.0 \| 80.8 / 94.0 |
| typo (one edit) | 67.7 / 83.3 \| 64.9 / 80.1 | 72.1 / 86.1 \| 78.5 / 91.6 |
| category near a point (`osm_tag`) | 100 / 100 \| 100 / 100 | 100 / 100 \| 100 / 100 |
| reverse geocoding | 100 / 100 \| 100 / 100 | 100 / 100 \| 100 / 100 |
| common name near the map (`common_near`, own set of 300) | 90.0 / 96.7 | 91.0 / 99.3 |

Where the geocoder is behind (a few variants), it is by one or two queries, mostly ties
between distinct objects of the same name (which of two equal "Pizza Hut"s comes first) and
one bilingual street ("Malmedyer Straße" answered with its French name "Route de Malmedy"). Photon was warm for hours; the geocoder ran a
warm-up pass after a cold start. **Planet** (not built yet; extrapolated from Photon's 95 GB
planet index, ×6.5, for format 2): ~36 GB index, ~2.5 h build on 5 threads, ~140 GB disk while
building; format 3 should take less than half of the index and a fifth of that disk
([research/2026-12-search-index-size.md](research/2026-12-search-index-size.md)).
**All of Europe** is measured (2026-12-23, from GraphHopper's Europe dump, Russia included): 39.7 M
documents, 114 M house numbers, a 15 GB index, built on GitHub runners in 34.5 min (4 GB of its own memory)
and 50 min (2.3 GB, a slower machine) ([research/2026-12-search-index-europe.md](research/2026-12-search-index-europe.md)).

### Limits per client (`geocoder limits`)

What one client may ask of routing, search and the map's tiles (ADR 0030,
[hosting.md](hosting.md#limits-per-client)). The gateway asks this small server before it passes such a request on, and
hands its 429 to the client. Everything else, an error or no answer too, lets the request pass. A request costs points by
how much work it is (`cost` in `apps/geocoder/src/limits.rs`: a new kind of question to the router needs a price there).
It is in the geocoder's binary for its HTTP server, and a container of its own (`limits`). The web app throws `TooManyRequests` for a
429 (`src/lib/http.ts`), the Android app `TooManyRequestsException`, and both say so; pieces of the map are asked for again after
`Retry-After` (`fetchPatiently`; MapLibre Native does that itself).

### Map layers: aerial imagery and terrain

- **Satellite**: open orthophotos from mapping agencies and reviewed drone surveys, fetched and cached
  by the places service (`/v1/imagery/{z}/{x}/{y}`, ADR 0008, `data-sources/imagery.md`).
  The web app draws them under translucent roads and light labels (hybrid style).
- **Terrain**: a Mapterhorn PMTiles extract (`data/tiles/terrain.pmtiles`, z0–12, 1.9 GB):
  hillshade, 3D relief while tilted, and contour lines computed in the browser
  (maplibre-contour, lazy-loaded). See `data-sources/terrain.md`. The places service reads
  ground heights from it too (the weather card's station), so the serve host keeps no
  elevation tiles: route elevation profiles come from the routing graph (ADR 0017).
- **Rain radar**: the DWD composite with its two-hour nowcast, proxied and cached by the
  places service (`/v1/radar/…`, `data-sources/weather.md`), with a time slider. In
  Switzerland, Liechtenstein and Austria the places service draws MeteoSwiss's radar and
  GeoSphere Austria's nowcast into DWD's frames (for clients that credit them). The rest of
  Europe uses EUMETNET OPERA's composite in a second, coarser image around DWD's. Radar-DPC
  adds rain in gaps over Italy and Vatican City. Neither source supplies a forecast.
- **Wind and temperature**: DWD's weather model ICON-EU for five days, read and drawn by the
  places service (`/v1/weather-map/…`, `data-sources/weather.md`). The pictures' palette indices
  are the values, so the apps read the numbers from what they draw.
- The layer choice is kept in `localStorage`; the style is rebuilt from one options object
  (`map/style.ts`), and our overlays (traffic, routes, radar) are carried over.

### The region

`SERVED` in [regions.sh](../scripts/data/regions.sh) sets the default countries for a build.
`OWM_COUNTRIES` can select a different set. The build looks up their inputs and bounding
boxes in `EUROPE_TABLE` to determine the downloads, map bounds and offline regions.
[Timetables and local feeds](data-sources/coverage.md) have their own coverage.

The apps read the region actually deployed on the server from
[`/tiles/region.json`](https://openwebmap.org/tiles/region.json). A seven-country build
might return the following JSON.

```json
{"format":1,"version":"20261208","countries":["de","nl","be","lu","at","ch","li"],
 "bounds":[2.5,45.8,17.2,55.1],"roadLimitM":5000000}
```

- `region_json` (regions.sh) writes `/tiles/region.json` as the last file of a tile build, and
  `swap` renames it in after the tiles. A local `update-region.sh` publishes the tiles before the
  new routing graph is ready: until then a new country has a map and "No route found". The gateway serves it with `no-cache`, and answers 204 while there is
  none.
- The web app (`src/lib/servedRegion.ts`) and the Android app (`core/api/RegionStore.kt`) start
  with what this server said last time, or with the values they were built with
  (`packages/shared/src/region.ts` and `RegionData.kt`, generated by
  `scripts/data/region-clients.ts`). They ask once per start and never wait for the answer: the
  web app after the first map is drawn, the phone once the map's style is loaded, the car when
  it connects. A change applies to the open map. The embed asks too, but keeps nothing.
- `bounds` is where the detailed map is, and `islands` has a box more for each group of islands far from it
  ([Remote islands](rollout-europe.md#remote-islands); not every server's file has the field): the world overview is drawn only outside them, and the camera
  stays near them. `countries` explains a missing route ("OpenWebMap doesn't cover this country
  yet"): the router is asked first. `roadLimitM` is Valhalla's limit for cars
  (`ROAD_ROUTE_LIMIT_M` in regions.sh, the same for every set of countries).
- The places service reads the same file from its tiles mount (`PLACES_REGION_FILE`, every 10
  minutes) for what it proxies, keeps and passes on.
- `tiles` (an experiment, no server sends it yet) names layers whose tiles have an address each, from
  `engine/tools/tile-serve`: `{"basemap":{"path":"/tiles/basemap/<build>","minzoom":0,"maxzoom":15,"bounds":[…]}}`.
  Both apps then ask for `<path>/<z>/<x>/<y>` instead of reading byte ranges out of the archive. `bounds` is where that
  layer ends: without it, a map that shows more asks for tiles that don't exist. The archives have to stay: a first visit,
  offline areas, Android's 3D view and older apps read them. In the web app a 404 at such an address means that the server has
  gone back to archives only, and the app does the same (`namedTiles` in `src/map/pmtiles.ts`). It starts with the build it
  remembers. When region.json names another one, the open map reopens that layer (`reopenChanged` in `src/offline/savedMap.ts`),
  as the browser can still have the old tiles. Contour lines already drawn stay until the next start. The embed reads the
  archives until it has the answer. A map that was without a connection asks again before it reads tiles by address.

**Areas without routes:** no route enters, leaves or crosses the areas in `CLOSED_AREAS` or the enclaves of `CLOSED_BORDERS`
([hosting.md](hosting.md#closed-areas-and-borders)). The graph has no road over their outlines, and the apps know them
(`inClosedArea`, `packages/shared/src/closed-areas.ts`, Android `core/geo/ClosedAreas.kt`): a stop there gets a sentence
instead of a request to the router. Armenia's main road M2 runs on through one enclave, so routes lead through there, and
while navigating the driver's own position may be inside: only the stops ahead are checked (`underway`).

**Which country a point is in** doesn't depend on the server: `countryAt`
(`packages/shared/src/countries.ts`, `core/geo/Countries.kt` on Android) has the borders of 53
countries and territories in 71 kB of text (`borders.ts`, from OpenStreetMap by
`scripts/data/country-borders.ts`), territorial waters included. More than 500 m from a border it
agreed with OpenStreetMap's exact lines at all 5,020 test points, between 300 and 500 m at all but
one of 2,487. Outside these countries it answers nothing. The web app loads the borders only when
something needs them. What names its country itself goes first: a search result, the
router's `admins`, a stop's id.

### Basemap: Protomaps PMTiles

The build extracts the [region](#the-region) from Protomaps' daily planet archive and
[slims the tiles](map-style.md#slim-tiles). The result is one static file that a CDN can
cache. [Storage requirements](rollout-europe.md#disk) depend on the region.

#### Tile cache

The web app reads the archive's header (its first 16 KiB) with a normal range request, kept for a
day. It names the archive's build by its ETag. Everything after that (directories and tiles) comes
as **slices**: `/tiles/basemap.pmtiles?s=<first>-<last>&b=<build>`. The gateway answers with
exactly these bytes as a file of its own (200, `infra/caddy/Caddyfile`), and the browser keeps it
for 30 days. A new build has other URLs. The reader (`src/map/pmtiles.ts`) also compares the ETag of
every answer with the header's, so bytes of two builds never meet, also when the archive is swapped
between two requests.

Slices instead of range requests because browsers cache 206 answers badly (December 2026):

- Firefox keeps none ([PMTiles #272](https://github.com/protomaps/PMTiles/issues/272)).
- Chrome and Edge on Windows keep them in the "blockfile" cache. It fails requests with
  `ERR_CACHE_OPERATION_NOT_SUPPORTED` ([crbug 40542704](https://issues.chromium.org/issues/40542704),
  open), also with one URL per range, and doesn't keep a range's first and last part of a KiB, so
  every read asks the server anyway. The app asks there with `no-store`.
- Elsewhere Chrome's cache can end an answer early after a cancelled download and a new build.
  The reader checks the length.

A slice has no `Content-Range`: Firefox takes the archive's size from it and keeps no file that big.
It names its bytes in `X-Owm-Slice`, and the reader takes no others.

An answer's `X-Owm-Slices` says that the gateway has slices. Without it (an older gateway, areas
saved for offline use) the app sends range requests as before. The Android app does so always.

The [limits per client](decisions/0030-limits-per-client.md) price a slice like the range it is.

### OSM as a store that takes changes (`engine/tools/owm-living`, not in use yet)

A command line program that keeps OSM's data by place, takes OSM's change files into it and redraws only the
map tiles that look different after them. Its rule: a store that took changes equals, byte by byte, one
built from nothing (`owm-living compare`). It is the first part of taking edits over within minutes instead of
once a month ([ADR 0028](decisions/0028-osm-as-a-store-that-takes-changes.md)).

## Data flow of a traffic report

1. Autobahn API returns a closure on the A1 with a LineString in driving direction.
2. `parseAutobahnItem` turns it into a `TrafficEvent`; the German validity text ("24.11.26
   von 01:30 bis 04:30 Uhr") decides whether it is `active` → `blocking`.
3. The matcher snaps the line to the graph → directed edge ids.
4. The writer sets those edges, and the shortcuts over them, to "closed" (speed 0) in
   `traffic.tar`.
5. The next `/route` request with `date_time.type = 0` avoids the closure, whether Valhalla
   uses its time-dependent A* (under 500 km) or bidirectional A* (over shortcuts). Both look
   first where the way over the empty network is shortest, by the lower bounds that
   `build-routing.sh` computes for each graph ([ADR 0023](decisions/0023-lower-bounds-for-long-routes.md)).
   The costs that decide are the live ones.
6. The web app shows the closure (with source + age) and lists it under "traffic reports
   along this route" if a route still uses the road.

## Scaling notes

- Web app, tiles and assets are static → CDN.
- Valhalla and the geocoder are stateless read-only services → replicate horizontally. Each
  Valhalla replica needs its own `traffic.tar`; the traffic service would then publish the
  merged speed table and a small sidecar per replica writes it (not built yet, see roadmap).
- The traffic service's heavy part is the first map matching of ~90k locations; afterwards
  the cache makes polls cheap (seconds).
