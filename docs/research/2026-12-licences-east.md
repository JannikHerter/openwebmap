# Static timetables in eastern Europe, 28 December 2026

Of the 197 disabled entries in these ten countries at the start of this check, **Prešov** can
join the timetable now. The other entries below stay off. Riga, Romanian rail, national
Estonian and Lithuanian coverage, Bratislava and Slovak rail were already in the import.

I checked whether the publisher allows us to download daily, cache, change and combine data,
and redistribute it for commercial use. We need to be able to meet any attribution and
share-alike conditions [in the combined timetable](../data-sources/transit-timetable.md).
Where a page or ZIP is public but no grant is identified, those rights remain unverified.
The [catalogue](../../scripts/data/transit-feeds.jsonl) gives the individual file URLs.
The counts include duplicate, expired, restricted and out-of-region entries.

## Slovakia

22 entries at the start, including the regional buses in the audit (`times-sk`).

- **Prešov (`sk-dpmp`), enabled.** The [city’s ArcGIS record](https://www.arcgis.com/sharing/rest/content/items/f1033ca6c2f4461d9aba285e1c7cb079?f=json)
  identifies the [GTFS ZIP](https://www.arcgis.com/sharing/rest/content/items/f1033ca6c2f4461d9aba285e1c7cb079/data)
  as public, names Dopravný podnik mesta Prešov, akciová spoločnosť as the credit and says
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Copying, publication, adaptation
  and commercial use are allowed with credit, a licence link and notice of changes. No
  share-alike or special polling condition identified. Use the city file directly, replacing
  the Transiq URL. The apps link to the credits page with the publisher, licence and import method.
  Version 1388 had 53 routes, 511 stop records, 5,732 trips and 94,705 calls. Service is defined
  by calendar exceptions, with 1,466 trips on 28 December, 1,642 on 11 January and service
  through 31 March. No orphan calls, backwards times or duplicate trip days in the sample.
  A separate MOTIS import returned trips from Šidlovec to Pod Šalgovíkom and Sibírska.
  Some stop names include a star for a request stop. A rider may need to signal the driver.
- **Košice children’s railway.** The [operator](https://www.detskazeleznica.sk/gtfs-license)
  explicitly allows commercial use, processing, combination and redistribution under CC BY 4.0.
  Credit “Zdroj: Detská železnica Košice”. The [dated ZIP](https://www.detskazeleznica.sk/files/2026-09-29-124733-gtfs.zip)
  has no service after Saturday 21 November, including exceptions. Recheck that page for a
  new season before enabling. The [mirror](https://gtfs.sk/feeds/detska-zeleznica-kosice/) has a stable address.
- **IDS BK.** The [Slovak page](https://www.idsbk.sk/system/open-data/) invites machine
  processing. From 1 January 2027 only ArcGIS gets updates. Its [regional GTFS record](https://bidsk.maps.arcgis.com/sharing/rest/content/items/5d604594faec4147b37a37adf9a94da5?f=json)
  has null `licenseInfo` and `accessInformation`. We need onward distribution terms for
  the buses, including the service to Rajka. Bratislava’s city licence covers a separate file.
- **Vojka ferry.** [GTFS.sk](https://gtfs.sk/feeds/kompa-vojka/) reports MIT for its daily
  conversion. [The operator API’s site](https://kompa-vojka.sk/) did not resolve, leaving
  the right to redistribute schedules and fares unverified.
- **18 coach and regional bus files.** I checked the [individual Transiq definitions](https://github.com/xhyrom/transiq/tree/main/feeds/sk)
  for A-Express, DAKA, RegioJet, Slovak Lines Express, Arriva (Liorbus, Michalovce, Nitra,
  Nové Zámky, Trnava) and SAD (Dunajská Streda, Humenné, Lučenec, Poprad, Prešov, Prievidza,
  Trenčín, Žilina, Zvolen). Each identifies a [CIS CP](https://portal.cp.sk/) spreadsheet
  converted to GTFS. The portal failed certificate verification. [The converter](https://github.com/xhyrom/transiq/tree/main/cis)
  reports separate operator permissions would be needed. I found no grant covering those
  spreadsheets or the added positions, including on [Arriva](https://arriva.sk/) and
  [Slovak Lines](https://www.slovaklines.sk/). SAD Prešov is separate from DPMP.
- **Other leads.** [Žilina’s hackathon](https://hackathon.uniza.sk/data/) addresses
  participants. No maintained licensed timetable located there. [Pezinok](https://gtfs.sk/feeds/mhd-pezinok/),
  [Malacky](https://gtfs.sk/feeds/mhd-malacky/) and [Topoľčany](https://gtfs.sk/feeds/mhd-topolcany/)
  all point back to [GTFS.sk’s modified AZ-Lines feeds](https://github.com/gtfs-sk/azlines).
  Their CC BY claim needs confirmation from the source.

## Hungary

84 entries and the Kaposvár lead (`times-hu`).

- **MÁV, GYSEV and all 60 `hu-volan-*` files.** The [application](https://www.mavcsoport.hu/gtfs-igenybejelento)
  leads to [terms v1.2](https://www.mavcsoport.hu/sites/default/files/gtfs_zip_gtfs-rt_felhasznalasi_feltetelek_v1_0.pdf#page=13)
  effective 9 December. Page 13 prohibits public republication without permission and
  third-party transfer. This also rules out taking copies from the mirror.
- **BAHART.** Its [access page](https://nap.bahart.hu/) allows free use and sharing,
  including machine access. It does not declare CC0 or spell out licensing of modified
  archives. A personal URL is issued after name and email registration. Excessive traffic
  may be limited. No registration made. This offer does not establish the provenance of the
  separate community ferry file.
- **Szombathely, Szeged and Pécs.** The [NAP’s Data User ToC v4](https://napportal.kozut.hu/en/#/informations/toc/)
  §32 permits storage, adaptation, retransmission, publication and commercialisation of
  traffic data on the site. §§5–7, 10.2 and 11 describe registered users, publication of
  multimodal **metadata** and a dedicated interface. These terms do not establish CC0 for
  independent downloads. [Blaguss Agora](https://blaguss-szombathely.hu/letoltheto-gtfs/)
  links the ZIP and updates when schedules change. [SZKT](https://szkt.hu/fejlesztoknek-gtfs-adatbazis)
  invites app integration via the NAP. Neither specifies onward redistribution of the external
  ZIP. [Tüke Busz](https://tukebusz.hu/kozerdeku-adatok/) gave no such grant for the Biokom file.
- **Kaposvár.** [Operator download](https://www.kaposbusz.hu/letoltheto-menetrend)
  still links `kaposvar(13).zip`, the file sampled on 27 December with service ending
  23 December. The page reserves rights and gives no specific grant.
- **Community feeds.** [Gyöngyösi’s repository](https://github.com/gy-mate/gtfs-feeds)
  says CC BY 4.0. The depot trips combine [BKK](https://opendata.bkk.hu/data-sources)
  with [separate BKV plans](https://github.com/gy-mate/gtfs-feeds/tree/main/hu_bkk/depot-trips-GTFS). Dombóvár uses PTKE and OSM shapes. I could not verify the rights
  to those additional inputs, or to the original schedules behind the Buda funicular,
  chairlift, Balaton, Dunakeszi and Pásztor ferries or Üröm. The current source list does
  not establish rights for the older Kiskunhalas ZIP either.
- **Other city services.** [MenetBrand](https://gtfs.menetbrand.com/letoltes/) masks
  download addresses, warns that permission may be needed and marks Debrecen non-public.
  For [DKV](https://dkv.hu/kozerdeku-adatok), [MVK](https://mvkzrt.hu/az-mvk-rol/kozerdeku-adatok),
  [Paks](https://paksbusz.net/kozerdeku/), [V-Busz](https://vbusz.hu/), [Tatabánya](https://www.tbusz.hu/),
  [Budaörs](https://www.budaors.hu/) and the [Kecskemét narrow-gauge line](https://kecskemetikisvasut.hu/vonatkozlekedes/)
  I found no timetable redistribution permission in the public information or schedule
  links examined. [Várpalota](https://varpalota.hu/) and [Orosháza](https://www.oroshaza.hu/)
  timed out. [Orosháza’s export host](https://gtfs.gpspositions.net/) shows a login.

## Estonia and Lithuania

- **Estonia, 24 duplicate entries.** Expand “Andmestik” in [the state register](https://andmed.eesti.ee/datasets/uhistranspordiregistri-avaandmed).
  Its licence is CC BY-SA 3.0. The description includes the 2026 split by county, city
  and mode. [The ministry’s table](https://peatus.ee/content/Veebilehest%20ja%20%C3%BChistranspordi%20avaandmetest)
  links all 24 individual files, including Elron, long-distance buses and ferries, and the
  combined file. Corrected the individual records. Continue importing only `ee` with
  [attribution and share-alike](../data-sources/transit-timetable.md#what-cc-by-sa-asks).
- **Lithuania, 11 entries.** [LTSA’s national data](https://data.gov.lt/datasets/1929/)
  are daily, CC BY 4.0 and in use. This does not establish a grant for the [LTG Link](https://ltglink.lt/)
  mirror or the separate [Stops.lt](https://www.stops.lt/) exports.
  [Kaunas](https://www.kvt.lt/), [Klaipėda](https://www.klaipedatransport.lt/) and
  [Alytus](https://www.alytus.lt/) blocked access or required browser verification.
  [B-Bus](https://www.b-bus.lt/) failed DNS and [Tauragė](https://www.tauragesautobusai.lt/)
  timed out. No applicable grant found via [Druskininkai](https://druskininkai.lt/),
  [Kautra](https://www.kautra.lt/), [Panevėžys](https://www.panevezioautobusai.lt/) or
  [Šiauliai](https://www.busturas.lt/).
  [Vilnius](https://judu.lt/atviri-duomenys/) does link the exact ZIP. Its
  [terms §§4.1–4.5](https://judu.lt/wp-content/uploads/2022/03/Duomenu-naudojimo-salygos-lt.pdf)
  allow free use, adaptation and publication, require a linked credit, monitoring changes,
  providing contact details and carrying transport notices on request, and restrict direct
  advertising and implied endorsement. No need to duplicate the national service under these obligations.

## Latvia

One disabled entry and three city leads (`times-lv`). [The national catalogue](https://data.gov.lv/dati/lv/dataset?q=gtfs)
lists three CC0 datasets. Riga and Vivi already run. The separate [ATD bus file](https://data.gov.lv/dati/dataset/atd-gtfs)
failed with HTTP 403 on GitHub runners. Its mirror was two months behind at the previous check.
[Pieturas](https://gsvalbe.id.lv/pieturas/avoti.html) requests credit for its own conversions
and combined files. It cannot grant the underlying operators’ rights. I found no matching
reuse statement for the following exports.

- [Jelgavas autobusu parks](https://www.jap.lv/). The [access point directory](https://data.lvnap.lv/jap/)
  lists ZIPs through September. Pieturas also builds its own version.
- [Liepāja](https://www.liepajastransports.lv/) returned Forbidden. The [Marsruti file](https://marsruti.lv/liepaja/liepaja/gtfs.zip)
  is outside the three catalogue entries.
- [Daugavpils satiksme](https://satiksme.daugavpils.lv/) has a [direct ZIP](https://satiksme.daugavpils.lv/saraksti/GTFS.zip).
  The public site did not establish rights to publish a modified timetable.

## Czechia

Four entries plus the national alternative (`times-cz`).

- [The ministry](https://md.gov.cz/Dokumenty/Verejna-doprava/Jizdni-rady,-kalendare-pro-jizdni-rady,-metodi-(1)/Jizdni-rady-verejne-dopravy)
  lists the machine-readable CIS JŘ schedules. The [NeTEx directory](https://portal.cisjr.cz/pub/netex/)
  includes the 2027 railway base and December update. The 27 December audit recorded no copyright in the work
  or database and no protected sui generis database right in three official records
  [3768](https://data.gov.cz/dataset?iri=https%3A%2F%2Fdata.gov.cz%2Fzdroj%2Fdatov%C3%A9-sady%2F66003008%2F1224193768),
  [3757](https://data.gov.cz/dataset?iri=https%3A%2F%2Fdata.gov.cz%2Fzdroj%2Fdatov%C3%A9-sady%2F66003008%2F1224193757)
  and [3761](https://data.gov.cz/dataset?iri=https%3A%2F%2Fdata.gov.cz%2Fzdroj%2Fdatov%C3%A9-sady%2F66003008%2F1224193761).
  These pages timed out on recheck. Confirm the declarations and exclude flagged personal
  data before import. The earlier railway sample lacked latitude and bus JDF lacks positions.
  We need a licensed mapping of stops, applied updates and checks against trips already in
  the regional feeds.
- [Oběhy](https://motis.obehy.cz/get-feeds/) states that all static files include
  OpenStreetMap data. Its own CC0 for `cz-czptt` and CC BY 4.0 for `cz-jdf-merged`
  (also credit DELFI) cannot resolve the [database share-alike question](../data-sources/transit-timetable.md#feeds-that-stay-off).
  [JR](https://jr.ggu.cz/) failed TLS on recheck. The previous review found OSM and
  separately licensed municipal stop positions there too.
- I found no matching GTFS reuse grant via [Olomouc](https://www.dpmo.cz/) for its ZIP
  or [IDZK](https://www.idzk.cz/) for the [Zlín rehost](https://github.com/hoermalmeister/gtfs-rehost). No new licensed timetable identified
  via [Liberec](https://www.iidol.cz/) or [Ústí](https://www.dopravauk.cz/).

## Romania

34 entries (`times-ro`). Romania already has all seven rail companies.

- **Bucharest–Ilfov.** [TPBI §1, 3 December](https://gtfs.tpbi.ro/regional/#terms)
  allows commercial use without a written agreement. Buffer the data, avoid extra load
  without consent and display “Data source: TPBI (Transport Public București-Ilfov)”.
  Resale in any form is forbidden. This leaves commercial redistribution of a combined
  timetable unclear, even with the newer ALL-V2 calendar.
- **Rail.** [CFR](https://data.gov.ro/dataset/mers-tren-sntfc-cfr-calatori-s-a) lists
  OGL-ROU-1.0 and the [Ferotrafic API record](https://data.gov.ro/api/3/action/package_show?id=mers-tren-2024-2025-ferotrafic-tfi)
  specifies CC BY 4.0. Keep [our own conversion](../data-sources/transit.md#romania-ro).
  Neither the [MIT exporter](https://github.com/vasile/data.gov.ro-gtfs-exporter) nor
  [the mirror index](https://jbb.ghsq.de/gtfs/) establishes rights to all additions in
  `ro-data-gov-ro-gtfs-exporter` and `ro-railway`.
- **Cluj and Iași.** [CTP Cluj](https://ctpcj.ro/index.php/ro/despre-noi/open-data)
  describes general open-data principles including attribution and possible share-alike.
  Its [linked terms](https://tranzy.dev/accounts/terms-and-conditions?lang=ro) did not
  resolve and the [portal](https://tranzy.ai/opendata/) presents a login. No terms tying
  the static ZIP to a particular grant confirmed. [Iași](https://www.sctpiasi.ro/servicii/opendata)
  returned 403. Retain the earlier finding of non-transferable rights and a database reservation.
- **Vrancea, Focșani, Timișoara and Sibiu.** [Vrancea council’s search](https://cjvrancea.ro/?s=gtfs)
  did not substantiate CC0 for its ZIP, listed as built in February 2024.
  [Transport Public Focșani](https://tpfocsani.ro/) and [SMTT](https://smtt.ro/)
  did not establish redistribution terms for their direct files. [Tursib’s site terms §2](https://tursib.ro/page/terms)
  limit use to personal, non-commercial purposes. No broader timetable grant confirmed.
- **Buzău county.** [The conversion](https://github.com/Andrei7506238/Buzau-Transit-Open-GTFS)
  uses [council](https://www.cjbuzau.ro/) PDFs, Transbus and OSM. Its MIT software licence
  cannot clear those inputs. **Brașov** also has an [OSM conversion](https://github.com/szjozsef/osm2gtfs).
  No separately licensed substitute identified on [RATBV](https://www.ratbv.ro/).
- **Galați.** [The project](https://codeberg.org/rapiteanu/public-transport) lists missing
  Navrom and uncertain Tegaltrans services. Its credit terms do not establish the underlying
  grants for [Navrom Bac](https://www.navrombac.ro/), [Tegaltrans](https://tegaltrans.ro/)
  (DNS failure) or [Transurb](https://www.transurbgalati.ro/).
- **Other city exports.** The [GTFS directory](https://external.gtfs.ro/) gives build
  and validation details, and the [national catalogue search](https://data.gov.ro/api/3/action/package_search?q=gtfs&rows=10)
  returned zero GTFS hits. I found no grant on the following public pages connecting each
  file to commercial redistribution. This is a separate open question for each operator.

| Distribution | Publisher checks and gaps |
| --- | --- |
| external.gtfs.ro | Operator or council pages for [Arad](https://www.ctparad.ro/), [Călărași](https://www.primariacalarasi.ro/) (Ali Trans Com), [Craiova](https://rat-craiova.ro/), [Dej](https://www.transurbdej.ro/), [Mediaș](https://meditur.ro/), [Sinaia](https://www.sinaiago.ro/), [Tulcea](https://www.stp-tulcea.ro/) and [Zalău](https://www.tuz.ro/). |
| external.gtfs.ro, inaccessible leads | [Brăila](https://www.braicar.ro/) and [Bistrița](https://www.transmixtbn.ro/) returned 403. [Constanța](https://www.ctbus.ro/) and [Oradea](https://www.otlra.ro/) timed out. [Satu Mare](https://www.transurbansm.ro/) failed DNS. |
| [OpenDev](https://gtfs.opendev.ro/) | The host root returned 404. Checked [Reșița](https://www.turesita.ro/) (300), [Transbus Buzău](https://www.transbusbuzau.ro/) (301), [Ploiești](https://www.ratph.ro/) (305), [Târgoviște](https://www.spmt.ro/) (306), [Odorheiu Secuiesc](https://www.udvarhely.ro/) (320) and [Suceava](https://www.tpl-sv.ro/) (328). The [Râmnicu Sărat](https://www.tucrmsarat.ro/) lead (322) failed DNS. |

## Moldova

Two entries and CFM (`times-md`). No new import.

- [UngheniTransport](https://unghenitransport.md/retea-de-transport/open-data/) offers
  v1.0.30 under CC BY 4.0, expressly including commercial applications with credit to
  UngheniTransport.md. [Its operator statement](https://unghenitransport.md/retea-de-transport/operator-serviciu/)
  describes a private initiative relying on article 9 of Law 305/2012. The 27 December
  audit found [a parliamentary reference to repeal by 109/2025, p. 9](https://www.parlament.md/preview?id=3a4ad1db-ba75-4950-9408-218a51780d31&method=GetDocumentContent&url=https%3A%2F%2Fep-sp.parlament.md%2Fmaterials%2F639286488516735512%2FDocuments%2F20261029092530.PDF#page=9).
  The document hit a verification page today. Confirm the current basis for reusing the
  operators’ schedules, including cross-border routes.
- [E-orar](https://e-orar.md/en/network/open-data/) offers the [CFM file](https://e-orar.md/gtfs/cfm_gtfs.zip)
  directly and Ungheni on request. [Its terms](https://e-orar.md/en/about/terms/) ask for
  e-orar.md credit and an active link where possible. Other schedules require paid licensing.
  No upstream right for commercial redistribution of [CFM](https://railway.md/) verified.
  Check overlaps at Ungheni with Romania if cleared.
- [Chișinău](https://external.gtfs.ro/chisinau/CHISINAU.zip) combines [RTEC](https://rtec.md/)
  and [Parcul Urban de Autobuze](https://autourban.md/). Neither public site nor the
  accessible Tranzy pages above established terms for this combined archive.

## Ukraine and Belarus

All 15 files stay outside [the region](../rollout-europe.md#which-countries).

- [Lviv City Council](https://data.gov.ua/dataset/lviv-public-transport-gtfs-real-time)
  lists the static ZIP at the same host and path as `ua-lviv` alongside realtime,
  under Creative Commons Attribution. Confirm version and currency before use. The local
  portal blocked access. This record cannot cover Stryi, Uzhhorod or [Lviv suburban rail](https://api.lad.lviv.ua/rail/).
  [UA-GIS terms](https://ua-gis.com/terms-of-use) concern the CIVIL application.
- [Kyiv](https://data.kyivcity.gov.ua/dataset/rozklad-rukhu-miskoho-elektrychnoho-ta-avtomobilnoho-transportu-dep-transport)
  lists a Kyivpastrans GTFS endpoint and names an Open Data Licence allowing commercial
  use. Check terms and provenance separately for the mirror. [The national search](https://data.gov.ua/dataset?q=GTFS)
  also turns up a [Chornomorsk ZIP from 2019](https://data.gov.ua/dataset/2e18f8d1-5fea-4822-85a8-d27abb9503ad)
  under CC Attribution. No current service confirmed there.
- [Malyn’s data section](https://malin.kiev.ua/transport/scheme#open-data) specifies
  [OwnNet 1.1](https://own-net.com/license.html). Credit is required. Paid services,
  resale and businesses over USD 100,000 annual revenue need an agreement.
- [Dozor’s city selector](https://city.dozor.tech/) gave no GTFS grant for Bila Tserkva,
  Ivano-Frankivsk, Kamyanec, Oleksandriya, Rivne or Uzhhorod. The [mirror directory](https://jbb.ghsq.de/gtfs/)
  does not establish upstream rights to the Ukrainian intercity/suburban bus or
  [Ukrzaliznytsia](https://www.uz.gov.ua/) feeds or to `by-transit`. No matching licence
  identified via [Minsktrans](https://www.minsktrans.by/). [Belarus’s catalogue](https://data.gov.by/)
  did not resolve.
