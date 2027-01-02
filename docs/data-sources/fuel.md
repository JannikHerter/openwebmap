# Fuel prices

Fuel stations in the "Gas stations" nearby list and on place cards show prices where an open
or registrable source allows it. The places service (`apps/places/src/fuel/`) keeps them in
memory and answers `GET /api/places/v1/fuel?bbox=w,s,e,n&credits=1&currencies=1` (at most 0.25 square degrees, like
parking) with the stations' own prices in the box and every country's official maximum
prices. Browsers never contact the publishers.

| Country | What | Source | Licence | Status |
|---|---|---|---|---|
| FR | every station's SP95, SP95-E10, SP98, Gazole, E85, GPLc | [prix-carburants.gouv.fr](https://www.prix-carburants.gouv.fr/rubrique/opendata/), "flux instantané" | Licence Ouverte 2.0 | ✅ ([below](#france-italy-portugal-spain-station-prices)) |
| IT | every station's Benzina, Gasolio, GPL, as of 8 in the morning the day before | [MIMIT](https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti), two CSV files | IODL 2.0 | ✅ |
| PT | every station's Gasolina simples 95, Gasolina 98, Gasóleo simples, GPL Auto | [DGEG](https://precoscombustiveis.dgeg.gov.pt/), the JSON its own site loads | free reuse with source and time | ✅ |
| ES | every station's Gasolina 95 E5, 98 E5, Gasóleo A, GLP, 95 E85 | [MITECO](https://catalogo.datosabiertos.miteco.gob.es/catalogo/dataset/902a266d-5ba2-4735-a378-45818ba5a4f4), its REST service | CC BY 4.0 | ✅ |
| GB | E10, E5, B7 | [FuelCosts.co.uk](https://fuelcosts.co.uk/download) / UK Government Fuel Finder | OGL 3.0 | ✅ ([details](#united-kingdom-romania-cyprus-and-iceland)) |
| RO | regular petrol, diesel, LPG | [CeCarburant](https://cecarburant.ro/dataset) | CC BY 4.0 | partial |
| CY | 95, 98, road diesel | [CyFuel](https://www.cyfuel.online/about) / Retail Fuel Price Observatory | CC BY-SA 4.0 | partial |
| IS | 95, diesel | [Gasvaktin](https://github.com/gasvaktin/gasvaktin) | MIT | partial |
| AT | — | E-Control's Spritpreisrechner | reuse refused ([below](#left-out)) | ❌ |
| DE | every station's E5, E10, diesel, minutes after a change | [Markttransparenzstelle für Kraftstoffe (MTS-K)](https://www.bundeskartellamt.de/DE/Aufgaben/MarkttransparenzstelleFuerKraftstoffe/mtsk_node.html), via the Mobilithek | only for approved consumer information services (§ 47k GWB, §§ 6–7 MTSKraftV) | parser and UI ready, **approval needed** (see below); a hand-written example in the data model's structure for development |
| BE | official maximum prices, daily | FPS Economy ([official rates](https://economie.fgov.be/en/themes/energy/energy-prices/maximum-prices-petroleum/official-rate-petroleum), PDF) via [Statbel be.STAT](https://bestat.statbel.fgov.be/bestat/api/views/772cef7e-f9c5-4f88-b7bd-6b514bed4800/result/JSON) (JSON) | Statbel open data CC BY 4.0; FPS site CC0 | ✅ shown as "maximum prices" on Belgian stations |
| LU | official maximum prices, on each change | Ministry of the Economy via [STATEC LUSTAT](https://lustat.statec.lu/) "Prix maxima de l'essence" (SDMX: `DSD_PRIX_ESSENCE@DF_E5301` 95/98, `DF_E5302` diesel, `DF_E5305` LPG) | CC0 ([data.public.lu](https://data.public.lu/fr/datasets/economie-totale-et-prix-prix-prix-de-lenergie/)) | ✅ shown as "maximum prices" on Luxembourg stations |
| NL | — | no open per-station prices. National averages only: [CBS 80416ned](https://opendata.cbs.nl/ODataApi/odata/80416ned) (daily, published weekly, "CBS/Travelcard als bron"), EU Weekly Oil Bulletin (weekly, CC BY 4.0) | | ❌ not shown (an average isn't a station's price) |

`PLACES_FUEL=0` turns polling off. `PLACES_FUEL_EXAMPLE=<dir>` loads
`mtsk-stations.xml` + `mtsk-prices.xml` from that folder (`apps/places/test/fixtures` has a
hand-written example around Berlin-Kreuzberg); its stations are marked `source: "example"`
and the card says "Example data, not real prices". Never set it in production.

## United Kingdom, Romania, Cyprus and Iceland

Checked 2026-12-27. [The parsers](../../apps/places/src/fuel/international.ts) read zoned
timestamps and keep the instants. The API returns each station's local clock and offset,
including during summer time. The apps show the time of each product and label file times
as snapshots. Amounts are always per litre in major units of the station's `currency`.
The UK apps show pence (1.349 GBP → 134.9p), Romania and Iceland two decimals and the
currency code, euros three decimals. The `petrol` key means regular petrol where the source
doesn't specify the ethanol grade. The web list offers price sorting only for a single
currency and excludes national caps from comparisons. Neither app matches a station to
a place whose known country disagrees, even for the same brand across a border.

- **UK** — [FuelCosts.co.uk](https://fuelcosts.co.uk/download) publishes the Government
  Fuel Finder station directory including coordinates and prices under [OGL 3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
  Its [API](https://fuelcosts.co.uk/openapi.json) and [terms](https://fuelcosts.co.uk/terms)
  allow automated access with an identifiable user agent, respecting robots and rate limits.
  One slim national request every 30 minutes (9.3 MB before compression) includes IDs,
  closure flags and effective times. Require a complete list, station sync within 36 hours
  and price sync within three hours. Skip inactive, closed, members-only and unpriced
  stations, premium diesel, future changes and quotes older than 30 days. If the newest
  effective price is six hours old the entire feed drops out, even after a download failure.
- **Romania** — [CeCarburant](https://cecarburant.ro/dataset) lists coordinates and price
  fields together under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Its [public API](https://cecarburant.ro/api/openapi.json) carries the same licence.
  One request every two hours (limit 120/minute). Only standard petrol, standard diesel
  and LPG in lei/L with a source time in the past 24 hours. Some stations also have EV
  chargers. The scraper's own timestamp can be recent even where the observation is ten
  days old. Both apps credit and link the publisher and mark the adaptation.
- **Cyprus** — [CyFuel](https://www.cyfuel.online/data/prices.json) publishes the station
  file including coordinates with a dataset licence and an HTTP licence link. The
  [Ministry's Observatory](https://www.data.gov.cy/el/dataset/paratiritirio-lianikon-timon-kaysimon-api)
  uses the same [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  The filtered and reformatted Cyprus records remain under CC BY-SA 4.0, separate from
  other feeds and from OSM. Both publishers are credited. Fetch an hour after the next expected daily edition, retry hourly if late or unavailable. Use 95, 98 and road
  diesel only, with [separate collection times](https://www.cyfuel.online/about). Skip
  flagged rows and missing coordinates. Drop stale products after 36 hours. Covers only
  the areas under Republic control.
- **Iceland** — [Gasvaktin](https://github.com/gasvaktin/gasvaktin) checks retailers every
  15 minutes and commits price changes. Its author [includes the collected data](https://naglasupan.is/projects/gasvaktin)
  under [MIT](https://github.com/gasvaktin/gasvaktin/blob/master/LICENSE), including the
  static station directory. The API includes the full notice in `sources.is.notice`.
  Once an hour, read the latest automated revision for the minified prices, then that
  exact revision's JSON. Its time dates the snapshot. There is no separate per-pump
  observation or heartbeat, so the feed disappears after 72 hours without changes, even
  if prices are stable. Only automatic chains' ordinary petrol and diesel prices qualify.
  Omit discounts and Costco's manual, members-only prices.

All four licences permit commercial use, caching, adaptation and redistribution with
the credits and conditions above. Downloads are limited to 20 MiB per file. The four
feeds reject duplicate IDs and ambiguous points and use our simplified borders to omit
out-of-country coordinates. This excludes ten additional Cyprus points near the sovereign base areas where our lookup returned no country. Each feed has
a status under `/v1/sources` with its newest accepted time.

On 27 December 2026 the following stations survived these filters. Matches use the same
distance and brand rules as below against OSM fuel nodes and feature centres from Overpass.
They are candidates, without independent confirmation of identity. For example, 964 of
the original 7,000 UK candidates had different brand names after removing accents,
punctuation and case and allowing substrings. Some may have changed hands. The apps
keep the publisher's record separate when the brands conflict.

| Country | Stations with prices | Matched | Within 60 m |
|---|---:|---:|---:|
| GB | 7,890 | 6,022 | 5,457 |
| RO | 826 | 775 | 749 |
| CY | 277 | 242 | 238 |
| IS | 234 | 230 | 207 |

## France, Italy, Portugal, Spain: station prices

`apps/places/src/fuel/feeds.ts` has one entry per feed: where it is, how often it is asked, a
pure parser, the publisher's line and the names on the country's pumps. A feed is loaded only
while its country is served (`servedCountries()` in `region.ts`), looked at every minute, and
dropped when the country leaves the region.

**What the publishers allow** (read 2026-12-23, Spain 2026-12-25):

- **France**, [prix-carburants.gouv.fr](https://www.prix-carburants.gouv.fr/rubrique/opendata/):
  "Le site gouvernemental des prix des carburants met à disposition de manière libre et gratuite
  (Open data) les données relatives aux prix des carburants. Ces données … sont fournies sous la
  « Licence ouverte / Open licence »", linked to
  [version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf).
  It asks for the source and the date of the last update.
- **Italy**, [MIMIT](https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti):
  "Licenza: IODL 2.0" ([text](https://www.dati.gov.it/iodl/2.0/)), "Frequenza di aggiornamento:
  quotidiana", "Quotidianamente vengono pubblicate in questa sezione le informazioni in vigore
  alle ore 8 del giorno precedente a quello di pubblicazione."
- **Portugal**, [DGEG](https://precoscombustiveis.dgeg.gov.pt/): "A informação disponível neste
  sítio é gratuita, podendo ser utilizada livremente. A reutilização desta informação deverá
  assegurar a adequada identificação da Direção-Geral de Energia e Geologia enquanto fonte dos
  dados, bem como a indicação da data-hora da última atualização dos preços e a reprodução fiel
  de toda a informação."
- **Spain**, the ministry's (MITECO) catalogue lists the service itself, "Servicios API-REST para
  configuración automática de descargas de información sobre precios en instalaciones de
  combustible", with "Licencia: Creative Commons Attribution 4.0" and the service's address
  ([entry](https://catalogo.datosabiertos.miteco.gob.es/catalogo/dataset/902a266d-5ba2-4735-a378-45818ba5a4f4/resource/42fdbef5-8b8d-46ed-a3a6-8351eb9dfa01),
  the same on [datos.gob.es](https://datos.gob.es/es/catalogo/e05068001-instalaciones-de-suministro-de-combustibles-a-vehiculos-con-venta-publica)).
  The catalogue's [terms](https://www.datosabiertos.miteco.gob.es/es/aviso-legal.html): "Debe citarse
  la fuente", "Debe mencionarse la fecha de la última actualización".

So every price has a time next to it (Spain's: the file's), and the publisher is linked on the card and named
under the list.

| | Asked every | File | Quirks |
|---|---|---|---|
| FR | 30 min (new every 10) | ZIP, 1 MB, XML in Latin-1 | positions in 1/100,000 degree, some with decimals; no name and no brand of a station |
| IT | 3 h (new once a day) | two CSVs with a vertical bar between the fields, 3.5 and 4 MB | up to two prices per fuel, self-service and with service ("servito"): we show the self-service one, and the other, marked, only without it |
| PT | 3 h (most prices change weekly) | JSON, 5 MB | the endpoint isn't documented and may change; one row per station and fuel; "1,899 €" as text |
| ES | 3 h (new every 30 min) | JSON, 12 MB, never compressed | one time for the whole file, none per price: prices are "en vigor en ese momento", so how long ago a station changed or confirmed its price is unknown; numbers as text with a comma; one station at 0, 0; signs like "Nº 10.935" or "(SIN RÓTULO)" are no brand; 95 E10 is left out: 28 stations sell it, 21 of them also E5, and the apps' lists show E10 as soon as one station has it, which would hide all other prices |

- **Times** are the station's wall clock (Spain's file: Madrid's, also for the Canary Islands). They stay that: the answer has them with
  their offset ("2026-12-18T10:08+01:00") and the apps show the clock part, whatever zone the
  reader is in. `updated` is the newest, `times` has the fuels reported earlier.
- **Left out of the prices**: 0.001 and 9.999 ("not sold"), prices nobody has reported again for
  60 days, fuels with additives ("Blue Diesel", "Gasolina especial 95", "Gasóleo Premium": they would stand for
  the plain one's price), and natural gas (sold by the kilogram).
- **Older apps** credit any station price to the MTS-K. Only clients sending `credits=1`
  receive open feeds and their publishers in `sources`. Apps that know about credits but
  assume euros still receive these four euro feeds. The newer feeds additionally require
  `currencies=1` for currency codes, the regular petrol key and snapshot labels.
- **Wrong data** can't be reported from the card: that form is MTS-K's.

### Matching

The apps match a feed's stations with OSM's by position (`assignStations`, the same for all
sources): within 60 m, 150 m with the same brand; a feed without names (France) within 100 m,
because no name can speak against it. Each station and each place once, same brand first,
then closest. For the UK, Iceland, Cyprus and Romania, when both records give a brand,
require them to agree even at short distances. The apps compare prefixes after stripping accents, spaces and punctuation.
In those four countries a place's name only stands in for a missing OSM brand. This can leave two entries for a
station that has changed brands, with the price on the publisher's entry alone.

Measured 2026-12-23 (Spain 2026-12-25) before the country and brand checks, with the publishers' files and all `amenity=fuel` of OSM
(Overpass):

| | Stations with a current price | Matched with an OSM station | OSM stations | … of them with a price |
|---|---|---|---|---|
| FR | 9,687 | 7,422 (76.6 %) | 12,618 | 58.8 % |
| IT | 21,423 | 18,899 (88.2 %) | 22,721 | 83.2 % |
| PT | 3,179 | 3,034 (95.4 %) | 3,523 | 86.1 % |
| ES | 11,376 | 9,700 (85.3 %) | 12,080 | 80.3 % |

A station without a match is still in the list, as a place of its own. France can be checked:
7,336 of the matched OSM stations carry the feed's number (`ref:FR:prix-carburants`), and 81
of those (1.1 %) got another station's prices. Its rate is the lowest because many of its
positions are more than 100 m off; 150 m would find 7 % more and get a third more wrong. The
numbers would settle it (Italy has them as `ref:mise`), but the search index doesn't carry
these tags. The card matches its place alone, so it also shows prices at 277 French places
whose station the list gives to a closer one: often one station mapped twice, but of the 141 with
a number 31 are a neighbour.

Italy's feed calls two brands "Agip Eni" and "Api-Ip", OSM "Eni" and "IP": not the same brand
to the apps, which costs about 100 matches. Spain's still has "CEPSA" where OSM has the new name, Moeve (432 matched
stations): they only match within 60 m.

### Memory

`PackedStations` (`packed.ts`) keeps stations in flat arrays. Prices use 32-bit unsigned
thousandths because 16 bits would wrap above 65.535, below Icelandic pump prices.
The four new feeds together took 1.8 MB in the sample above. Before widening prices and
adding regular petrol, France, Italy and Portugal used 3.7 MB for 34,300 stations,
against 15.9 MB as objects. Reading a file takes 0.1 to 0.4 s of
CPU, one country after the other. Spain (11,376 stations) added 1.4 MB, 0.5 s of CPU per refresh with its download and,
while it is read, about 75 MB. An answer for a box around Paris has 456 stations (114 kB
before compression), around Rome 908 (227 kB).

### Left out

- **Austria**: E-Control's FAQ on the [Spritpreisrechner](https://www.e-control.at/spritpreisrechner)
  says no: "Kann man die Daten des Spritpreisrechners für Drittangebote nutzen (Apps, Websites,
  Analysen etc.)? Leider nein. … Dementsprechend gibt es auch keine Nutzungsbedingungen oder eine
  offiziell freigegebene Schnittstelle (API)." That the API answers without a key doesn't change
  it.
- **Slovenia**: [goriva.si](https://goriva.si/goriva/splosni-pogoji/) allows reuse, but gives
  access to its API on request.
- **Croatia**: the ministry lists minGO as open. The licence for the downloadable
  station records still needs confirmation. The file mixes implausible and plausible
  prices without individual update times.

The [28 December review](../research/2026-12-licences-fuel.md) covers the evidence for
these decisions and the other gaps, including Danish retailer APIs and Lithuania's
announced January change. Access and permission requests are in
[licence-requests.md](licence-requests.md).

## Belgium and Luxembourg: maximum prices

Both countries cap pump prices; stations may sell for less, not more. The cap is a real
upper bound for every station in the country, so the card shows it as "Maximum prices"
with the date it applies from and "Stations may charge less", and the list shows
"Super E10 max. price 1,825 €". In Luxembourg nearly all stations charge the cap; in Belgium
supermarket and unmanned stations are often several cents below it.

The country is the search index's for the station (OSM's boundaries), and only for a place
without one (a tap on the map) our simplified borders (`countryAt`, right from about 300 m on).
Fuel tourism sits right at the border: they put Martelange's strip in Belgium. Feed stations (MTS-K) are always German. A line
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
  the price applies from. Checked 2026-12-06: identical to Guichet.lu. Since at least
  26 December 2026 LUSTAT answers Node's default `Accept-Language: *` with HTTP 500 (`languageTag1`), so we send
  `Accept-Language: en`. It also has an HTTP 500 of its own now and then: each table keeps its last answer, a
  failed refresh is retried after 10 minutes.

## Trip cost

A car route shows what its fuel or electricity costs, next to the litres or kWh: "≈ €56 without
tolls". A tap opens the sum, what isn't in it and the price (web `directions/tripCost.ts` and
`TripCost.tsx`, Android `core/api/TripCost.kt` and `ui/TripCost.kt`; both have the same tests).

**The amount** is the [energy estimate](../android.md#car-energy-estimates), an electric car's with
[its range](charging.md#what-a-trip-uses): the cost is a range too. It is rounded to two digits that
count (€56, €6.80–9.20), for no estimate is better than that. Only cars have it: the litres
of a motorcycle or scooter are those of a mid-size car, so its cost would be far off.

**The price** is, in this order:

1. The user's own per litre of petrol or diesel, or per kWh, with its currency. It stays on the device
   (`owm:trip-prices`, Android's settings) and is never part of a link. After 180 days the
   line says which month it is from. Saving it again confirms it.
2. The middle one of the stations' own prices in a box of about 30 km around the start
   (FR, IT, PT, ES, GB, RO, CY, IS). Only prices in the start country's currency and from
   stations in that country qualify. Use E10, then E5, then regular petrol without an
   ethanol rating, or diesel. Skip service prices and MTS-K, whose prices may only be
   shown with their station. The details show the publisher and price or snapshot time.
   The trip calculation uses major currency units, including pounds per litre in the UK.
3. The official maximum price of the start's country (BE, LU), named as that.
4. None: the line only has a button to enter one. We don't have an open price of electricity,
   and none for the other countries.

The apps ask `/v1/fuel` only without an own price, or while the details are open. The box is rounded to
0.1 degrees, so it says no more than the region of the start. An older server without the publishers in its answer,
or without prices, is case 4.

**What it doesn't know**, and says: tolls, vignettes, ferries, parking; other prices abroad (one
price in one currency counts for the whole trip, and nothing is converted); that charging on the
way costs more than at home, and the losses while charging. Kilometres on a ferry count as driven,
as in the estimate itself.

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
