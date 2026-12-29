# Static timetable licences in western and northern Europe

Checked 28 December 2026 against the [feed list](../../scripts/data/transit-feeds.jsonl)
and the [countries we import](../../scripts/data/regions.sh). This covers the 15
`times-*` leads below, cross-border operators and all 116 initially disabled records in these
countries, Germany and Switzerland. Twelve additional files passed the [import and journey checks](#verification). [How we build the timetable](../data-sources/transit-timetable.md)
explains why a downloadable file alone isn't enough.

We need to fetch and cache the schedule, convert and combine it with other
timetables and publish results including in commercial applications. A separate
licence check applies to [passing a ZIP on](../data-sources/transit.md#feeds).
For [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) keep the source,
attribution and licence links and identify changes. For [Licence Ouverte 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2018/11/open-licence.pdf)
credit the source and last update. Both allow those uses without share-alike.
[CC BY-SA](../data-sources/transit-timetable.md#what-cc-by-sa-asks) covers adaptations too.
For ODbL we rely on the [French access point's specific conditions](../data-sources/transit-timetable.md#what-the-odbl-asks)
only for the files it publishes. A converter's code licence doesn't settle rights in its inputs.
Where no grant is identified below, leave the file out pending evidence covering all these uses.
No account, subscription or permission request was made.

## France and cross-border services

**times-fr.** Matched the disabled files by resource UUID or numeric resource ID in
the [French national access point's dataset API](https://transport.data.gouv.fr/api/datasets).
The 18 resources below have `licence: notspecified` even where the download is marked available.
For 14 of these the publisher's catalogue supplies the missing licence.

### Région Hauts-de-France

The regional GeoNetwork catalogue's ISO records specify **Données ouvertes Licence ODbL**
and list the exact GTFS file URLs. The data.gouv.fr API reproduces this in
`extras.dcat.license` and the licence tag, despite the empty top-level field.
Left links below request the original records, middle links show the harvested resources.
The [access point's ODbL terms](https://doc.transport.data.gouv.fr/le-point-d-acces-national/cadre-juridique/conditions-dutilisation-des-donnees/licence-odbl)
apply to all ODbL data it lists except OSM. Use its limited share-alike scope, credit
the region and link the licence and our method. No planned time, coordinate or name changes.

| Publisher record | Access point resource IDs | Decision |
|---|---|---|
| [Nord](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=86792931-6b81-4a05-b2a5-7b41695aeadd) | [81828–30, 81832](https://www.data.gouv.fr/api/1/datasets/667005c713503ed936c4be46/) | Four files on, regular and express only |
| [Oise](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=bb2704d2-4bc9-491b-9fce-84d1be4ed05c) | [81820–23](https://www.data.gouv.fr/api/1/datasets/667005da13503ed936c4be66/) | Off, transfer adjustments and schools |
| [Pas-de-Calais](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=1ad26741-322b-4906-9869-a7f21dd14375) | [82169](https://www.data.gouv.fr/api/1/datasets/66d25e146c064cce49709399/) | On |
| [Pas-de-Calais schools](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=4ba6cd94-10d0-42e2-946c-8abc63964504) | [81833](https://www.data.gouv.fr/api/1/datasets/667005b613503ed936c4be26/) | Off, school transport |
| [Somme](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=b01a1325-2863-4727-9ca7-c86e121bf412) | [82277](https://www.data.gouv.fr/api/1/datasets/66970a3d58c639f7658e70c8/) | On |
| [Somme schools](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=9ef51a6e-5a95-4bfe-802f-0a9ee4e2b61e) | [84110](https://www.data.gouv.fr/api/1/datasets/67bfac30a579323e42e26099/) | Off, school transport |
| [Aisne](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=e3ac67b5-75db-4990-9076-d59bd5c4aa26) | [82170](https://www.data.gouv.fr/api/1/datasets/66d25e446c064cce497093a1/) | On, scheduled services only |
| [Aisne schools](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=a7db96bc-d6b1-4578-8f61-dc69ca729216) | [82276](https://www.data.gouv.fr/api/1/datasets/667005d113503ed936c4be56/) | Off, school transport |

- All seven calendars run through 31 August 2027. Nord 3A and 4 declare 3 January in
  `feed_info.txt`. We use their later dated term and holiday schedules, including explicit
  exceptions through July. This differs from AMB's rolling six-day publication over
  multi-year calendars. Compare [Nord's lines](https://www.hautsdefrance-mobilites.fr/se-deplacer/transports-interurbains/nord/)
  with [school services](https://www.hautsdefrance-mobilites.fr/se-deplacer/transport-scolaire/).
  Keep 8xx and 9xx with optional E, omit S. Keep Aisne 5xx without the reservation suffix
  `_TAD`. No general passenger access verified for the three school files.
- Nord parts 1 and 2 have 127 and 8 transfer pairs respectively. No published time changes.
  For Oise the import would lengthen 327 of 335, 732 of 787, 223 of 233 and 181 of 209
  transfers. None gets shorter. [Publishing the changes](https://doc.transport.data.gouv.fr/reutilisations-des-donnees/procedures-de-repartage-des-donnees)
  requires the owner to register a link with the access point. Separate school lines too.
- For [regional rail](https://www.data.gouv.fr/api/1/datasets/69127d95821dea86547b9619/) 83620 the
  [regional record](https://geocatalogue.hautsdefrance.fr/geonetwork/opendata/fre/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=a71be68f-3c4c-44d1-ab25-fa30a581e394) allows use with source and date, but the
  harvested metadata says restricted. Keep SNCF's separate TER file.

### Other operators

| Publisher | Resources and decision |
|---|---|
| Hello Paris Services | [CDG Express](https://transport.data.gouv.fr/datasets/gtfs-et-gtfs-rt-cdg-express-donnees-non-encore-definitives) 84347 is also marked provisional. |
| Châteaubriant-Derval | [C'Bus](https://transport.data.gouv.fr/datasets/cbus-5) 84105. A hosted ZIP without an identified grant. |
| Twisto | [Caen](https://transport.data.gouv.fr/datasets/caen-la-mer-reseau-twisto-gtfs-siri-3) 84255 is covered by Normandy. The [operator's own API](https://twisto-caen.opendatasoft.com/api/explore/v2.1/catalog/datasets/fichier-gtfs-du-reseau-twisto) says Domaine public but links ODbL. Keep the aggregate alone. |

[Eurostar](https://www.data.gouv.fr/api/1/datasets/63bc5f36f25deab1e855c0ff/) publishes resource
82199 under Licence Ouverte 2.0. This is the active `fr-europeen-eurostar` feed.
The older `eu-eurostar` URL is a different file address. Don't extend the licence to it.
[Lyon](https://transport.data.gouv.fr/datasets/horaires-theoriques-du-reseau-transports-en-commun-lyonnais)
requires sign-in for the operator's file under Licence Mobilités. Resource 65812 was
unavailable and the third-party modifications to 81943 lack a verified chain of permissions.
[Abbeville](https://transport.data.gouv.fr/datasets/regie-des-transports-baag-gtfs)
has Licence Ouverte 2.0. Its September ZIP has nested tables, includes [on-demand transport](https://www.baiedesommeagglo.fr/quotidien/mobilites/les-transports-a-la-demande/)
and lacks the [new 07:35 L2](https://www.baiedesommeagglo.fr/%f0%9f%9a%8c-nouveaute-baag-une-nouvelle-course-l2-au-depart-de-la-gare-dabbeville/). Leave it out.

The remaining licensed French exclusions are recorded per file in the catalogue.
They cover 15 overseas files outside the map, six regional collections, overlaps
with other files, three broken exports, a demand-only service and [six expiring files](../data-sources/transit-timetable.md#files-with-times-to-change-of-their-own).
Paris and Toulouse are now [in the import](../data-sources/transit.md#france-fr).

## Islands, microstates and territories

| Audit ID | What the publisher makes available | Decision |
|---|---|---|
| times-fo | [SSL](https://www.ssl.fo/en/about-us/) has passenger timetables. [Faroe Islands Planner](https://github.com/faroe-islands-planner/faroe-islands-planner.github.io#data) scrapes them, credits SSL for the times and limits the code to personal use. It warns of stale pages and reservation exceptions. The [Tórshavn map service](https://gis.torshavn.fo/arcgis/rest/services/vegir/bussleidin_alment/MapServer) returned a block page. | No SSL redistribution grant found. A route layer alone would still lack service calendars. |
| times-ad | [Mou-te conversion](https://github.com/hoermalmeister/andorra_gtfs) declares CC BY-NC-SA 4.0. [Coopalsa and Nadal](https://bus.ad/) give passenger information. [FEDA's app notice](https://fedasolucions.ad/Mobilitat_sostenible/mou_t_b/en/04.AvslegalFEDASOLUCIONS_Moute.02042026VF.pdf) reserves distribution without permission. | Noncommercial restriction rules out the conversion. No separate commercial grant verified for source data. |
| times-gi | [Gibraltar Buses](https://www.bus.gi/timetables) and [Citibus](https://www.citibus.gi/departures) publish departures. The [government announcement](https://www.gibraltar.gov.gi/press-releases/gibraltar-bus-routes-now-on-google-maps-5692024-10154) describes supplying Google. | No public export with reuse terms identified for either operator. |
| times-gg | [Buses.gg](https://buses.gg/bus-timetables/) publishes a PDF and [passenger terms](https://buses.gg/terms-of-service/). [Routes.gg](https://routes.gg/about) attributes times to UrbanThings and licenses map inputs separately. [Alderney Railway](https://www.alderneyrailway.gg/timetable) shows passenger schedules. | No grant identified for those schedules. The [Sark Shipping archive](https://mobilitydatabase.org/feeds/gtfs/mdb-2615) ended 2 November 2025. The archive is evidence of dates only. |
| times-is | [Strætó](https://www.straeto.is/en/open-data) allows copying, combination and commercial reuse with “Based on data from ASHB” and a licence reference where possible. Third-party rights are excluded. [Ísafjarðarbær / SVÍ](https://www.isafjardarbaer.is/is/umhverfi/samgongur/straetisvagnar) and [Herjólfur](https://herjolfur.is/en/schedule/) show passenger schedules. [Vegagerðin](https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur) lists road and weather services. | Keep Strætó including Akureyri. No complete licensed export identified for the independent buses or ferry. |
| times-im | [Traveline's TNDS record](https://www.data.gov.uk/dataset/0447f8d9-8f1b-4a68-bbc8-246981d02256/traveline-national-dataset) specifies OGL, weekly TransXChange and registration for FTP. It describes Great Britain. The [provider page](https://www.travelinedata.org.uk/traveline-open-data/traveline-national-dataset) challenged the browser. [Bus Vannin](https://www.iombusandrail.im/timetables-and-routes/bus-timetables/) has passenger timetables. | Current Manx inclusion unverified. [Kivoon](https://kivoon.im/terms/) requires written consent before automated extraction. |
| times-je | [Jersey](https://opendata.gov.je/dataset/live-bus-times) applies OGL-J v1.0 to live bus data. The [API](https://sojbuslivetimespublic.azurewebsites.net/Help) covers stops, locations and routes. The [FOI reply](https://www.gov.je/government/freedomofinformation/pages/foi.aspx?ReportID=9510) refers the GTFS requester to LibertyBus. | No static timetable grant established by the live API or FOI response. |
| times-sm | [AASS](https://www.aass.sm/site/home/trasporti/servizio-autobus/servizio-autobus-di-linea-e-scolastico.html) lists regular and school schedules as PDFs. No licensed export established for AASS or [Bonelli](https://www.bonellibus.it/) / Benedettini. [Start Romagna](https://www.startromagna.it/servizi/open-data/) offers CC BY 3.0 Italy for its portal data, including [Rimini stops](https://servizi.startromagna.it/opendata/Opendata.asmx/FERMATE_RN_JSON). | Stops lack times. [BusOne](https://proxy.busone.app/start/readme) requires written permission for commercial use of its processing and service and may extend provisional calendars. |
| times-va | [Vatican Museums](https://www.museivaticani.va/content/museivaticani/en/info/come-raggiungerci.html) lists access by public transport. [Rome](https://dati.comune.roma.it/catalog/dataset/c_h501-d-9000) publishes the existing GTFS under CC BY-SA. The [excursion booking page](https://tickets.museivaticani.va/home/calendar/visit/Vaticano-Treno) challenged the browser. | Keep the Rome approach stops once. No separate reusable Vatican train schedule established. |

## Austria, Belgium, Switzerland and Germany

- **times-at.** Vienna already comes [directly from Wiener Linien](https://www.data.gv.at/datasets/ab4a73b6-1c2d-42e1-b4d9-049e04889cf0).
  [Zuugle](https://wiener-linien-gtfs-rt.zuugle-services.com/) also states CC BY 4.0.
  [MVO terms](https://mobilitaetsverbuende.atlassian.net/wiki/spaces/DBP/pages/185237505/Terms%2Bof%2BUse)
  allow copying, publishing, commercial use and adaptation with the specified source line.
  Observe the prohibited-use clauses and request to notify MVO of applications.
  The [DBP v2 guide](https://mobilitaetsverbuende.atlassian.net/wiki/spaces/DBP/pages/231145473/Public%2BAPI%2BDownload%2Bfor%2BDBP%2BVersion%2B2)
  explicitly describes scripting via OpenID Connect after manual registration, email confirmation
  and manual acceptance of the dataset licence. This is an access dependency for wider coverage.
- **times-be.** Keep the four [Belgian Mobility Company](https://data.belgianmobility.io/en/terms.html)
  static feeds, including TEC once. CC BY 4.0 by default, credited to each operator with
  Open Data and update date. Indicate changes. Four daily requests fit the anonymous
  100/day, 10/minute tier. [iRail](https://hello.irail.be/) yielded no readable separate
  permission for the SNCB copy.
- **Switzerland.** [SKI's GTFS-Flex record](https://data.opentransportdata.swiss/en/dataset/gtfsflex)
  explicitly links the [platform terms](https://opentransportdata.swiss/de/terms-of-use/).
  Sections 1–2 and 5 allow free file access, processing, combination and publication
  by individuals and firms. Name opentransportdata.swiss, publish in our own name
  and match updates to the source. The service API requires registration separately.
  The file is for demand-responsive transport. Don't route a booking as a scheduled trip.
- **Germany.** [Amarillo BW](https://github.com/vkrause/amarillo-bw-liberator) exposes a
  retrieval workflow without a verified grant for the timetable. The
  [Neuburg ferry conversion](https://github.com/gy-mate/gtfs-feeds) states CC BY 4.0,
  [Sommerbergbahn](https://github.com/wittighausen/gtfs-stuff) CC0.
  Neither alone establishes the right to relicense operator data. Keep DELFI.

## Britain and international rail

**times-gb.** [Planar Network](https://planarnetwork.github.io/gb-transit/) lists three
licences in the build. The DfT OGL component cannot license the other two.
[RDG](https://www.raildeliverygroup.com/our-services/essential-services/rail-data/timetable-data.html)
describes the weekly download for development and proof of concept.
The [RSP template](https://www.raildeliverygroup.com/files/Publications/services/rsp/RSP_Data_Licence_Template_v07-00_%281%29.pdf)
§3.3.3 conditions onward supply on recipient licensing.
[National Rail Knowledgebase](https://www.nationalrail.co.uk/developers/knowledgebase-data-feeds/)
requires registration, as do [Network Rail feeds](https://www.networkrail.co.uk/who-we-are/transparency-and-ethics/transparency/open-data-feeds/).
No downstream grant verified for the conversion. [TfL](https://tfl.gov.uk/info-for/open-data-users/our-open-data)
has separate feed, refresh and branding rules.

The [DfT record](https://findtransportdata.dft.gov.uk/dataset/bus-open-data---download-all-timetable-data--18335fb19c4)
specifies England, daily GTFS, OGL. Retain the source attribution for commercial reuse and
adaptation. [Ireland's NTA](https://data.gov.ie/dataset/nta-gtfs) lists CC BY 4.0 for
`GTFS_All.zip` and `GTFS_Realtime.zip`. Neither is `GTFS_NI.zip`.
The [BODS download page](https://data.bus-data.dft.gov.uk/timetable/download/) asks for sign-in.
The nine English regional files including London remain outside the import region.
No corresponding permission verified for Scotland or Wales from that England record.
The [previous GB trial](../rollout-europe.md#timetables) also exceeded the serving budget.
The [French FlixBus dataset](https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1)
is already used. No equivalent permission verified for the separate UK archive.

[European Sleeper](https://www.europeansleeper.eu/) has no grant identified for the
[community ZIP](https://jbb.ghsq.de/gtfs/). Its recorded ODbL would also lack the
French conditions. [Optima Express](https://github.com/jonaes/gtfs) declares CC0
for a conversion of [operator times](https://optimatours.de/timetable).
No grant established for that input.

## Spain

**times-es.** [Generalitat Valenciana](https://dadesobertes.gva.es/es/dataset/tra-hyr-atmv-horaris-i-rutes)
is already on under its [reuse terms](https://portaldadesobertes.gva.es/es/avis-legal).
The importer filters demand-responsive service. Don't infer a grant for separate operators.

### Catalonia and Barcelona

- **On.** The Generalitat's [intercity record](https://analisi.transparenciacatalunya.cat/d/bca2-b4i3)
  and [API](https://analisi.transparenciacatalunya.cat/api/views/bca2-b4i3.json) refer to the
  [Catalan open licence](https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies).
  Use the catalogue's [monthly GTFS](https://analisi.transparenciacatalunya.cat/download/bca2-b4i3/application%2Fzip),
  replacing the old Territori link. The licence permits reuse, distribution, public communication
  and derived works worldwide without a time limit. Preserve meaning, content and notices.
  Credit Generalitat de Catalunya and the department with the update date. No sublicensing,
  added restrictions or use of logos. In 932 lines some bookings are only in `nota.txt`
  (2,952 notes, 25 multiline). Omit trips with notes, including service-day qualifications,
  on-demand lines and calls requiring prior contact. Clic.cat is identified as on-demand
  in the notes. Exclude the whole service, even where individual trips have no such note.
- **On.** [AMB Informació](https://www.amb.cat/ca/web/area-metropolitana/dades-obertes/cataleg/detall/-/dataset/informacio-de-companyies--linies-i-recorreguts/1033377/11692)
  specifies free authorisation under [Law 37/2007, art. 4](https://www.boe.es/buscar/act.php?id=BOE-A-2007-19814#a4)
  for this daily GTFS. Commercial and noncommercial reuse covered. [AMB's conditions](https://www.amb.cat/s/web/area-metropolitana/dades-obertes/condicions-d-us.html)
  require source, date and fidelity to the content and meaning. The request form applies
  to SOAP. Use the direct GTFS only, exclude trips with booking requirements and stay
  within the publisher’s declared dates (28 December to 2 January in this file, though
  individual calendars extend to 2028). Omit the ten trips without any calls.
- For both, cache and convert to give timetable results with the published times and stops,
  retain credit and licence links, impose no share-alike on other networks and don't
  rehost the source files. [TMB](https://developer.tmb.cat/docs/terms-conditions) has
  separate registration, app credentials and restrictions on alteration. AMB's
  licence doesn't grant access to TMB's city network.
- **TRAM Barcelona**, both TBX and TBS. [Conditions](https://opendata.tram.cat/assets/pdf/condicions_en.pdf)
  give static access without registration, a renewable one-year term, current data,
  “Powered by TRAM Barcelona” and date, deletion on termination and no alteration
  or distortion. Commercial onward distribution and adaptation unresolved. Keep both off.

### Basque Country

[Moveuskadi](https://opendata.euskadi.eus/catalogo/-/moveuskadi-datos-de-la-red-de-transporte-publico-de-euskadi-operadores-horarios-paradas-calendario-tarifas-etc/)
gives CC BY 4.0 for the operator files in its [index](https://opendata.euskadi.eus/transport/moveuskadi/data-index-gtfs.json).
Of 35, keep 25 including Bizkaibus. Don't extend the grant to the separate Bizkaibus
download. Metro Bilbao, Renfe Cercanías and Media Distancia duplicate coverage.
[CTB's own terms](https://data.ctb.eus/en/pages/legal-notice) give CC BY 4.0 including
commercial reuse with source, date and faithful content and metadata.

- Bermibusa, Erandio and KBus (also direct from CTB), Etxebarri and Lejoan end on
  31 December. The checked Sopelbus and Puente Colgante files ended on 11 and 30 October.
  Wait for new calendars.
- [Galdabusa](https://data.ctb.eus/en/dataset/horariogaldabusa) is licensed but
  the download returned “Empresa no configurada” instead of a timetable.

### Other Spanish operators

| Publisher | Decision |
|---|---|
| [CRTM](https://www.crtm.es/licencia-de-uso) | Commercial use, copying and processing with current, faithful information, linked “Powered by CRTM” and date. Raw redistribution on the same terms, value-added services permitted. Already on. The other ArcGIS address points at the same item as `es-madrid-rail`. |
| [EMT Madrid](https://opendata.emtmadrid.es/) | Timed out and [the city portal](https://datos.madrid.es/) was in maintenance. CRTM's terms don't cover this file. |
| [Metro de Málaga](https://metromalaga.es/GTFS/ACCESO%20A%20DATOS%20P%C3%9ABLICOS%20DE%20METRO%20M%C3%81LAGA%20LICENCIA%20Y%20CONDICIONES%20DE%20USO.pdf) | Linked terms returned 404. No replacement GTFS permission verified. |
| [Guaguas Municipales, Las Palmas](https://www.guaguas.com/legal/aviso-legal) | Section 3 restricts nonpersonal copying, commercial use and transformation. No GTFS exception verified. |
| [Reus Transport](https://www.reustransport.cat/avis-legal/) | Site notice doesn't license the SpareLabs export. The [national portal's terms](https://nap.transportes.gob.es/licencia-datos) for its own data don't resolve that. |
| [Buses Compostela](https://github.com/buses-compostela/buses-compostela.github.io#licence) | Unofficial conversion cites CC BY-SA 4.0 and procurement clause CON2025000075 §5.2.1.5. No direct grant for the app data verified. MIT covers code. |
| [EMT Palma](https://github.com/emtpalma/Open-Data) | Disclaimer, no verified GTFS reuse terms. |
| [La Burundesa](https://laburundesa.com/aviso-legal/) | Rights reserved. No grant verified for the 2022 S3 copy. |
| [La Regional Vallisoletana](https://www.laregionalvallisoletana.es/) | No permission identified for the Drive copy. |
| [Granada / Transprober](https://www.movilidadgranada.com/) | Site and legal notice timed out. No verified grant. |

## Portugal

**times-pt.** On Portugal's access point the licence is a selected value in the
rendered detail form. Matched each record's operator, description and access
address to the file. The CC BY 4.0 records below allow commercial reuse, storage,
adaptation and distribution with attribution, licence and changes. No share-alike.

| Publisher | Decision on 28 December |
|---|---|
| [Metropolitano de Lisboa](https://dados.gov.pt/datasets/gtfs-do-metropolitano-de-lisboa) | CC BY 4.0. **On**, a new file covers all four lines through 31 July 2027. |
| [Metro Transportes do Sul](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/200) | CC BY 4.0. **On**, three tram lines. Winter weekday service runs through 14 July 2027. Weekend dates through 2032 don't imply weekday coverage. Fix the winter calendar reference as described [in the method](../data-sources/transit-timetable.md#what-we-change). |
| [Busway Coimbra](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10224) | CC BY 4.0. **On**, 206 routes through 31 July 2027. |
| [Busway CirAveiro](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10225) | CC BY 4.0. Off despite a successful trial route. The [holiday plan](https://busway-cira.pt/avisos/horarios/2026/horarios-natal-ano-novo-operacao-especial-2026/) limits 1 January to lines 18 and 36. GTFS gives 399 trips on 53 lines. School weekdays end on 18 December without a January replacement. |
| [Barreiro](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/187), [Cávado](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10227) | CC BY 4.0. Barreiro and both Cávado files end on 31 December. |
| [Tâmega](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10229), [Leiria](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10230) | Tâmega alternative CC BY 4.0 but no January or February trips. Keep the existing regional bus feed. Leiria shows four versioned Drive archives without a verified stable feed. |
| [CP](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/176) | “Sem licença – Sem contrato”. No train reuse grant. Keep excluding copies in other files. |
| [STCP Porto](https://dadosabertos.cm-porto.pt/api/3/action/package_show?id=horarios-paragens-e-rotas-stcp) | CC0. Latest resource still the 16 December file ending 1 January. Wait for the successor. |
| [Metro do Porto](https://dadosabertos.cm-porto.pt/api/3/action/package_show?id=horarios-paragens-e-rotas-metro-porto) | Licence null. Don't infer CC0 from STCP. |
| [TUB Braga](https://minhoaccesspoint.eu/dataset/operador-de-sptp-de-braga) | Minho says CC BY without version. Latest 2026 calendar ended 12 October. No current grant and file pair verified for the separate TUB ZIP. |
| [Brutemaps](https://github.com/bquelhas/brutemaps-data/tree/main/gtfs) | UNIR claims CC BY 4.0 but combines [TML GO](https://go.tmlmobilidade.pt/hub/docs/coverage), plans and separate UT6 permission. No grant verified for the whole conversion. Porto and Mondego metrobus use OSM and interpolated times. ODbL without the French limitation, no independent licence verified for all times. |

These are planned times. [Lisbon's 31 December strike notice](https://www.metrolisboa.pt/2026/12/17/greve-31-de-dezembro/)
and [MTS's 22 December to 1 January notice](https://www.mts.pt/pre-aviso-de-greve-de-22-de-dezembro-a-1-de-janeiro/)
are operational disruptions outside the static timetable.

## Verification

On 28 December an isolated MOTIS build imported all 12 selected files. One journey
per file returned the expected network, on 29 December for AMB and 11 January for
the others. These counts include the filters and service exceptions. They measure
trips in the files, before merging duplicate trips in the import.

| Files | Trips on 28 December | Last date in sample |
|---|---:|---|
| Nord 1, 2, 3A, 4 | 233, 328, 187, 177 | 31 August 2027 |
| Aisne, Pas-de-Calais, Somme | 163, 315, 179 | 31 August 2027 |
| AMB | 12,508 | 2 January 2027 |
| Catalan intercity | 16,094 | 1 June 2027 |
| Lisbon metro, Coimbra | 1,443, 755 | 31 July 2027 |
| MTS | 676 | 31 December 2032 (weekends) |
