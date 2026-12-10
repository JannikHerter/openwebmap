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
| Flemish motorways | closures (GIPOD), queues and closures (Verkeerscentrum) | **measured speeds every minute** (built: `miv`) |
| Luxembourg motorways | events | **measured speeds every 5 min** (built: `cita-flow`) |
| Cologne main roads, Potsdam | — | traffic levels (Mobilithek, open licences) |
| Motorways of Autobahn GmbH's Nord branch | events | detector speeds (Mobilithek, GeoNutzV, raw data) |
| Other German motorways | events, closures | jams with delay times (Mobilithek "Verlustzeiten", already planned), not flow |
| Other German cities, Wallonia, Brussels, small towns | — | **nothing open**. Only our own probe data (below) |

## Options

| Option | Coverage | Licence | Effort | What you must do |
|---|---|---|---|---|
| **Verkehrslage Hamburg** (WFS) | ~20,000 directed segments, ~6,400 km: Hamburg down to residential streets, roads around it, motorways of the north | dl-de/by-2-0 (Freie und Hansestadt Hamburg, BVM), from INRIX floating car data | **Built** on this branch | Nothing. Optionally decide whether INRIX-based data published under the city's licence is fine for you (see open questions) |
| **Meten-in-Vlaanderen (MIV)** | 5,113 lane detectors on the Flemish motorways and some regional roads, 1-minute speeds | Modellicentie Gratis Hergebruik v1.0 (the catalogue's DCAT record; the same licence as GIPOD and, as AWV confirmed on 2026-12-09, Verkeerscentrum) | **Built** (2026-12-09), see [Point detectors](#point-detectors-miv-cita) | Nothing |
| **CITA trafficstatus** (LU) | 249 motorway detectors (A1, A3, A4, A6, A7, A13, B40), speed, occupancy, flow | CC0 (data.public.lu) | **Built** (2026-12-09), same code as MIV | Nothing |
| **Mobilithek: Stadt Köln** Verkehrslage (dynamic + static network) and Detektordaten | Main roads of Cologne, level of service in 3 steps every 5 min; detector speeds | dl-zero-de/2.0 | S–M (format unknown until subscribed) | Subscribe once the organisation is approved (offers `110000000002900001`, `110000000002900003`, the static ones, `110000000002899003`) |
| **Mobilithek: Potsdam** Verkehrslage + Stammdaten | Potsdam | CC0 / CC BY 4.0 | S (DATEX II v3.6) | Subscribe (`1059538226858844160`, `1059534705187004416`) |
| **Mobilithek: Autobahn GmbH NL Nord** Fahrstreifendaten (q, v) + Verortung | Motorways of the Nord branch (Lower Saxony, Bremen, Schleswig-Holstein, Hamburg) | GeoNutzV, raw unchecked data | M (detector points, like MIV) | Subscribe (`781571665935880192` + its "Verortung" offer); check whether the provider must approve |
| **Mobilithek: Autobahn GmbH Verkehrsmeldungen mit Verlustzeiten** | All German motorways: jams and closures with delay, every minute | Restricted, free (terms after login) | M (replaces the unofficial JSON, ADR 0010) | Already on the list in licence-requests.md |
| Brussels Mobility counts API | 89 detectors, mostly tunnels | CC0 | S | Nothing to build now: the API returns no value newer than 2026-10-19. Optionally ask Brussels Mobility whether it is discontinued |
| Wallonia (SPW) | — | — | — | Nothing open: the SPW told the CADA in 2026 that no real-time count data set exists |
| Verkeerscentrum Vlaanderen | Flemish queues, closures and roadworks, motorways and regional roads | Modellicentie Gratis Hergebruik v1.0 (confirmed by AWV 2026-12-09) | **Done** (2026-12-09): reads the full version, on by default | Nothing |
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

Both feeds give each detector as a point, without the road it measures. The shared code in
`apps/traffic/src/sources/detectors.ts` (built 2026-12-09):

1. **Driving direction.** MIV: from the lane positions of a cross-section (R10 is the rightmost
   lane; the vector from the rightmost to the leftmost lane turned 90° clockwise). Its
   kilometre point `Kmp_Rsys` can't be used to order the detectors (E19 "kmpt 3.3" has 0,335).
   CITA: one point per direction, so the direction comes from the opposite carriageway, which
   lies to the left in right-hand traffic (a vote over the chain, against the road's direction
   towards growing kilometres). CITA's `inboundTowardsTown` / `outboundFromTown` can't be
   used: on the A13 both directions carry the same label.
2. **Links.** Each detector is linked to the nearest one downstream on its carriageway (MIV:
   `Ident_8` ending in `0001`/`0002`; CITA: the paired codes GT/TG etc.), ahead within 60° of
   its heading, at most 5 km away.
3. **Matching.** Each link is matched as a two-point trace in driving direction (search
   radius 20 m). Where both carriageways are within reach, Valhalla takes the one that leads
   from the first point to the second without a detour, so a correct heading picks the right
   carriageway. Valhalla can't catch a wrong heading (it would match the opposite carriageway
   instead), so the headings were checked on real data: where both directions of a link
   match, the forward match runs closer to the detector points in 353 of 354 links (in a
   sample of 565 links; 3 more matched only backwards or not at all and are not drawn).
   The one exception (E313 near Ranst, `A0130001-10.034 > -9.521`, 672 m) has its lane
   numbering reversed in the configuration: forward it snaps to the westbound carriageway
   13.8 m from the detectors, backwards to the eastbound one at 0.7 m (review, 2026-12-09;
   11 of 1,255 cross-sections have such a heading). So a match must also pass within 10 m
   of both detectors (`MAX_SNAP_M`). Over all links (2026-12-09): median 1.2 m, 99th
   percentile 8.5 m (MIV) and 5.9 m (CITA). The limit drops 7 of 1,082 MIV links (the wrong
   one, four on the R2 and R4 where both directions run 11–20 m away, two more) and 1 of 165
   CITA links (A13, 10.4 m forward, 12.5 m backwards).
4. **Coverage.** Each detector's speed covers the road from halfway to its neighbour, at most
   1.5 km each way; an edge across the middle gets the slower of the two. Only slow-downs are
   written (below 85% of the limit, as for NDW).

MIV values: harmonic mean speed (`voertuigsnelheid_harmonisch`) over the vehicles of all lanes
and classes; 251/252/254 are not speeds; `beschikbaar`, `defect`, `geldig` and
`actueel_publicatie` flag bad data. MIV is served over plain http (the https certificate chain
is incomplete).

Real data (2026-12-06 feeds, the local Valhalla): MIV 1,255 cross-sections with a direction,
1,143 with a value (3 vehicles or more in the minute), 1,086 of them drawn; CITA 185 detectors on the
main carriageways, 184 with a plausible value, all drawn.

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

1. **Now:** merge `hamburg-flow`, `miv` and `cita-flow`, on by default (PR #46;
   `verkeerscentrum` is already on by default, from main). Hamburg covers more German roads with live flow than all other German sources
   together; MIV and CITA give measured flow on the motorways of Flanders and Luxembourg.
2. **After Mobilithek approval:** Autobahn GmbH Verlustzeiten (all motorways), Cologne,
   Potsdam, Autobahn GmbH NL Nord detectors.
3. **Later:** record typical speeds from step 1–2 sources for planned trips. Probe data only
   with an ADR and enough users.
