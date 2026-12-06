# Live traffic flow in Germany, Belgium and Luxembourg (2026-12-06)

Google Maps colours almost every road green, orange or red, including small towns (Riedlingen:
B311, B312, L277), and every route time includes live traffic. OpenWebMap has measured flow
only in the Netherlands (NDW). In Germany, Belgium and Luxembourg it has events and closures.
This note lists what can close the gap with open data, while the registrations are pending
and after them. Sources and their quirks are in [traffic.md](../data-sources/traffic.md).

## Bottom line

Matching Google everywhere isn't possible with open data. Google's city and small-town
coverage comes from the phones of its own users. No German, Belgian or Luxembourg authority
publishes flow for the whole road network. What the open feeds can give:

| Area | Today | Achievable with open data |
|---|---|---|
| Hamburg, its surroundings, motorways of the north (to Bremen, Hannover, Lübeck, Flensburg) | events | **city-wide flow, every 5 min** (built: `hamburg-flow`) |
| Flemish motorways | closures (GIPOD), queues opt-in | measured speeds every minute (MIV, no registration) |
| Luxembourg motorways | events | measured speeds (CITA, CC0, no registration) |
| Cologne main roads, Potsdam | — | traffic levels (Mobilithek, open licences) |
| Motorways of Autobahn GmbH's Nord branch | events | detector speeds (Mobilithek, GeoNutzV, raw data) |
| Other German motorways | events, closures | jams with delay times (Mobilithek "Verlustzeiten", already planned), not flow |
| Other German cities, Wallonia, Brussels, small towns | — | **nothing open**. Only our own probe data (below) |

## Options

