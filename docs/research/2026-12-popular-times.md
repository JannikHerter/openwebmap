# Popular times and live busyness without tracking (2026-12-06)

Google Maps shows "Usually not too busy", a bar chart per hour, "Live: busier than usual" and
a typical visit duration on place cards of shops, restaurants, museums, stations and parks.
It computes them from the location history of its users. We can't copy that data, and we
can't collect it the way Google does (ADR 0004: no accounts, no tracking). This note looks
at what open or privacy-preserving data could stand in for it, and how far each option gets.

**Short answer:** for most places there is no honest substitute. Where an operator publishes
live occupancy as open data, we can do better than an estimate: the real count now, and a
"usually" chart learnt from those counts. This works for **car parks** and, since the
expansion to Switzerland, **six Zürich indoor pools on Android and web**. Crowdsourcing from our own users would need a big user base
before it shows anything, and a GDPR setup the project doesn't have.

Facts marked _(verify)_ come from secondary sources and need a check before we build on them.

## 1. Open live occupancy feeds

Checked on 2026-12-06 (requests to the feeds where they are public):

| Kind | Source | Licence | Live? | Usable? |
|---|---|---|---|---|
| Car parks DE | MobiData BW ParkAPI (`purpose=CAR`) | per publisher; open ones: DL-DE-BY-2.0, CC BY 4.0, CC0 | ✅ | ✅ already used ([parking.md](../data-sources/parking.md)) |
| Car parks NL | RDW SPDP (~300 facilities with open live counts; ~220 more need an account) | CC0 | ✅ | ✅ already used |
| Car parks BE (Ghent) | `data.stad.gent` "Real time bezetting parkeergarages" | Modellicentie Gratis Hergebruik (Flemish open licence, attribution) | ✅ | ✅ added 2026-12-09 (15 car parks) |
| Bike parking DE | MobiData BW ParkAPI `purpose=BIKE`: 79 sites with live data | all from publishers without a licence (`kienzler_*`, `velobrix`) | ✅ | ❌ |
| Footfall NL | Amsterdam Crowd Monitor (`api.data.amsterdam.nl/v1/crowdmonitor/passanten`) | licence field empty | last value 2024-03-28 | ❌ discontinued |
| Footfall DE | hystreet.com laser counters (e.g. Bonn, on the TUMI data hub) | hystreet's own terms: cite hystreet, no resale without consent; not an open licence | daily | ❌ |
| Street counts BE/NL | Telraam (citizen sensors: pedestrians, bikes, cars) | API key; data licence not stated _(verify)_ | hourly | ❌ for now; and it counts streets, not places |
| Swimming pools | No open live feed found in DE/NL/BE/LU. SWM (Munich) has an unofficial JSON endpoint with no licence; Zürich has an open one, but outside the region. Oldenburg, Duisburg and Dortmund publish monthly/yearly visitor statistics only | n/a | ❌ | ❌ |
| Libraries | KIT/Darmstadt/Kassel "Seatfinder" (Wi-Fi based), Trier "PLATO" (door counters) | no open licence stated | ✅ | ❌ (could ask; see open questions) |
| Transit crowding | OpenOV GTFS-RT `vehiclePositions` (NL): decoded, **no occupancy fields**. DELFI (DE): trip updates only. NS and DB have crowding forecasts in their own apps/APIs, not as open data | | | ❌ |
| Museums | Wikidata "visitors per year" (P1174) for big museums | CC0 | yearly | a fact for the card ("2.7 million visitors in 2023"), not busyness |

At the time, car parks were the only place type with usable open live occupancy in our region. Cities
buy footfall counters, pool counters and library seat counters, but publish their data under
the vendor's terms or not at all.

### Update 2026-12-20 · Zürich pools and Berlin Zoo

