# Polish public transport timetables, 28 December 2026

The 27 December audit (`times-pl`) proposed POLREGIO and GZM. Both are already
[in the import](../data-sources/transit.md#regional-and-city-timetables).
This check covers the other 139 Polish records that were off in
[the catalogue at a8f9fda](https://github.com/JannikHerter/openwebmap/blob/a8f9fdaff5/scripts/data/transit-feeds.jsonl).
It concerns schedules only. A vehicle or delay feed on the same site needs its own
check against the trips we actually import.

## Direct sources

The checks below used the publisher's file, in a separate directory, with
`transit-feeds.py`'s downloader and calendar check. Counts are trips scheduled for
Monday 28 December. The [credits page](https://openwebmap.org/api/transit/v1/credits)
links the publisher and licence, identifies changes and links the
[method](../data-sources/transit-timetable.md#what-we-change). We check once a day.
[CC0](https://creativecommons.org/publicdomain/zero/1.0/) and
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) allow commercial use,
storage, adaptation, combination and redistribution without share-alike. For CC BY
keep the attribution, licence link and change notice.

- **Toruń** (`pl-torun`). [City API](https://gtfs.um.torun.pl/docs) and
  [national record 44101](https://api.dane.gov.pl/1.4/datasets/44101) agree on CC0,
  including the [static ZIP](https://gtfs.um.torun.pl/gtfs/schedule.zip). The 15-second
  update interval and five-second cache statement concern live responses. Use the
  city's file in place of the Zbiorkom copy. 2,437 bus and tram trips, 908 stops,
  calendar through 31 January 2027.
- **Legnica** (`pl-legnica`). The [city's national record](https://api.dane.gov.pl/1.4/datasets/35442)
  says CC BY 4.0 and its [resource list](https://api.dane.gov.pl/1.4/datasets/35442/resources)
  names the [static ZIP](https://gtfs.legnica.eu/static/GTFS.zip). The
  [municipal conditions](https://opendata.legnica.eu/open-data.php) expressly allow
  commercial reuse, storage, modification and distribution. Credit **Gmina Legnica**,
  identify when the data was produced if known, when obtained and how changed.
  Respect third-party rights, privacy and system availability. The city assumes no
  liability. We use only schedules. The newest table in the ZIP was written on
  24 November at 13:57, weeks before the HTTP file date. `credit_times` keeps the
  ZIP timestamp as given and the acquisition time in UTC with that file. A later
  check for updates doesn't change them. 910 bus trips, 360 stops, through 31 December.
  Check the replacement at the year boundary.
- **Wrocław** (`pl-mpk-wroclaw`). The [city transport department's dataset](https://open-data.cui.wroclaw.pl/hdb/metadane/13/)
  says CC0 1.0. [Portal conditions §§3–4](https://open-data.cui.wroclaw.pl/tresc/warunki-korzystania-z-danych/)
  defer to the dataset. This supersedes the lead from [record 80](https://api.dane.gov.pl/1.4/datasets/80),
  which still points at the old site. In the [list](https://open-data.cui.wroclaw.pl/hdb/ft/6/)
  and [API](https://api.open-data.cui.wroclaw.pl/od2/6/) the first file was for
  22 December. The newest effective start was 28 December, [file 182](https://open-data.cui.wroclaw.pl/hdb/download/182/).
  Use the date in the schedule name. 12,861 bus and tram trips through 10 January.
- **Koleje Małopolskie** (`pl-koleje-malopolskie-ald` and the new
  `pl-koleje-malopolskie-rail`). The [operator's conditions](https://bip.malopolska.pl/malopolskiekoleje,p,YWN0aXZlOjI5MzQxNjc.html)
  expressly permit free automatic download, storage, modification, combining,
  commercial use and distribution of all or part, including database rights.
  Name the company, date of acquisition or update and changes. No implied endorsement.
  Use the [operator's KOLEJ and MLD schedules](https://gtfs.kolejemalopolskie.com.pl/)
  once each. The alternative Google bus file has the same daily counts. 211 train
  trips through 11 December 2027, 1,309 bus trips through 31 August 2027. The 474
  rail stop records share 163 positions, each with a single station name.
- **Pabianice** (`pl-pabianice`) and **Słupsk** (`pl-slupsk`) each expressly
  publish their GTFS for reuse under Poland's [Open Data Act, art. 2(12)](https://eli.gov.pl/api/acts/DU/2021/1641/text.html).
  This defines reuse for any purpose. Both specifically include journey planners,
  external integration and passenger information. We store and process the schedules
  and publish derived results. Neither raw file is served. No share-alike or
  noncommercial condition found.
  - [MZK-Pabianice](https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/)
    permits automated recurrent retrieval of the [ZIP](https://gtfs.mzkpabianice.pl/GTFS.zip).
    The app is responsible for current, accurate information. Report a missed check and alert after two missed days.
    500 bus trips through 26 December 2027. Lines 1–7 share numbers with Łódź trams.
  - [ZIM Słupsk](https://zimslupsk.pl/otwarte-dane.html) recommends naming the
    authority, which we do. It publishes only schedules. Follow the dated link
    ([sample](https://zimslupsk.pl/files/image/transport/2026-12-18.zip)).
    1,017 bus trips through 28 February.
- **Zielona Góra** (`pl-zielona-gora`). [MZK's developer terms](https://www.mzk.zgora.pl/dla-deweloperow)
  allow everyone free use without formalities, including travel apps and websites.
  Give the source, last update and processing notice. Users bear responsibility,
  respect third-party rights and can lose access. We process the timetable for
  public results, without redistributing the ZIP. No commercial or share-alike
  restriction stated. Select the GTFS attachment alone, excluding the voice files.
  1,330 bus trips through 31 December.

The eight additions total 20,575 trips for the sample day before merging.
All trips had at least two calls with valid references, increasing stop sequence
and ordered times. The import still covers only part of Poland.

## Licensed originals left out

- **Kórnik** (`pl-kombus-kornik`). [Kombus §§III–VII](https://www.kombus.pl/deweloperzy/)
  permits free reuse for transport apps. Give the source, date and changes.
  Don't use its logo or the data for authentication. Access can be withdrawn.
  [The operator's file](https://www.kombus.pl/deweloperzy/specyfikacja-i-gtfs/)
  has 191 trips. All 11 lines are already in [ZTM Poznań](https://www.ztm.poznan.pl/otwarte-dane/)
  under that operator, including the same destinations on 590. Avoid duplicates.
- **Opole** (`pl-opole`). [MZK](https://www.mzkopole.pl/o-firmie/otwarte-dane/) allows
  automated retrieval. [Terms §§2–5](https://www.mzkopole.pl/wp-content/uploads/2023/03/Regulamin-udostepniania-danych.pdf)
  cover commercial downloading, processing and publication with the exact Polish
  source sentence in §4, production and receipt dates, processing notice, privacy
  and liability limits. Its [24 December file](https://www.mzkopole.pl/otwarte-dane/data/2026.12.24.zip)
  is TransXChange. All 7,987 `IsVisibleForPassengers` values were false. There
  were six `VehicleJourneyKind` codes and 576 technical markers. We couldn't
  establish which journeys and calls should be offered to passengers or verify
  the filtering and CC0 claim of the community conversion.
- **Warsaw** (`pl-warszawa`). [ZTM §§1, 4–10](https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/)
  covers companies, external sites and apps. Free access is recommended. Storage,
  modification, publishing results and giving processed data to others are expressly
  allowed. Keep results current, accept responsibility for processing and expect
  possible withdrawal. Notification is encouraged. No express share-alike or
  mandatory attribution found. The [latest file](https://gtfs.ztm.waw.pl/last)
  has 30,797 Monday trips and covers dates through 6 January, buses, trams and rail but no metro.
  The server's preparation changed 242,066 trip records across the ten days,
  including removing redundant route prefixes from destinations. Pass on only
  processed files. The server refuses to share an unchanged one. Keep routing off
  until that [two-step setup](../data-sources/transit.md#feeds) reaches the import
  runners. The [city API](https://api.dane.gov.pl/1.4/datasets/49) requires registration.

## Why the catalogue labels were insufficient

For an entry marked unresolved below, we could not substantiate rights to cache,
transform and republish the timetable commercially under terms compatible with
the merged database. It stays off. The URL identifies the page checked, not a
claim that no other licence exists. We looked for GTFS, open data, developer links
and reuse conditions on Polish sites and cross-checked the
[national dataset search](https://api.dane.gov.pl/1.4/datasets?q=GTFS&per_page=100),
[resources](https://api.dane.gov.pl/1.4/resources?q=GTFS&per_page=100) and
[timetable search](https://api.dane.gov.pl/1.4/datasets?q=rozk%C5%82ady%20jazdy&per_page=100).

- Of 139 labels, 55 said MIT, 71 CC0 and nine CC BY. The other four were the two
  Warsaw feeds, national rail and suburban Łódź. [ODT](https://odt.org.pl/pl/data)
  has an MIT footer even where the feed licence is blank, for example
  [Kielce](https://odt.org.pl/pl/data/feeds/12). The
  [catalogue API](https://odt.org.pl/pl/developers) gives leads to the operators,
  sometimes marking a file scraped, shaped or unofficial. Anonymous access is
  rate-limited. None of that grants rights in a timetable. The
  [Zbiorkom index](https://cdn.zbiorkom.live/gtfs/) was blocked and the
  [Girlc.at directory](https://files.girlc.at/gtfs/) returned 403.
  [GTFS.cc](https://feed.gtfs.cc/) lists files for Ornontowice and Zakroczym.
  [CzyPrzyjedzie](https://czyprzyjedzie.eu/cities) lists operators including PKS
  Jarosław and PKS Nova. Neither list established an operator's MIT grant.
- **National rail** (`pl-polish-trains-mkuran`). [Kuran](https://mkuran.pl/gtfs/)
  names two upstream regimes. [PKP PLK's default terms](https://bip.plk-sa.pl/ponowne-wykorzystywanie)
  for its listed sites require exact source, creation and retrieval times and informing
  PLK about processing. Its [API terms §§3–4](https://pdp-api.plk-sa.pl/api/v1/terms/html?lang=en)
  permit travel planning, require a key and source credit, limit basic access to
  100 requests per hour and 1,000 per day and restrict commercial resale of raw data.
  [Koleje Mazowieckie](https://bip.mazowieckie.com.pl/pl/ponowne-wykorzystywanie-informacji-sektora-publicznego)
  also specifies provision in the original form under its default conditions.
  The [converter](https://github.com/MKuranowski/PolishTrainsGTFS) documents external
  inputs and missing platform information. Its MIT code and CC0 geometry don't
  clear those inputs, their provenance or onward distribution. The
  [Kasznia alternative](https://gtfs.kasznia.net/) also lacks that chain of permissions.
- **Warsaw conversions**. Kuran's `pl-warsaw-mkuran` requires credit to ZTM,
  Kuran and OSM contributors and ODbL for bus shapes. The
  [share-alike conflict](../data-sources/transit-timetable.md#feeds-that-stay-off)
  remains. ZTM's terms do not establish that a separate seasonal ferry conversion
  comes entirely from that file. Kuran's CC0 labels for other cities also require
  checking the originals.
- **Suburban Łódź** (`pl-lodz-suburban`). The [QBX licence](https://github.com/qbx-tt/gtfs-lodz-suburban/blob/main/LICENSE)
  now says CC BY 4.0 for its work. The [README](https://github.com/qbx-tt/gtfs-lodz-suburban)
  describes an unofficial compilation from multiple operators, including social
  media, and reserves the original sources' terms. The city of Łódź's licence
  for its own file cannot cover all those inputs.

## Publisher checks for the remaining records

Each row below remains off. IDs omit the `pl-` prefix. A passenger timetable
or transport page without a linked reuse grant for the indicated feed leaves
the operator's rights unresolved. “Site only” means the checked landing page
didn't identify timetable-specific reuse terms. Access failures are recorded
separately. The [catalogue](../../scripts/data/transit-feeds.jsonl) gives the
individual download URLs and the original leads.

| Record | Publisher or source checked | Finding |
| --- | --- | --- |
| `aleksandrow-lodzki` | [aleksandrow-lodzki.pl](https://aleksandrow-lodzki.pl/komunikacja-miejska-2/) | Transport section linked. No matching grant found. |
| `augustow` | [urzad.augustow.pl](https://urzad.augustow.pl/) | Site only. |
| `bardo` | [bardo.pl](https://www.bardo.pl/) | Site only. |
| `bialystok` | [komunikacja.bialystok.pl](https://www.komunikacja.bialystok.pl/) | [BKM’s GTFS](https://www.komunikacja.bialystok.pl/pl/rozklad-jazdy/dane_otwarte) links [city terms](https://bip.bialystok.pl/urzad_miejski/dostep_do_informacji_publicznej/ponowne-wykorzystywanie-informac.html) requiring credit to Prezydent Miasta Białegostoku, date and quotation when combined. Modification forbidden. Excluded. |
| `bielsk-podlaski` | [umbielskpodlaski.pl](https://umbielskpodlaski.pl/rozklad-jazdy-mpk/) | Passenger timetable linked or described. No matching grant found. |
| `bielsko-biala` | [City transport](https://komunikacja.bielsko-biala.pl/) | City transport offers OnTime and printable PDFs. |
| `boleslawiec` | [mzk.boleslawiec.pl](https://www.mzk.boleslawiec.pl/) | Passenger timetable linked or described. No matching grant found. |
| `bydgoszcz` | [zdmikp.bydgoszcz.pl](https://zdmikp.bydgoszcz.pl/pl/) | [ZDMiKP ZIP](https://zdmikp.bydgoszcz.pl/rozklady/paczka/gtfs/gtfs.zip) listed by [ODT](https://odt.org.pl/pl/data/feeds/40). No CC0 confirmation for Kuran’s copy. |
| `bytow` | [bytow.com.pl](https://www.bytow.com.pl/) | Site only. |
| `chelm` | [cla.net.pl](https://www.cla.net.pl/) | Passenger timetable linked or described. No matching grant found. |
| `chrzanow` | [zkkm.pl](https://zkkm.pl/) | [ZKKM](https://zkkm.pl/rozklady-jazdy-format-gtfs/) links an updated ZIP dated 21 December without an MIT notice. ODT adds shapes. |
| `ciechanow` | [zkmciechanow.pl](https://www.zkmciechanow.pl/) | Passenger timetable linked or described. No matching grant found. |
| `cieszyn` | [zgk.cieszyn.pl](https://zgk.cieszyn.pl/category/komunikacja-miejska/) | Transport section linked. No matching grant found. |
| `czestochowa` | [mpk.czest.pl](https://www.mpk.czest.pl/) | Passenger timetable linked or described. No matching grant found. ODT labels its version scraped. |
| `czosnow` | [czosnow.pl](https://www.czosnow.pl/asp/start,0) | Transport section linked. No matching grant found. |
| `dabrowka` | [dabrowka.net.pl](https://www.dabrowka.net.pl/) | Passenger timetable linked or described. No matching grant found. |
| `elblag` | [zkm.elblag.com.pl](https://www.zkm.elblag.com.pl/) | Passenger timetable linked or described. No matching grant found. |
| `elk` | [mzk.elk.pl](https://mzk.elk.pl/) | MZK site. Neither its Zbiorkom nor Kuran copy has verified operator terms. |
| `gmina-olesnica` | [olesnica.wroc.pl](https://www.olesnica.wroc.pl/) | Transport section linked. No matching grant found. |
| `gmina-tczew` | [gmina-tczew.pl](https://gmina-tczew.pl/) | Passenger timetable linked or described. No matching grant found. |
| `goleniow` | [goleniow.pl](https://www.goleniow.pl/) | Transport section linked. No matching grant found. |
| `gorzow-wielkopolski` | [mzk-gorzow.com.pl](https://mzk-gorzow.com.pl/) | Passenger timetable linked or described. No matching grant found. ODT labels its version scraped. |
| `grodziskie-przewozy` | [gpagrodzisk.pl](https://gpagrodzisk.pl/) | Site only. |
| `gryfino` | [gryfino.pl](https://www.gryfino.pl/chapter_289000.asp) | Site only. |
| `halinow` | [halinow.pl](https://halinow.pl/) | Transport section linked. No matching grant found. |
| `jaroslaw` | [pwik-jaroslaw.pl](https://pwik-jaroslaw.pl/rozklad-jazdy/) | PWiK timetable. The [converter](https://github.com/rozkladnik/gtfs-pwik-jaroslaw) identifies an unofficial CC BY compilation. A separate CC BY-SA link on the operator page does not establish a GTFS grant. |
| `jastrzebie-zdroj` | [MZK](https://mzkjastrzebie.com/) | MZK links its journey timetable. |
| `jeziorany` | [jeziorany.com.pl](https://jeziorany.com.pl/) | Site only. |
| `kalisz-localbuses` | [SDIP](https://rj.sdip.kalisz.pl/) | SDIP timed out. [Kasznia](https://gtfs.kasznia.net/) describes repairing the ZIP. |
| `kielce` | [City CC BY dataset](https://dane.kielce.eu/pl/zbiory-danych/komunikacja-miejska) | City CC BY dataset and [API](https://dane.kielce.eu/pl/api/public-transport/openapi.json) cover JSON and live data. Could not tie the [separate static ZIP](https://ztm.kielce.pl/GTFS/GTFS.zip) to that licence. |
| `kla-kalisz` | [kla.com.pl](https://kla.com.pl/rozklad-jazdy/) | KLA timetable, no confirmation for the Zbiorkom copy. SDIP timed out. |
| `kolej-pleszewska` | [SKPL](https://www.skpl.pl/) | SKPL certificate failure. [pawlinski07](https://github.com/pawlinski07/pawlinski-gtfs) credits its own compilation under CC BY. |
| `kolejki-waskotorowe` | [umapa.pl](https://www.umapa.pl/kolejki/) | [Kasznia](https://gtfs.kasznia.net/) combines narrow-gauge services from this calendar. No corresponding grants from all operators. |
| `kolobrzeg` | [km.kolobrzeg.pl](https://km.kolobrzeg.pl/) | Passenger timetable linked or described. No matching grant found. |
| `kombus-sroda-wielkopolska` | [sroda.wlkp.pl](https://www.sroda.wlkp.pl/asp/pl_start.asp) | [Municipal schedules](https://autobusy.sroda.wlkp.pl/) and [CC BY conversion](https://github.com/kasmar00/gtfs-sroda-wlkp). Kórnik terms apply to its own downloads. |
| `komunikacja-beskidzka` | [komunikacjabeskidzka.pl](https://www.komunikacjabeskidzka.pl/) | Site only. |
| `konin` | [mzk-konin.com.pl](https://www.mzk-konin.com.pl/) | Passenger timetable linked or described. No matching grant found. |
| `koszalin` | [mzk.koszalin.pl](https://mzk.koszalin.pl/) | Passenger timetable linked or described. No matching grant found. |
| `krasnik` | [City portal](https://www.krasnik.eu/) | City portal points to MPK schedules. MPK host did not resolve. |
| `krosno` | [mks-krosno.pl](https://www.mks-krosno.pl/) | [ODT 34](https://odt.org.pl/pl/data/feeds/34) points to the MKS ZIP with a blank licence. |
| `kutno` | [mzk.kutno.pl](https://mzk.kutno.pl/) | Passenger timetable linked or described. No matching grant found. |
| `lodzka-kolej` | [ŁKA](https://lka.lodzkie.pl/Rozklady-jazdy/) | ŁKA publishes schedules. [BIP](https://bip.lka.lodzkie.pl/) and [ODT](https://odt.org.pl/pl/data/feeds/3) did not establish the CC BY claim. |
| `lomianki` | [kmlomianki.pl](https://www.kmlomianki.pl/) | Transport section linked. No matching grant found. |
| `lomza` | [MPK](https://mpklomza.pl/dane-otwarte/) | MPK publishes GTFS and disclaims liability for third-party systems. No CC0 waiver found. |
| `lublin` | [ZDiTM](https://zdtm.lublin.eu/) | ZDiTM and city portal. Old ZTM failed TLS and open data portal timed out. |
| `miastkowo` | [miastkowo.pl](https://www.miastkowo.pl/) | Site only. |
| `mielec` | [mks-mielec.pl](https://mks-mielec.pl/) | Passenger timetable linked or described. No matching grant found. |
| `minsk-mazowiecki` | [minsk-maz.pl](https://www.minsk-maz.pl/) | [ZDiTM](https://zditmminskmaz.pl/) linked by city. No MIT for schedules found. |
| `mks-jaslo` | [mksjaslo.pl](https://www.mksjaslo.pl/) | [MKS](https://www.mksjaslo.pl/strefa-pasazera/gtfs) links a March file. [ODT](https://odt.org.pl/pl/data/feeds/30) labels its own copy scraped. |
| `mlawa` | [mlawa.pl](https://www.mlawa.pl/) | [City reuse page](https://www.mlawa.pl/artykuly/ponowne-wykorzystywanie-informacji-publicznych) and [MKM schedules](https://www.mpdm-mlawa.pl/mkm-2/). Could not authenticate the conversion. |
| `mzk-elk` | [MZK](https://www.mzk.elk.pl/) | Same MZK timetable as the Ełk lead. A link to the CC0 deed on a mirror does not identify a waiver by MZK. |
| `niepolomice` | [niepolomice.eu](https://www.niepolomice.eu/) | Transport section linked. No matching grant found. |
| `nowy-dwor-mazowiecki` | [nowydwormaz.pl](https://www.nowydwormaz.pl/1269,komunikacja-autobusowa) | [Schedule PDFs](https://www.nowydwormaz.pl/1271,rozklad-jazdy-nowodworskiej-komunikacji-autobusowej-oraz-gps) and CC BY site footer. No matching grant for all parts of Zbiorkom’s CC0 file. |
| `oborniki-slaskie` | [oborniki-slaskie.pl](https://www.oborniki-slaskie.pl/) | Site only. |
| `olkusz` | [zkgkm.pl](https://zkgkm.pl/) | Passenger timetable linked or described. No matching grant found. |
| `olsztyn` | [zdzit.olsztyn.eu](https://www.zdzit.olsztyn.eu) | Timed out. |
| `opoczno` | [Municipality](https://www.opoczno.pl/) | Municipality checked after MPK address failed. |
| `ornontowice` | [ornontowice.pl](https://ornontowice.pl/informacje/komunikacja/rozklady-jazdy/) | Transport section linked. No matching grant found. |
| `ostroleka` | [mzk.ostroleka.pl](https://www.mzk.ostroleka.pl) | Passenger timetable linked or described. No matching grant found. |
| `ostrowiec-swietokrzyski` | [mzkostrowiec.pl](https://mzkostrowiec.pl/) | Passenger timetable linked or described. No matching grant found. |
| `oswiecim` | [MZK](https://mzk.oswiecim.pl/rozklad-jazdy/) | [BIP](https://bip.mzk.oswiecim.pl/dane-rozkladowe-gtfs/) links December and January GTFS files. No explicit waiver or terms permitting adaptation found. |
| `otwock` | [otwock.pl](https://www.otwock.pl/) | Transport section linked. No matching grant found. |
| `pila` | [mzk.pila.pl](https://www.mzk.pila.pl/) | Passenger timetable linked or described. No matching grant found. |
| `piotrkow-trybunalski` | [mzk.piotrkow.pl](https://mzk.piotrkow.pl/) | Passenger timetable linked or described. No matching grant found. |
| `pks-jaroslaw` | [PKS](https://www.pks-jaroslaw.pl/) | PKS passenger timetable. No MIT grant for the CzyPrzyjedzie export found. |
| `pks-kalisz` | [PKS](https://pks.kalisz.pl/) | PKS timetable. [Kasznia](https://gtfs.kasznia.net/) offers a stable link, no verified operator waiver. |
| `pks-nova` | [pksnova.pl](https://pksnova.pl/tabliczki-przystankowe/) | Passenger timetable linked or described. No matching grant found. |
| `pks-nova-suprasl` | [suprasl.pl](https://suprasl.pl/) | Passenger timetable linked or described. No matching grant found. |
| `pks-opoczno` | [pksopoczno.pl](https://www.pksopoczno.pl/komunikacja-publiczna-3/) | Passenger timetable linked or described. No matching grant found. |
| `pks-poznan` | [PKS](https://pks.poznan.pl/) | PKS and [planner](https://pksonline.pl/). No CC0 for the ZIP established. |
| `pks-rzeszow` | [pks.rzeszow.pl](https://pks.rzeszow.pl/) | [Community site](https://kmrzeszow.live/otwartedane/) claims CC BY for both Rzeszów files. PKS timetable gives no matching evidence. |
| `pleszew` | [pleszew.pl](https://pleszew.pl/) | Site only. |
| `plock` | [kmplock.eu](https://www.kmplock.eu/) | Passenger timetable linked or described. No matching grant found. |
| `plusbus` | [plusbus.pl](https://plusbus.pl/) | Site only. |
| `polbus` | [polbus.pl](https://polbus.pl/) | Site only. |
| `polinka` | [pwr.edu.pl](https://pwr.edu.pl/uczelnia/o-politechnice/polinka) | Site only. |
| `polsca-baltic-ferries` | [polsca.com](https://www.polsca.com/) | Site only. |
| `polskie-koleje-linowe` | [pkl.pl](https://www.pkl.pl/pkl.html) | Site only. |
| `powiat-minski` | [powiatminski.pl](https://www.powiatminski.pl/) | Transport section linked. No matching grant found. |
| `powiat-nowodworski` | [nowodworski.pl](https://www.nowodworski.pl/) | County site’s CC BY footer cannot establish the provenance of a CC0 conversion. |
| `powiat-olecki` | [powiat.olecko.pl](https://www.powiat.olecko.pl/) | Site only. |
| `powiat-swiecki` | [csw.pl](https://www.csw.pl/) | Site only. |
| `powiat-wodzislawski` | [powiatwodzislawski.pl](https://www.powiatwodzislawski.pl/) | Passenger timetable linked or described. No matching grant found. |
| `pruszkow` | [City site](https://www.pruszkow.pl/) | City site lists a passenger timetable. |
| `przemysl` | [mzk.przemysl.pl](https://www.mzk.przemysl.pl) | Timed out. |
| `radom` | [mzdik.pl](https://www.mzdik.pl/) | Transport section linked. No matching grant found. |
| `radomsko` | [mpk-radomsko.pl](https://mpk-radomsko.pl/) | Passenger timetable linked or described. No matching grant found. |
| `radzymin` | [radzymin.pl](https://www.radzymin.pl) | Timed out. |
| `rozprza` | [rozprza.pl](https://rozprza.pl) | Could not read the page. |
| `rpk-bochnia` | [rpk-bochnia.pl](https://rpk-bochnia.pl/) | Passenger timetable linked or described. No matching grant found. |
| `rybnik` | [km.rybnik.pl](https://km.rybnik.pl) | Operator timed out. [City](https://www.rybnik.eu/) links schedules. [ODT](https://odt.org.pl/pl/data/feeds/25) describes scraping. |
| `rzeszow` | [ZTM city catalogue](https://otwartedane.erzeszow.pl/dataset/rozklady-jazdy-gtfs) | ZTM city catalogue, [dataset 180](https://otwartedane.erzeszow.pl/v1/datasets/180/) and [portal description](https://otwartedane.erzeszow.pl/about) identify dated files but no matching CC BY terms. [Community ZIP](https://kmrzeszow.live/otwartedane/) adds corrections. |
| `siedlce` | [MPK](https://mpk.siedlce.pl/) | MPK links myBus. [File directory](https://ftp.mpk.siedlce.pl/GTFS-ST/) returned 403. [ODT](https://odt.org.pl/pl/data/feeds/29) gives no licence. |
| `skarzysko-kamienna` | [mks.skarzysko.pl](https://www.mks.skarzysko.pl) | Timed out. |
| `skawina` | [gminaskawina.pl](https://www.gminaskawina.pl/) | Site only. |
| `sochaczew` | [zkm.sochaczew.pl](https://zkm.sochaczew.pl/) | Passenger timetable linked or described. No matching grant found. |
| `stalowa-wola` | [mzk.stalowa-wola.pl](https://www.mzk.stalowa-wola.pl/) | Access challenge. |
| `starachowice` | [zec.starachowice.pl](https://www.zec.starachowice.pl) | Host did not resolve. |
| `strykow` | [strykow.pl](https://www.strykow.pl/) | CC BY site footer. No demonstrated match to the Zbiorkom CC0 file. |
| `sulejowek` | [sulejowek.pl](https://www.sulejowek.pl/) | Site only. |
| `suwalki` | [pgk.suwalki.pl](https://www.pgk.suwalki.pl/) | Transport section linked. No matching grant found. |
| `swiecie` | [swiecie.eu](https://swiecie.eu/dla-mieszkanca/komunikacja-miejska/) | Passenger timetable linked or described. No matching grant found. |
| `swinoujscie` | [ka.swinoujscie.pl](https://www.ka.swinoujscie.pl/) | Site only. |
| `szczytno` | [zkmszczytno.pl](https://www.zkmszczytno.pl) | Host did not resolve. |
| `tarnow` | [komunikacja.tarnow.pl](https://komunikacja.tarnow.pl/) | [ZDiK](https://komunikacja.tarnow.pl/rozklady-jazdy/gtfs-info/) links a ZIP without an MIT grant. |
| `tczew` | [komunikacja.tczew.pl](https://komunikacja.tczew.pl/) | [City download page](https://komunikacja.tczew.pl/17-2/) separates municipal ZIP from operator API. No CC0 confirmation. Operator key not used. |
| `tomaszow-mazowiecki` | [mzktomaszow.pl](https://mzktomaszow.pl/i/) | Passenger timetable linked or described. No matching grant found. |
| `tribus` | [tribus.pl](https://tribus.pl/) | Software provider mentions GTFS. Could not verify the operator behind the Olsztyn-area feed. |
| `turosn-koscielna` | [turosnkoscielna.pl](https://www.turosnkoscielna.pl/) | Transport section linked. No matching grant found. |
| `walbrzych-muzk` | [zdkium.walbrzych.pl](https://www.zdkium.walbrzych.pl/) | [ODT 11](https://odt.org.pl/pl/data/feeds/11) lists both operators and the city file. No licence attached to either. |
| `walbrzych-ska` | [um.walbrzych.pl](https://um.walbrzych.pl/) | [Municipal GTFS host](https://gtfs.walbrzych.eu/) has no terms on its landing page. No CC0 evidence for SKA. |
| `warsaw-ferries` | [wtp.waw.pl](https://www.wtp.waw.pl/warszawskie-linie-turystyczne/) | Tourist service, seasonal. No verified current timetable and rights for the separate conversion. |
| `warszawska-kolej` | [wkd.com.pl](https://www.wkd.com.pl/) | WKD and [its BIP](https://bip.wkd.com.pl/) returned challenges. Kuran’s CC0 label unconfirmed. |
| `wejherowo` | [mzkwejherowo.pl](https://www.mzkwejherowo.pl/) | MZK site. No verified CC0 waiver for Kuran’s timetable. |
| `wieliszew` | [wieliszew.pl](https://www.wieliszew.pl/) | Site only. |
| `wloclawek` | [MZDiZ](https://mzdiz.pl/) | MZDiZ and [GTFS directory](https://mzdiz.pl/gtfs/) (403). No city confirmation of CC0. |
| `wojewodztwo` | [swietokrzyskie.pro](https://www.swietokrzyskie.pro) | Timed out. |
| `wolsztyn` | [wolsztyn.pl](https://www.wolsztyn.pl/) | Transport section linked. No matching grant found. |
| `wschod-express` | [wschodexpress.pl](https://wschodexpress.pl/rozklad-jazdy/) | Passenger timetable linked or described. No matching grant found. |
| `zabki` | [zabki.pl](https://www.zabki.pl/) | Site only. |
| `zakopane` | [zakopane.pl](https://www.zakopane.pl/) | Site only. |
| `zakroczym` | [zakroczym.pl](https://zakroczym.pl/komunikacja-gminna/) | Transport section linked. No matching grant found. |
| `zamosc` | [mzk.zamosc.pl](https://www.mzk.zamosc.pl/) | Passenger timetable linked or described. No matching grant found. |
| `zgierz` | [muk.zgierz.pl](https://muk.zgierz.pl/) | Passenger timetable linked or described. No matching grant found. |
| `zulawska-kolej-dojazdowa` | [kolejzulawska.pl](https://kolejzulawska.pl/rozklad-jazdy/) | Operator site and [collection](https://github.com/Lach-anonym/gtfs-collection). MIT text describes software. |
| `zywiec` | [mzk.zywiec.pl](https://www.mzk.zywiec.pl/) | Passenger timetable linked or described. No matching grant found. |
