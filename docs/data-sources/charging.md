# EV charging

Place cards of charging stations and the "Charging" nearby list show **live availability**
per plug ("CCS · 150 kW DC · 2 of 4 free") and, where the operator publishes it, the
**ad-hoc price** ("Without a contract: €0.79/kWh"). The places service
(`apps/places/src/charging`) polls the feeds, keeps them in memory (packed, in 0.05° cells: [hosting.md](../hosting.md#places-memory)) and answers
`GET /api/places/v1/charging?bbox=w,s,e,n`. The bbox is at most 0.25 square degrees, so the
endpoint is no bulk download. The app matches an OSM charging station to the nearest feed
location within 60 m. Browsers never contact the operators.

When more than 500 locations fit, the service keeps the 500 nearest the box centre or
an optional `near=lon,lat` inside the box. Android splits a larger Nearby search in two
and sends the same search centre for both halves, on their shared edge.

Both charging endpoints take `&sources=ndw,chargy,…`: the publishers the client can credit.
Without it they answer with those known before BFE (`ndw,chargy,ocpdb,bnetza`), so an
Android build from before Switzerland never shows a Swiss site as "Source: bfe" instead of
the author, title and link BFE's terms ask for. A new publisher is added to the clients'
lists (web: `charging.ts` `CREDITED`, Android: `Charging.kt` `CHARGING_SOURCE_IDS`) with its
credit line.

| Country | Source | Licence | Live? | Notes |
|---|---|---|---|---|
| NL | NDW DOT-NL (national access point under AFIR): `https://opendata.ndw.nu/charging_point_locations.geojson.gz` | CC0 | ✅ per connector type: `total` / `available`, `power_max`, `connector_type` | ~85,000 locations, ~5 MB gz, refreshed every few minutes. A bbox API exists too (`dotnl.ndw.nu/…/charge-point-data/v1/features`, ≤ 1 deg², 10 req/s), still "under development". OCPI 2.2.1 locations/tariffs snapshots on the same host. |
| LU | Chargy KML (data.public.lu "Bornes de chargement publiques pour voitures électriques") | CC0 | ✅ per connector: `AVAILABLE` / `CHARGING` / `FAULT` … | ~520 stations, 0.7 MB. The URL contains an API key, published on the open data portal. Chargy calls its fast chargers "Type 2" too; ≥ 50 kW is treated as DC (CCS). |
| DE | MobiData BW **OCPDB** (Open ChargePoint DataBase, `api.mobidata-bw.de/ocpdb`): the operators' AFIR feeds from Mobilithek, republished without registration | per source: CC0 or CC BY 4.0, the others Datenlizenz Deutschland 2.0 (the card names each source's contributor with its licence, e.g. "EnBW AG (CC BY 4.0)") | ✅ per charge point, and ad-hoc prices | See [Germany](#germany-live). ~46,500 locations, ~130,000 charge points. |
| DE | Bundesnetzagentur **Ladesäulenregister** (CSV, UTF-8 with BOM, older files Windows-1252, `;`) | CC BY 4.0, attribution "Bundesnetzagentur" | ❌ static | ~119,000 rows in operation (67,000 sites after merging) with operator, plugs and power. The file's URL changes with each release, so the service reads it from the BNetzA "Ladesäulenkarte" page; fetched daily, cached on disk for 30 days. Entries that the OCPDB has live are left out (see below). |
| CH | Swiss Federal Office of Energy (SFOE/BFE), "ich-tanke-strom.ch": OICP files on `data.geo.admin.ch/ch.bfe.ladestellen-elektromobilitaet/` (`data/oicp/…json` charge points, `status/oicp/…json` states) | "Opendata BY ASK": free use, name the source (author, title, link to the dataset), **commercial use only with the SFOE's permission** | ✅ per charge point: `Available` / `Occupied` / `Reserved` / `OutOfService` / `Unknown` / `EvseNotFound` | See [Switzerland](#switzerland). ~20,000 charge points, ~5,200 public sites. |
| BE | Eco-Movement's AFIR API for transportdata.be (`nap-be.eco-movement.com/datex2/v1/locations`, bearer token) | CC BY 4.0, attribution "Eco-Movement" | ❌ static: plugs, power, ad-hoc prices | See [Belgium](#belgium). 17,100 sites, 71,000 charge points (2026-12-14). |

Only "free" connectors count as available (Chargy: `AVAILABLE`; DOT-NL: `available`;
OCPDB: `AVAILABLE`). Feed texts (names, addresses) are rendered as text, never as HTML.

## Germany: live

AFIR (EU 2023/1804, Art. 20) obliges operators to publish static and dynamic data (state of
each charge point, ad-hoc price) on the national access point, in Germany **Mobilithek**.
Mobilithek needs an organisation account and a client certificate per subscription
([licence-requests.md](licence-requests.md#mobilithek)). **MobiData BW** (the state of
Baden-Württemberg's open-data platform, run by NVBW) already subscribes to many of these
feeds and republishes them for all of Germany through its OCPDB, openly, without
registration, each source with its licence (`/v1/sources`, `attribution_license`).

What `apps/places/src/charging/ocpdb.ts` + `ocpdb-feed.ts` do:

- **Sources**: the live sources with `cc-zero` or `cc-by/4.0`, read from `/v1/sources` at
  each snapshot (2026-12-06: chargecloud, e-clearing.net, Eco-Movement, EnBW, EWE, inergia,
  SMATRICS, Taubert, Tesla, Wirelane), and five the API names no licence for: Eulektro,
  Midorion, PBW, Heilbronn Neckarbogen and Albwerk (`MOBIDATA_LICENSED`). MobiData BW wrote on
  2026-12-15 that all data in its dataset is under **Datenlizenz Deutschland – Namensnennung –
  2.0** and naming "MobiData BW ®" is enough ([licence-requests.md](licence-requests.md)). The
  card still names every source with its own licence (EnBW's and Eco-Movement's CC BY 4.0 asks
  for it) next to "MobiData BW (OCPDB)". Left out: `bnetza_api` (we read the register directly),
  `opendata_swiss` (BFE's data with its own terms, also read directly) and any new source
  without a licence until somebody has looked at it.
- **Snapshot**, every 6 hours: `/v1/locations?source_uid=…&country=DEU` and `/ocpi/3.0/tariffs` (2.2
  has other tariff ids than the connectors' `tariff_ids`), pages of 1000, one at a time, each
  parsed as it arrives (only one raw page in memory). The API limits bulk requests (`limit` ≥
  500 or any `offset`) to about one a minute per client and answers 429 beyond that ("fetch
  pages sequentially and retry later"): the feed sends at most one bulk request every 65 s
  (and waits as long, or `Retry-After`, after a 429). A snapshot is ~67 pages (gzip on the
  wire), so about an hour and a half (almost two hours on 2026-12-17, with 31 waits after a 429);
  a broken network or a server error is retried for 10 minutes. Charge points that two hubs carry (Eco-Movement and
  e-clearing.net, ~100 sites on 2026-12-09) are shown once: a live one with prices first. A
  later site that shares only some of them keeps its own and has no state for the shared ones
  (the polls update the first). It is kept on disk
  (`charging-ocpdb.json`, 38 MB, written in pieces to save memory and to answer requests in between) and saved again every 15 minutes; where a status poll
  brought a newer state during the download, that one is kept.
- **States**, every minute: `/v1/evses?source_uids=…&modified_since=…&sorted_by=last_updated&limit=499`,
  the charge points the OCPDB **changed** since the last poll (the filter exists since OCPDB
  2.18.0, 2026-12-15; we had asked for it). `modified_at` is the OCPDB's time, so a report that
  arrives late isn't missed, as it was with the filter by report time that we used before
  (`evse_status_last_updated_since`): of 9,000 points that changed within ten minutes on
  2026-12-17, 23 % had another state in our data, and 45 % of those were reports more than an
  hour old. The OCPDB's record replaces ours, whatever the operator's report time says.
  - The pages follow the report time: the next one asks for `last_updated_since` the last entry
    (a second earlier: the filter is "later than"). An `offset` or a `limit` ≥ 500 would be a
    bulk request, and the snapshot needs those. Paging by `modified_at` doesn't work: the OCPDB
    writes up to ~1,000 points in one second (Eco-Movement's imports), more than a page, while
    at most ~100 share a report second.
  - Changes show when their transaction is done: 0.7 % of them more than a minute after
    `modified_at`, at most 4 minutes (measured over 5 minutes). So a poll looks back a minute
    from the newest change it has seen, and every half hour one goes back to the last such look
    and 5 minutes more. The first poll after a snapshot gets everything since the download
    began: points that are new in it have missed the polls meanwhile.
  - About 2,000 points change a minute in the daytime: ~10 requests of ~25 kB gzip a minute
    (an hour's changes: ~110 requests). MobiData BW's limit is 600 requests a minute over all
    endpoints, next to the bulk limit (counted from the end of the last bulk request); its own
    [access guide](https://github.com/binary-butterfly/ocpdb/blob/main/docs/access_strategies.md)
    recommends the EVSE list every minute with a look-back of 5–15 minutes.
  - MobiData BW asks for a User-Agent with a contact address: set `PLACES_USER_AGENT` in
    `infra/.env` ([hosting.md](../hosting.md#deploying)).
- **Counting**: each charge point counts once per plug group with its state (as in DOT-NL; two
  identical sockets on one charge point are one place to charge, and Eco-Movement's charge
  points listed twice in one site count once, with the newer report);
  `AVAILABLE` is free, `CHARGING`/`BLOCKED`/`RESERVED`/`OUTOFORDER`/`INOPERATIVE` are not,
  `STATIC`/`UNKNOWN` mean no live data (an `UNKNOWN` keeps its time, so an older "free" doesn't
  come back over it). A plug group gets a count only when all of its charge points report a
  state (0.8 % of the groups don't). A household socket next to a Type 2 one
  isn't counted.
- **Prices**: OCPI tariff elements that always apply (no restrictions, or only ones that always
  hold: Eco-Movement writes its normal price with `min_duration: 0`), as €/kWh, €/min and per
  session.
  - VAT is added where `tax_included` is false (some Eco-Movement tariffs write 19 % as
    "0.19"). e-clearing.net's tariffs are net without a rate; MobiData BW takes them as net too,
    but only knows what the source says (2026-12-15). 19 % is added where that makes every price
    of the tariff a whole number of cents (0.378 → €0.45, 0.832 → €0.99), true for 70 of its 100
    energy prices. The others stay without a price: most are round before VAT (0.52 → €0.6188),
    probably gross prices entered as net ones.
  - `TIME` prices are **per hour**, as OCPI says, since OCPDB 2.18.1 (2026-12-15); before they
    were per minute, so for some days the site showed them 60 times too high (€7.14/min in
    Fellbach). A price above €2 a minute isn't believed any more (no price), in case a unit
    changes again. EnBW's blocking fees are 60 times too high at the OCPDB itself (€726 an
    hour); they're restricted, so not shown. Of the time and session prices that
    always apply, the first counts (OCPI's first match): chargecloud often sends "TIME 0"
    first and an unrestricted parking fee further down. That fee's condition isn't known (the
    OCPDB's tariffs have only `min_duration`/`max_duration` restrictions, no times of day), so
    it isn't shown. Energy prices are the exception, as a range (below). 0 €/min and 0 per
    session aren't shown, and a tariff with a time fee that rounds to €0.00 (ChargePoint:
    €0.004/min) gets no price rather than one too low. Where a connector's ad-hoc tariffs
    disagree (10 connectors, Emobility East: €0.69 and €0.59/kWh), it has no price. A tariff
    of only "FLAT 0" isn't free charging (E.ON Drive's and
    Mercedes-Benz's HPC sites use one at Eco-Movement): no price.
  - Blocking fees (EnBW: €0.24/min after 30 min) and time-of-day prices are left out. Tesla
    sends several energy prices without restrictions (one per time of day): shown as a range
    ("€0.47–€0.57/kWh").
  - 60 % of the sites have a price (2026-12-09; e-clearing.net's 14,000 sites have none: all
    its tariffs are net without a VAT rate).
- **Register duplicates**: a register entry (rows of one site merged: only when all have ids)
  is left out when every point has an EVSE id and the
  OCPDB has all of them within 1 km (only a third of the register's points carry one, often in
  another format), a live
  location of the same operator lies within 50 m, or any live location within 15 m (feeds
  often name a roaming network or brand: "Ladenetz", "Aral pulse" for BP). A register entry
  with DC charging isn't left out for live locations without DC (a fast charger next to
  another operator's AC one, or a feed that lists the register's CCS points as AC). Measured on
  2026-12-06: 48 % of the register's rows have a live location within 50 m, 31 % of the same
  operator, 12 % of another operator within 15 m.
  Matching by position is a heuristic: a live site within 15 m can hide another operator's
  register entry with other plugs (Berlin, Prinzenstraße 98: Allego's CCS next to Qwello's
  Type 2), and a rule on plugs would show real duplicates twice (the register keeps only one
  plug per point). EVSE ids in the register would settle it.

**Coverage** (2026-12-06, `data/ev-research` scripts): 129,000 charge points with a live
state, against 214,000 in the register (60 %, an upper bound: the register is incomplete and
not every live point is in it). ≥ 50 kW: 45,000 of 55,000 (82 %); AC: 84,000 of 160,000
(53 %). The big hubs: Eco-Movement (65,000 points: ChargePoint, Ubitricity, Lidl, Shell
Recharge, Aral pulse, TotalEnergies, Ionity, Allego, …), chargecloud (28,000: Stadtwerke),
e-clearing.net (17,000: Ladenetz), EnBW (11,800). The register's biggest operators **without**
a live state: EWE Go (EVSE ids differ, but EWE is in the feed: counted by position), BP
(Aral pulse is in Eco-Movement's feed under its brand), E.ON Drive, Shell, Hamburger
Energiewerke, Pfalzwerke, Mercedes-Benz, eze.network, Qwello, TankE, ALDI, Kaufland. Some
have an open AFIR feed on Mobilithek that the OCPDB lacks (Qwello, GP JOULE, Audi, …); E.ON,
Shell, Pfalzwerke, Mercedes-Benz, eze.network, ALDI, Kaufland and TankE have none under their
own names (checked 2026-12-09; the list is in
[licence-requests.md](licence-requests.md#afir-charging-offers)).

Quirks: Tesla's states stopped on 2026-12-05 and EnBW's on 2026-12-06 (`/v1/sources`,
`realtime_data_updated_at`) for some days; both send again (2026-12-17, EnBW with gaps of
hours). MobiData BW's explanation: Mobilithek has load problems too. A source that sent no states for a day
shows its sites with plugs and prices but no live count (`forgetStates` at each snapshot) until
the first snapshot after it sends states again (single reports in between would read as "0 of
4 free"). `realtime_data_updated_at` is the last state *change* received, so a small source whose
few chargers don't change for a day loses its counts too (no count, never a wrong one). A state older than a day isn't shown as "free" in lists (`freshStatus`). `last_updated`/`status_last_updated` are
the time of the last *change*, so a quiet AC charger's state can be days old and still right.

## Switzerland

The SFOE collects the operators' data (Move, eCarUp, swisscharge, Tesla, IONITY, …) for its
map ich-tanke-strom.ch and publishes it as two OICP files (`apps/places/src/charging/bfe.ts`):

- **Charge points**, ~1 MB gzipped (27 MB of JSON, 20,000 records), regenerated every minute
  but fetched every **6 hours**: sites change rarely. One record per charge point; the service
  groups them into sites by operator and position, and per plug and power. Operators give
  the points of one car park or hub positions a few metres apart: a point within 25 m of an
  operator's site joins it (measured from the site's first point, so chargers along a street
  don't chain), 7,640 sites become ~5,200 (5,172 on 2026-12-11). Records
  with `Accessibility: "Restricted access"` (private and company chargers, ~4,600) and test
  stations are left out. A charge point with several plugs is in the group of each standard
  (CCS and CHAdeMO: found by either plug filter; a household socket next to a standard plug
  doesn't count), as in the OCPDB feed. Tesla's own plug (`Tesla Connector`, 444 records) is
  "other plug"; where the point also has CCS, only CCS is shown. A station's total adds up its groups, so such a point
  counts twice there (~100 of 15,500 points have two standards). OICP doesn't say which facility powers which plug: a
  DC plug gets the fastest DC facility, an AC plug the fastest AC one. Power comes from
  `power`, else amperage × voltage; ~1,150 records have neither (the cards then show no kW).
  Positions: some operators send "lon lat" instead of "lat lon" (26 records, swapped back),
  and a few lie far outside Switzerland (dropped).
- **States**, ~180 kB gzipped, fetched every **2 minutes**. `Available` is free (`Occupied`,
  `Reserved` and `OutOfService` are not); a plug group with one charge point `Unknown`,
  `EvseNotFound` or without a state shows no live count (not "0 of 2 free"). Roaming partners
  report some points too (459 ids twice, mostly Energie 360° copying Move, its copy often
  `Unknown`): a known state wins, of two known ones the owning operator's (the EVSE id begins
  with its OperatorID), which gives ~170 more sites a count (4,800 of 5,200). In the charge
  points' file the same copies (548 ids) are dropped: the owner's record is kept (also a
  "Restricted access" one: a company charger isn't public because a partner lists it) unless
  it has no position, else the first public one with a position. The owner rule decides few
  of them (86 of 548 in December 2026): operators publish under other prefixes than their
  OperatorID (Move as `CH*CCI` and `CH*SOC`, Tesla as `CH*TSL`), so mostly the first public
  copy wins, e.g. 179 `CH*CCI` points Move lists as public and Energie 360° as restricted. A record of an unexpected
  shape is skipped (logged), not the file. Power from amperage × voltage: three phases at
  400 V count √3 × U × I (32 A: 22 kW; from 10 kW on rounded to whole kW, as the operators that give a power write it). A plug of its own (Tesla) on a facility without a type counts as DC above 43 kW when the point has no AC facility (36 sites in December 2026: Tesla's 150 and 250 kW). When the polls fail for **15 minutes** the counts go (the sites stay): old
  counts would look live, also after the next download of the charge points.
- Without charge points (a first start whose download failed, no cache) the states aren't
  fetched; the charge points are tried again every 10 minutes instead of in 6 hours.
- Both files are kept on disk (`charging-bfe-*.json`): after a restart the charge points
  (up to a week old) and states (up to 15 minutes) are served until the next poll. The charge
  points are downloaded again 6 hours after the cached file was, not at each restart (the
  cached file is parsed at each start).
  `PLACES_CHARGING_BFE=0` leaves the source out.
- **Terms.** geocat.ch's metadata says "Opendata BY ASK: free use, the source must be named,
  commercial use only with the data provider's permission"; BFE's own guide
  (github.com/SFOE/ichtankestrom_Documentation) asks the source as "author, title and link
  to the dataset". OpenWebMap is non-commercial (no ads, fees or sponsors), and the card
  says 'Bundesamt für Energie BFE, "Ladestationen für Elektroautos" (Opendata BY ASK)', the
  title linked to the dataset on opendata.swiss and the terms to theirs
  (`@openwebmap/shared/licenses`). If that ever
  changes, ask the SFOE first. For the same reason the test fixtures are hand-written.

## Belgium

Belgium's charge points come from **Eco-Movement's** API for transportdata.be, the Belgian
access point under AFIR (`apps/places/src/charging/ecomovement.ts`, source `ecomovement`):

- **Licence:** CC BY 4.0, free of charge (Eco-Movement's answer of 2026-12-14; transportdata.be
  itself states none). Cards and lists credit "Eco-Movement (CC BY 4.0)".
- **Access:** a bearer token by e-mail from `support@eco-movement.com`, kept in the server's
  `.env` as `PLACES_ECOMOVEMENT_TOKEN` (empty: no Belgian chargers). The fixture
  `test/fixtures/ecomovement-locations.json` is trimmed from the real API.
- **Paging:** `/datex2/v1/locations` sends 1000 sites a page with a `Link: rel="next"` header
  (`limit` above 1000 is ignored; the docs say the snapshot isn't paged). 18 pages, 1–14 MB
  each, uncompressed, on 2026-12-14: 17,100 sites and 71,000 charge points of 71 operators
  (TotalEnergies 5,260 sites, ENGIE Vianeo 3,100, Allego 2,400, MobilityPlus 740, D'Ieteren
  670, Blink 540, 50five 480, DATS 24 440, Eneco, Lidl, Fastned, Ionity, Shell Recharge, …).
- **Limits:** 30 requests an hour per token for `/locations`, 1 request every 10 s per IP for
  everything. The service walks the pages once a day, one every 125 s (~40 minutes), keeps
  the last complete walk if one fails, and saves the parsed sites
  (`charging-ecomovement.json` in the cache, ~5 MB) so a restart doesn't walk again.
- **Prices:** ad-hoc rates (`ratePolicy: adHoc`), net with `taxRate` 21: VAT is added. Prices
  with the same `priceGroupIndex` apply together (as an OCPI tariff element); a group with a
  restriction (`timeBasedApplicability`, e.g. ChargePoint's fee from minute 60) is left out,
  as for the OCPDB.
- **No live state.** Status is meant "one charger at a time" (`/datex2/v1/status/{evse_id}`,
  2 requests/min per charge point, 1 request/10 s per IP): a station with 6 charge points takes
  a minute, and all users share the server's IP. Each `/locations` page does carry the charge
  points' states (`aegiEnergyInfrastructureStatusPublication`, many reported minutes before),
  but a whole walk takes over half an hour within the hourly limit, and Eco-Movement says
  there is no bulk status: not used.
- Some operators pad postcodes to five digits ("07012"): written with four.

Other Belgian datasets on transportdata.be (checked 2026-12-06; none states a licence,
`isopen: false`):

| Dataset | Who | Access | Live | Coverage |
|---|---|---|---|---|
| Road Public Charging Network (OCPI locations file) | Road (E-Flux) | open URL (`roaming.road.io/files/…/locations.json`, 5.5 MB), no licence | ✅ EVSE `status` in the file | 3,580 locations, 8,500 EVSEs (E-Flux, Pluq, Smart-E-Grid, …) |
| Public charging infrastructure Monta | Monta | OAuth app in the Monta portal; no terms published | ✅ `/api/v1/afir/charge-points/status` with a change cursor | BE and DK |
| Tesla-API | Tesla | OCPI credentials (401 without) | ✅ | Tesla |
| EnergyVision (AFIR / DATEX II) | EnergyVision | "communicated via email" | ✅ | EnergyVision |
| Indigo, Gireve EVCI | Indigo, Gireve | static / commercial | ❌ | — |

Road's file would work technically (a 5-minute poll) but states no licence: ask first
([licence-requests.md](licence-requests.md)). Open Charge Map (CC BY 4.0 for its own data) has
no live states.

## Charging stops on long drives

With "Electric car" and a range in the route options (URL `ev=<km>`), the directions panel
plans charging stops (`apps/web/src/directions/ev.ts`):

- The driver says how full the battery is at the start ("Charge at departure", 100 % unless
  changed) and how much must be left at every charger and at the destination ("Keep at least",
  20 %). The reserve is remembered on the device, the charge is not: it is today's. A link has
  both when they differ from these (`evs=`, `evr=`), as its stops were planned with them.
- A stop is looked for in the last 40 % of the way the car gets without touching the reserve. It
  counts on charging to 80 %, because every car gets slow above that. Where there is no charger
  on that stretch, it looks as far as a full battery goes, and then for an earlier one (for the
  first stop the other way round: getting further then uses up the reserve). The last stop
  charges above 80 % too when that saves another stop.
- With less than twice the reserve at the start, up to half of the charge may be used to get to
  the first charger, if there is none before. The plan says when the charge may drop below the
  reserve.
- What the car uses on the way is a range ([below](#what-a-trip-uses)). The stops are planned for
  its upper end, so the reserve is kept on a drive that uses much too.
- Each stop shows the charge on arrival as a range and the one to drive on with, in steps of 5 %,
  and the time in steps of 5 minutes. Charging takes what the next leg needs, at the charger's
  power up to 150 kW, above 80 % at 50 kW at most.
- Candidates come from `GET /v1/charging/along?line=<polyline, precision 5>&within=2000&minKw=50`
  (DOT-NL, Chargy, BNetzA): one request for that stretch of the route (up to 300 km, a
  point every 500 m), answered from the same grid. Of those, fast CCS chargers (≥ 50 kW DC)
  within 1.5 km of the route, the most powerful first, then the nearest; ones the live
  feeds report as fully taken only as a last resort.
- An [own electric car](#own-vehicles) changes three things. Only chargers with one of its plugs
  count (a car with nothing but Type 2: from 11 kW). The size of its battery replaces the assumed
  15.5 kWh per 100 km of range in the charging time and the kWh. And it charges at 70 % of its fastest charging, since
  that is reached only for a while.
- That endpoint has a per-client rate limit of its own (60 at once, then one a second), not
  shared with the place cards' lookups: browsing places doesn't stop a trip from being planned.
- The suggested stops are drawn on the map, numbered as in the list.
- "Add them to the route" inserts the stops as via points in order, so Valhalla routes
  through them and the times include the detour.

Under **Car → Options → Engine**, web and Android show litres and tailpipe CO₂ for
petrol, diesel or a non-plug-in petrol hybrid. Electric uses the range in kilometres
for charging stops and shows kWh. The fuel selection stays on the device. Both clients
apply the [same assumptions](../android.md#car-energy-estimates) to the distance and
duration of each manoeuvre, and for an electric car also the ones below. The separate fuel-saving option caps speed at 100 km/h
(Valhalla `top_speed`).

### What a trip uses

`directions/evUse.ts` (Android `core/api/EvUse.kt`) works out how much of the range each stretch of
the selected route takes, once for a drive that uses little and once for one that uses much:

| What | From | Little | Much |
| --- | --- | --- | --- |
| The car | The range the driver typed. It is read as the maker's (WLTP), which fits a flat road at 90 km/h and 20 °C | | |
| Speed | Length and time of each manoeuvre, on the [curve of a mid-size car](../android.md#car-energy-estimates) | | |
| Climbs | Mean height of each road from the router. 1,000 m up take 6 kWh (2 t). Downhill gives back | 70 % | 45 % |
| Cold | Forecast for the hour the car gets there. Below 20 °C 0.5 % more per degree for driving, and the heating per degree | 0.05 kW | 0.15 kW |
| Heat | Above 25 °C the air conditioning per degree | 0.1 kW | 0.1 kW |
| Load, wind, tyres, driver | Not known | −10 % | +10 % |

- **Heights** are part of the answer the panel already asks for to show the road types
  (`edge.mean_elevation`), so the router gets no more requests. In a tunnel that is the height of
  the mountain above, so tunnels are left out: on Göschenen–Airolo that makes 96 m of climb of 312. Ups and
  downs of less than 20 m are left out too: they are bumps in the height data more often than hills
  (bridges, cuttings). A descent never charges the battery in the plan, since it may be full.
- **Forecast** from `/api/places/v1/forecast` ([weather.md](weather.md#forecast-dwd-mosmix)): one place per 200 km, four at
  most, rounded to 0.01 degrees. For later days it is the middle of the day's range. Where there is
  none it counts with 10 °C, and the panel says so.
- The panel names what it knew: the metres uphill, the temperatures and whose forecast they are
  from, and that the range counts as the maker's figure. Until both have answered it says that it is
  looking for chargers, and shows one plan rather than one that moves.
- Only the selected route is worked out like this. The others in the list count with the same
  climbs and weather, in whole kWh.
- Android Auto knows the forecast but not the climbs, since they would need a request per route.
- A ferry counts as driving at its speed.

Checked in December 2026 against:

- [ADAC, 31 January 2025](https://www.adac.de/rund-ums-fahrzeug/elektromobilitaet/elektroauto/e-auto-autobahn-reichweite-winter/):
  18 cars at 0 °C on a simulated motorway drive with 111 km/h on average used about 50 % more than
  their brochures say, from 10 % to over 80 %. The estimate for that is 25 to 65 % more.
- [Geotab](https://www.geotab.com/blog/ev-heat-pump-range-efficiency/): at 0 °C 81 % of the range is
  left with a heat pump and 71 % without. At 60 km/h the estimate has 82 % and 68 %.
- The heights on openwebmap.org (metres up/down without tunnels): Göschenen–Airolo 96/86,
  Munich–Innsbruck 420/358, Innsbruck–Bozen 954/1,266, Hamburg–Bremen 94/86, Kassel–Fulda 1,012/914,
  Hannover–Magdeburg 126/136. No road was without a height.

These say that the size is right, not that a single car's trip is. Single cars differ by more than
the range shown, as the ADAC's do. Whoever knows their car better types the range it really has at
90 km/h in mild weather.

### Own vehicles

"Add your vehicle" in the route options saves a car, motorcycle, moped or truck by name (web
`directions/vehicles.ts`, Android `core/model/OwnVehicle.kt`): a car with its engine, an electric
one also with its range, plugs, and if the driver knows them the usable battery and the fastest
charging, a truck with its height and weight. Choosing it fills in the route options, so the rest
of the app needs to know nothing about it. The list of charging stations offers a filter for its
plugs. It isn't on from the start, because it hides stations whose plugs OSM doesn't say.

Vehicles stay on the device (`localStorage`, Android's settings). A link has only what it had
before, the range or a truck's size. Opening one with another range is about someone else's car:
the plan then uses the usual plug and battery.

### Why there is no list of car models

A list to choose the car from would save typing, but only if its figures can be trusted. Checked
in December 2026:

- [open-ev-data](https://github.com/open-ev-data/open-ev-data-dataset) 1.24.0 has a fitting
  licence (CDLA-Permissive-2.0) but not the coverage. Of its 1,189 vehicles 781 are marked as sold
  in one of nine large European markets, of 151 models. There is no Kia and no Opel among them, and
  707 have a WLTP range. It doesn't say where a single figure is from: 262 vehicles name nothing but
  a manufacturer's home page. All its changes are by one author, from one week in December 2025.
- The EEA's [monitoring of new cars' CO₂ emissions](https://www.eea.europa.eu/en/datahub/datahubitem-view/fa8b1229-3db6-495d-b18e-9c9b3267c02b)
  (Regulation (EU) 2019/631) covers the cars really registered in the EU, and the EEA's legal
  notice allows reuse with attribution. It was not reachable on 25 December 2026 (HTTP 503), so
  what it says about consumption and range, and for how many models, is still to be measured.