| Option | Coverage | Licence | Effort | What you must do |
|---|---|---|---|---|
| **Verkehrslage Hamburg** (WFS) | ~20,000 directed segments, ~6,400 km: Hamburg down to residential streets, roads around it, motorways of the north | dl-de/by-2-0 (Freie und Hansestadt Hamburg, BVM), from INRIX floating car data | **Built** on this branch | Nothing. Optionally decide whether INRIX-based data published under the city's licence is fine for you (see open questions) |
| **Meten-in-Vlaanderen (MIV)** | 5,113 lane detectors on the Flemish motorways and some regional roads, 1-minute speeds | Modellicentie Gratis Hergebruik v1.0 (the catalogue's DCAT record; the same licence as GIPOD). traffic.md said "licence like Verkeerscentrum": that was wrong | M: the sites are points, see [Point detectors](#point-detectors-miv-cita) | Nothing |
| **CITA trafficstatus** (LU) | 249 motorway detectors (A1, A3, A4, A6, A7, A13, B40), speed, occupancy, flow | CC0 (data.public.lu) | S once MIV's point-detector code exists | Nothing |
| **Mobilithek: Stadt Köln** Verkehrslage (dynamic + static network) and Detektordaten | Main roads of Cologne, level of service in 3 steps every 5 min; detector speeds | dl-zero-de/2.0 | S–M (format unknown until subscribed) | Subscribe once the organisation is approved (offers `110000000002900001`, `110000000002900003`, the static ones, `110000000002899003`) |
| **Mobilithek: Potsdam** Verkehrslage + Stammdaten | Potsdam | CC0 / CC BY 4.0 | S (DATEX II v3.6) | Subscribe (`1059538226858844160`, `1059534705187004416`) |
| **Mobilithek: Autobahn GmbH NL Nord** Fahrstreifendaten (q, v) + Verortung | Motorways of the Nord branch (Lower Saxony, Bremen, Schleswig-Holstein, Hamburg) | GeoNutzV, raw unchecked data | M (detector points, like MIV) | Subscribe (`781571665935880192` + its "Verortung" offer); check whether the provider must approve |
| **Mobilithek: Autobahn GmbH Verkehrsmeldungen mit Verlustzeiten** | All German motorways: jams and closures with delay, every minute | Restricted, free (terms after login) | M (replaces the unofficial JSON, ADR 0010) | Already on the list in licence-requests.md |
| Brussels Mobility counts API | 89 detectors, mostly tunnels | CC0 | S | Nothing to build now: the API returns no value newer than 2026-10-19. Optionally ask Brussels Mobility whether it is discontinued |
| Wallonia (SPW) | — | — | — | Nothing open: the SPW told the CADA in 2026 that no real-time count data set exists |
| Verkeerscentrum Vlaanderen (already built, opt-in) | Flemish motorway queues | The Belgian access point transportdata.be lists the "full version" feed as **CC BY** | none | Decide whether that listing is enough to switch it on, or wait for AWV's answer (asked 2026-12-05) |
| Berlin Verkehrsdetektion | 240+ sites | dl-de/by-2-0 | — | Hourly archives only; the live values are only on viz.berlin.de, without a licence. Ask the VIZ for a live feed? |
| "Usual" speeds from our own archive | Only where we have live data | — | M–L | Nothing (see [Usual speeds](#usual-speeds)) |
| Opt-in probe data from navigating users | Wherever users drive | our own | L, plus an ADR | Decide whether you want it at all (see [Probe data](#opt-in-probe-data)) |

Not usable: TomTom/HERE/INRIX free tiers (terms forbid storing and redistribution), Waze for
Cities (partners only), Be-Mobile floating car data on transportdata.be (licence "not
specified", commercial).

## What Mobilithek will actually give

From GovData (which harvests Mobilithek's catalogue), 2026-12-06:

- **No nationwide flow.** The only Autobahn GmbH detector offer is the Nord branch's.
  Bavaria's motorway data on BayernInfo is switching states of the traffic control systems
  and webcams, not speeds.
- **Motorways everywhere: jams with delay times** ("Verkehrsmeldungen mit Verlustzeiten"),
  which gives a jam's extent and delay, not a speed per road.
- **Cities:** Cologne (traffic levels and detectors, open licence), Potsdam (CC0), Hamburg
  (the same Verkehrslage we now read without registration). Heidelberg's traffic computer
  data is open (CC0) but needs an API key and is 15-minute counts. Nothing for Berlin, Munich,
  Düsseldorf, Frankfurt or Stuttgart.

## Point detectors (MIV, CITA)

Both feeds give each detector as a point with road, kilometre point and direction, not as a
line. The plan for a shared `detector-chain.ts`:

1. Group the detectors into chains: one carriageway of one road (MIV: `Ident_8` ending in
   `0001`/`0002` is the main carriageway in one direction, ramps have other suffixes; CITA:
   the id's middle part, e.g. `A1.GT`). Cross-sections are the lanes at the same kilometre
   point (average their positions and speeds, weighted by count).
2. Order each chain by kilometre point and find its driving direction from the geometry:
   in right-hand traffic a carriageway lies to the right of the opposite one, so the side of
   chain A relative to chain B (cross product against the road's direction at the same
   kilometre) tells whether A drives towards increasing kilometres. CITA's
   `inboundTowardsTown` / `outboundFromTown` label isn't usable for this: on the A13 both
   directions carry the same label. Pure function, testable without Valhalla.
3. Map-match consecutive cross-sections in driving order as two-point traces with a small
   search radius (≤ 15 m, so the opposite carriageway ~20 m away isn't picked), with the
   kilometre difference as the expected length (the matcher's plausibility check rejects a
   match that detours).
4. Each detector's speed covers the road from halfway to its upstream neighbour to halfway
   to its downstream one, at most 1 km each way. Only slow-downs are written (as for NDW).

MIV values: `voertuigsnelheid_rekenkundig` per vehicle class with `verkeersintensiteit` as
weight; 252 means "no vehicles", `defect`/`beschikbaar`/`geldig` flag bad data. MIV is served
over plain http (the https certificate is for another host).

## Usual speeds

Nothing is archived today: the traffic service keeps only the current snapshot. Typical
speeds can only come from our own sources, so they fill **gaps in time** (a feed outage, a
trip planned for Monday 8:00) but **not gaps in space**: they add nothing where no feed
exists, which is most of Germany.

Design, if wanted:

- Record per matched edge and 15-minute slot of the week a running mean of the measured
  speed (NDW, Hamburg, MIV, CITA): a small SQLite table next to the match cache. Key by OSM
  way id, direction and position along the way, not by GraphId, so a graph rebuild doesn't
  lose the history.
- After ~4 weeks, write Valhalla's predicted traffic (`valhalla_add_predicted_traffic`, 2016
  speeds per edge) in the graph build, so planned trips (depart at / arrive by) get typical
  durations instead of free-flow ones.
- On the map, an edge without a live value but with a typical one may be drawn as "usual"
  in a muted style, never as live.

## Opt-in probe data

The roadmap calls this the only way to get city-wide traffic, and that is right. Design that
keeps ADR 0004 (no accounts, no tracking):

- **Opt-in, off by default**, its own switch in the settings, only while navigating. The
  app explains what is sent.
- **Computed on the device.** The app already knows the route. It cuts its GPS track into
  the route's road segments and computes the speed per segment. It drops the first and last
  ~500 m of every trip and any segment it stopped on for long (home, work, parking).
- **What is sent:** `(OSM way id, direction, speed km/h, 5-minute slot)`, batched and
  delayed by a random 1–5 minutes, without any device or trip id. Sent through our gateway
  like everything else; the gateway doesn't log the body, and the IP address isn't stored.
- **Aggregation in memory:** per segment and slot, the median of the reports, published only
  when at least k reports arrived (k = 3–5). Raw reports are never written to disk. The
  aggregate becomes a `TrafficSource` ("probe") like the others.
- **Abuse:** a few fake reports could invent a jam. Plausibility checks (no speed far above
  the limit, agreement with neighbouring segments), a cap on how much probe data may slow a
  road, rate limits per IP in memory. Privacy Pass-style tokens later if needed.
- **Law:** locations are personal data under the GDPR. Consent (the opt-in), minimisation
  (no ids, no traces) and the privacy notice cover it. Needs an ADR first.
- **The catch: critical mass.** Probe data only works where enough people navigate with
  OpenWebMap at the same time. At today's user numbers it would show almost nothing for a
  long time. Worth building only once there are many navigating users.

## Recommendation

1. **Now:** merge `hamburg-flow` (this branch). It covers more German roads with live flow
   than all other German sources together.
2. **Next, no registration:** MIV and CITA with the shared point-detector code. That gives
   measured flow on the motorways of Flanders and Luxembourg.
3. **Your decision:** switch on `verkeerscentrum` on the strength of the transportdata.be
   listing (CC BY), or wait for AWV.
4. **After Mobilithek approval:** Autobahn GmbH Verlustzeiten (all motorways), Cologne,
   Potsdam, Autobahn GmbH NL Nord detectors.
5. **Later:** record typical speeds from step 1–4 sources for planned trips. Probe data only
   with an ADR and enough users.
