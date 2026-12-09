# Fuel prices

Fuel stations in the "Gas stations" nearby list and on place cards show prices where an open
or registrable source allows it. The places service (`apps/places/src/fuel/`) keeps them in
memory and answers `GET /api/places/v1/fuel?bbox=w,s,e,n` (at most 0.25 square degrees, like
parking) with the stations' own prices in the box and every country's official maximum
prices. Browsers never contact the publishers.

| Country | What | Source | Licence | Status |
|---|---|---|---|---|
| DE | every station's E5, E10, diesel, minutes after a change | [Markttransparenzstelle für Kraftstoffe (MTS-K)](https://www.bundeskartellamt.de/DE/Aufgaben/MarkttransparenzstelleFuerKraftstoffe/mtsk_node.html), via the Mobilithek | only for approved consumer information services (§ 47k GWB, §§ 6–7 MTSKraftV) | parser and UI ready, **approval needed** (see below); a hand-written example in the data model's structure for development |
| BE | official maximum prices, daily | FPS Economy ([official rates](https://economie.fgov.be/en/themes/energy/energy-prices/maximum-prices-petroleum/official-rate-petroleum), PDF) via [Statbel be.STAT](https://bestat.statbel.fgov.be/bestat/api/views/772cef7e-f9c5-4f88-b7bd-6b514bed4800/result/JSON) (JSON) | Statbel open data CC BY 4.0; FPS site CC0 | ✅ shown as "maximum prices" on Belgian stations |
| LU | official maximum prices, on each change | Ministry of the Economy via [STATEC LUSTAT](https://lustat.statec.lu/) "Prix maxima de l'essence" (SDMX: `DSD_PRIX_ESSENCE@DF_E5301` 95/98, `DF_E5302` diesel, `DF_E5305` LPG) | CC0 ([data.public.lu](https://data.public.lu/fr/datasets/economie-totale-et-prix-prix-prix-de-lenergie/)) | ✅ shown as "maximum prices" on Luxembourg stations |
| NL | — | no open per-station prices. National averages only: [CBS 80416ned](https://opendata.cbs.nl/ODataApi/odata/80416ned) (daily, published weekly, "CBS/Travelcard als bron"), EU Weekly Oil Bulletin (weekly, CC BY 4.0) | | ❌ not shown (an average isn't a station's price) |

`PLACES_FUEL=0` turns polling off. `PLACES_FUEL_EXAMPLE=<dir>` loads
`mtsk-stations.xml` + `mtsk-prices.xml` from that folder (`apps/places/test/fixtures` has a
hand-written example around Berlin-Kreuzberg); its stations are marked `source: "example"`
and the card says "Example data, not real prices". Never set it in production.

## Belgium and Luxembourg: maximum prices

Both countries cap pump prices; stations may sell for less, not more. The cap is a real
upper bound for every station in the country, so the card shows it as "Maximum prices"
with the date it applies from and "Stations may charge less", and the list shows
"Super E10 max. price 1,825 €". In Luxembourg nearly all stations charge the cap; in Belgium
supermarket and unmanned stations are often several cents below it.

The country is the search index's for the station (OSM's boundaries), and only for a place
without one (a tap on the map) our rough outline (`countryAt`, 1–3 km off). Fuel tourism sits
right at the border: the outline puts Martelange's strip in Belgium, leaves Rodange's outside Luxembourg,
and German stations by Aachen in Belgium. Feed stations (MTS-K) are always German. A line
under the list names the publishers of the prices it shows (MTS-K, Statbel, STATEC).

- **Belgium**: the FPS Economy sets the caps every working day under the programme
  contract and publishes a PDF ("Liste n° 2026/234, valable à partir du 05/12/2026"). Statbel
  publishes the same rates as a be.STAT view: `facts[]` with `Day` ("05DEC26", the day the
  rate applies from, published the day before), `Product` ("Euro Super 95 E10 (€/L)") and
  `Price incl. VAT`. The view has the last 30 days, including tomorrow's rate once it is
  known: the service keeps the answer and picks the rate for today (Brussels time) when the
  day changes. Checked 2026-12-06: identical to the PDF. Fetched every 3 hours (~180 kB).
  Products used: Euro Super 95 E10 and E5, Super Plus 98 E5, Road Diesel B7, Autogas LPG.
- **Luxembourg**: the Ministry of the Economy sets the caps (law of 2015, as amended 2022);
  Guichet.lu shows them as an HTML table, but its terms forbid reproduction and scripts
  ("aucune reproduction des informations … sans l'autorisation écrite préalable"). STATEC
  publishes each change in LUSTAT under CC0: `?lastNObservations=2` per table, SDMX-CSV
  (`Accept: application/vnd.sdmx.data+csv;version=2.0.0`), `MOTOR_ENERGY` SP95 (E10 since
  2023: MECO's own dataset calls it `Essence_E10`), SP98, DIE, LPG, `TIME_PERIOD` = the day
  the price applies from. Checked 2026-12-06: identical to Guichet.lu. LUSTAT answers HTTP
  500 now and then: each table keeps its last answer, a failed refresh is retried after 10
  minutes.

## Germany: MTS-K

Since 2013 every German station must report each price change to the MTS-K within five
minutes. The data is not open: the MTS-K passes it only to approved **consumer information
services** (Verbraucher-Informationsdienste, VID). Apps like clever-tanken or mehr-tanken are
such services; Tankerkönig is one that re-publishes to developers.

### Tankerkönig is not a way around it

Tankerkönig's free API is CC BY 4.0, but its [terms](https://creativecommons.tankerkoenig.de)
ask for requests "on demand, on a user action", forbid regular requests not started by a
user and mass queries (keys are blocked), and ask to be contacted before mirroring the
data on one's own servers. A service that polls all stations for a public map is exactly
what they exclude. Their history (CSV/PostgreSQL dumps, daily) is CC BY-NC-SA 4.0, needs a
vetted account, and a day old: not current prices. So the options for Germany are an own
MTS-K approval, or a contract with Tankerkönig (paid "commercial service").

### What an approval requires

From § 6 and § 7 MTSKraftV, the MTS-K's application guidance (Dec. 2023), its "Modalitäten des
Datenbezugs" (07/2023) and its Mobilithek notes (04/2026):

- **Application** (free, formless; post, fax, e-mail to `mts-kraftstoffe@bundeskartellamt.bund.de`
  or the [Bundesportal form](https://verwaltung.bund.de/leistungsverzeichnis/de/leistung/99070011006000)
  with an eID): applicant name, address, e-mail; the service's name; a contact person with
  phone; the person responsible under § 5 DDG (our imprint). It must make credible that the
  service informs consumers about current fuel prices **nationwide**, is **meant to last**,
  is available nationwide and **not limited to a group of users**; and that the data is used
  only to inform consumers, not the oil industry or station operators (at least a signed
  declaration). The guidance asks for: who we are; the service (medium, presentation, how it
  works, how consumers get the data, what they see); the audience; start date and how lasting
  availability is ensured; that **all German stations** are covered and the service works
  nationwide; how often prices are updated and how the technical capacity is ensured; the
  business model or financing. Processing reportedly takes months.
- **Data**: after approval, a Mobilithek account (organisation registration) and a
  subscription to the MTS-K's two offers (master data, prices) with all stations. "Client
  Pull" over SOAP or HTTPS; Mobilithek's container format, each document hex → BASE64 →
  GZIP → XML of the [MTS-K data model 01-01-00](https://mobilithek.info/cms/downloads/datenmodell-mts-k-01-01)
  (`PetrolStationPublication`: id, name, brand, address, opening times, position;
  `FuelPricePublication`: per station `fuelPriceE5/E10/Diesel` with `price` (3 decimals) and an
  optional `dateOfPrice`, plus opening exceptions). Reporters always send their complete
  set, at least weekly.
- **Duties** (§ 7): publish prices **unchanged**, each **with its station's master data**,
  mark the MTS-K data with a clear source (the MTS-K provides logos), keep it **always
  current**, nothing misleading; run a **complaints office** for wrong prices, give its
  contact to users, and upload the complaints **every Monday** for the previous week to the
  Mobilithek (DATEX II "Profil MTS-K Beschwerden", SOAP push; empty reports too). Violations
  can end the data delivery or the approval.

### What is built

- `apps/places/src/fuel/mtsk.ts`: pure parsers for the two XML documents and the join
  (prices without known master data are dropped), tested against a hand-written example
  in the data model's structure and its own minimal example.
- The UI: the card lists the station's prices with the MTS-K station name and address
  ("Reported for ESSO …, Gneisenaustraße 106") and "Source: Markttransparenzstelle für
  Kraftstoffe (MTS-K)"; the list shows the chosen fuel's price per station, a fuel chooser
  (remembered in localStorage) and "Cheapest first". MTS-K stations OSM doesn't have are
  added to the list, so the list covers every station. Under a list with stations' own
  prices a line names the source; the station's MTS-K name and address are on its card.
- The complaints office: "Report wrong data" on the card opens a form with MTS-K's own
  complaint types (a wrong E5/E10/diesel price with the price at the pump; a wrong name,
  brand, street, house number, postcode or place with the right value; ComplaintTypeEnum
  of model 01-01-00). `POST /api/places/v1/fuel/complaints` checks it (only stations we show,
  prices 0.20–5 €/l, texts up to 120 characters), limits it per client (10 an hour, 1000 a
  day in all) and appends it with its time and the station's source (`example` for the
  development example: never to be sent) to `fuel-complaints.jsonl` in the places cache
  (`data/places-cache`, a volume in Docker). Nothing about the sender is saved. Open/closed
  complaints are left out: we show OSM's opening hours, not MTS-K's status.
- Android (`core/api/Fuel.kt`, `ui/FuelInfo.kt`): the same card, the report form, the
  feed stations in the list and a price under each row: E10 when any station has it, else
  the first fuel one has. The fuel chooser and "Cheapest first" are web only so far.

### What is missing until approval

1. Fetching from the Mobilithek (credentials, SOAP/HTTPS client, container unpacking: hex →
   BASE64 → GZIP), polling every minute or two, into `FuelStore.setStations`.
2. The weekly complaint upload: `fuel-complaints.jsonl` of the past week (Monday to Sunday)
   as a ComplaintPublication (DATEX II XML) via Mobilithek's SOAP push, an empty one when
   there were none, then the week's lines removed.
3. The MTS-K logo next to the source line (provided after approval).
4. Android: the fuel chooser and "Cheapest first" in the list.
