# Which fuel prices can the map republish?

Checked 28 December 2026 against the 45 fuel entries in the 27 December gap audit.
The [running feeds](../data-sources/fuel.md) already include the four additions from
that audit. No further station feed passed both the rights and data checks. The best
next steps are to obtain Slovenian API access and check Lithuania's January release.

The places service downloads a whole feed, caches it, selects and reformats products
and republishes records through a public API. The apps match by position and may
show an unmatched station on its own. We need permission for commercial use of
both **prices and station details including coordinates**, under conditions we can
meet on the API, cards and lists. Check credit, links, change notices and any
share-alike requirement, plus separate limits on automated access, frequency and
retention. A right to read an API or display a result can fall short of this.
An unresolved entry below means we couldn't establish those rights, without
assuming a prohibition. No applications or requests for permission were sent.

## Priority checks

### Lithuania (`fuel-lt`)

[LEA's map](https://degalukainos.ena.lt/) requires credit to LEA **and the company operating each station**.
The [agency's data-use note](https://www.ena.lt/eda/) (“Dėl duomenų naudojimo”)
also calls for a link to LEA and identification of primary sources. Its
[open data page](https://www.ena.lt/atviri-duomenys/) still says the information
is in preparation. A [national catalogue search](https://data.gov.lt/datasets/?q=degal%C5%B3)
didn't identify a licence for this feed. [Tuščias bakas](https://tusciasbakas.lt/apie/) converts the agency's
Excel releases to JSON and asks for additional credit. Neither credit instruction
settles commercial redistribution of the complete current feed including locations.

The [latest JSON](https://api-degalukainos.ena.lt/api/v1/public/prices/latest) has company, address, coordinates and per-product submission
times. Monday's map showed 736 diesel results from 759 stations. On Saturday 26 December just
[200 had any price](2026-12-mobility-followup.md#fuel). [LEA](https://www.ena.lt/degalu-kainos-degalinese/) collects 10 am
prices on working days with voluntary updates. A valid weekend drop can trip the
store's completeness check. Preserve observation times and credit operators even
on OSM matches.

The [Ministry's 3 December announcement](https://enmin.lrv.lt/lt/naujienos/seimas-pritare-degalu-kainos-bus-skelbiamos-realiu-laiku-vairuotojai-gales-greiciau-rasti-pigiausia-degaline-zE13/) explicitly envisages business reuse in
navigation products under the regime starting **1 January 2027**. Check the actual
release for location rights, terms and update cadence before enabling it.

### Denmark (`fuel-dk`)

[§16 a](https://www.retsinformation.dk/eli/lta/2025/1351) requires qualifying sellers to publish addresses, prices, grades
and update times through a public API. Coordinates are extra. The five-year
retention obligation is on sellers. The [competition authority's guidance](https://kfst.dk/media/e23na2zv/20251216-vejledning-til-udarbejdelse-af-api-a.pdf)
discusses access, keys, formats and rate limits. I found no explicit grant there
to cache, transform and serve both prices and coordinates to others.

- [OK's manual](https://www.ok.dk/globalassets/pdfer/diverse/offentlig-api-dokumentation.pdf) describes keyless, rate-limited requests and up to two
  minutes of server caching. [JSON](https://mobility-prices.ok.dk/api/v1/fuel-prices) included coordinates and an offset
  timestamp on 28 December. That cache duration says nothing about downstream rights.
- [OIL! tank & go](https://www.oil-tankstationer.dk/fileadmin/user_upload/dk/downloads-dk/Oil-API-Dokumentation-V3.pdf) describes open access in the authentication section.
  Its [95 E10 sample](https://apim-fuel-prices-prod.azure-api.net/Oil-FuelPrices/prices?fuelType=95E10&limit=3) includes GPS text and an update time without an offset.
  No downstream terms found in either manual.
- [Circle K and INGO](https://www.circlek.dk/br%C3%A6ndstof/br%C3%A6ndstofpriser) publish a [technical guide](https://www.circlek.dk/media-assets/uploads/2026-03/DK%20Fuel%20Prices%20API%20doc%202_1.pdf).
  Its examples include addresses and product times. No coordinates or reuse
  conditions there. [Q8](https://www.q8.dk/priser/) points to a
  [developer portal](https://developer.api.okq8.se/apis) that asked for sign-in.
  [Go’on](https://goon.nu/faa-adgang-til-api/) requires a personal key by email.
  Its [manual](https://goon.nu/wp-content/uploads/2026/12/Goon_Standerpriser_API_Dokumentation-2.pdf)
  limits each endpoint to one request per key per 30 seconds. [Uno-X](https://www.datocms-assets.com/133822/1767622039-braendstof-api-dokumentation.pdf)
  uses OAuth and one request per key per 30 seconds. Neither gives us an
  account-free licensed download.
  [Shell/DCC](https://shellservice.dk/pumpepriser) links [JSON with coordinates](https://shellpumpepriser.geoapp.me/v1/prices) without
  redistribution terms. [Fuelprices.dk](https://fuelprices.dk/registrer)
  requires an account and a separate commercial agreement.

### Croatia (`fuel-hr`)

The [ministry's open data list](https://mingo.gov.hr/otvoreni-podaci/8611)
links [minGO](https://www.min-go.hr/). Row 34 of its [July 2025 inventory](https://mingo.gov.hr/UserDocsImages/slike/Vijesti/2022/asset%20lista%20MINGO%20srpanj%202025.xlsx)
identifies the daily retail fuel and charging price portal and says
“otvoreno/dostupno svima” (open/available to everyone) in the licence column.
The [ministry's reuse page](https://mingo.gov.hr/pravo-na-pristup-informacijama/2392)
describes the Croatian Open Licence as the default. [Articles 2 and 4–5](https://narodne-novine.nn.hr/clanci/sluzbeni/2017_07_67_1577.html)
also allow other terms and call for a licence mark and link on the dataset.
I couldn't verify that designation for the download including coordinates.
The [national catalogue](https://data.gov.hr/ckan/api/3/action/package_search?q=benzinske)
lists fuel quality and [Zagreb locations](https://data.zagreb.hr/dataset/geoportal-benzinske-postaje), neither covering the national quotes.
The [14 July 2023 decision](https://imamopravoznati.org/request/cijena_goriva_na_benzinskim_post?unfold=1) (attachment, pp. 2–3) dismissed a request
because the ministry lacked the requested format and resources to convert it.
It doesn't decide reuse of the existing download.

If confirmed, the [Open Licence](https://data.gov.hr/id/licence/otvorena-dozvola-rh)
allows commercial copying, adaptation, combination and redistribution. Preserve
the source and modification date, link the data and licence, mark changes and
avoid implying endorsement. It imposes no share-alike or specific cache duration.
Ask specifically about the station file, automated access and update semantics.

There is also a data problem. The [file loaded by minGO](https://mzoe-gor.hr/data.gz)
on 28 December contained 914 stations, 899 within a rough Croatian box
(42–47° N, 13–20° E) only when reading `long` as latitude and `lat` as longitude.
Joining `cjenici.gorivo_id` to `gorivos.id` gave 593 stations offering at least
one of types 2, 8 and 9 (plain 95, road diesel and LPG). At 32 stations a value
exceeded 4, including a diesel price of 166. Six of those stations also had
positive values below 4. Price rows contain only an ID, product ID and amount.
There were no station notices. A recent file date and a range check cannot
establish which individual prices are current. The [other map](https://mzoe-gor.hr/) also
loads a [file](https://webservis.mzoe-gor.hr/data.gz) with undated quotes.

### Slovenia, Austria and Germany

- `fuel-si` — [goriva.si §§4–9](https://goriva.si/goriva/splosni-pogoji/) expressly include station coordinates,
  prices and update times and allow free commercial reuse in apps and services.
  Show goriva.si to end users, preferably linked. No share-alike or specific
  cache lifetime found. §7 requires sending contact details and intended use
  to the ministry for API access. Protect credentials and avoid excessive load.
  **Access request still needed.**
- `fuel-at` — [E-Control's FAQ](https://www.e-control.at/web/guest/spritpreisrechner) still answers “Leider nein” for third-party
  apps, sites and analysis. Leave off even though the endpoint responds.
- `fuel-de` — [MTS-K approval](https://www.bundeskartellamt.de/DE/Aufgaben/MarkttransparenzstelleFuerKraftstoffe/ZulassungVIDs/zulassungvids_node.html) is still required for the German feed.
  See [the implementation and duties](../data-sources/fuel.md#germany-mts-k) for publication
  unchanged with station details, timely updates and complaints handling.
  [Tankerkönig's free API terms](https://onboarding.tankerkoenig.de/geschaeftsbedingungen) prohibit passing on the datasets.

## Other unresolved rights

- `fuel-md` — Moldova's [ANRE announcement](https://anre.md/index.php/in-atentia-consumatorilor-de-carburanti-anre-a-lansat-o-platforma-electronica-de-monitorizare-a-preturilor-la-produsele-petroliere-3-396) describes a public map.
  The [regulator](https://anre.md/) reserves rights.
  A [catalogue search](https://dataset.gov.md/api/3/action/package_search?q=petroliere) returned technical authorizations. The [JSON](https://api.ecarburanti.anre.md/public/) includes projected
  positions, station status and product fields. I found no price-change time
  or applicable licence for republishing those records. [PretCarburant](https://pretcarburant.ro/api)
  explicitly excludes automatic extension of its CC BY licence to third-party
  data in the Moldova entry. Require terms from ANRE and dated prices.
- `fuel-tr` — Türkiye's [EPDK index](https://www.epdk.gov.tr/Detay/Icerik/3-0-158/akaryak) separates pump prices from dealer
  ceilings. Its [dealer search](https://lisans.epdk.gov.tr/epvys-web/faces/pages/lisans/petrolBayilik/pompaFiyatlariOzetSorgula.xhtml) requires a province. No licensed bulk
  station export found. [UcuzYakıtBul](https://ucuzyakitbul.com.tr/api-docs) requires purchased credits for
  station queries. Its [terms](https://ucuzyakitbul.com.tr/kullanim-kosullari) cap the app cache at 26 hours and require
  a visible update time, which can differ from the observation time. No
  export of in-app history. Free national figures cannot replace pump prices.
- `fuel-fi`, `fuel-ee` — Finland's [Litrahinta](https://litrahinta.net/tietoa) and its Estonian edition
  [Liitrihind](https://liitrihind.ee/teave) describe one-minute caches and request source credit.
  ODbL covers OSM names, addresses and locations. Finland's CC BY 4.0 camera
  credits don't establish rights to redistribute the reported price database.
  Just seven Finnish stations and no Estonian ones had reports within a week
  in the 27 December samples. [Tankille](https://www.tankille.fi/ehdot/) restricts programmatic access.
  [Autoportaal](https://autoportaal.ee/et/andmevahetus-ja-api) and [Eesti Hinnad](https://eestihinnad.ee/tingimused) require agreements for collection.
- `fuel-fo` — [Magn](https://www.magn.fo/oljuprisir) and [Effo](https://www.effo.fo/prisir/) publish Faroese tariffs. Magn limits
  98 octane to Saltangará. [Effo's customer terms](https://www.effo.fo/treytir-og-privatlivspolitikkur/), [competition authority
  monitoring](https://www.kapping.fo/fo/kunning/hagtoel/oljumarknadur) and [Prísvakt](https://www.prisvakt.fo/) supplied neither a licensed station export
  nor confirmation that each price applies at every outlet.
- `fuel-gg` — [GSY Fuel Prices](https://gsyfuel.co.uk/about) checks Guernsey forecourts manually.
  Its [privacy notice](https://gsyfuel.co.uk/privacy) doesn't grant bulk use. Some prices lacked recent
  confirmation in the audit. [ATF Guernsey](https://atf.gg/forecourts/) reserves rights and offers
  discounts on Wednesdays and Sundays. CI Auto Hub failed DNS resolution.
- `fuel-je` — [Jersey Consumer Council](https://www.consumercouncil.je/news/energy-and-fuel/fuel-surveys-now-twice-a-week-stay-informed-with-prices-je/) describes surveys published on
  [Prices.je](https://prices.je/). No licensed export of dated prices and locations found.
  [ATF Jersey](https://atf.je/forecourts/) also runs discount days. Its [terms](https://atf.je/terms/) govern fuel
  purchases and give no database licence.
- `fuel-im` — The audit found [Catalist](https://developer.experian.com/system/files/2021-10/catalist-api-developer-guide.pdf#page=4) needs an enabled subscription.
  [Manx price monitoring](https://manxwire.im/island-data/prices/) gives aggregates and [Fuel Watch](https://fuelwatch.im/) gave
  no licensed price export. The 27 December UK feed queries around Douglas
  and St Helier returned no stations.

## Commercial services and other alternatives

The same barriers apply across countries where the following services recur.

- [TomTom](https://docs.tomtom.com/fuel-prices-api/documentation/product-information/introduction) labels Fuel Prices automotive only, excludes free evaluation
  and pay-as-you-go, and directs users to sales. Market coverage establishes
  neither current observations nor public map rights.
- [Petromap's website](https://petromap.eu/terms) restricts extraction. Its distinct [developer
  agreement §1](https://developer.petromap.eu/terms) allows commercial app
  display even on the free plan, caching for 24 hours with original timestamps
  and non-reconstructable statistics. It requires an account and prohibits bulk
  harvesting and substitute databases.
- [OilAPI](https://oilapi.net/terms) permits app display but prohibits redistributing data through
  another API. [Fuel-prices.eu](https://www.fuel-prices.eu/api/) reserves live station endpoints for
  internal use. [myLPG](https://www.mylpg.eu/legal/) bars automated copying. None supplies the
  national station feeds needed below.

### Other country decisions

We checked national ceilings separately where the audit raised them. A cap
needs a licensed, repeatable source with reliable validity dates and must be
labelled as a maximum. The audit's [Albanian board notice](https://qbz.gov.al/pdf/5ef81f441c80403e5413d48819a1f9fc1b0dbfda0c28d478ce6a04aa3183279e.pdf?n=Fletore+Zyrtare+nr.+63%2C+viti+2026#page=3),
[Kosovo's temporary measures](https://minti.rks-gov.net/news/minti-vendos-cmimet-tavan-per-produktet-e-naftes-ne-mbrojtje-te-konsumatoreve/) and North Macedonia's
individual decisions didn't establish such a feed. They also can't tell us
which stations charge less.

| Audit ID | Evidence and decision |
|---|---|
| `fuel-ad` | Andorra's [ArcGIS item](https://sig.govern.ad/portal/sharing/rest/content/items/9291bee9c5814b3fa9e252422c267e29?f=pjson) has null `licenseInfo`. [Government terms](https://www.govern.ad/ca/avis-legal) require prior written consent for processing, transformation and publication. [AMTA](https://www.amta.ad/terms) gives no automatic right to commercial extraction. |
| `fuel-al`, `fuel-xk` | Albania and Kosovo share [Derivate](https://www.derivatet.com/api-docs). Its [terms](https://www.derivatet.com/kushtet) specify CC BY-NC 4.0, written permission for automation and a separate commercial agreement. Albania's [OMW](https://www.omw.al/terms-of-service) requires permission for automated copying. Kosovo's [NaftaSot](https://naftasot.com/terms) bars republication on another service and [Petrol Company](https://petrolcompany.biz/kushtet-e-perdorimit) requires written permission to copy or adapt. |
| `fuel-ba` | Bosnia and Herzegovina's [eOPC app announcement](https://fmt.gov.ba/hr/novosti/mobilna-aplikacija-za-pra%C4%87enje-cijena-goriva-ponovo-u-funkciji) supplies no licensed export. [CijeneGoriva §6](https://www.cijenegoriva.ba/uvjeti-koristenja#podaci) allows isolated attributed queries and requires a written licence for systematic collection and automatic display. |
| `fuel-be`, `fuel-lu` | Keep [Statbel and STATEC caps](../data-sources/fuel.md#belgium-and-luxembourg-maximum-prices). [Fuel Media Service](https://fuelmediaservice.com/fr/data-supply/) offers data by arrangement. [CARBU §7.1](https://carbu.com/belgique//CGU) requires prior written consent. Luxembourg's [CarbuGo](https://carbugo.com/actus/carbugo-luxembourg-stations-frontaliers/) cites national maxima and OSM locations. No licensed individual observations from it or myLPG. |
| `fuel-bg` | Bulgaria's [Fuelo](https://developers.fuelo.net/terms) verification screen prevented a fresh terms check. The audit recorded written permission requirements. The former goriva.online rules page returned unrelated content. [KARAI](https://karai.bg/api/fuel-prices) returned chains, and [Sofia](https://urbandata.sofia.bg/api/3/action/package_search?q=%D0%B1%D0%B5%D0%BD%D0%B7%D0%B8%D0%BD%D0%BE%D1%81%D1%82%D0%B0%D0%BD%D1%86%D0%B8%D0%B8+OR+%D0%B3%D0%BE%D1%80%D0%B8%D0%B2%D0%B0&rows=1) had no catalogue match. |
| `fuel-ch` | Switzerland's [Benzio](https://benzio.ch/fr/cgu) requires written authorization for extraction and redistribution. [TCS Radar terms](https://benzin.tcs.ch/downloads/Conditions%20dutilisation_TCS%20Radar%20prix%20des%20carburants_2024_02.pdf) govern price reporting and give no bulk grant. Petromap restrictions apply. |
| `fuel-cz` | Czechia's [MapaPump](https://mapapump.cz/obchodni-podminky) limits REST data to personal noncommercial use and restricts copying and supply to third parties. |
| `fuel-gi` | Gibraltar's [Gib Oil](https://giboil.com/legal/terms-and-conditions) bars automated monitoring and copying. OilAPI's downstream API restriction also applies. |
| `fuel-gr` | Greece's [official catalogue record](https://data.gov.gr/api/3/action/package_show?id=parathrhthrio-timwn-ygrwn-kaysimwn) marks the resource CC BY 4.0 but describes PDF bulletins by prefecture and grade. No licence established for individual quotes and points. The [Observatory](https://www.fuelprices.gr/StationRequestPublic) warns against robots. [fuelGR](https://fuelgr.gr/api/) suspended third-party access and supplies [efuel](https://efuel.gr/methodology) with station locations. |
| `fuel-hu` | Hungary's [Holtankoljak §V](https://holtankoljak.hu/holtankoljak_felhasznalasi_feltetelek) requires written permission for republication. [Auchan](https://auchan.hu/felhasznalasi-feltetelek) limits use to personal noncommercial purposes. Petromap restrictions apply. |
| `fuel-ie` | Ireland's [Pick A Pump](https://pickapump.com/developers) allows credited weekly and monthly averages with a required header and ten requests per minute per IP. Station records need a written agreement. |
| `fuel-li` | Liechtenstein's [Tank Smart](https://tanksmart.ch/preise/vaduz) had missing or stale prices in Vaduz and no licensed export established. TomTom and Petromap restrictions apply. |
| `fuel-lv` | Latvia's [LetaDegviela](https://letadegviela.lv/datu-izmantosanas-noteikumi) generally requires written permission for systematic collection. [Atvērtie dati](https://api.atvertiedati.lv/docs/prices) labels chain figures CC BY 4.0. They cannot establish outlet prices. No station reuse grant found on [Virši](https://www.virsi.lv/en/private/fuel/fuel-price) or [Straujupīte](https://straujupite.lv/degvielas-cenas/). |
| `fuel-mc` | France's [open feed query for Monaco](https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/records?where=cp%3D%2798000%27+OR+ville%3D%27Monaco%27&limit=1) returned zero records. No licensed export established from the [Esso listing](https://stations-esso.northatlantic.fr/l/monaco/boulevard-charles-iii-3/eup_349794). TomTom requires a contract. |
| `fuel-me` | Montenegro's [22–28 December ceilings](https://www.gov.me/clanak/nove-cijene-goriva-od-22122026) lack a verified reuse grant in the [site terms](https://www.gov.me/clanak/opsti-uslovi-koriscenja). The [catalogue](https://data.gov.me/en/dataset/?_groups_limit=0&groups=energetika-i-rudarstvo&license_id=other-open&res_format=XLSX) timed out. [Euro Petrol](https://europetrol.me/lokacije/) lists outlets and [OilAPI](https://oilapi.net/prices/montenegro) reports no station prices. |
| `fuel-mk` | North Macedonia's [regulator](https://www.erc.org.mk/page.aspx?id=392) publishes maxima. [Makpetrol](https://makpetrol.com.mk/Pravila-Za-koristenje/2434) restricts use to personal noncommercial purposes and bars distribution. No reuse grant found for [AMSM](https://amsm.mk/benzinska-pumpa/). myLPG restrictions apply. |
| `fuel-mt` | Malta's [REWS](https://www.rews.org.mt/copyright/) permits unchanged credited reproduction without implying endorsement. Its [locations](https://www.rews.org.mt/services/location-of-petroleum-filling-stations/) cannot license [Enemed prices](https://enemed.com.mt/prices/), still dated June 2020. TomTom and Fuel-prices.eu restrictions apply. |
| `fuel-nl` | The Netherlands' [ANWB](https://www.anwb.nl/aansprakelijkheid) requires written consent. [ACM](https://www.acm.nl/nl/publicaties/acm-verplicht-delen-van-brandstofprijsdata-versterkt-transparantie-en-kan-consumenten-geld-besparen) recommends a sharing obligation. That proposal gives no current station access. |
| `fuel-no` | Norway's [Drivstoffpriser](https://drivstoffpriser.github.io/Drivstoffpriser-App/data/index.html) allows commercial use of the [ODbL database](https://github.com/Drivstoffpriser/Drivstoffpriser-App) with attribution and share-alike for public derivatives. Of 202 [prices](https://drivstoffpriser.github.io/Drivstoffpriser-App/data/prices.json) exported 27 December the latest was from 15 May. [DrivstoffAppen](https://drivstoffappen.no/vilkar/brukervilkar) requires written commercial consent. |
| `fuel-pl` | Poland's [BenzynaMAPA](https://benzynamapa.pl/api-docs/) uses ODbL stations. [Commercial use](https://benzynamapa.pl/regulamin/) requires consent. The [summary](https://benzynamapa.pl/data/stats_latest.json) showed zero of 9,660 stations updated on 28 December. [Ministry text](https://www.gov.pl/web/energia/maksymalna-cena-detaliczna-paliw-obowiazujaca-w-dniach-24-28-grudnia-2026-r) is CC BY-SA 4.0. It describes temporary national caps through a programme due to end 31 December, with no ongoing station feed. |
| `fuel-rs` | Serbia's [CenaGoriva §§5–6](https://www.cenagoriva.com/uslovi-koriscenja) allows quoting prices, requests a credit and link and recommends hourly API reads. The [station endpoint](https://www.cenagoriva.com/api/stations) groups chains. Even for caps, [nextUpdate](https://www.cenagoriva.com/api/prices) was 1 January while the [ministry](https://must.gov.rs/vest/sr/23413/obavestenje-o-najvisoj-maloprodajnoj-ceni-derivata-nafte-evro-dizel-i-evro-premijum-bmb-95.php) ends the current window at 15:00 on 31 December. The API gives no reliable expiry time. [UB Petrol](https://www.ubpetrol.rs/cenovnik/) and [NIS](https://www.nisgazprom.rs/benzinske-stanice/mapa/) supplied no licensed location and price export. |
| `fuel-se` | Sweden's [Bensinpriser robots file](https://bensinpriser.nu/robots.txt) excludes named agents. No bulk permission established. [St1](https://st1.se/foretag/listpris) publishes business card rates. [Circle K](https://www.circlek.se/drivmedel/drivmedelspriser) describes local variation. TomTom requires a contract. |
| `fuel-sk` | [GasBu](https://gasbu.app/terms) restricts automated extraction. Its public-domain wording concerns Spain and doesn't establish rights to [Slovak records](https://gasbu.app/sk/gasbu-radar/slovakia). TomTom requires a contract. |
| `fuel-sm`, `fuel-va` | [Prezzi Benzina](https://www.prezzibenzina.it/termini-di-servizio) permits personal noncommercial use and bars automated copying for both San Marino and Vatican listings. The latter also involve restricted access in Rome. No verified alternative from Italy's feed or TomTom. |

## Already integrated

The [four additions and validation results](../data-sources/fuel.md#united-kingdom-romania-cyprus-and-iceland)
address the audit's remaining notes. `fuel-gb` uses [FuelCosts](https://fuelcosts.co.uk/download)
under OGL 3.0 with independent station and price checks. `fuel-ro` uses
[CeCarburant](https://cecarburant.ro/dataset) under CC BY 4.0 with source times. `fuel-cy` keeps
[CyFuel's station file](https://www.cyfuel.online/data/prices.json) under CC BY-SA
4.0 including adapted records, consistent with the [Observatory](https://www.data.gov.cy/index.php/el/dataset/paratiritirio-lianikon-timon-kaysimon-api).
`fuel-is` preserves [Gasvaktin's MIT notice](https://naglasupan.is/projects/gasvaktin) and uses widened storage.
No duplicate imports or coverage changes.
