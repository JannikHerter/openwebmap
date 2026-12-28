# Which air measurements can we republish?

28 December 2026 · Follow-up to the 47 `air-*` entries in the 27 December country audit.
The [implemented feeds and trials](../data-sources/weather.md#air-quality) are the baseline.
The 23 countries in the [E2a list](../../apps/places/src/air/eea-stations.ts) can already
use the EEA's separately licensed copy. A direct publisher can have different terms.
The results below distinguish the two. Counts, failed data queries and historical sample
dates are from the 27 December trials unless dated otherwise.

For a new direct feed we need permission for commercial use, caching, redistribution
and adaptation of both readings and station metadata. We keep a register for up to
24 hours and readings for up to four hours, select one hour per station, round the
values and compute a colour. A download button, a right to view or a licence for
the map alone leaves that use unresolved. We also need a workable polling allowance,
fixed locations and recent **hourly** PM₂.₅, PM₁₀, NO₂ or O₃ in known units with a
verifiable measurement time. Daily means, forecasts, personal sensors and a city's
highest value cannot substitute for a station reading.

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) covers these uses with
credit, source and licence links and disclosure of changes. [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
requires no credit. Neither imposes share-alike. A dataset licence by itself says
nothing about access limits on a particular API.

## Newly enabled regional feeds

### air-at · Austria

**Use Upper Austria.** The [Land's record](https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29)
covers the register and measurements under CC BY 4.0, including the
[Linz subset](https://www.data.gv.at/api/hub/search/datasets/c312a9a9-fdbc-47e8-9da1-ad3be82dfbd6)
from the same service. The [open data terms](https://www.land-oberoesterreich.gv.at/119786.htm)
specify “Datenquelle: Land Oberösterreich - data.ooe.gv.at”. Listing apps on the
portal is requested. The [format guide](https://e-gov.ooe.gv.at/at.gv.ooe.ogd2-citi/api/file/299F99xA_047dUoIsjFmTw/OGD-Luftguete-Datenbeschreibung.pdf)
limits queries to seven days. The unfiltered JSON request failed. Use one short
ODV request per hour and one daily register. See [the adapter notes](../data-sources/weather.md#national-and-local-air-measurements).

The other routes have different limits.

- Federal [Umweltbundesamt terms](https://www.umweltbundesamt.at/impressum)
  permit credited **noncommercial** reprints by default. The [daily report](https://www.umweltbundesamt.at/umweltthemen/luft/daten-luft/tgl-bericht)
  updates hourly but shows regional maxima. Keep the nationwide request open
  for a specific commercial grant and supported hourly station feed.
- Vienna's [readings](https://www.data.gv.at/api/hub/search/datasets/d9ae1245-158e-4d79-86a4-2d9b3defbedc)
  and [locations](https://www.data.gv.at/api/hub/search/datasets/f2bb4f42-2c40-4c9d-890b-c2b3061bfe5a)
  are CC BY 4.0. The trial found half-hour means and a failing station WFS.
  [Burgenland](https://www.data.gv.at/api/hub/search/datasets/15d1031a-d517-49e7-aae5-ba7b7ec1db28)
  is also CC BY 4.0, but its [hourly update](https://www.burgenland.at/themen/umwelt/luftguete/stuendliche-luftguetemesswerte/)
  shows HMW, MW8 and TMW (half-hour, eight-hour and daily means).
  [Styria's CC BY 4.0 record](https://www.data.gv.at/api/hub/search/datasets/58a2e0c0-1cf9-11e2-892e-0800200c9a66)
  points to an XLS selection form that returned “File not found”.
- Lower Austria licenses [PM₂.₅](https://www.data.gv.at/api/hub/search/datasets/2859c9f9-51c5-4e2a-a84d-c2f1d4ac4264),
  [PM₁₀](https://www.data.gv.at/api/hub/search/datasets/8b057f32-1312-40ae-ae51-9aa0a0d372ca),
  [NO₂](https://www.data.gv.at/api/hub/search/datasets/933f78e6-9d1c-4953-9d9e-99ca7669ebd2)
  and [O₃](https://www.data.gv.at/api/hub/search/datasets/16dd490b-1ec3-4274-8da9-c6371613f241)
  under CC BY 4.0. All four describe hourly values in fixed CET. The
  [current CSV](https://open-data.noe.gv.at/ogd-data/BD4/FeinstaubPM2,5.csv)
  had 28 December values through Wert11 and −999 placeholders, with names only.
  No verified open register linking those labels to stable sites. [NUMBIS](https://numbis.noe.gv.at/Numbis/landkarte.jsp)
  displays half-hour means and the [general terms](https://www.noe.gv.at/noe/Impressum.html)
  require written permission for external use. Avoid guessing by name.

### air-ch · Switzerland

**Use the Basel-Stadt environmental office.** The [catalogue](https://data.bs.ch/api/explore/v2.1/catalog/datasets?where=title%20like%20%27Luftqualit%C3%A4t%20Station%27&limit=10&select=dataset_id,title,license,publisher)
specifies Amt für Umwelt und Energie and CC BY 4.0 for [Chrischona](https://data.bs.ch/explore/dataset/100048/information/),
[St. Johannplatz](https://data.bs.ch/explore/dataset/100049/information/) and
[Feldbergstrasse](https://data.bs.ch/explore/dataset/100050/information/).
[Portal conditions](https://data.bs.ch/terms/terms-and-conditions/) allow commercial
use, prohibit implying endorsement and recommend registering reuses. Credit
the office and canton. No numeric polling quota found. Cache the catalogue for
a day and fetch five rows per station once an hour. Exclude MeteoSchweiz's
weather station and the separate Smart Climate sensors.

- **NABEL** · The [federal catalogue](https://opendata.swiss/api/3/action/package_search?q=NABEL&rows=1)
  describes an **annual station dataset**. It marks even the HTML query link
  (resource `89870650-c833-4b92-8305-75cd7b5fa578`) with [terms_by](https://opendata.swiss/de/terms-of-use#terms_by)
  allowing commercial reuse with author, title and link. The resource is
  described as a link. The [embedded form](https://bafu.meteotest.ch/nabel/abfrage/start/german)
  offers hourly CSV, but does not confirm that its exported measurements share
  the station licence. The [federal default](https://www.admin.ch/de/rechtliches)
  requires prior written consent to reproduce material. The [current table](https://www.bafu.admin.ch/de/tabelle-zur-aktuellen-luftbelastung-nabel)
  gives hourly ozone but 24-hour NO₂ and particle means. Keep the request for
  measurement rights and automated access open. No blanket licence identified
  through [Cercl'Air](https://cerclair.ch/) for the cantonal networks.
- [Zürich](https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte)
  specifies CC0 and updates at minute 30. The trial file stopped on 22 December
  and the browser could not retrieve a fresh copy. Keep E2a for those stations.

## Where the terms and the service differ

- **air-ad** · The [government notice](https://www.govern.ad/ca/avis-legal) requires prior consent for
  processing, transformation and redistribution. No exception verified for
  [aire.ad](https://aire.ad/). Its 24-hour particle means would also need exclusion.
  Keep E2a.
- **air-al** · [Green Lungs](https://greenlungs.al/home.php?lng=en) still reports 26 February as its last
  update. No live reuse grant verified. The sampled AKM series via EEA ended
  in June, despite later file listings.
- **air-ba** · [Republika Srpska's separate service](https://www.rhmzrs.com/kontrola-kvaliteta-vazduha) limits use to
  informational, personal or noncommercial purposes and [requires prior written
  approval](https://www.rhmzrs.com/uslovi-koriscenja) for changes. The
  [FHMZ permission](https://zrak.fhmzbih.gov.ba/export_service.htm) already used in the Federation does not extend there.
- **air-bg** · [Sofia's five executive agency stations](https://www.sofia.bg/en/w/7507627) appear on the
  municipal portal. Its [terms](https://www.sofia.bg/terms-of-use) specify
  personal, public and noncommercial use and written consent for other uses.
  No additional grant found for [GATE's living lab](https://www.sofia.bg/bg/city-living-lab). Keep E2a.
- **air-dk** · [Aarhus University / DCE](https://envs2.au.dk/Luftdata/API/) puts measurements in the public
  domain, asks for DCE credit and flags them as unchecked. Its enforced policy table
  displays **zero requests per second, minute and hour** and offers exemptions.
  Verify a positive quota before polling. The [station display](https://envs2.au.dk/Luftdata/Presentation/table/Copenhagen/HCAB) gives no
  separate automated access allowance.
- **air-ee** · The [ministry](https://kliimaministeerium.ee/energeetika-maavarad/valisohk/valisohu-kvaliteet-ja-seire) points to [Õhuseire](https://ohuseire.ee/).
  The [station GeoJSON](https://ohuseire.ee/api/station/en) is accessible but I found no licence for it
  and the [hourly series](https://ohuseire.ee/api/monitoring/et?type=INDICATOR&stations=5,8&indicators=3,6,21,23&range=27.12.2026,27.12.2026&resolution=%2B). The sample also lacks a time offset.
- **air-gg** · [Guernsey / Ricardo](https://guernseyair.rcdo.co.uk/guernseyair/) shows a current GMT report at Bulwer
  Avenue, a data download and privacy terms. No licence found for the station
  and measurement data. The map's OSM credit applies to the background.
- **air-gi** · [Gibraltar's WSP portal](https://www.gibraltarairquality.gi/) and [data service](https://www.gibraltarairquality.gi/data)
  offer screen, email and FTP delivery and display a copyright notice. I found
  no grant for reissuing the station data. The current particle means cover a day.
- **air-gr** · [YPEN](https://ypen.gov.gr/perivallon/poiotita-tis-atmosfairas/dedomena-metriseon-atmosfairikis-rypansis/) describes the measurements. Its [terms](https://ypen.gov.gr/oroi-chrisis/)
  do not establish redistribution rights for the [separate hourly XML](http://84.205.254.113/getd.aspx?q=0).
  Sample times lacked offsets and some values were 10000. No separate grant
  identified from [NOA / PANACEA](https://www.iersd.noa.gr/en/air-quality-monitoring/).
- **air-hr** · Croatia's [national record](https://data.gov.hr/ckan/dataset/kvaliteta-zraka-u-republici-hrvatskoj-inspire) explicitly describes raw hourly
  and validated measurements but says *Nije navedena* for the licence. Its access
  constraints and licence fields are empty. Zagreb's [Otvorena dozvola](https://data.gov.hr/ckan/dataset/geoportal-kvaliteta-zraka)
  covers locations and monitored substances, with no observations among the
  listed fields. Keep E2a. Do not fill gaps with the [national export](https://iszz.azo.hr/iskzl/rs/podatak/export/json?postaja=155&polutant=1&tipPodatka=0&vrijemeOd=26.12.2026&vrijemeDo=27.12.2026).
- **air-hu** · [OLM](https://legszennyezettseg.met.hu/en/air-quality/measurement-data/automatic-network) reserves rights and its query required a captcha in
  the trial. No reusable measurement export identified in [HungAIRy’s results](https://www.hungairy.hu/index.php/projekteredmenyek)
  for Miskolc. Keep E2a.
- **air-is** · [UST's API](https://api.ust.is/aq) documents hourly updates around minute 17,
  verification flags, station JSON and annual CSVs. The [agency announcement](https://ust.is/umhverfisstofnun/frettir/stok-frett/2020/08/12/Gagnathon-hefst-i-dag/)
  calls the data open for a hackathon. Neither gives terms for commercial
  republication of the adapted feed. Keep E2a, which also had 11 stations.
- **air-je** · [Jersey](https://www.gov.je/environment/air/pages/airquality.aspx) reports real-time NO₂ at two sites, but
  [gov.je](https://www.gov.je/Pages/Terms.aspx) permits research, private study and internal copying, excluding
  third-party content. [Clarity](https://api-guide.clarity.io/getting-started.html) requires authorised access. No public
  redistribution permission established.
- **air-li** · [OSTLUFT's query](https://daten.ostluft.ch/index.php?id=datenabfragen) includes Vaduz and specifies fixed
  UTC+1 and provisional values. [The imprint](https://www.ostluft.ch/impressum) reserves rights and I found
  no measurement-specific licence. Daily means and peak hourly ozone in the
  [bulletins](https://daten.ostluft.ch/index.php?id=7) also fail the observation test.
- **air-lt** · [AAA / OKTIS](https://data.gov.lt/datasets/500/) explicitly says CC BY 4.0, irregular updates
  and 14 December for the station and averages files. The time-window query
  timed out in the trial. The [live map announcement](https://aaa.lrv.lt/lt/naujienos/oro-tarsos-duomenis-galima-stebeti-realiuoju-laiku/) does not extend
  the licence to a separate live service and the [Vilnius site](https://aplinka.vilnius.lt/aplinkos-kokybe/oras/oras-bendroji-dalis/)
  presented a security challenge.
- **air-lu** · [AEV's daily upload](https://data.public.lu/api/1/datasets/air-quality-telemetric-network/) of hourly values is CC0. The sample
  ended at 22:00 the previous day. The [live viewer](https://environnement.public.lu/fr/loft/air/mesures/mesures-actuelles.html) links to
  [terms](https://environnement.public.lu/fr/support/aspect-legaux.html)
  restricting default use to private consultation, without modification or
  external distribution. Keep E2a.
- **air-lv** · Latvia's [CC0 series](https://data.gov.lv/dati/dataset/ikmenesa-gaisa-kvalitate) is monthly. No equivalent live grant
  found on the [LVĢMC station endpoint](https://videscentrs.lvgmc.lv/data/gaiss_stacijas) or [Riga monitoring page](https://mvd.riga.lv/par-mums/darbibas-jomas/vides-parvalde/gaisa-kvalitate/).
  Keep E2a. The two PM₁₀ samples with validity 2 still fail the filter even
  though other series yielded seven stations.
- **air-me** · The [EPA](https://www.epa.org.me/vazduh/) identifies automatic data subject to correction.
  [Pljevlja](https://www.epa.org.me/vazduh/stanica/4) had NO₂ and both particle sizes at 11:00 on 28 December
  without an offset. Other stations had different ages in the trial. Neither
  the agency nor [Podgorica](https://sekretarijat-za-plurzs.podgorica.me/monitoring-zivotne-sredine/) established reuse rights for those readings.
- **air-mk** · The [ministry's current data management page](https://air.moepp.gov.mk/StaticSites/data_management)
  explains hourly AIRVIRO collection and EEA reporting and reserves rights.
  No separate grant for [the JSON](https://air.moepp.gov.mk/api/data/latest-measures-hour-stations). [pulse.eco](https://skopje.pulse.eco/restapi) requires a login
  and its [licences page](https://skopje.pulse.eco/license) lists software licences.
  Keep E2a.
- **air-mt** · The [ERA Attard table](https://era.org.mt/air-quality-widget/air-quality-widget-table/?station=STA-MT00008) was readable on 28 December.
  The [network page](https://era.org.mt/topic/real-time-air-quality-network/) describes provisional observations. The [national
  catalogue layer](https://portal.data.gov.mt/en_GB/dataset/location-of-continuous-air-monitoring-stations) covers station locations. No equivalent permission
  verified for readings. [arja.mt](https://arja.mt/) credits ERA and reserves rights.
  Keep E2a.
- **air-nl** · The Dutch and English [publisher text](https://api.luchtmeetnet.nl/cms/pages) for
  [Luchtmeetnet open data](https://www.luchtmeetnet.nl/informatie/download-data/open-data) specifies [CC BY-ND 4.0](https://creativecommons.org/licenses/by-nd/4.0/). It allows
  sharing unadapted material commercially with credit, but does not authorise
  sharing adaptations. Keep the processed layer on E2a unless the partners
  explicitly permit this use.
- **air-pl** · [GIOŚ terms](https://powietrze.gios.gov.pl/pjp/content/terms_of_service) permit CC BY 4.0 use. Include “Źródło danych:
  GIOŚ - EKOINFONET”, time, subset and processing. The twice-hourly download
  rule coexists with [per-minute request limits](https://powietrze.gios.gov.pl/pjp/content/api) as high as 1,500 for
  current measurements. Verify that one poll can include hundreds of sensor
  requests before using that route. The [sensor 92 sample](https://api.gios.gov.pl/pjp-api/v1/rest/data/getData/92) was null.
  E2a already yielded 106 Polish sites.
- **air-pt** · [CCDR LVT](https://www.ccdr-lvt.pt/ambiente-e-conservacao-da-natureza/qualidade-do-ar/avaliacao-da-qualidade-do-ar-na-rlvt/) points to [QualAr](https://qualar.apambiente.pt/).
  I could not verify an open licence for the live service. [Lisbon](https://dados.cm-lisboa.pt/dataset/monitorizacao-de-parametros-ambientais-da-cidade-de-lisboa-02)
  specifies Creative Commons Attribution without a version. The indicative
  series in the sample was over 15 hours old. Keep E2a.
- **air-ro** · [RNMCA](https://www.calitateaer.ro/public/webservice-page/index.html) requires credentials requested with a purpose and
  module list. Its [API conditions](https://www.calitateaer.ro/export/sites/default/.galleries/Legislation/Termeni-si-conditii.pdf_2063068895.pdf) were recorded in the trial as allowing
  commercial redistribution with prominent RNMCA credit, free-access and unofficial
  status notices, preserved values, exact times and an explanation of the scale and
  processing. No authorised sample. Do not assume rounding is covered.
- **air-si** · No separate redistribution grant found on [Ljubljana's page](https://www.ljubljana.si/sl/mestni-servis/kakovost-zraka?AirMonitoringPointID=2).
  Use the already licensed [ARSO XML](https://podatki.gov.si/dataset/podatki-o-kakovosti-zunanjega-zraka-in-padavin-pm10-o3-so2-co-nox-voc-sestava-delcev-kakovost-padavi/resource/978f3d54-96d2-4167-a456-da7d9e0b8aec) with ARSO credit, CC BY 4.0 and
  change notice. The adapter omits below-detection qualifiers.
- **air-xk** · The [Kosovo station service](https://airqualitykosova.rks-gov.net/dataservices/chart/AQStations/all?lang=en) returned a government
  reconstruction page. [IHMK](https://www.ihmk-rks.net/?page=2%2C21) timed out. No verified current official feed
  or terms for its commercial reuse.

## Where a live station feed is missing

- **air-fo** · The [Faroese agency's measurement article](https://www.us.fo/eingin-ovanlig-luftdalking-i-foroyum/) leads to a
  [missing results page](https://www.us.fo/Default.aspx?ID=13872). No licensed current measurements verified.
  Airmine's Tórshavn forecast is modelled.
- **air-ie** · Keep E2a. [EPA documentation](https://data-stg.epa.ie/api-list/air-quality-open-data/) was blocked and the
  [measurements request](https://data.epa.ie/air/api/v1/measurements?page=1&per_page=5) timed out. [Dublin / Sonitus](https://data.gov.ie/dataset/sonitus/resource/18befa04-7934-4ac8-b68d-5eeb7e76493d?inner_span=True) explicitly
  uses CC BY 4.0, but the Local Air trial found no quality flags or offset and
  runs of zeros at retired or suspect sensors.
- **air-im** · The [Isle of Man OGL](https://www.gov.im/about-this-site/open-government-licence)
  allows commercial copying and adaptation of covered material with attribution
  and a licence link where possible. [Government releases](https://www.gov.im/categories/health-and-wellbeing/news/?altTemplate=ViewCategorisedNews&id=204062) and the trial's
  diffusion tubes do not supply recent hourly readings. [Defra UKA00105](https://environment.data.gov.uk/air-quality/so/Station_UKA00105)
  closed in 1989. [WAQI](https://aqicn.org/api/) forbids redistribution of cached data even with
  the required credits.
- **air-mc** · [Monaco's terms](https://www.gouv.mc/mentions-legales-cgu)
  restrict reproduction and adaptation of government site content. The
  [AtmoSud partnership](https://www.atmosud.org/etude/partenariat-entre-la-principaute-de-monaco-et-atmosud) covers forecasts. Its [ODbL observations API](https://api.atmosud.org/observations/)
  returned [no features in a four-hour Monaco query](https://api.atmosud.org/observations/stations/mesures/derniere?bbox=7.406,43.72,7.445,43.757&metadata=true&delais=240&format=geojson) again on 28 December.
- **air-md** · [Moldova's ministry](https://mediu.gov.md/ro/comunicate-de-presa/calitatea-aerului-mun-chisinau-ce-arata-datele-de-laborator) licenses site material CC BY-SA 4.0.
  Its 24 December bulletin gives daily statistics and a mobile lab investigation.
  No hourly monitoring service identified under those terms.
- **air-sm** · [UPAV](https://gov.sm/pub2/upav/Ambiente/Dati-Ambientali/Dati-Aria/Stazione-di-Acquaviva.html) publishes copyrighted daily tables, populated only
  through 22 December in the trial. No open hourly export verified. [Meteo.sm](https://meteo.sm/api.html)
  offers a weather API requiring a key.
- **air-tr** · [İstanbul](https://data.ibb.gov.tr/dataset/hava-kalitesi-istasyon-olcum-sonuclari-web-servisi/resource/81d809f7-0d3f-4391-9b48-205bf170a42d) timed out again and the [B40 licence host](https://opendata.b40cities.org/license)
  failed DNS resolution. The earlier B40 listing allowed commercial adaptation
  with credit but could not be matched to usable observations. [İzmir](https://acikveri.bizizmir.com/tr/dataset/hava-kalitesi-olcum-degerleri)
  specifies CC BY 4.0 and daily updates.
- **air-va** · No Vatican outdoor feed identified. [ARPA Lazio](https://www.arpalazio.it/web/guest/ambiente/aria/sistema-di-monitoraggio)
  [refers data use](https://www.arpalazio.it/web/guest/note-legali) to a separate policy on its [transparency portal](https://arpalazio.portaleamministrazionetrasparente.it/),
  which presented a human verification check. The Rome bulletin provides daily
  aggregates. E2a can return nearby Italian sites within 15 km, without adding
  Vatican coverage.

[Sensor.Community](https://sensor.community/en/) was a lead in Kosovo, Moldova and the islands. Its
[DbCL](https://opendatacommons.org/licenses/dbcl/1-0/) points to the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Commercial reuse would require
attribution and meeting share-alike and machine-readable access obligations for
public derivative databases. Do not mix the sampled DIY sensors into the official
layer. [CAMS](https://ads.atmosphere.copernicus.eu/datasets/cams-europe-air-quality-forecasts?tab=download)
shows CC BY and requires login to accept the licence. It is an ensemble model.
The [other surfaces](../data-sources/weather.md#map-layer-air-quality-in-the-layer-picker)
also remain outside this station layer.

Armenia and Georgia joined the region after the audit. [Armenia's portal](https://armmonitoring.am/)
returned no readable terms and [Georgia's portal](https://air.gov.ge/) reserves
rights. Neither established an openly reusable live feed.

## Cyprus and other work already covered

- **air-cy** · [DLI's Greek catalogue](https://www.data.gov.cy/index.php/el/dataset/trehoyses-metriseis-atmosfairikon-rypon-api) lists nine stations, the accepted
  pollutant IDs, the previous hour's mean and [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Caching,
  commercial republication and adaptation are allowed. Keep DLI credit, source,
  licence and change notices and [share the combined database alike](../data-sources/weather.md#national-and-local-air-measurements)
  when DLI is included. The [current JSON](https://www.airquality.dli.mlsi.gov.cy/all_stations_data_PM) has no offset.
  On 28 December the 11:00 Nicosia Traffic values matched the [DLI graph](https://www.airquality.dli.mlsi.gov.cy/graphs)
  at the same local hour. Compare [the graph's hourly archive](https://www.airquality.dli.mlsi.gov.cy/station_data/1/2026-07-14%2000%3A00/2026-07-14%2010%3A00)
  with CY0004A in E2a for 14 July 2026, 00:00–08:00 on the fixed UTC+1
  download clock. All 24 common NO₂, O₃ and PM₁₀ observations matched at UTC+3,
  none at UTC+2. The 27 December comparison matched UTC+2. Use Nicosia civil
  time year-round and skip repeated or missing local hours.
- **air-rs** · The original uncertainty concerned times. The
  [SEPA / Košava licence](https://opendata.kosava.cloud/legal/license?language=sr-Latn) and the [poller's clock check](../data-sources/weather.md#national-and-local-air-measurements)
  already cover the feed. Keep rejecting snapshots that fail that check.
- **air-cz, air-es, air-fi, air-fr, air-it, air-no, air-se** · The
  [national network list](../data-sources/weather.md#national-and-local-air-measurements)
  records each publisher, dataset, licence and filters. Spain's direct feed is
  Madrid and Italy's is Emilia-Romagna. Norway already selects valid nonnegative
  hourly values and merges by station code. **air-sk** uses the [EEA route](../data-sources/weather.md#european-environment-agency-eea).
- **air-gb** · [Defra AURN](https://www.gov.uk/guidance/air-pollution-monitoring-automatic-urban-and-rural-network-aurn) under OGL v3 is already in
  [PR #1032](https://github.com/JannikHerter/openwebmap/pull/1032), open on the
  review date. Keep the UK integration and its credits there.
