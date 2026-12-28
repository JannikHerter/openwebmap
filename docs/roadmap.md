# Roadmap

See [coverage by country](data-sources/coverage.md) for what is available where. The dates
below mark milestones, so earlier entries describe a smaller region.

## Milestones
- Vector map, search with autocomplete, place details with opening hours
- Directions (car/bike/foot), alternatives, stops, avoid options, shareable URLs
- Live traffic from Autobahn GmbH (DE) and NDW (NL: speeds, travel times, closures), used in routing
- Browser turn-by-turn navigation with voice and rerouting
- Navigation: speed limits + speedometer, lane guidance, exit signs (2026-11)
- Route profiles: motorcycle, moped, truck with dimensions, bike types, wheelchair (2026-11)
- Optimise stop order, "reachable within" (isochrones), 3D buildings (2026-11)
- Public transport routing + station departures with realtime (self-hosted MOTIS; DE, NL, LU
  at launch) (2026-11)
- Map layers: aerial photos, terrain and contours, rain radar (2026-11)
- Trips planned ahead (depart at / arrive by, scheduled roadworks, optionally avoided), round
  trips, meeting point, following GPX tracks (2026-11)
- Offline maps (saved areas, installable app), live location sharing (end-to-end encrypted),
  sending saved places to another device (2026-11)
- Place cards: street photos (Panoramax), reviews (Mangrove), travel guide (Wikivoyage), air
  quality (DE), live charging (NL, LU) (2026-11); live charging and ad-hoc prices in Germany
  (MobiData BW OCPDB, 2026-12)
- Hiking, cycling and indoor layers from our own OSM tiles; globe view; historic aerial
  photos (NL); street-photo coverage (2026-11)
- Shared bikes and scooters in transit trips (GBFS); EV charging stops (BNetzA register);
  eco routing and energy estimate; parking occupancy (MobiData BW, RDW) (2026-11)
- Navigation: landmarks at turns, side of the street on arrival, traffic lights on the route,
  Belgian street names in one language (2026-11)
- KNMI weather warnings (NL), GIPOD closures (Flanders), air quality in Belgium, writing open
  reviews in the app (2026-11)
- French interface; light/dark setting; live traffic while navigating (reports ahead, switch
  to a clearly faster route); route line coloured by traffic; NDW bridge openings in routing;
  step-free walks for public transport; cycling/walking junction numbers on the map and trips
  by junction numbers; DWD weather forecast on place cards; home/work, notes and lists for
  saved places; share target, `geo:` links and shortcuts for the installed app (2026-11-27)
- Native Android app with Android Auto: map, search, directions, live traffic, turn-by-turn
  navigation with voice, saved places ([android.md](android.md), ADR 0013) (2026-11-27)
- Public transport: Dutch delays no longer drop out (realtime fetched by the transit service,
  one feed at a time; timetables refreshed daily), "local and regional transport only"
  (Deutschlandticket) on the web and Android (2026-12-04)
