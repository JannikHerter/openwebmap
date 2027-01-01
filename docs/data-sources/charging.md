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
lists (web: `charging/sources.ts` `CREDITED`, Android: `Charging.kt` `CHARGING_SOURCE_IDS`) with its
credit line.

| Country | Source | Licence | Live? | Notes |
|---|---|---|---|---|
| NL | NDW DOT-NL (national access point under AFIR): `https://opendata.ndw.nu/charging_point_locations.geojson.gz` | CC0 | ✅ per connector type: `total` / `available`, `power_max`, `connector_type` | ~85,000 locations, ~5 MB gz, refreshed every few minutes. A bbox API exists too (`dotnl.ndw.nu/…/charge-point-data/v1/features`, ≤ 1 deg², 10 req/s), still "under development". OCPI 2.2.1 locations/tariffs snapshots on the same host. |
| LU | Chargy KML (data.public.lu "Bornes de chargement publiques pour voitures électriques") | CC0 | ✅ per connector: `AVAILABLE` / `CHARGING` / `FAULT` … | ~520 stations, 0.7 MB. The URL contains an API key, published on the open data portal. Chargy calls its fast chargers "Type 2" too; ≥ 50 kW is treated as DC (CCS). |
| DE | MobiData BW **OCPDB** (Open ChargePoint DataBase, `api.mobidata-bw.de/ocpdb`): the operators' AFIR feeds from Mobilithek, republished without registration | per source: CC0 or CC BY 4.0, the others Datenlizenz Deutschland 2.0 (the card names each source's contributor with its licence, e.g. "EnBW AG (CC BY 4.0)") | ✅ per charge point, and ad-hoc prices | See [Germany](#germany-live). ~46,500 locations, ~130,000 charge points. |
| DE | Bundesnetzagentur **Ladesäulenregister** (CSV, UTF-8 with BOM, older files Windows-1252, `;`) | CC BY 4.0, attribution "Bundesnetzagentur" | ❌ static | ~119,000 rows in operation (67,000 sites after merging) with operator, plugs and power. The file's URL changes with each release, so the service reads it from the BNetzA "Ladesäulenkarte" page; fetched daily, cached on disk for 30 days. Entries that the OCPDB has live are left out (see below). |
| CH, LI | Swiss Federal Office of Energy (SFOE/BFE), "ich-tanke-strom.ch": OCPI 2.3.0 API (`api.emobility-prod.prometheon.bfe.admin.ch/ocpi/`) | "Opendata BY ASK": free use, name the source (author, title, link to the dataset), **commercial use only with the SFOE's permission** | ✅ per charge point, and ad-hoc prices | See [Switzerland](#switzerland). 6,060 sites, 17,900 charge points (2026-12-25). |
| BE | Eco-Movement's AFIR API for transportdata.be (`nap-be.eco-movement.com/datex2/v1/locations`, bearer token) | CC BY 4.0, attribution "Eco-Movement" | ❌ static: plugs, power, ad-hoc prices | See [Belgium](#belgium). 17,100 sites, 71,000 charge points (2026-12-14). |
| BE | INDIGO Group, DATEX II via transportdata.be | ODbL 1.0 | ❌ static | [89 car parks](#indigo), no key required. |
| FR | "Base nationale des IRVE" (transport.data.gouv.fr): one CSV for the charge points, one for the states | Licence Ouverte 2.0 | ✅ per charge point | See [National access points](#national-access-points). 40,500 sites, 182,000 charge points, 48 % with a state. |
| FI | Fintraffic's AFIR API (`afir.digitraffic.fi`) | CC BY 4.0 | ✅ per charge point, and ad-hoc prices | [National access points](#national-access-points). 5,500 sites, 33,900 charge points. |
| LT | Via Lietuva (`ev.vialietuva.lt`, OCPI 2.3.0) | CC BY 4.0 | ✅ per charge point, few prices | [National access points](#national-access-points). 1,760 sites, 5,800 charge points. |
| IE | Transport Infrastructure Ireland's Data Exchange Platform (`dxp.tii.ie`, OCPI) | CC BY 4.0 | ✅ per charge point, few prices | [National access points](#national-access-points). 1,280 sites, 4,100 charge points. |
| GR | Ministry of Infrastructure and Transport (`electrokinisi.yme.gov.gr`, OCPI in ZIP files) | CC BY 4.0 | ✅ per charge point, and ad-hoc prices | [National access points](#national-access-points). 4,270 sites, 10,200 charge points. |

For the additional feeds in Hamburg, Paris, Denmark, northern Italy and the UK,
see [City and operator feeds](#city-and-operator-feeds).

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
- **Register coordinates**. Some operators supply a city centre for a street several
  kilometres away. For postcodes with at least five rows we leave out points over 15 km
  from the median position. In urban districts (`Kreisfreie Stadt`, `Stadtkreis`) we also
  leave out points over 5 km away if the same street and house number plus two other
  numbers on that street appear within 2 km of the median. We use the first number of
  a range. Villages can share a postcode and repeat street names, so they keep the wider
  limit. We never move a charger to another site's coordinates. The 2026-12-08 register
  lost four listings under the urban rule, including one in central Cologne whose
  address the register also places 6.7 km away.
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

The Swiss Federal Office of Energy (SFOE/BFE) collects the operators' data for its map
ich-tanke-strom.ch and publishes it since December 2026 as an OCPI 2.3.0 API, open and without
registration ([documentation](https://github.com/SFOE/ichtankestrom_Documentation)). The two OICP files
on `data.geo.admin.ch` that we read before are retired: since 2026-12-18 they are empty lists, with status
200. The API runs through the same code as the [national access points](#national-access-points)
(`live-feed.ts`, source `bfe`), and what is written there about states, sites, prices and
failures holds here too.

| Asked | Size (gzip) | How often |
|---|---|---|
| `/tariffs?limit=1000&offset=…` | 5 pages, 0.1 MB | 6 h |
| `/locations?limit=1000&offset=…` | 11 pages, 1.5 MB | 6 h ("updated several times a day") |
| `/status?limit=5000&date_from=…`, all | 5 requests, 2.7 MB (not compressed) | 6 h, with the locations |
| … the changes since the last poll | 2 requests, ~70 to 160 states each, ~25 kB | 2 min |

That is ~64 requests an hour. The limit is 2,000 in 5 minutes per IP address (answer: HTTP 403).

- **States** come from `/status` only: those inside `/locations` are days to weeks old (of 2,051 charge
  points that had changed in the last hour, 633 had another state there). `date_from` filters by when
  a state reached the SFOE, which isn't in the answer. An answer has at most 5,000 states and doesn't say
  that there are more (the documentation promises a `Link` header), so the next page begins a
  minute before the median operator's time of the last hundred, until a page brings nothing new. (A page
  that isn't full doesn't end it: the SFOE may give fewer at a time one day, and most chargers would
  silently lose their state.) No change in the whole country for an
  hour means that the table isn't written any more: the counts go.
- **Sites** are one operator code's charge points within 25 m. Their ids (`bfe:CH*EXA@8.53512,47.37524`)
  have the same form as before the API, so a saved place finds its site where code and position are
  the same. Elsewhere the apps take the nearest site within 60 m. The card names the `suboperator` where there is one:
  "JOYA (swisscharge)" is the operator of EWZ's and IWB's chargers too.
- **Liechtenstein** is in it with 4 sites (12 charge points). A few positions elsewhere (Malta, Munich) are
  left out.
- **Private** locations aren't returned at all. Some that are in the list say in their names that they
  aren't for everyone ("Mitarbeiterparkplatz 1", "Parkplatz 44 (Privat)", "Testumgebung"): 88 sites, left out.
- **Prices** in francs, new with the API. Where a plug has a tariff of type `AD_HOC_PAYMENT`, only that one
  counts (Migrol has one without a type next to it). eCarUp's include VAT; most others are net with
  8.1 % and make whole cents (0.4625 → 0.50). Many have a fee of 0.50, 1.00 or 2.00 an hour, which two
  decimals a minute can't show ([below](#national-access-points)): no price, for 6 % of the sites. `tax_included: "N/A"` isn't a price with VAT. The
  tariffs don't follow the hour (one of 4,301 had changed within a day), but the rule for those that do
  holds here too.
- **Fewer operators than before**: Move and TCS are hidden in the SFOE's own list of operators with data
  still at zero, and Tesla isn't in it (2026-12-25).
- `PLACES_CHARGING_BFE=0` leaves the source out.

| 2026-12-25, 08:36 UTC | |
|---|---|
| Sites, charge points | 6,057, 17,908 |
| Charge points with a live state | 86 % (14 % have none at the SFOE: eCarUp 1,169, `EPO` 835, AVIA 389, …) |
| Sites with a price | 35 % |

**Terms**, read on 2026-12-25 in the documentation ("How to access the data"): "Open use. Must provide the
source. Use for commercial purposes requires permission of the data owner." and "You must provide the
source (author, title and link to the dataset)." opendata.swiss has the dataset as "Opendata BY ASK"
(`terms_by_ask`), still with the old files. These are the terms we had before. OpenWebMap
is non-commercial (no ads, fees or sponsors), and the card says 'Bundesamt für Energie BFE,
"Ladestationen für Elektroautos" (Opendata BY ASK)', the title linked to the dataset on opendata.swiss
and the terms to theirs (`@openwebmap/shared/licenses`). If that ever changes, ask the SFOE first. For
the same reason the test fixtures are written by hand.

## Belgium

Alongside [INDIGO](#indigo), we use **Eco-Movement's** API for transportdata.be, the Belgian
access point under AFIR (`apps/places/src/charging/ecomovement.ts`, source `ecomovement`):

- **Licence:** CC BY 4.0, free of charge (Eco-Movement's answer of 2026-12-14 and
  [both catalogue resources](../research/2026-12-licences-ev.md#belgium-ev-be)). Cards and lists credit "Eco-Movement (CC BY 4.0)".
- **Access:** a bearer token by e-mail from `support@eco-movement.com`, kept in the server's
  `.env` as `PLACES_ECOMOVEMENT_TOKEN` (empty: no Eco-Movement sites). The fixture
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

For the [other Belgian operators](../research/2026-12-licences-ev.md#belgium-ev-be),
Monta now specifies CC BY 4.0 for positions and availability but requires a registered
app. Road's public file and Mobiflow's two files still lack explicit reuse terms.

### INDIGO

[INDIGO Group, Belgian electric vehicle charging stations](https://transportdata.be/dataset/27f1357d-71ee-48cb-84a1-96f3f4f034b8/resource/d4bc8ddd-c80f-4330-98e5-d86e5b2147c3)
([DATEX II XML](https://transportdata.be/dataset/27f1357d-71ee-48cb-84a1-96f3f4f034b8/resource/d4bc8ddd-c80f-4330-98e5-d86e5b2147c3/download/indigo-data-evcharging-static-datexii.xml)).
The resource specifies the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The modified INDIGO database is available under that licence. To reproduce it under
section 4.6, use the XML above with the complete transformation in
[`indigo` and `NetworkPoints.finish`](../../apps/places/src/charging/regional-points.ts)
and [`SiteCollector`](../../apps/places/src/charging/site-collector.ts).
The clients link here from the credit line.

We check daily while serving Belgium (`PLACES_CHARGING_INDIGO=0` disables it).
On 28 December 2026 the file was dated 10 December despite a weekday update schedule.
We accept inventories up to 90 days old, keep a successful fetch in memory for up to
seven days on error and never infer occupancy. The 89 all-hours sites had 2,485
distinct charge points with Type 2 AC at 7.4 or 22 kW. One repeated socket on one
point counts once. Separate car parks can be within 25 m, so each keeps its site ID.

The inventories stay separate. Ask for `sources=indigo` to see just these sites.
When a client asks for both, [the service](../../apps/places/src/charging/store.ts)
prefers Eco-Movement where it lists all the site's charge point IDs within 100 m.
It keeps the INDIGO site if any IDs are missing. No prices or records are copied
between the two databases.

## National access points

France, Finland, Lithuania, Ireland and Greece publish all their operators' charge points in
one place, openly and without registration. They share the code, also with [Switzerland](#switzerland): `live-feed.ts` (addresses and
polling), `irve.ts` (France's CSV), `ocpi.ts` (the others), `live-states.ts` (which states
are believed) and `site-collector.ts` (which charge points are one site).

| Source id | Files | Bytes | Sites / states asked every |
|---|---|---|---|
| `irve` | `proxy.transport.data.gouv.fr/resource/` `consolidation-transport-irve-statique`, `consolidation-nationale-irve-dynamique` | 133 MB (not compressed), 1.9 MB | day / 5 min |
| `fintraffic` | `afir.digitraffic.fi/api/charging-network/v1/` `locations/all`, `locations/statuses/all`, `tariffs/all` | 1.5 MB, 0.5 MB, 0.1 MB | 6 h / 5 min |
| `vialietuva` | `ev.vialietuva.lt/ocpi/2.3.0/` `locations?limit=1000&offset=…` (sites and states), `tariffs` | 0.2 MB, 0.06 MB | 6 h / 5 min |
| `tii` | `dxp.tii.ie/ocpi/` `static`, `dynamic`, `tariffs` | 3.6 MB, 0.7 MB, 0.2 MB (not compressed) | 6 h / 5 min |
| `yme` | `electrokinisi.yme.gov.gr/public/static_files/` `GR.IDRO.static.data.latest.json.zip`, `GR.IDRO.dynamic.data.latest.json.zip` | 1.5 MB, 0.9 MB | day / 10 min |

Only Greece names an interval (static once a day, dynamic every 10 minutes). France writes its
static file every night, Fintraffic its files every minute; TII asks not to poll excessively.
Five minutes is as often as we ask the Dutch feed. Together: ~46 MB an hour for the states and
~160 MB a day for the sites, ~11 s of CPU an hour. All feeds that come as whole files take turns
(`in-turn.ts`: these, the Dutch, the Luxembourg and the German register), so no two big files are
parsed at once. The OCPDB and Eco-Movement don't wait: they read page by page, over an hour or so.

A feed runs only while its country is served (`servedCountries()`), and its sites go when it no
longer is. `PLACES_CHARGING_IRVE=0`, `…_FINTRAFFIC`, `…_VIALIETUVA`, `…_TII` and `…_YME` switch one
off. The parsed sites are kept on disk (`charging-<id>.json`, at most 30 days), without a state
until the first poll.

**When a feed breaks.** An empty list, or one with fewer than half of the sites we have, is taken
for an outage: the last good sites stay, for up to 30 days, also over a restart, and the log says so
with both numbers and the date of the sites we keep. The list is asked for again after an hour, then
two, four … up to a day. After 30 days a shorter list is believed; an empty one never. A list with
less than 90 % of the sites is taken, and logged. The same goes for states: an answer with fewer than
half of the charge points that the last one had is refused, and when nothing better comes the counts
go after three intervals (at least a quarter of an hour). Both show as failures in `/v1/sources`
([hosting.md](../hosting.md#feeds-that-are-too-old)): a line for the sites and one for the states.

**What counts as a state** (measured in the files of 2026-12-25):

- Reports are dropped when the **operator** went quiet: no report from any of its charge points
  for a day (operators with up to 100 charge points), less for bigger ones, an hour from 2,400 on.
  That morning it applied to Freshmile (8,700 charge points; its states come in a file now
  and then), E.Leclerc, SIPPEREC and others in France, Helen in Finland and Blink in Greece (500
  charge points, the last report 9 days old, 174 of them "charging").
- **A single charge point** that has been "free" or "charging" for two weeks isn't believed. In
  France, 9,000 "free" reports were older than a week, 5,500 than two, and 2,150 than three
  months. "Out of order" may last.
- A time more than 10 minutes in the future isn't believed (Lithuania has some in 2031).
- Times without a zone are local time in France and Lithuania, UTC in Greece. For France: the
  charge points that have the same report in both forms differ by exactly one hour, two in summer.
- When the polls fail, or the file's own date gets old, the counts go (above).

**Sites:** stations of one operator within 25 m are one site. Positions must lie in the country (or
within ~1.5 km of our simplified border); swapped coordinates are swapped back. A household socket
next to a standard plug isn't counted, nor are two identical sockets on one charge point.
Locations with `publish: false`, planned and removed charge points are left out, and sites whose
names say that they are for staff, tenants or tests (`not-public.ts`: "PARKING COLLABORATEURS",
"Mitarbeiterparkplatz", "Testumgebung", but not "Visiteurs / Collaborateurs"). Persons who run one or
two chargers aren't named.

**Prices** need to be ad hoc, unconditional, and certain to include VAT: `tax_included` is `YES`, or
the net price isn't a whole number of cents and with the VAT rate becomes one (Greece: 0.4245 + 6 % =
0.45). Greece's EVR writes 0.41, 0.50 and 0.65 with a rate of 6 %. Those are gross prices, and 0.50 would
have become 0.53 by chance. A tariff with a minimum price has none either. Most tariffs in
Ireland and Lithuania say neither. They look gross but some are net: ESB's fee of 27.52 an hour is
the €0.50 a minute on its website without VAT. Those have no price. A fee under a condition leaves the
tariff without a price, except one that begins after some time, as for the OCPDB ("free for the first
4 hours, then 3.00 an hour" is such a one). The apps show two decimals. Where that changes a price by
more than 5 %, the tariff has none: 0.30 an hour is 0.005 a minute, and "0.01" would be double.

**Power:** a Type 2 socket with more than 45 kW of AC (operators write up to 500) has an unknown power.
Tesla's older chargers have DC on Type 2, and keep theirs.

**After a restart** every feed shows its last sites at once, without counts, before it waits for its turn.
Switzerland is asked first and France, with its 133 MB, after it.

| 2026-12-25, ~08:15 UTC | FR | FI | LT | IE | GR |
|---|---|---|---|---|---|
| Sites | 40,460 | 5,484 | 1,759 | 1,280 | 4,273 |
| Charge points | 181,829 | 33,880 | 5,772 | 4,091 | 10,146 |
| … with a live state | 48 % | 95 % | 99.7 % | 96 % | 84 % |
| Sites with a price | 0 | 47 % | 9 % | 5 % | 35 % |

### France

- **Licence:** Licence Ouverte 2.0 (`lov2` in the catalogue, read 2026-12-25,
  [dataset](https://www.data.gouv.fr/datasets/685965d0ab901919e14a4a1b)). It asks for the source and
  the date of the data.
- 126,000 of 184,600 charge points have a line in the dynamic file, 16,400 of them two or more
  (from two publishers): the newest counts, of two from the same second the one that isn't free.
  "libre" is only free with `en_service`.
- Left out: "Accès réservé" in a car park for customers only (elsewhere the flag says nothing: Electra,
  IONITY and Indigo set it for all of theirs), chargers for two-wheelers only (the flag counts up to
  7.4 kW AC), and 860 stations outside metropolitan France, most of them overseas.
- The file has one power per charge point: next to a DC plug, a Type 2 plug's power isn't known, nor
  where the file says 150, 300 or 720 kW and only Type 2 (157 sites).
- Prices are free text only, so there are none. Tariffs come with version 3 of the schema (June 2027).
- 273 pairs of sites within 15 m have the same plugs under two operator codes and are probably listed twice.

### Finland

- **Licence:** "Fintraffic's open data is licensed under the Creative Commons 4.0 By license"
  (https://www.digitraffic.fi/en/terms-of-service/, read 2026-12-25). The credit names the publisher,
  links the source and the licence, and says that we changed the data.
- A quarter of the charge points are household sockets at car heating posts (eParking), shown as
  "Other". `FI*001` is Virta's code for hundreds of owners.
- One operator (`NES`) writes its 58 ad-hoc tariffs at every full hour, and 4 of them had another price
  at 09:00 UTC than at 08:00 (2026-12-25). As in Lithuania, a tariff written within a day has no price.

### Lithuania

- **Licence:** "The data is published under the Creative Commons Attribution 4.0 International license
  (CC BY 4.0) and ODC-BY" (https://ev.vialietuva.lt/en/data-provision, read 2026-12-25); changes must be
  indicated.
- Pages are cut before the locations that aren't public are taken out: a page of 1,000 has fewer, and only
  `x-total-count` says which is the last (the `Link` header is malformed).
- Stuart Energy's prices follow the power market (15 of its 914 tariffs had another one 22 minutes
  later), and we read them every 6 hours: a tariff changed within a day gives no price.
- `evse_id` isn't unique (105 ids twice), so charge points go by operator and `uid`.

### Ireland

- **Licence:** "Data is licensed to such data users on the basis of the Creative Commons Attribution 4.0
  International (CC BY 4.0) licence" (https://www.zevi.ie/data-exchange-platform-dxp-api-service, read
  2026-12-25).
- 1,100 connectors have no power: voltage × current gives it.

### Greece

- **Licence:** "Τα δεδομένα διατίθενται υπό την άδεια : Creative Commons Attribution 4.0 International"
  (https://data.gov.gr/dataset/7293d8cd-c2a9-41a8-ba01-0678806aaa56, both files, read 2026-12-25).
- The tariffs are in the dynamic file, at each connector. nrg (2,000 connectors) and Protergia give prices
  that don't come to whole cents with their VAT rate, probably gross already: not shown.

## City and operator feeds

These are partial even where a file covers the whole of one operator. Each runs only
while its country is served. Set `PLACES_CHARGING_<ID>=0` with the upper-case id to
turn it off. See `regional-feeds.ts` for the requests, `city-states.ts` for matching and
`regional-points.ts` for the operators. A failed poll, a truncated page or a drop to
less than half as many records leaves the last snapshot for up to 15 minutes (25 for
Evolt and Green Mobility). A city then falls back to the national data. The service
never saves these live counts on disk.

### Hamburg

[Elektro Ladestandorte Hamburg](https://suche.transparenz.hamburg.de/dataset/elektro-ladestandorte-hamburg40),
Freie und Hansestadt Hamburg, Behörde für Wirtschaft und Innovation
([dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0)). Every five minutes we ask
SensorThings for the latest observation per datastream. Each stream describes a
charge point on a public station. We check the Thing's asset id against the point
name, take the time from `phenomenonTime` and count only `AVAILABLE` as free.
`SUSPENDEDEV` still has a car connected. A Type 2 socket with Schuko is one point.

Both Hamburg and Paris supplement a single group of identical plugs at a national
site. Every point must have a unique matching id, the right connector and a report
less than a day old within 50 m. The feed must have news within half an hour. Neither
city adds pins, changes power nor replaces an existing count. Clients must ask for
both sources. The original ids remain those of the national site.

On 27 December 2026 Hamburg returned 2,606 streams. With the local Bundesnetzagentur
register we could show 606 counts at sites with 1,472 points before the OCPDB
duplicate filter. The OCPDB still takes precedence. Source ids are `hamburg` and
`bnetza`.

### Belib

Ville de Paris, Direction de la Voirie et des Déplacements, with Total Marketing
France. [Inventory](https://opendata.paris.fr/explore/dataset/belib-points-de-recharge-pour-vehicules-electriques-donnees-statiques/information/)
daily, [availability](https://opendata.paris.fr/explore/dataset/belib-points-de-recharge-pour-vehicules-electriques-disponibilite-temps-reel/information/)
every five minutes. A failed parse or a join without recent observations clears
the inventory so the next poll can recover from a changed or malformed table.
We use `last_updated` of the point. In-service, unrestricted
Type 2 points for cars only. The local id must match the dynamic id exactly, and
without stars it must match both the roaming id and the national IRVE point.
`Disponible` means free. Charging, maintenance and reservations count as unavailable.
An unknown state or a conflicting national observation as recent or newer keeps the
city count off. In a replay on 27 December, 323 of 405 national sites with operator
code FRV75 already had counts. The city filled 12 gaps.

The modified Belib’ data are available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The city reports stay separate. We combine them only when answering a request for
`irve,belib`. Asking for `irve` alone gives the unchanged national data. To reproduce
the changes under section 4.6, use the two exports above and the
[national base](https://www.data.gouv.fr/datasets/685965d0ab901919e14a4a1b)
(Licence Ouverte 2.0). The complete transformation is public in
[the charging service](../../apps/places/src/charging/), in particular
[`belib` and `CityStates.supplement`](../../apps/places/src/charging/city-states.ts)
and the [IRVE parser](../../apps/places/src/charging/irve.ts). No city content
enters the national cache or the other databases.

### LetEl in Denmark

[SoftControl A/S, LetEl](https://businessservice.dataudveksler.app.vd.dk/api/Dataset/1314),
CC BY 4.0, `letel`. Every five minutes we read both DATEX II files and join
the public chargers to their states by refill point reference and version. Power at
the socket is in watts. The publisher timestamps the whole status snapshot
(`publicationTime`, accepted for ten minutes). The separate price update time
says nothing about occupancy. The two 11 kW points on 27 December had one
`available` and one `unknown`.

### Green Mobility in northern Italy

[STA and NOI Open Data Hub](https://charge.greenmobility.bz.it/it/) publish the
charging data under CC0. Every ten minutes `greenmobility` reads Route220's
measurements for active stations and plugs. We use public 24/7 stations with a
single outlet per point and matching plug, outlet and station ids. Only a
measurement of 1 together with `AVAILABLE` is free. We require `mvalidtime`
within two ten-minute periods. Other origins returned readings from 2021 or 2025.

Route220 gives kW. We checked the same EVSE ids in the daily
[GSE PUN municipal files](https://cruscotto-italia.dati.gov.it/openapi.json)
for Trento, Rovereto and Moso in Passiria (22,000 and 175,000 W). The daily
states can disagree with current observations and are never imported. On
27 December we kept 11 points at seven sites, six with counts. We skipped a
placeholder address (`Cambiami`).

### UK operators

The operators publish under the [Public Charge Point Regulations, section 10](https://www.legislation.gov.uk/uksi/2023/1168/regulation/10/made).
The [Department for Transport guidance](https://www.gov.uk/government/publications/the-public-charge-point-regulations-2023-guidance/public-charge-point-regulations-2023-guidance)
specifies the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
Contains public sector information licensed under the Open Government Licence v3.0.
We filter to published UK locations, exclude private and restricted names, check
postcodes and coordinates, group nearby stations and convert power to kW.
We page sequentially with five seconds between Evolt requests and ten between
char.gy requests. At five seconds char.gy refused page 63 (HTTP 403).

- [Evolt Network](https://evoltnetwork.co.uk/faqs/), `evolt`, ten minutes
  between walks. Six pages of up to 250 locations on 27 December. The nested
  `evse_id` must agree with the point's `uid`. We never join on the outer
  location number. Evolt embeds a single connector object with power in W.
  Suspended sessions and connections starting or finishing still occupy a point.
  The timestamp must include a zone. Keep points for up to 30 days and states
  for a day, provided the network has reported in the last hour. The sample
  included 47 Isle of Man locations marked GB, which we exclude. Of 502 UK
  sites kept, 96 had counts, including sites in Scotland.
- [char.gy](https://help.char.gy/support/solutions/articles/77000576948-public-charge-point-regulations-2023),
  `chargyuk`, inventory only. `WORKING` can include a car charging. We use the
  single-phase Type 2 socket's volts × amps and require an EVSE update within
  30 days. The API caps pages at 50 locations.
  We walk it daily and keep the last complete inventory for seven days, also
  over a restart.
- [ChargePlace Scotland](https://chargeplacescotland.org/transition-resource-hub/)
  is migrating. Even the latest EVSE timestamps in the inspected snapshot were
  around midnight, nine hours before retrieval. We could not date the changes
  reliably and do not list this network alongside its successors.

## Charging stops on long drives

With "Electric car" and a range in the route options (URL `ev=<km>`), the directions panel
plans charging stops (`apps/web/src/directions/ev.ts`):

- The driver says how full the battery is at the start ("Charge at departure", 100 % unless
  changed) and how much they want left at every charger and at the destination ("Keep at least",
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
- What the car uses on the way is a range ([below](#what-a-trip-uses)). The planner uses its
  upper end to aim for the requested reserve. A charger already on the route can also be
  within reach even if the car arrives there below the reserve.
- Each stop shows the charge on arrival as a range and the one to drive on with, in steps of 5 %,
  and the time in steps of 5 minutes. Charging takes what the next leg needs, at the charger's
  power up to 150 kW, above 80 % at 50 kW at most.
- A stay set by the driver limits how long the car can charge. The plan compares the stay with
  the unrounded time needed, shows any extra minutes needed to keep the reserve, and carries
  only the charge that fits to the next leg. Without a known power it cannot verify a timed
  stop. In either case it withholds the arrival estimate until the plan works. Charging during
  a stay adds no time to that stay.
- The trip total in the charging plan counts scheduled waits. A charge can fit into the wait
  for a pickup at the same stop, or leave less time to wait at a later stop. Both ends of the
  estimate use the trip's timetable. If the router omits leg times needed to work out a wait,
  the plan shows the estimated battery on arrival without a trip total.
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
