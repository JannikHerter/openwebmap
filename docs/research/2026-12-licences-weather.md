# Weather data reuse, 28 December 2026

The 27 December coverage audit had 30 warning and 10 radar entries. Some gaps
closed that day. This review checks the remaining permissions against the
publisher's terms, catalogue and service, including alternative sources.
Samples and coverage measurements below are from **27 December** unless dated
otherwise. The [source notes](../data-sources/weather.md) describe what runs.

For a new source we need to cache it on our server, adapt it (for example
simplify a shape or reproject a grid) and redistribute it publicly, including
commercial reuse. A free viewer, a download button or even permission to
reproduce a page doesn't settle all three. We also need reliable validity
times and geography. A marine warning on land or missing radar readings
rendered as dry would make the map misleading.

**Decision.** Belgium's direct warnings are open, but the archive repeats
the same warning areas and omits the missing outlines. No additional feed
passed both the reuse and coverage checks. No change to the coverage table.

## Warnings

### MeteoAlarm and the separate geocodes

The English [terms, definitions and §§4–5](https://meteoalarm.org/en/live/page/terms-and-conditions) still say 15 March
2024. The distinction matters for every country below.

- The required elements of participants' warnings are **Information**.
  Redistribution is allowed on CC BY 4.0 equivalent terms with additional
  conditions. Keep the unmodified information alongside changes, the issue
  time, national service (multi-country credit EUMETNET – MeteoAlarm),
  link and exact delay disclaimer. Operational delay must average under
  five minutes and never exceed ten. [Our four-minute polling and display
  rules](../data-sources/weather.md#meteoalarm) apply.
- The standalone GeoJSON and alias CSV are **downloadable data** outside
  the warning. §4 grants rights in this other content to participants.
  We found no grant there for OpenWebMap to cache the files even just for
  point lookup, simplify them, publish derivatives or ship the originals.
  Keep `PLACES_METEOALARM_AREAS` off and the
  [permission request](../data-sources/licence-requests.md#meteoalarms-area-outlines)
  open. Independently assembled [OSM outlines](../data-sources/weather.md#outlines-from-openstreetmap)
  remain a separate ODbL database with contributor attribution and share-alike.

The [Redistribution Hub](https://meteoalarm.org/en/live/page/redistribution-hub)
still links the 13 November files. Its offer to redistributors and the
[GitLab repository](https://gitlab.com/meteoalarm-pm-group/documents)
(root file list and README) give no file licence. The [Metadata API](https://api.meteoalarm.org/metadata/v1)
footer links CC BY 4.0, but its [OpenAPI document](https://api.meteoalarm.org/metadata/v1/docs/openapi.yaml)
describes authenticated feature URLs without a specific grant for the linked
files. Both geocodes and aliases returned `Unauthorized` without authentication.
Do not extend a portal footer to a different download service.

The [EDR FAQ](https://api.meteoalarm.org/edr/v1/faq?f=html) describes ten-minute
REST delay, restricted direct access and bounding boxes. [Public WIS2](https://api.meteoalarm.org/mqtt)
is a different route. The [WMO catalogue](https://wis2-gdc.weather.gc.ca/collections/wis2-discovery-metadata/items?f=json&q=meteoalarm)
marks warnings as core data. The Dutch example links CC BY 4.0 and a
per-warning geometry. This does not cover the standalone zone database.
In the 27 December trial, six retained Serbian geometry links returned 403,
the Dutch shape intersected itself and the stream did not establish the
complete current state after restart. Never draw the inline box as the area.

### National alternatives outside the common feed

- **warn-al** · The Albanian Institute of Geosciences'
  [bulletin list](https://www.geo.edu.al/Monitorim_Parashikim/Parashikimi_Hidrologjik_dhe_Meteorologjik/) shows both a rights reservation and a CC BY 4.0
  footer. Its scope for separately linked [PDFs](https://www.geo.edu.al/rc/doc/RREZIQET_NATYRORE_2026_12_26_9329.pdf) is unclear.
  [Civil protection](https://akmc.gov.al/paralajmerim-per-mot-te-keq-akmc-u-ben-thirrje-institucioneve-te-marrin-masa-parandaluese/) issues prose notices. The [RSS](https://cap-sources.s3.amazonaws.com/al-igewe-en/rss.xml) public-domain notice would concern that feed.
  Its last build was in 2020 with no items in the sample. County risk shown
  by icons and colours in daily PDFs lacks a dependable alert lifecycle.
- **warn-fo** · [Veðurstova Føroya](https://www.vedur.fo/fo/um-okkum/skipan-og-endamal) calls routine products
  *almenn ogn* (public property) and distinguishes funded projects. No
  explicit rights for adapted commercial warning redistribution found.
  The [bulletin](https://www.vedur.fo/fo) warned four sea areas. The land forecast was prose.
  The [station API](https://vedrid.fo/swagger/docs/v1) lists measurements and stations only.
- **warn-gi** · [Gibraltar's Crown copyright notice](https://www.gibraltar.gov.gi/copyright-and-disclaimer) allows
  accurate, non-misleading reuse with source and copyright acknowledgement,
  reserving resale for profit for written permission. No separate grant for
  the UK Met Office input established. The [UK API](https://datahub.metoffice.gov.uk/pricing/warnings)
  requires a subscription even for free access, with no confirmed Gibraltar coverage.
  The [gale release](https://www.gibraltar.gov.gi/press-releases/severe-gale-force-winds-stay-indoors-advice-422026-11637)
  used relative times. Neither it nor the [port bulletin](https://www.gibraltarport.com/index.php/port-information/daily-weather-information)
  supplies a continuous land feed with expiry and cancellations.
- **warn-gg, warn-je** · Jersey Met serves both [Guernsey](https://www.gov.je/weather/guernseywarnings/)
  and [Jersey](https://www.gov.je/weather/jerseywarnings/). The [site terms](https://www.gov.je/pages/terms.aspx) specify research,
  private study and internal circulation, accuracy and acknowledgement.
  No clear commercial public reuse grant for these pages. The [open
  catalogue](https://opendata.gov.je/organization/weather) lists sunrise and sunset, rain and temperature
  only. Shared shipping warnings do not define either island's land alerts.
- **warn-im** · Ronaldsway links the [Isle of Man OGL](https://www.gov.im/about-this-site/open-government-licence).
  It allows copying, adaptation and commercial redistribution of covered
  information with attribution and a licence link where possible. Exclude
  personal data such as forecasters' names and third-party material.
  [RSS](https://weather.gov.im/our-rss-feeds) offers five-day, coastal and shipping forecasts.
  The yellow overtopping alert named four places in prose. No machine-readable
  area or basis for treating it as island-wide.
- **warn-mc, warn-va** · [Monaco's ordinance](https://journaldemonaco.gouv.mc/Journaux/2022/Journal-8576/Ordonnance-Souveraine-n-9.071-du-28-janvier-2022-relative-a-la-securite-des-biens-et-des-personnes-en-cas-d-evenements-meteorologiques-majeurs) and the [Vatican
  Directorate](https://www.vaticanstate.va/it/le-direzioni/direzione-dei-servizi-di-sicurezza-e-protezione-civile.html) describe local powers and responsibilities.
  Neither provides a licensed territorial warning feed. No evidence that
  French warnings or [Lazio's bulletins](https://www.regione.lazio.it/sites/default/files/allertamentiregionali-allegati/2026/allertamento_25_12_2026__1_-signed.pdf) cover the enclaves.
- **warn-sm** · [Allerta Emilia-Romagna](https://allertameteo.regione.emilia-romagna.it/sviluppatori) has a public interface,
  but [default terms](https://allertameteo.regione.emilia-romagna.it/note-legali) are CC BY-NC-SA 4.0 with marks reserved.
  Non-commercial only, adaptations under the same terms. [San Marino](https://www.gov.sm/pub1/GovSM/dam/jcr%3A3f035eb1-3ead-43ad-bbed-37d2aac34cc6/PIANO%20NEVE%202025_2026_web.pdf#page=11)
  relays alerts selectively. A2 and B1 cannot stand in for local decisions.
- **warn-tr, radar-tr** · [MGM's Yasal Uyarı](https://www.mgm.gov.tr/site/yasal-uyari.aspx) requires prior
  permission and attribution for copying, alteration, translation and
  republication. [Tariffs](https://www.mgm.gov.tr/site/urunler.aspx?u=uzaktan_algilama) don't grant these rights.
  [MeteoUYARI](https://www.mgm.gov.tr/Meteouyari/meteouyari-nedir.aspx) can name just parts of provinces, and the
  [radar viewer](https://www.mgm.gov.tr/sondurum/radar.aspx) offers no separate clearance established here.

### Countries with code-only or partial warnings

A fresh check of the linked Atom listings on 28 December counted entries
including expired ones. An empty listing cannot demonstrate a zone's extent.

- **warn-be** · The simple [download form](https://opendata.meteo.be/download) omits warnings,
  but [RMI's dataset record](https://opendata.meteo.be/geonetwork/srv/eng/catalog.search#/metadata/RMI_DATASET_WARNINGS) and [XML metadata](https://opendata.meteo.be/geonetwork/srv/api/records/RMI_DATASET_WARNINGS/formatters/xml)
  explicitly license **Weather warnings for Belgium** under CC BY 4.0.
  Copying, caching, commercial distribution and adaptation are covered.
  Credit RMI, link the licence, identify changes and avoid implied endorsement.
  The [platform terms](https://opendata.meteo.be/termsandconditions) also require removing source details from
  changed official warnings. Preserve originals and distinguish derived
  overlays from official notices. No share-alike. [WIS2](https://wis2node.meteo.be/data/metadata/urn:wmo:md:be-rmib:cap-alerts.json)
  is another delivery route.

  On 28 December [Atom](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-belgium) was empty. Replayed the [archive](https://opendata.meteo.be/ftp/warnings/)
  batch of 20 December, files [1620057](https://opendata.meteo.be/ftp/warnings/2.49.0.0.56.0.BE.20261220192920.1620057.xml) through
  [1620064](https://opendata.meteo.be/ftp/warnings/2.49.0.0.56.0.BE.20261220192920.1620064.xml), through `parseCap` with OSM outlines.
  Seven NUTS2 warnings placed. [BE004](https://opendata.meteo.be/ftp/warnings/2.49.0.0.56.0.BE.20261220192920.1620063.xml) just
  says Brabant in all four languages. No polygon. [RMI's explanation](https://www.meteo.be/nl/weer/waarschuwingen/uitleg)
  says provinces, while its [heat map](https://www.meteo.be/nl/weer/waarschuwingen/hitte)
  separates Brussels and both Brabants. No independent confirmation of their
  union for this code or of BE801 from [Flanders](https://www.kustweerbericht.be/nl).
  The archive also includes [an alert issued at its own expiry](https://opendata.meteo.be/ftp/warnings/2.49.0.0.56.0.BE.20261221070050.1620094.xml)
  and [green updates labelled Moderate](https://opendata.meteo.be/ftp/warnings/2.49.0.0.56.0.BE.20261221080500.1620084-delete.xml).
  Keep MeteoAlarm's active list. A second poll of historical XML would
  duplicate the same areas and require reconstructing cancellations.
- **warn-ba** · [RHMZ RS](https://www.rhmzrs.com/page/meteoalarm) describes ten zones named for cities.
  [Its terms](https://www.rhmzrs.com/uslovi-koriscenja) limit use to information and personal or non-commercial
  purposes and require written approval for modifications.
  [FHMZ](https://www.fhmzbih.gov.ba/latinica/AKTUELNO/upozorenja.php) allows credited copying and distribution but explicitly
  forbids altering its page material. Neither supplies verified reusable zone
  outlines here. [Eight entries](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-bosnia-herzegovina) on 28 December had no inline
  polygons. A city boundary would miss parts of the warned region.
- **warn-dk** · [DMI](https://www.dmi.dk/varsler/sadan-bruger-du-varsler-fra-dmi) explains its domestic warnings. No zone
  register matching EMMA codes identified in its [open APIs](https://www.dmi.dk/friedata/dokumentation/basics).
  [Denmark](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-denmark) was empty. Fyn alone cannot determine which smaller
  islands belong to DK006.
- **warn-gr, warn-cy** · Keep the confirmed island matches for GR016 and
  CY001, excluding territorial waters. [Greece](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-greece) had 16 entries
  without inline polygons. [HNMS](https://emy.gr/en/warnings) gives no verified boundaries
  here for other zones such as East Sterea and Evvoia. The [Cyprus CAP](https://feeds.meteoalarm.org/api/v1/warnings/feeds-cyprus/b9221074-7e85-4f91-b3a2-a63b532b75b4)
  confirmed the island name. No separate northern Cyprus warning feed verified.
- **warn-lv** · [LVĢMC warnings](https://data.gov.lv/dati/lv/dataset/hidrometeorologiskie-bridinajumi) and [administrative
  boundaries](https://data.gov.lv/dati/lv/dataset/atr/resource/f1fe9a47-62af-4156-84ae-b11ac029b00f) are CC0. Caching, adaptation and commercial
  redistribution require no attribution or share-alike. Local times, separate
  Rīga warnings and irregular updates matter. On 28 December the [metadata](https://data.gov.lv/dati/api/3/action/datastore_search?resource_id=59c111fb-8c9a-4a63-8284-0a64a2920681&limit=2)
  and [polygon table](https://data.gov.lv/dati/api/3/action/datastore_search?resource_id=01dc7d3c-34e5-4cc3-8f1a-aaf022872a02&limit=20) still had one blank row each. The old
  municipal list predates the [merger](https://www.varam.gov.lv/lv/pasvaldibas) of Varakļāni into Madona.
  Keep CAP land polygons. All 14 [Atom entries](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-latvia) this time were
  marine codes LV801–804.
- **warn-md** · [AMM](https://www.meteo.md/index.php/ro/environmental/current-warnings) reserves rights. Its [map](https://avertizare.freemyip.com/)
  labels the GeoJSON as OpenStreetMap. This gives no terms for the warning
  attributes or the specific derivative. The [API](https://avertizare.freemyip.com/api/warnings.geojson?kind=meteo) returned
  zero features on 28 December, after 37 with one active warning the day
  before. No verified equivalence to all 42 areas. Retain the independent
  37-area lookup.
- **warn-me** · [ZHMS](https://www.meteo.co.me/page.php?id=164) lists dated PDF notices. No licensed zone
  definitions established. [Montenegro](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-montenegro) was empty after ME001
  and ME003 the day before. ME001 had a code and description only. Keep
  ME802 unresolved too, as it may include land.
- **warn-mk** · [North Macedonia](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-republic-of-north-macedonia) was empty. No official
  sample corroborated the eight proposed unions of 80 municipalities.
  [UHMR's public information page](https://uhmr.gov.mk/informacii-i-uslugi/) offers no zone download
  with reuse terms.
- **warn-mt** · [Malta](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-malta) was empty. MT001 alone cannot prove
  archipelago-wide coverage. The [register description](https://portal.data.gov.mt/data-service/about/national-meteorological-data-register) mentions
  warnings but the [dataset list](https://portal.data.gov.mt/data-service/national-meteorological-data-register) showed only radar and surface
  observations under CC BY 4.0. Despite its slug, the [catalogue API](https://portal.data.gov.mt/api/3/action/package_show?id=weather-warnings-and-alerts)
  points only to current observations. [Airport bulletins](https://maltametoffice.com/)
  don't resolve the code.
- **warn-pl** · [IMGW §5](https://dane.imgw.pl/regulations) allows any purpose for high-value
  datasets, specifies Polish credit and an additional processing statement,
  and refers to §3 for uses requiring a contract. The [API list](https://danepubliczne.imgw.pl/apiinfo)
  does not establish that the specific warning JSON qualifies for unrestricted
  commercial reuse. The [EU annex, §3](https://eur-lex.europa.eu/eli/reg_impl/2023/138/oj/eng) specifies alerts
  48 hours or more ahead. The sample was issued on the 26th and expired on
  the 27th. The 28 sampled TERYT codes were already supported.
  No sea geometry gained.
- **warn-pt** · Keep mainland matches and PT002/003. [Portugal](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-portugal)
  showed PT003 alone. No confirmation for western Azores or Madeira
  subdivisions. [IPMA's own API terms](https://api.ipma.pt/) restrict free use to
  non-profit purposes and require source identification, with logo and
  link provisions for web inclusion.
- **warn-rs, warn-xk** · [Serbia](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-serbia) listed RS001 and RS002.
  Keep [confirmed Belgrade](https://www.meteoalarm.rs/eng/terms_and_conditions2.pdf#page=3), without inferring the other regional
  boundaries. No authoritative RS007 CAP sample for Kosovo.
  [IHMK](https://ammk-rks.net/News/Details/1301) asserts exclusive warning authority and reserves rights.
  [Public notices](https://ammk-rks.net/News/Details/1343) give no reusable structured feed.

### Already addressed and other warning leads

- **warn-es, warn-fi** · [AEMET](https://www.aemet.es/es/nota_legal) allows commercial reuse with
  credit (Fuente: AEMET), accurate meaning, update date and preserved
  metadata. [FMI](https://en.ilmatieteenlaitos.fi/open-data-licence) uses CC BY 4.0. Both national CAP feeds are
  [already live](../data-sources/weather.md#national-publications).
- **warn-hr** · [DHMZ](https://meteo.hr/proizvodi.php?section=podaci&param=xml_korisnici#cap) publishes under the [Croatian Open
  Licence](https://narodne-novine.nn.hr/clanci/sluzbeni/2017_07_67_1577.html), allowing commercial copying and changes with credit,
  link, date and change disclosure. Already used for six Adriatic zones
  alongside MeteoAlarm. Keep mainland and island areas separate.
- **warn-ro** · [ANM](https://opendata.geo.meteoromania.ro/catalog/ro.anm.warnings/) applies [CC BY 4.0](https://opendata.geo.meteoromania.ro/termeni/) to its
  warnings too. Keep only the nowcasts with matching text and shape.
  The raw yellow Timiș notice had GIS level zero and some notices had
  no matching polygon. General warnings still use MeteoAlarm.
- **warn-is** · [IMO's CAP API](https://api.vedur.is/cap/openapi.json) expressly says CC BY 4.0.
  Its [archived IS007](https://api.vedur.is/cap/meteoalarm/identifier/2.49.0.0.352.0.IS.261224205002.11260) confirmed the polygon in the message.
  Already handled by fetching linked CAP even for code-only Atom entries.
  No additional areas verified for a second feed.
- **warn-ie** · [Met Éireann](https://data.gov.ie/dataset/weather-warnings) permits commercial reuse with
  credit, source, licence and disclaimer. Preserve material warning details
  including geography and validity, update promptly and remove expired
  warnings. [FIPS counties](https://www.met.ie/Open_Data/Warnings/Met_Eireann_Warning_description_June2020.pdf#page=8) are handled. No land sample
  establishing a further EMMA mapping. Keep marine codes separate.
- **Switzerland and Liechtenstein** · The [MeteoSwiss roadmap](https://opendatadocs.meteoswiss.ch/general/roadmap)
  lists forecast API work for February and March 2027, no direct warning
  API. [Open data terms](https://opendatadocs.meteoswiss.ch/general/terms-of-use) cover its released datasets.
  Keep MeteoAlarm, including Swiss warning polygons.
- **Germany and the Netherlands** · [BBK's MoWaS description](https://www.bbk.bund.de/DE/Warnung-Vorsorge/Warnung-in-Deutschland/MoWaS/mowas_node.html)
  does not supersede the [9 December refusal](../data-sources/licence-requests.md)
  for NINA's internal interface. No polling. DWD and KNMI already supply
  national weather warnings. [KNMI fair use](https://developer.dataplatform.knmi.nl/fair-use) calls for limited
  queries and backend caching. Shared capacity is a service constraint.

## Forecasts

No separate unresolved forecast row or disabled forecast adapter surfaced.
[DWD's German terms](https://www.dwd.de/DE/service/rechtliche_hinweise/rechtliche_hinweise_node.html) cover freely accessible geodata including
georeferenced weather information under CC BY 4.0. Keep Deutscher Wetterdienst
attribution, link and identify changes to MOSMIX and ICON-EU data.
[MET Norway](https://api.met.no/doc/License) offers NLOD 2.0 and CC BY 4.0. Both providers allow
commercial reuse and transformed output with attribution, without share-alike.
[Locationforecast service conditions](https://api.met.no/doc/TermsOfService) require an identifying client,
caching until Expires, conditional requests and fewer than 20 requests per
second in total without a special agreement. [Current use](../data-sources/weather.md#forecast-far-from-every-station-met-norway)
is limited to five per second where there is no nearby station.

## Radar

[OPERA](https://eumetnet.github.io/openradardata-documentation/1-ORD-API-overview/) grants CC BY 4.0 for the **composite**, with a
24-hour rolling store. Single-site licences can differ. Keep EUMETNET
OPERA attribution, link the licence and disclose adaptations. The following
decisions concern gaps in that composite.

- **radar-it, radar-va** · Already added. [Radar-DPC](https://dpc-radar.readthedocs.io/it/latest/) explicitly
  permits commercial copying, distribution and changes under CC BY-SA 4.0.
  Credit Radar-DPC, link the licence and describe the changes. The [outer
  image](../data-sources/weather.md#rain-in-gaps-in-italy-and-vatican-city-radar-dpc)
  is shared under that licence. Keep SRI ≥0.1 mm/h only in gaps.
  Stale site status makes zero ambiguous. Both countries remain partial.
  [Lazio](https://www.regione.lazio.it/protezione-civile/centro-funzionale-regionale/rete-radar) points back to the national platform. [Piemonte](https://www.arpa.piemonte.it/scheda-informativa/open-data)
  supplies polar measurements without a matching surface rain-rate field.
- **radar-al** · [Bisht Pallë installation](https://cetemps.aquila.infn.it/adriaradnet/documents/Newsletters/Newsletter_n6_eng.pdf) and the [IGJEO
  station network](https://www.geo.edu.al/K_rkime_shkencore/Infrastruktura_k_rkimore/Rrjeti_i_Meteorologjis/) do not establish an operating, licensed
  public rain grid. No SRI coverage at 7,076 sampled Albanian centres in
  either matched frame (26 and 27 December). Keep OPERA's partial coverage.
- **radar-bg** · [IABG](https://weathermod-bg.eu/radar-system) describes four-minute scans and internal
  transmission. No public image reuse grant found. The [GCD index](https://www.weathermod-bg.eu/wr/json/GCD.json)
  still ended on 28 September when checked on 28 December.
  [ANM's composite](https://opendata.geo.meteoromania.ro/catalog/ro.anm.radar.composite/) falls under its [portal terms](https://opendata.geo.meteoromania.ro/termeni/)
  unless otherwise marked. CC BY 4.0 allows commercial adaptation with
  visible ANM/Meteo România portal attribution, licence and changes. All 108
  extra wet Bulgarian samples on 26 December lay within one cell of OPERA.
  No verified new southern coverage. No readings in the Turkish sample either.
- **radar-cy** · [Department of Meteorology dataset 1067](https://www.data.gov.cy/en/dataset/1067)
  covers the resources under CC BY 4.0. Credit the Department, link and flag
  changes. The annotated PNG is reflectivity aloft, with no reliable surface
  coverage mask. The [WIS2 record](https://wis2-gdc.weather.gc.ca/collections/wis2-discovery-metadata/items/urn%3Awmo%3Amd%3Acy-dom%3Aweather.radar?f=json) allows unrestricted use and requests
  producer credit. The sampled 36 MB Larnaca volume had eight polar sweeps
  and no rain-rate field. A validated conversion and coverage mask are still
  missing. [CARE-C](https://emme-care.cyi.ac.cy/services/) describes an API project, without a usable
  gridded rainfall product identified here. Range rings reaching Türkiye
  are no evidence of rain measurements there.
- **radar-fo** · [Atlantic Airways](https://www.atlantic.fo/um-okkum/vedurradari/) loaded on 28 December
  after the earlier 403. It serves an animated GIF, with no clear downstream image
  licence or georeferenced coverage mask. [Contrive](https://contrive.klaksvik.com/index.html) returned
  404. [DMI's five radars](https://www.dmi.dk/friedata/dokumentation/radar-data) cover Denmark and nearby waters.
  They don't supply Sornfelli.
- **radar-gr** · [HNMS](https://www.emy.gr/en/terms-of-use) normally permits credited reproduction,
  subject to exceptions. No reusable operational grid identified.
  [NOA's viewer](https://nowcast.meteo.noa.gr/en/radar/) has no separate radar grant established here.
  Its [XPOL timestamps](https://nowcast.meteo.noa.gr/data/XPol/timestamp.json) were still empty on 28 December.
  A [nowcast](https://nowcast.meteo.noa.gr/en/radcast/) cannot substitute for measurements.
- **radar-mk** · [UHMR](https://uhmr.gov.mk/informacii-i-uslugi/) lists information requests and
  archive charges. Its [catalogue showcase](https://data.gov.mk/en/showcase/aktyejihn-meteopojiowkn-nodatoun) describes station
  readings. Neither cleared reuse of the annotated radar JPEGs, both dated
  19 August 2024 in the sample.
- **radar-xk** · [RHMZ](https://www.hidmet.gov.rs/latin/osmotreni/radarska.php) shows copyright and provides annotated
  dBZ images. No redistribution grant or missing-data mask established.
  [IHMK](https://ammk-rks.net/News/Details/1306) station reports do not supply a grid. The prior
  [MeteoGate search](https://api.meteogate.eu/eu-eumetnet-weather-radar/collections/observations/locations?bbox=18,40,24,46&f=json) found only Croatian, Hungarian and Romanian
  sites in the search box. Keep partial OPERA coverage.