- What a trip costs next to its litres or kWh, with the own price or a published one, per person if wanted
  ([data-sources/fuel.md](data-sources/fuel.md#trip-cost)) (2026-12)
- Fuel prices: official maximum prices in Belgium and Luxembourg on station cards and in the
  gas station list; German station prices prepared for the MTS-K feed
  ([data-sources/fuel.md](data-sources/fuel.md)) (2026-12-06). Every station's own prices in
  France, Italy and Portugal (2026-12-23), and in Spain (2026-12-25)
- Measured traffic flow beyond the Netherlands: Verkehrslage Hamburg (city-wide, and the
  motorways of the north), loop detector speeds of Flanders (Meten-in-Vlaanderen) and
  Luxembourg (CITA) (2026-12-09)
- Austria, Switzerland and Liechtenstein: map, search, routing, offline regions, aerial
  photos (basemap.at, swisstopo), forecasts; no live traffic there yet, Austrian timetables
  for ÖBB's trains only, the others need an account
  ([research/2026-12-next-countries.md](research/2026-12-next-countries.md))
  (2026-12-10)
- Rain radar in Switzerland, Liechtenstein and Austria: MeteoSwiss's radar composite and
  GeoSphere Austria's nowcast drawn into DWD's frames
  ([data-sources/weather.md](data-sources/weather.md#switzerland-liechtenstein-and-austria))
  (2026-12-11)
- Rain radar in the rest of Europe: EUMETNET OPERA's composite around and between them, without
  a forecast
  ([data-sources/weather.md](data-sources/weather.md#the-rest-of-europe-eumetnet-opera))
  (2026-12-23)
- Public transport in Switzerland and Liechtenstein: the national timetable
  (opentransportdata.swiss), with the timetable year chosen by date
  ([data-sources/transit.md](data-sources/transit.md#opentransportdataswiss-ch)) (2026-12-11)
- Live charging in Switzerland (BFE), weather warnings in Austria (GeoSphere) and Luxembourg
  (MeteoLux); what each country still lacks and where to get it:
  [research/2026-12-country-gaps.md](research/2026-12-country-gaps.md) (2026-12-11)
- Weather warnings in Switzerland, Liechtenstein and other covered countries
  from EUMETNET's MeteoAlarm. Some sea and regional warnings still lack outlines.
  The [request for permission to use EUMETNET's outlines](data-sources/licence-requests.md#meteoalarms-area-outlines) is an unsent draft
  ([data-sources/weather.md](data-sources/weather.md#meteoalarm)) (2026-12-23)
- House numbers from the official registers of Austria (BEV), Switzerland and Liechtenstein
  (swisstopo), where OSM lacks them (~13 % in CH, 6.5 % in AT, [data-sources/addresses.md](data-sources/addresses.md)) (2026-12-11)
- France (without its overseas territories), Monaco, Denmark, Czechia and Slovenia: map,
  search, routing, offline regions, forecasts, aerial photos of France, Monaco and Czechia,
  France's live traffic and fuel prices; timetables for France without the local transport of Lyon, and for Prague, Brno and Plzeň, for all of Denmark, for Slovenia's trains and regional buses
  ([research/2026-12-next-countries.md](research/2026-12-next-countries.md))
  (2026-12-23)
- Expansion to 48 European countries with map, search, routing and offline regions, live traffic in
  Finland, Lithuania and Iceland, fuel prices in Italy and Portugal
  ([which countries, and why not the others](rollout-europe.md#which-countries))
  (2026-12-23, live since 2026-12-24)
- Türkiye: map, search, routing and an offline region. Beyond it, towards Russia, the Caucasus and the Middle East, the map has less detail.
  No timetables, public holidays or weather warnings there yet ([what is missing](rollout-europe.md#türkiye))
  (2026-12-25, live since 2026-12-26)
- Georgia and Armenia: map, search, routing and an offline region each. No routes into Abkhazia and South Ossetia, or over Armenia's closed borders.
  No timetables, weather warnings, rain radar or live traffic there ([what is missing](rollout-europe.md#georgia-and-armenia))
  (2026-12-27, live after their own data build)
- The [Android app](android.md) now supports [offline search and routing](android.md#offline),
  background downloads, reviews and importing and exporting saved places.
  [Signed APKs](android.md#publishing-a-release) are available on GitHub.

Initial feature gap analysis — [research/2026-11-feature-gap.md](research/2026-11-feature-gap.md)

## Next

- **Top blocker for Germany: Mobilithek registration** (account created 2026-12-05, the
  organisation is in review; then subscriptions and a client certificate, see
  data-sources/licence-requests.md). Germany has motorway closures nationwide and
  [regional traffic reports](data-sources/traffic.md). Hamburg supplies traffic levels,
  and the national public transport feed carries service alerts without live delays.
  **Once the organisation is approved**, in this order (offer ids in licence-requests.md):
  1. Autobahn GmbH "Verkehrsmeldungen mit Verlustzeiten": jams with delay times on all
     German motorways (replaces the unofficial Autobahn JSON, ADR 0010)
  2. Stadt Köln: traffic levels on Cologne's main roads and detector speeds
  3. Potsdam: traffic state (DATEX II v3.6)
  4. Autobahn GmbH NL Nord: detector speeds on the motorways of Lower Saxony, Bremen,
     Schleswig-Holstein and Hamburg (point detectors, like Meten-in-Vlaanderen)
- **Traffic**: options and order for more flow:
  [research/2026-12-traffic-flow-gap.md](research/2026-12-traffic-flow-gap.md).
- Predicted speeds for trips planned ahead (depart at / arrive by and scheduled roadworks are
  in, durations are still typical speeds); planned bridge openings (NDW
  `planningsfeed_brugopeningen`) for trips planned ahead
- Historical speed profiles from archived NDW/Autobahn data → `valhalla_add_predicted_traffic`
- **Public transport for Austria** beyond Vienna and ÖBB's trains: an account at Mobilitätsverbünde Österreich (owner), then
  about ten GTFS feeds (data-sources/transit.md)
- **Swiss timetable across the year change**: merge the old and the new year's file into one
  feed once the new year's file is out (until the change, days after the old file's end have
  no Swiss trips: from mid-October in the 60-day window; data-sources/transit.md#opentransportdataswiss-ch)
- Web app — offline routing and search for saved areas
- E2E tests (Playwright) in CI against a tiny test region (`quickstart.yml` sets one up every week, no e2e tests run on it yet)

## Later
- Opt-in anonymous probe data from navigating users (k-anonymous edge speeds)
- Incident reports by users (with moderation / confirmation by others)
- Android app — offline trips across region boundaries, F-Droid distribution and
  Google's review for Android Auto
- iOS app with CarPlay
- More regions and distribution of live speeds to multiple Valhalla replicas
- Speed cameras where legal (not in Germany, §23 StVO)
- Compare Luchtmeetnet with the Dutch stations already supplied by the EEA once its publishers state a licence
