# Static timetables in southern Europe, 28 December 2026

Five additions in two countries. The review covered the 121 disabled records in the
[feed list](../../scripts/data/transit-feeds.jsonl) across the 14 countries below and the
alternatives in the 27 December timetable audit. Four disabled records now run and one
new file covers Trenitalia in Sardinia. Both countries still have gaps. This review
covers scheduled service only.

I checked the publisher pages, linked terms, catalogues and downloads in the browser.
The dates below are from the files checked on 27–28 December or the indicated catalogue.
A failed page leaves the rights unresolved. A download, a passenger search or a licence
for a converter alone cannot establish permission to store the underlying schedules,
modify them, combine networks and publish the result commercially. Unless marked active
or added, the candidates below stay out. The feed list retains the precise file IDs.
No accounts, paid access or requests to publishers were made.

## Added

Trips are for Monday 28 December, including calendar exceptions, before the import merges
equivalent trips. The dates are the last service in each sample.

| File | Trips | Through | Publisher evidence and conditions |
| --- | ---: | --- | --- |
| `hr-gradski-parking` | 228 | 7 Jun 2027 | [Gradski parking d.o.o.](https://www.gradski-parking.hr/stranice/datoteke-u-gtfs-formatu/105.html) names its Šibenik static ZIP under the [Croatian Open Licence](https://data.gov.hr/otvorena-dozvola). Sections I–III allow perpetual commercial copying, distribution and combination. Credit the operator, include the prescribed Croatian source statement, link the dataset and licence, show the file date, identify alterations and avoid implying endorsement. |
| `it-campania-eav` | 3,504 | 31 Dec 2027 | [EAV](https://www.eavsrl.it/open-data/) links the WiMob rail and bus ZIP and [IODL 2.0](https://www.dati.gov.it/content/italian-open-data-license-v20). Sections 2–3 permit permanent storage, commercial reuse, republication and derivatives with source, licensor and licence link. Avoid misleading users or suggesting official approval. The previous CC BY label was wrong. Of these trips 621 are trains. The 2,883 bus trips belong to a calendar ending 31 Dec **2026**. |
| `it-sardegna-trenitalia` | 261 | 12 Jun 2027 | The [region’s rail record](https://www.sardegnamobilita.it/open-data/quadri-orari-trenitalia) identifies the Directorate General of Transport and links the current ZIP. [Sardegna Mobilità](https://www.sardegnamobilita.it/open-data) explicitly licenses these datasets under CC BY 4.0. Includes 142 trains and 119 bus trips. The grant is regional. |
| `it-venezia-actv-aut` | 4,087 | 31 Jan 2027 | [Venice’s ACTV record](https://dati.venezia.it/?q=content/actv-general-transit-feed-specification-gtfs) covers both mainland and lagoon. Its [CC BY entry](https://dati.venezia.it/?q=licenza/cc) links [CC BY 3.0 Italy](https://creativecommons.org/licenses/by/3.0/it/legalcode). The original address redirects to the [same directory](https://actv.avmspa.it/sites/default/files/attachments/opendata/) that [ACTV names](https://actv.avmspa.it/it/content/catalogo-dei-dati-metadati-e-banche-dati-actv). Use the stable names, without a version suffix. |
| `it-venezia-actv-nav` | 1,327 | 22 Jan 2027 | Waterbuses under that same ACTV record. Keep the two networks in separate files. Watch both for renewal. |

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and CC BY 3.0 Italy allow commercial
copying, sharing and adaptation. Preserve credit, title where provided, source and licence
links and identify changes. None of the additions requires share-alike. The daily import
uses anonymous downloads. No additional polling quota appeared on these pages.
Both clients link the [credits](../data-sources/transit-timetable.md) with the file dates and
the method of filtering, joining trips and computing transfers.

The five ZIPs passed the downloader’s calendar check and an isolated 60-day MOTIS import.
Sample journeys included Šibenik–Sitno Donje, Naples–Poggiomarino, Macomer–Cagliari and
both bus networks in Italy. In Venice the 16:34 tram from Monte Celo Favaro arrived
at 17:13. After a two-minute walk at Piazzale Roma the 17:20 waterbus reached Murano
Museo at 17:48. No extension of expired calendars.

## Italy · times-it

- [Trentino extraurbano](https://www.trentinotrasporti.it/it/opendata-it) and
  [Autolinee Toscane](https://dati.toscana.it/api/3/action/package_show?id=rt-oraritb)
  already run under CC BY 4.0. The latter collection’s GEST file ends on 30 December
  and its regional Trenitalia expired on 12 December. The national access point offers
  [Trenitalia](https://www.cciss.it/nap/mmtis/public/catalog/Dataset/1077621) and
  [Italo](https://www.cciss.it/nap/mmtis/public/catalog/Dataset/1813935) NeTEx.
  Neither record established redistribution terms. The [unofficial conversion](https://github.com/deryclem/trenitalia-gtfs)
  cites legislation and offers CC BY 4.0 for its output. The [source asset](https://www.cciss.it/nap/mmtis/public/catalog/Asset/1080596)
  supplies no corresponding grant. [Turin GTT](https://www.gtt.to.it/gtt_gtfs_license.html)
  restricts commercial reuse without written authorisation.
- [Cotral](https://cotralspa.it/open-data) links the rail ZIP and a bus file.
  [Ferrovia Circumetnea](https://www.circumetnea.it/pubblicazione-orari-del-trasporto-pubblico-locale-in-formato-gtfs/)
  lists 17 files through February 2028. Both describe open data without specifying rights
  to share modified schedules. [ManGO:IT](https://it.mangonese.dev/gtfs/) also converts
  Sicilian coaches. Its CC BY attribution file cannot establish rights for the underlying
  regional and 40 operators’ schedules. Its calendars include approximations.
- [STP Brindisi article 963](https://www.stpbrindisi.it/index.php?option=com_content&view=article&id=963)
  lists the December Brindisi urban, extraurban, Francavilla and Ostuni ZIPs together.
  It invites journey planner developers and references national policy without attaching
  CC BY terms. [Puglia’s GTFS catalogue](https://dati.puglia.it/ckan/api/3/action/package_search?q=gtfs)
  covers Lecce (already used) and [Bari AMTAB](https://opendata.comune.bari.it/dataset/1692384a-748f-47f6-b372-42cca9eaeba0)
  whose ZIP ended on 31 December 2023.
- No exact redistribution grant in the [national GTFS search](https://www.dati.gov.it/opendata/api/3/action/package_search?q=gtfs&rows=150)
  or the operator pages for [CTPI](https://www.ctpi.it/) (moved to [Autolinee Varesine](https://www.autolineevaresine.it/)),
  [AMTS Catania](https://www.amts.ct.it/), [Mobilità di Marca](https://mobilitadimarca.it/)
  or [Naples ANM](https://www.anm.it/) ([city search](https://dati.comune.napoli.it/api/3/action/package_search?q=GTFS)
  returned zero). The IODL text alone cannot assign that licence to a file.
- [TPER](https://solweb.tper.it/web/tools/open-data/open-data.aspx) still lists the
  21 April People Mover version ending 31 December ([CC BY 3.0 IT, no logo](https://solweb.tper.it/web/tools/open-data/open-data-legal.aspx)).
  [Messina](https://www.dati.gov.it/view-dataset/dataset?id=af23d33e-53dc-45ee-b71b-b8701b4eee8c)
  also ends then. [Palermo](https://opendata.comune.palermo.it/) remains on the existing
  hold for its July 2024 file with mixed CC BY-SA and tram ODbL terms.
  [Piemonte](https://www.dati.gov.it/view-dataset/dataset?id=b8de43d9-60f1-4f81-bfa2-ba63eec0b0ec)
  is CC BY 4.0 but unavailable to the import runners. Keep the existing access hold
  on ATP Nuoro and Sassari, whose hosts redirect runners away from their files.
- Under the [Sardinian catalogue](https://www.sardegnamobilita.it/dataset) and the grant
  above, [Corsica ferries](https://www.sardegnamobilita.it/open-data/collegamenti-marittimi-corsica)
  ended on 31 October and [Olbia flights](https://www.sardegnamobilita.it/open-data/piano-voli-aeroporto-di-olbia)
  on 24 October. Grimaldi, Sardinia Ferries and Tirrenia records end in 2025, 2024 and
  2022 respectively. [Cagliari](https://www.sardegnamobilita.it/open-data/piano-voli-aeroporto-di-cagliari)
  has 24 trips without calls and five-minute Barcelona flights. [Alghero](https://www.sardegnamobilita.it/open-data/piano-voli-aeroporto-di-alghero)
  reports service only on Mondays in the next fortnight.
- [Open Data Hub](https://gtfs.api.opendatahub.com/v1/dataset/skyalps-flight-data)
  marks its own SkyAlps ZIP CC0. The [API guidance](https://docs.opendatahub.com/licensing/)
  does not establish a separate airline grant. The 503 trips have two calls each, but
  MOTIS offered the Salzburg flight two minutes before departure. [SkyAlps](https://www.skyalps.com/plan-your-trip/check-in/check-in)
  closes airport check-in 45 minutes before departure. Revisit when airport access and
  transfers account for check-in and boarding.

## Croatia · times-hr

[HŽPP](https://www.hzpp.hr/en/timetable) and [ZET](https://www.zet.hr/odredbe/datoteke-u-gtfs-formatu/669)
already supply direct files. The Croatian source sentence is the fallback when the
publisher gives no wording. [HŽPP’s terms §2](https://www.hzpp.hr/api/v1/repository/download/a3696d1c-bca3-4116-afc1-9ffd3d2974ad)
specify their own credit. ZET’s page timed out during this check. The
[national access point](https://www.promet-info.hr/hr/datasets) is a separate distribution
channel. Its [site terms](https://www.promet-info.hr/hr/copyright) limit reproduction to
noncommercial purposes with credit and notices.

- The GTFS records for [Autotrolej](https://www.promet-info.hr/hr/datasets_details?id=cffae939-a520-4e29-932c-6a44249eb96a),
  [GPP Osijek](https://www.promet-info.hr/hr/datasets_details?id=0c2cda57-ca84-cf75-3ff0-8b6fd6029f30),
  [Jadrolinija](https://www.promet-info.hr/hr/datasets_details?id=eeaf8dd9-4cef-eb73-d266-059ae2208113)
  and [Pulapromet](https://www.promet-info.hr/hr/datasets_details?id=8fccc194-c5e8-f416-bcbb-f4ab43b4f32f)
  specify a contract and fee. [Karlovac](https://www.promet-info.hr/hr/datasets_details?id=fc193b28-d660-4300-8027-6cdec2bafa83)
  says free, with the licence documentation blank. [GPP’s terms](https://web.gpp-osijek.com/uvjeti-koristenja/)
  also prohibit changes and commercial use of site material. Neither [Jadrolinija](https://www.jadrolinija.hr/)
  nor [Pula](https://www.pulapromet.hr/) confirmed the separate copies.
- Rijeka licenses the [day-type CSVs](https://data.gov.hr/ckan/dataset/at-vozni-redovi)
  and [stops](https://data.gov.hr/ckan/api/3/action/package_search?q=autotrolej) under
  CC BY 4.0. The [converter](https://gitlab.com/vekejsn/gtfs-generators/-/blob/main/rijeka/build_gtfs.py)
  constructs a rolling month with [Nager.Date](https://date.nager.at/TermsOfService)
  holidays. Its API requires sponsorship for commercial use. No clear onward grant
  for that combined output or confirmation of holiday service. The Overpass branch is disabled.
- The [generator inventory](https://gitlab.com/api/v4/projects/vekejsn%2Fgtfs-generators/repository/files/README.md/raw?ref=HEAD)
  identifies different APIs for [Dubrovnik Libertas](https://www.libertasdubrovnik.hr/),
  [Sisak](https://www.auto-promet-sisak.hr/), [Split](https://www.promet-split.hr/)
  (timed out), [Zadar](https://liburnija-zadar.hr/) and [Karlovac](https://www.karlovac.hr/).
  No publisher confirmation for those exports. The [ZET extra file](https://gtfs.sorunome.de/)
  has no demonstrated link to the direct ZET grant.

## Slovenia · times-si

[NCUP](https://www.nap.si/en/datasets) links [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
for [national GTFS](https://www.nap.si/en/datasets_details?id=6fc3966a-5e3f-cf10-1df3-70d3af14d03d)
(already active), [Jesenice](https://www.nap.si/en/datasets_details?id=36cf8092-f234-4796-9cc9-d63830003ff9),
[Brežice](https://www.nap.si/en/datasets_details?id=7110f4c4-3581-4b91-a826-6843ee4d7201),
[Nova Gorica](https://www.nap.si/en/datasets_details?id=c41d24aa-3609-4beb-818c-22980f1fa1b8)
and [Kranjska Gora](https://www.nap.si/en/datasets_details?id=b1f8aacc-e144-490c-a1d7-d0b07c2e8ac3).
Commercial storage, republication and changes are allowed with credit, licence, changes
and share-alike under the [existing policy](../data-sources/transit-timetable.md#what-cc-by-sa-asks).
The [B2B access instructions](https://www.nap.si/resources/doc/nap_B2B_en.pdf) and
a public sample are separate from regular access. The [mirrors](https://jbb.ghsq.de/gtfs/)
still show 17 November. The prior check found service through 31 December, 1 November,
1 November and 1 October respectively. No renewal verified. The [state catalogue](https://podatki.gov.si/api/3/action/package_search?q=gtfs)
lists historical extracts through 2017.

The [derp-si project](https://gitlab.com/api/v4/projects/derp-si%2Fgtfs-generators/repository/files/README.md/raw?ref=HEAD)
distinguishes [Celje](https://www.celje.si/) Context Broker, corrected Kranj,
[Marprom](https://www.marprom.si/) with added colours and [Murska Sobota](https://www.apms.si/)
from experimental NeTEx. [LPP’s feed description](https://data.lpp.si/doc/) explains
the ZIP. No verified grant for those exact outputs or the [derp.si](http://gtfs.derp.si/)
files (HTTPS failed) for Brežice, [Koper](https://www.koper.si/), Nova Gorica,
[Novo Mesto](https://www.novomesto.si/), [Postojna](https://www.postojna.si/),
[Ptuj](https://www.ptuj.si/), [Sevnica](https://www.sevnica.si/) and
[Velenje](https://www.velenje.si/). The [Arriva](https://arriva.si/) and
[Nomago](https://www.nomago.si/) passenger pages did not resolve these either.

## Bulgaria · times-bg

Sofia and [Aytos](https://transport.aytos.bg/20260301-20281231/opendata.html) already run.
[LiveTransport](https://gtfs.livetransport.eu/) requests credit under CC BY 4.0 for
BDŽ, Dobrich, Kazanlak, Pleven, Plovdiv, Sliven, Sofia airport shuttle, Sofia Ring Mall,
Stara Zagora, Varna and Yambol. This establishes what the converter offers.
The [official catalogue](https://sipbg.gov.bg/bgnap/portal/en/catalog) includes
[BDŽ](https://sipbg.gov.bg/bgnap/portal/en/catalog/710c84db-9f73-46b2-9731-d0df793a6133)
(27 December ZIP), [Varna](https://sipbg.gov.bg/bgnap/portal/en/catalog/e799523a-07ff-4c0c-9c64-7114c8a54598)
(17 August), Dobrich and Blagoevgrad. [Instructions](https://sipbg.gov.bg/bgnap/portal/en/instructions)
describe free access. The [API](https://sipbg.gov.bg/bgnap/consumption/swagger/index.html)
requires a key and its [terms link](https://bgnap.bg/terms) failed DNS. Its Apache label
does not expressly license the operator files.

No matching upstream permission found at [BDŽ](https://www.bdz.bg/en/),
[Dobrich](https://www.dobrich.bg/), [Kazanlak](https://www.kazanlak.bg/),
[Pleven](https://www.pleven.bg/), [Plovdiv](https://www.plovdiv.bg/),
[Yambol](https://yambol.bg/), [the airport](https://www.sofia-airport.eu/) or
[Ring Mall](https://sofiaring.bg/). [Sliven](https://transport.sliven.bg/) timed out,
[Stara Zagora](https://www.starazagora.bg/) showed a challenge and the separate
[Pleven directory](https://external.gtfs.ro/pleven/) returned 403. The Blagoevgrad
[mirror](https://jbb.ghsq.de/gtfs/) adds no underlying rights.

## Türkiye · times-tr

- [İzmir’s resource list](https://acikveri.bizizmir.com/api/3/action/package_show?id=toplu-ulasim-gtfs-verileri)
  and [CC BY 4.0 terms](https://acikveri.bizizmir.com/en/license) cover the direct
  operator files. Credit municipality and operator. The [metro](https://www.izmirmetro.com.tr/SeferPlani/35)
  and [Konak tram](https://www.tramizmir.com/sefer-plani) now run every four and five
  minutes at the weekday peak. The 27 December samples still give five and 7½.
  ESHOT and İZBAN timed out again. No usable ferry ZIP confirmed.
- [Konya](https://acikveri.konya.bel.tr/tr/dataset/toplu-tasima-gtfs-verileri)
  and [terms](https://acikveri.konya.bel.tr/tr/terms-of-use) confirm CC BY 4.0.
  Checked the newer November **2026** ZIP. 13,165 trips, repeating through 2030
  with the only exceptions on 11 July 2022. 226 trips exceed 200 km/h between
  successive calls even allowing a minute of rounding. Line 31-C covers about
  13 km in zero minutes. [ATUS](https://atus.konya.bel.tr/) lists further route changes.
- [Gaziantep](https://acikveri.gaziantep.bel.tr/dataset/toplu-ulasim-gtfs-verileri)
  [allows](https://acikveri.gaziantep.bel.tr/license) perpetual copying, distribution,
  modification and commercial combination with attribution and licence link where possible.
  Third-party rights are excluded. August service repeats to 2100 and the M12 Sunday
  departures conflict with the [change history](https://otobusnerede.com/gaziantep/guzergah-degisiklikleri).
- [KentKart converter](https://github.com/Egezenn/kk-gtfs) explicitly limits CC0 to
  compilation and formatting. The calendar is set to 60 days by the converter.
  [KentKart](https://www.kentkart.com/) and its [passenger app](https://m.kentkart.com/)
  provided no matching underlying grant. This covers Adana, Alanya, Alaplı, Burdur,
  Çanakkale, Düzce, Edirne, Ereğli, Erzurum, Kastamonu, Kırklareli, Lüleburgaz, Mardin,
  Muğla, Niğde, Ordu, Osmaniye, Safranbolu, Sivas and Tokat.
- [TCDD’s conditions](https://www.tcddtasimacilik.gov.tr/tr/kullanim-kosullari)
  require authorisation for copies and republication. [MIT software](https://github.com/yasinkaraaslan/tcdd-gtfs)
  cannot supply it. [IETT](https://iett.istanbul/) did not confirm the community
  copy and the [İstanbul data portal](https://data.ibb.gov.tr/) timed out.
  No publisher match to the third-party links for [Ankara](https://www.ego.gov.tr/),
  [Antalya](https://www.antalyakart.com.tr/) or [Kocaeli](https://www.kocaeli.bel.tr/)
  (request rejected). [FlixBus Türkiye](https://www.flixbus.com.tr/genel-islem-kosullari)
  provides passenger terms. The [French distribution arrangement](../data-sources/transit-timetable.md#what-the-odbl-asks)
  does not establish a grant for the separate Turkish file.

## Greece and Cyprus

- **times-gr.** Growthfund’s records for OASA [buses and trolleybuses](https://catalog.growthfund.gr/api/3/action/package_show?id=956ed989-1e5c-4766-8289-a27373071f0f)
  and [rail and tram](https://catalog.growthfund.gr/api/3/action/package_show?id=a7d0a0e8-2880-46c6-b85b-b4da482bd89e)
  specify CC BY 4.0. Files still date from November and October. The last service
  found on 27 December was 30 November and 31 October respectively. This does not
  establish rights to the separate Athens OSY ZIP or metro conversion.
  Respect the [data.gov.gr hold](../data-sources/transit.md#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki)
  for Thessaloniki through 2 January. No requests to that portal.
- [Thessaloniki Metro](https://www.thessmetro.gr/en/), [Hellenic Train](https://www.hellenictrain.gr/en)
  and [railway.gov.gr](https://railway.gov.gr/) did not establish rights for the
  [metro](https://gtfs.sorunome.de/) or [rail conversions](https://jbb.ghsq.de/gtfs-feeds).
  The national [rail](https://data.nap.gov.gr/dataset/information-about-rail-transport-in-greece)
  and [coach](https://data.nap.gov.gr/dataset/information-about-transport-by-long-distance-buses-in-greece)
  records cover historical spreadsheets through 2021 and 2023 under ODbL 1.0.
  They lack both current service and the [share-alike clarification](../data-sources/transit-timetable.md#what-the-odbl-asks)
  used in France.
- **Cyprus.** No outstanding audit row. [CYNAP](https://www.traffic4cyprus.org.cy/dataset/publictransportstatic)
  lists the seven GTFS resources under CC BY 4.0. Famagusta, Intercity, Larnaca,
  Limassol, Nicosia, Pafos and Pame Express are already on.

## Serbia · times-rs

[Serbian Open Data Licence](https://data.gov.rs/sr/terms/) permits commercial copying,
redistribution and adaptation with the source agency, date of download, URL and changes.
The [portal results](https://data.gov.rs/api/1/datasets/?q=gtfs&page_size=30) include
the active Belgrade urban and suburban, Kragujevac and Niš feeds. The
[Užice](https://data.gov.rs/sr/datasets/gtfs-uzhitse/) and
[Subotica](https://data.gov.rs/sr/datasets/gtfs-subotitsa/) portal dates were refreshed
in October 2026. Their sampled calendars ended in 2022 and May 2023 respectively.

[Srbijavoz §2](https://webapi1.srbvoz.rs/RedvoznjeSV/uslovi/sr) requires prior written
permission for automated extraction, direct API access or generating GTFS. No permission
for the [merged or other generated files](https://gitlab.com/api/v4/projects/vekejsn%2Fgtfs-generators/repository/files/README.md/raw?ref=HEAD)
was established. [Novi Sad](https://www.gspns.co.rs/) failed TLS. The site terms or
passenger services of [Čačak](https://autoprevoz-cacak.rs/sr/uslovi-koriscenja-sajta),
[Litas](https://www.litas.rs/sr/uslovi-koriscenja-sajta),
[Pantransport](https://pantransport.rs/sr/uslovi-koriscenja-sajta),
[Kavim Jedinstvo Vranje](https://www.kavimjedinstvo.rs/) (timed out),
[KG Bus](https://www.kgbus.rs/) and [Niš](https://www.jgpnis.rs/) did not confirm
commercial redistribution of those API conversions. Keep the two licensed city files
in preference to the corresponding copies.

## Western Balkans and Malta

- **times-ba.** [Brčko](https://github.com/to0ony/gtfs-brcko-district) is an unofficial
  conversion of a PDF for Dinamik Turs and Viena Tour. CC0 covers the contributor’s
  work. The upstream grant, school holidays and the discrepancy between 19 routes and
  [35 reported lines](https://karike.ba/izmedu-stanica-prica-o-javnom-prijevozu-u-brckom/)
  remain unresolved. The [ministry register](https://www.transportnedozvole.gov.ba/linijski-prijevoz/11924)
  timed out. [Petr Novák’s rail licence](https://hoermalmeister.github.io/gtfs-rehost/zfbih/LICENSE.txt)
  limits the ŽFBH and ŽRS compilation to noncommercial share-alike use.
  [ŽFBiH](https://www.zfbh.ba/en/time-table/) offers a passenger timetable.
- [Banja Luka](https://www.banjaluka.rs.ba/) with estimated calls,
  [Centrotrans](https://www.centrotrans.com/) via KentKart,
  [Mostar](https://www.mostarbus.ba/) and [Sarajevo MSKS](https://www.javniprevozks.ba/)
  are [API or page conversions](https://gitlab.com/vekejsn/gtfs-generators).
  No confirmed commercial reuse terms for these, [Tuzla](https://www.gipstk.com/)
  or the [LivnoBus](https://livnobus.com/) download.
- **times-al.** Tirana already runs. [DPSHTRR’s eTransport](https://www.etransport.al/Information/RretheTransport)
  explains the intercity passenger system without offering a licensed bulk feed.
  [Vlorë](https://vlora.gov.al/open-data/) lists zero transport datasets and the
  [L1 archive](https://github.com/denisdemaj233/gtfs-vlora) provides no city grant.
  [ShowMeBus](https://showmebus.com/index.php/en/legal-notice) limits rights to
  ordinary service use. [BusMagus](https://busmagus.com/sq/page/terms-and-conditions)
  prohibits automated extraction. Its [catalogue listing](https://sites.gtfs.zone/bus-magus/)
  is insufficient. No licensed schedule export found at [HSH](https://hekurudha.al/).
- **times-mk.** The [converter](https://github.com/deryclem/gtfs-north-macedonia)
  declares CC0 for the compilation and ODbL for OSM coordinates and track alignments.
  [MŽT](https://mzt.mk/poagane-od-skopje/) reserves rights. The
  [government CC0 extract](https://data.gov.mk/mk/dataset/bo3eh-ped) expired
  12 December and cannot establish the rights to the current MŽT and MŽI files.
  No matching licence for [JSP Skopje](https://skopjebus.mk/en/) via Modeshift
  or [AD Galeb](https://galeb.mk/en/).
- **times-me.** [Podgorica](https://podgorica.me/otvoreni-podaci/) still lists the
  6 April ZIP without explicit terms. All calendars ended 15 June. The [ministry](https://www.gov.me/msa/drumski-saobracaj/redovi-voznje)
  lists a 2025/26 register. [ŽPCG](https://www.zpcg.me/me/novosti/novi-red-voznje-za-2026-2027-godinu)
  announces 2026/27 service but reserves rights. The [generator](https://gitlab.com/jbb/zpcg-gtfs)
  specifies ODbL for OSM stop positions and supplies no independent right to the timetable API.
- **times-xk.** [Trainkos §3](https://www.trainkos.com/kushtet) requires written
  permission beyond personal noncommercial use. The [eight-trip compilation](https://hoermalmeister.github.io/gtfs-rehost/trainkos/LICENSE.txt)
  is CC BY-NC-SA 4.0. [Prishtina buses](https://trafikurban-pr.com/2022/orari-dhe-linjat/)
  publish routes but reserve rights.
- **times-mt.** [Malta Public Transport](https://www.publictransport.com.mt/copyright/)
  permits a personal noncommercial copy and requires prior written permission for
  copying, changing or redistributing material. [BusMaps](https://busmaps.com/en/malta/Malta-Public-Transport/malta-tallinja)
  requires a request for the ZIP. Its [terms](https://busmaps.com/en/terms) preserve
  underlying licences and limit onward supply. The [temporary access point](https://geoservices.transport.gov.mt/egis)
  returned 404. [Gozo Channel](https://www.gozochannel.com/ferry/schedule/) has
  passenger sailings without a verified reusable export.