The [Sportamt Stadt Zürich dataset](https://data.stadt-zuerich.ch/dataset/ssd_spo_badi_aktuell)
(CC0) publishes a snapshot every 15 minutes. Its entrance sensors can count people
repeatedly. The city reports counts about 20% above ticket figures. Both clients show the
published level (1–4) and sensor count without adjusting it or inferring capacity.
We exclude outdoor sites because the sensors run through winter, even at closed pools.
Both match the six indoor sites by exact OSM way (Bläsi, Bungertwies, City,
Käferberg, Leimbach, Oerlikon). Where they can read the weekly public hours, they hide
closed hours. Counts can include non-public sessions, especially in partially open hours.

The places service polls once for the whole city (`PLACES_ZURICH_POOLS=0` disables it).
`GET /api/places/v1/zurich-pools` returns the same snapshot to every card. Each client selects
the site locally. Readings expire after 30 minutes. The history in `zurich-pools.json`
uses the car park algorithm below with sensor counts in place of percentages and each
reading's own local hour. An hour needs two completed days on the same weekday before
it gets a bar. A live reading only overlays a bar for its own hour.

For **Berlin Zoo** I found [annual reporting](https://www.zoo-berlin.de/fileadmin/zoo-berlin/downloads/Investor_Relations/Hauptversammlung/Jahresabschluss_2025.pdf)
but no openly licensed live counts or hourly history on the zoo site or in
[Berlin's data catalogue](https://daten.berlin.de/). The zoo card stays unchanged.
Neither yearly attendance nor nearby station traffic measures crowds inside the zoo.

## 2. Typical patterns from opening hours and category

One could draw a generic curve per category ("cafés peak at 13:00 and 17:00") clipped to the
place's opening hours, labelled "estimate". **Recommendation: don't.** A bar chart next to a
specific place reads as data about that place, whatever the label says: it looks exactly like
Google's chart, which *is* data. It would add no information the opening hours don't already
give, and it would be wrong in the cases that matter (the bakery that's packed at 7:30, the
museum on a rainy Sunday). The place card already says "Open · closes 18:00", which is the
honest part of such an estimate.

## 3. Opt-in aggregation from our own users

The technique exists: the app notices a visit on the device (it stayed at a place for more
than N minutes) and sends "place X, Saturday, 14:00–15:00" without any identifier. The server
only ever sees counts.

### Privacy techniques
- **No identifiers, delayed and batched reports.** No user id, no session, reports sent with
  random delays so the server can't link two reports by time.
- **IP addresses are personal data** (CJEU C-582/14, *Breyer*). A report sent straight to our
  server still links a visit to an IP. Oblivious HTTP (RFC 9458) through an independent relay
  operator separates the two, which means a contract with a second party.
- **k-anonymity threshold:** publish an hour of a place only when at least k (10–20) distinct
  reports fell into it during the window.
- **Differential privacy.** *Central* DP (add Laplace/Gaussian noise to each published count)
  costs little accuracy, but the server sees raw reports. *Local* DP (each phone randomises
  its own report, e.g. randomised response over the 168 hours of a week) needs 10–50× more
  reports for the same accuracy. In between are **distributed aggregation** protocols (Prio /
  IETF DAP, run by ISRG's Divvi Up and used by Mozilla): two non-colluding servers each see
  only a share of each report, and only the sum is revealed. Google says it uses differential
  privacy for its own busyness data _(verify)_.
- **Sensitive places:** a visit to a church, mosque, clinic, sexual-health centre or political
  party office reveals special category data (GDPR Art. 9). These categories must never be
  reported.

### What GDPR would need
- **Legal basis:** consent (Art. 6(1)(a)) for the processing, and for reading the location
  on the device, consent under §25 TDDDG (DE) / the ePrivacy rules in NL, BE and LU. Opt-in,
  off by default, revocable.
- **A controller:** a legal person (association or company) that is responsible, publishes a
  privacy notice (Art. 13), keeps a record of processing (Art. 30) and answers data subject
  requests. The project has none today.
- **A DPIA (Art. 35).** The German supervisory authorities' "must" list includes processing
  location data at scale; this almost certainly needs one.
- **Anonymisation:** only the published aggregates can fall outside GDPR (Recital 26), and
  only if re-identification is not reasonably likely (WP29 Opinion 05/2014). The collection
  step is processing of personal data in any case.
- **Android:** visit detection needs background location. Google Play only allows
  `ACCESS_BACKGROUND_LOCATION` after a declaration and review, for a core feature. The web
  app can't detect visits in the background at all. A smaller variant reports only
  **arrivals**: navigation that ends at a place. That needs no background location, but only
  catches people who navigate there (drivers, mostly).

### How much traffic before it's useful
A "usually" chart has roughly 100 open hours per week. To get each hour within ±25 % (Poisson
noise, n ≥ 16 per hour), and above a k = 10 threshold, a place needs about **1,600 reports in
an 8-week window, so ~30 per day**:

| Place | Visitors/day | Share of visitors who'd have to report |
|---|---|---|
| Busy café or bakery | ~300 | ~10 % |
| Large supermarket | ~2,000 | ~1.5 % |
| Major museum (Rijksmuseum, ~2.7 M/year) | ~7,400 | ~0.4 % |
| Main station (Köln Hbf) | ~280,000 _(verify)_ | ~0.01 % |

Reporting share = OWM users among visitors × opt-in rate × share whose app can detect the
visit. Even with a million users in Germany (~1.2 % of the population), 20 % opt-in and
arrival-only detection, that's well under 0.2 % of visitors. Only big stations, stadiums and
the top museums would get a chart. **Live busyness** ("busier than usual right now") needs
enough reports *within the last hour*, which is out of reach for anything but main stations.

**Verdict:** possible in principle, but it needs a legal entity, a DPIA, a second operator
for the relay or aggregator, and a user base far larger than the project's. Not now. If it
comes back, start with arrival-only reports, DAP-style aggregation and a k threshold, and
exclude Art. 9 categories.

## 4. Recommendation

1. **Built:** "usually busy" charts for car parks, learnt from the operators' own open live
   counts, plus "fuller/emptier than usual" from the live count. It's honest (real
   measurements, no visitor data), needs no new source, and uses the data we already poll.
   Google's chart for a car park is an estimate from phones; ours is the operator's count.
2. **Done 2026-12-09:** Ghent's open real-time garage data (first BE coverage for parking,
   and its history feeds the same chart), and all ~300 open RDW facilities counted every 15
   minutes so their charts fill in too.
3. **Ask publishers:** pools (Stadtwerke), university libraries (Seatfinder) and cities with
   footfall counters could publish their live counts under an open licence. Each one that
   says yes plugs into the same history and chart. Requests are tracked in
   [licence-requests.md](../data-sources/licence-requests.md).
4. **Don't:** category curves labelled as estimates; crowdsourcing before there is a legal
   entity and a much larger user base.

## How the car-park version works

- The places service records each live count it gets (`apps/places/src/occupancy-history.ts`):
  share of spaces taken, per site and hour of the week in local time (one time zone for DE,
  NL, BE, LU). Each hour keeps a per-day mean (a car park polled every 5 minutes counts as
  one day, not twelve). Earlier days weigh 0.85× less with each new day that hour is counted,
  so the last 4 weeks of an hour carry half its weight and the pattern follows the seasons.
  Closed car parks and stale counts (> 2 h old) aren't recorded.
- An hour shows only after it was counted on **2 or more days**. A new instance shows nothing
  for about a week, then fills in over the second week.
- Saved every 15 minutes and on shutdown to `data/places-cache/parking-history.json` (~5 KB
  per car park: ~6 MB and ~20 MB of heap for 1,100 sites, serialised in ~0.3 s, measured
  2026-12-09).
- MobiData BW and Ghent sites are counted at every 5-minute poll (no extra requests). RDW
  facilities are counted every 15 minutes (~300 small requests, 2 at a time);
  `PLACES_PARKING_COUNT_NL=0` turns that off. Only these counts are learnt from, never one
  fetched (or cached) because someone looks at a map: the chart must not show when people
  looked.
- `GET /api/places/v1/parking/typical?id=<site id>` → `{ id, week: [7][24] percent | null,
  since }`, 404 while nothing is known.
- The web card (`parking/UsualOccupancy.tsx`) and the Android card (`LiveInfo.kt`) show a bar
  per hour for a chosen weekday (one hour axis for the whole week), today's current hour with
  the live count drawn over it, and "Learnt from the operator's live counts since <date>, not
  from visitors".
