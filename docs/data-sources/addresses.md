# Addresses from official registers (house-number coverage)

Search knows the house numbers of OpenStreetMap (via the Photon/Nominatim dumps, ADR 0011).
Where OSM lacks a number, "Rue de la Gare 10 Ettelbruck" finds only the street. The states'
and countries' official address registers are open data: they fill those gaps.

Status (2026-12-09): `scripts/data/download-addresses.sh` fetches and converts the registers
into `data/addresses/jsonl`, `import-geocoder.sh` conflates and builds them in
(`update-region.sh` runs both). See "Production" below.

## How much OSM lacks, and what the registers add (measured 2026-12-06)

`apps/geocoder/addresses/coverage.ts`: 400 random addresses per register (seed 1; NL: 400
from PDOK's API by inhabited area, `sample-bag.ts`), asked as "street number town" without
location bias. *Covered* = `/reverse` finds a house with this number within 30 m (or on the
same street within 50 m, the radius it asks `/reverse` for); R@1 / R@5 = the house is the first / among the first five results.
"Live" is the index of 2026-11-26 (OSM only), "registers" a test index of the same dumps plus
the registers (`geocoder conflate` against the live index, then `geocoder build`).

| register | covered live → registers | R@1 live → registers | R@5 live → registers |
|---|---|---|---|
| Baden-Württemberg | 90.0 → 100.0 | 85.8 → 98.8 | 85.8 → 98.8 |
| Rheinland-Pfalz | 91.8 → 99.8 | 90.8 → 98.8 | 91.0 → 99.0 |
| Wallonia | 90.2 → 100.0 | 88.2 → 97.2 | 88.8 → 98.0 |
| Flanders | 92.0 → 99.2 | 92.2 → 99.0 | 92.2 → 99.0 |
| Luxembourg | 92.8 → 100.0 | 88.8 → 95.2 | 89.0 → 95.8 |
| Sachsen | 95.8 → 99.5 | 94.2 → 97.8 | 95.5 → 99.0 |
| Berlin | 95.8 → 99.8 | 91.0 → 94.8 | 95.5 → 99.5 |
| Nordrhein-Westfalen | 96.0 → 97.8 | 95.0 → 96.8 | 95.2 → 97.0 |
| Brussels | 99.2 → 100.0 | 97.2 → 98.0 | 98.0 → 98.8 |
| Netherlands (not imported) | 95.0 → 95.0 | 89.8 → 91.0 | 90.0 → 91.2 |

- Of 15.03 M register addresses, 13.74 M are already OSM houses nearby and 0.26 M are on the
  matching OSM street elsewhere; **0.98 M are added under an OSM street and 42,000 under a
  street OSM doesn't have** (+2.9 % house numbers: 35.56 M → 36.59 M; index 5.7 → 5.8 GB,
  `hn.bin` +31 MB, `rev.bin` +16 MB). Conflation takes 82–96 s (5–6 threads), the build
  about as long as before.
- **Memory** (2026-12-09, both builds with the same binary, `GEOCODER_MEM_MB=2500`): the
  build's own memory (RssAnon) peaks at 3.5 GB with the OSM dumps alone and 4.0 GB with the
  registers, both while indexing; pages of memory-mapped files (tantivy's segments, which the
  kernel drops under pressure) add up to 1.2–1.3 GB. The "peak RSS 5.3 GB" of the first test
  build was VmHWM, which counts both; it now logs them apart. The difference was not the 3 %
  more house numbers themselves: each external sort kept up to its limit in memory before it
  wrote a run (`extsort.rs`; then half of `GEOCODER_MEM_MB` while grouping, a quarter while
  indexing), so how full the buffers were at a given moment shifted with the input size, by up
  to a few hundred MB either way. 4.0 GB stays below the build container's 6 GB limit, whose
  rest is page cache.
- The geocoder eval (holdout2 and holdout3, 3,177 queries each) is **identical** to the live
  index in every category and variant (R@1 / R@5), reverse included; latency unchanged.
- The rest of the misses are search, not data: the register's town is not Nominatim's
  ("Langenfeld (Rhld.)", Luxembourg's localités), abbreviations ("Rue Dr Michel Welter",
  "Alb.-Schweitzer-Straße"), Köln's district suffixes ("Albert-Schweitzer-Straße Wa"), Berlin's
  same-named streets in different districts (the query only says "Berlin").
- Found on the way: a number with a slash or dash ("Schießwasen 14/1", common in
  Baden-Württemberg; "15-17") found **nothing**, even when OSM had it: the query's words are
  split at the slash and no house-number reading joined them again. Fixed in `search.rs`
  (`hn_readings`) and the Android port; it accounts for part of BW's R@1 gain.
- **The two examples of the Google comparison are not in the registers**: Ettelbruck's Rue de
  la Gare has numbers 1–4, 9, 11–16 (no 10), Altheim's Kirchstraße 1, 2, 4, 6, 6/1, 8, 10, 12
  (no 3a). Google places a pin for a number it doesn't know (interpolation along the street);
  open data can't make those exact. See "Interpolation" below.

### With the postcode and the post's town (measured 2026-12-25)

People and registers write the town of the post, often a village that OSM only knows as part of a
municipality ("Hospitaalstraat 31, 9940 Sleidinge" is in Evergem). When no house has all the words,
the search asks again without the town and takes only houses with the postcode typed
(`without_town` in `countries.rs`). Postcodes alone come after such a house.

R@1 of 300 addresses per register as "street number, postcode town of the post", in the index of 49 countries:

| register | before → after | | register | before → after |
|---|---|---|---|---|
| Flanders | 66.7 → 98.0 | | Berlin | 93.7 → 99.3 |
| Finland | 79.7 → 96.0 | | Sachsen | 94.0 → 97.7 |
| Iceland | 84.3 → 98.7 | | Slovenia | 96.0 → 98.3 |
| Liechtenstein | 89.7 → 99.0 | | Wallonia | 95.7 → 97.3 |

The other registers with postcodes gain 0 to 2 points. **Without the postcode** nothing changed:
"Hospitaalstraat 31, Sleidinge" is found for 71.3 % in Flanders (99.0 % with the municipality), as the
index doesn't know the village of these houses.


### Austria, Switzerland, Liechtenstein (measured 2026-12-11)

Same tool, 400 addresses per register, against openwebmap.org's index of then (OSM only;
`coverage.ts --engine https://openwebmap.org/api/search`). The "registers" side follows with
the next data rebuild, which imports them.

| register | sample | covered (OSM) | R@1 | R@5 | addresses imported |
|---|---|---|---|---|---|
| Switzerland, without sub-numbers (as imported) | 321 | 87.2 | 86.6 | 86.6 | 2,468,017 |
| Switzerland, all | 400 | 70.8 | 69.5 | 69.5 | |
| Austria | 400 | 93.5 | 93.8 | 93.8 | 2,509,144 |
| Liechtenstein | 400 | 96.8 | 88.3 | 88.3 | 12,733 |

- **Switzerland:** 79 of the 400 were sub-numbers ("Vorderbergstrasse 14.1"): a further
  building on the plot, which the register numbers too; nine in ten are sheds and garages
  (654,689 non-residential of 717,000). They are all left out: the search splits "14.1" into
  two words (online and offline), so even the houses among them (3,600) couldn't be found by
  their number, nor are other numbers with a dot ("14.1a", 376), numbers that don't begin with
  a digit ("r1", "n/a", ~890) or name two ("4,6"); 72,807 addresses have no number at all
  (named buildings). Of the rest OSM has 87.2 %: the gap of ~13 % is a bit more than BW's. The
  misses left are mostly numbers with a letter ("Alpenstrasse 35a") and rural houses. 18 % of
  the imported addresses are not yet confirmed by their municipality (`ADR_OFFICIAL=false`,
  half of them on houses people live in): they are real (`ADR_STATUS=real`) and kept. The
  town is the postal locality without the post office's number ("1004 Lausanne 4" is
  Lausanne).
- **Austria:** OSM lacks 6.5 % (~160,000 houses), less than BW but as many as RP adds. BEV's
  register also numbers ~17,500 addresses by parcel ("Grundstücksnummer") and 2,442 with a
  text for a number ("Parz.", "bei 9"): left out. Street
  names with a place in them ("Welten, Hauptstraße", "Dorfstraße (Drasendorf)"; Wildschönau
  and Mannersdorf write it second, "Steinweg, Niederau": the side that names the address's
  locality is the place) lose it to the locality, as does a qualifier the register makes part
  of the address (two "Mühlgasse" in Berndorf: "Berndorf I" and "Berndorf IV"; not when it
  only repeats the municipality); city districts read "Andritz", not "Graz,12.Bez.:Andritz".
  ~100 abbreviated street names are spelled out ("Fridtjof-Nansen-Str.", "Anton Dreherg."). A
  range ("16-18", 9,268 addresses) is one address in the register, where OSM often maps 16
  and 18 apart: a quarter of them are added, some of those next to an OSM house.
- **Liechtenstein:** in the same swisstopo directory (`_li` file), 3 % missing.
- **Conflation** (`geocoder conflate` of the three registers against an index of the AT and
  CH/LI Photon dumps of 2026-12-11, built apart for this): of 4,989,894 addresses 4,339,945
  are OSM houses nearby (87.0 %) and 131,378 on the matching OSM street elsewhere (2.6 %);
  **498,553 are added under an OSM street and 20,018 under a street OSM doesn't have** (CH
  327,046, AT 190,996, LI 529: +10.7 % on the 4.84 M house numbers of the two dumps). In 37–53 s
  with 3 threads; the converter's peak is 1.6 GB (CH). The 20,018 own lines are mostly
  streets OSM names differently ("Neuenschwanderstrasse"), new streets and farmsteads;
  bilingual Swiss streets ("Orpundstrasse / Route d'Orpond") get their German and French
  halves as names too, so that they match the OSM street by either (10,767 of 11,031
  addresses; when neither half starts like a French street, the one with a German ending is
  the German one).

## Sources

Checked 2026-12-06 on the publishers' pages. "Attribution" is the source note the licence asks
for (dl-de/by-2.0 and CC BY 4.0: name the publisher, the licence, link the data).

| id | Area | Publisher, dataset | Download | Licence | Addresses | Notes |
|---|---|---|---|---|---|---|
| `lu` | Luxembourg | Administration du cadastre et de la topographie, "Adresses géoréférencées (BD-Adresses)" | `download.data.public.lu/resources/adresses-georeferencees-bd-adresses/<date>/addresses.csv` (28 MB, weekly) | CC0 | 179,210 | WGS84 columns; the national register (CACLR) itself has no coordinates |
| `be-vlg`, `be-wal`, `be-bru` | Belgium | FPS BOSA, BeST addresses (from the three regional registers) | `opendata.bosa.be/download/best/openaddress-be{vlg,wal,bru}.zip` (CSV, weekly) | CC BY 4.0 (DCAT) | 2,764,729 / 1,519,767 / 226,743 | one line per letter box (deduped); names in nl/fr/de; only `status=current` |
| `de-bw` | Baden-Württemberg | LGL-BW, Hauskoordinaten | `opengeodata.lgl-bw.de/data/hk/hk_bw.zip` (HK-DE) | dl-de/by-2.0 | 3,092,238 | quality C = buildings without an official number (pseudo numbers): skipped; sub-numbers "18/2" |
| `de-nw` | Nordrhein-Westfalen | Geobasis NRW, Gebäudereferenzen | `opengeodata.nrw.de/produkte/geobasis/lk/akt/gebref_txt/gebref_EPSG25832_ASCII.zip` | dl-de/zero-2.0 (Geobasis NRW terms; CKAN open.nrw) | 4,506,382 | street names abbreviated ("Ückendorfer Str."): spelled out |
| `de-rp` | Rheinland-Pfalz | LVermGeo RP, Hauskoordinaten | `geobasis-rlp.de/data/hk/current/zip/HAUSKOORDINATEN_RP.zip` | dl-de/by-2.0 | 1,404,183 | no postcodes |
| `de-sn` | Sachsen | GeoSN, Hauskoordinaten | `geodaten.sachsen.de/downloadbereich-hauskoordinaten-4172.html` (link to `hk_sn_ascii.zip`, quarterly) | dl-de/by-2.0 | 990,962 | UTM zone 33; with postcodes and postal town names |
| `de-be` | Berlin | Geoportal Berlin, Hauskoordinaten | `gdi.berlin.de/data/adressen_berlin/atom/HKO_EPSG25833.zip` | dl-de/zero-2.0 | 394,860 | `gmd` is the borough: city = "Berlin", locality = Ortsteil; since 2026-12-09 the files sit in a folder of the zip (`HKO_EPSG25833/adressen-be.txt`) |
| `ov-de` | Bremen, Thüringen, Hessen, Schleswig-Holstein, Niedersachsen, Brandenburg, Mecklenburg-Vorpommern, Hamburg, Saarland, Sachsen-Anhalt | through [Overture](#germanys-other-states) | | see [Licences](#licences) | 8.6 M | |
| — | Bayern | no open house coordinates (sold) | | | | OSM only |
| `at` | Austria | BEV, "Adresse Relationale Tabellen – Stichtagsdaten" | `data.bev.gv.at/download/Adressregister/Adresse_Relationale_Tabellen_Stichtagsdaten.zip` (118 MB, a new record date each April and October) | CC BY 4.0 | 2,509,144 | relational: ADRESSE.csv with the streets, municipalities and localities of STRASSE/GEMEINDE/ORTSCHAFT.csv; MGI Gauss-Krüger in three zones (EPSG:31254–31256, converted with EPSG:1618's shift); parcel-number addresses skipped; locality as `loc` |
| `ch`, `li` | Switzerland, Liechtenstein | swisstopo, "Amtliches Verzeichnis der Gebäudeadressen" (STAC collection `ch.swisstopo.amtliches-gebaeudeadressverzeichnis`) | `data.geo.admin.ch/ch.swisstopo.amtliches-gebaeudeadressverzeichnis/amtliches-gebaeudeadressverzeichnis_{ch,li}/…_2056.csv.zip` (144 MB / 0.4 MB, daily) | swisstopo OGD terms (free use, source required) | 2,468,017 / 12,733 | LV95 (swisstopo's approximate formulas, within 3 m of GDAL); only `ADR_STATUS=real`; town = the postal locality ("4054 Basel"); street names in the local language; no sub-numbers ("14.1") or other numbers with a dot |
| `nl` | Netherlands | Kadaster, BAG | national extract `service.pdok.nl/kadaster/bag-adressen/atom/downloads/lvbag-extract-nl.zip` (3.7 GB XML, monthly); OGC API `api.pdok.nl/kadaster/bag/ogc/v2` | CC0 | ~9.9 M | OSM NL imported the BAG; only measured with an API sample (`sample-bag.ts`) |

OpenAddresses collects most of these, but its downloads need an account and it adds nothing
the publishers don't offer directly.

### Licences and our use

- **CC0, dl-de/zero-2.0**: no conditions.
- **dl-de/by-2.0, CC BY 4.0**: use, change and combine freely (also commercially), with a
  source note: publisher, licence, link (and "changed" for dl-de/by). The index only takes
  street, number, postcode, town and point. The source notes are on the legal notice pages
  (`apps/web/public/legal-notice.html`, `impressum.html`, "Address data") and in the Android
  app's about screen (`aboutAddresses`, which points to the legal notice for the links).
  **A new source goes into both**, in the publisher's wording, with links to the licence and
  the dataset (dl-de/by-2.0 asks for both; CC BY 4.0 for the dataset where practicable).
  LGL: "Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0"; RP: "©GeoBasis-DE / LVermGeoRP<year>,
  dl-de/by-2-0, www.lvermgeo.rlp.de [Daten bearbeitet]" (the year of the download: update it
  once a year); BeST: the three regions are the licensors, BOSA publishes. BEV: "©
  Österreichisches Adressregister, Stichtagsdaten vom DD.MM.YYYY" (the record date of the
  data, in `Aktualitaetsstand.txt` of the zip: `download-addresses.sh` converts new data only
  once all copies of the note name its date, and keeps the previous conversion until then; a
  note updated first makes it download again and fail loudly until BEV publishes. The pages
  go live with the web deploy, the data with the next search rebuild: update the note in the
  same deploy as the rebuild, or the two dates differ until both ran. The Android app's
  copies ship in the APK: release the app with the date change, or installed versions name
  the old date);
  swisstopo: "©swisstopo", the office and the dataset, its OGD terms linked.
- `import-geocoder.sh` takes every `*.jsonl` in `data/addresses/jsonl`: a source dropped from
  `download-addresses.sh` must have its file deleted there too. Of Overture's
  (`ov-<country>.jsonl.zst`) it takes those of the countries in `regions.sh`.
- **Mixing with OSM (ODbL)**: the index is a derivative database of OSM; adding CC BY / dl-de
  data to it is allowed (they ask only for attribution, ODbL adds no restriction they forbid).
  We don't contribute the register data to OSM itself (that would need the OSMF's
  compatibility process). The offline search files for Android contain the data as well, so
  the same attribution goes there.

## Overture

The countries beyond the seven above, and ten German states, come from one place: the `addresses` theme of
[Overture Maps](https://docs.overturemaps.org/guides/addresses/), which collects the official
registers (most through OpenAddresses) into one GeoParquet layout. One integration instead of
a parser per country: `download-addresses.sh` writes `ov-<country>.jsonl.zst` for each country
of `regions.sh` that `apps/geocoder/addresses/overture.ts` has rules for. The seven countries
above keep their own registers (fresher, with postcodes and localities Overture lacks).

"Covered" and "R@1" are measured with `coverage.ts` on 1,000 addresses drawn from each register
(a house of the number near the point; the house as the first answer to "street number town"),
in an index of the country's Photon dump alone and then with the register added:

| Country | Addresses used | Covered, OSM alone → with the register | R@1 | House numbers added | Index |
|---|---|---|---|---|---|
| France | 25.11 M | 44.5 → 99.0 % | 42.8 → 95.0 % | 13.18 M | 1,868 → 2,194 MB |
| Italy | 23.73 M | 16.4 → 98.9 % | 16.7 → 96.8 % | 19.84 M | 797 → 1,214 MB |
| Spain | 14.65 M | 15.2 → 99.8 % | 6.9 → 77.7 % | 12.65 M | 769 → 1,074 MB |
| Portugal | 2.47 M | 15.9 → 99.8 % | 12.4 → 86.9 % | 2.04 M | 177 → 245 MB |
| Croatia | 1.68 M | 13.0 → 99.8 % | 12.1 → 92.7 % | 1.43 M | 59 → 90 MB |
| Slovenia | 0.58 M | 75.5 → 99.9 % | 74.4 → 95.5 % | 0.15 M | 36 → 40 MB |
| Estonia | 0.29 M | 76.9 → 96.9 % | 24.2 → 33.3 % | 0.06 M | +1.6 MB |
| Iceland | 0.11 M | 85.1 → 99.4 % | 75.4 → 86.6 % | 0.015 M | 19.9 → 20.4 MB |
| Finland | 1.92 M | 41.4 → 97.4 % | 36.6 → 79.0 % | 1.09 M | 192 → 226 MB |
| Poland | 8.63 M | 94.6 → 99.6 % | 85.3 → 89.2 % | 0.49 M | 634 → 649 MB |
| Slovakia | 1.70 M | 91.4 → 99.2 % | 78.7 → 85.6 % | 0.13 M | 124 → 128 MB |

Together 51 M house numbers and 1.2 GB of index (Europe from OSM alone: 114 M and 15.1 GB).

Spain's and Estonia's R@1 asks in the register's words ("Calle Muntaner 7 Sitges", "Kalda tänav
66"), where OSM and people say "Carrer Muntaner" and "Kalda 66": the houses are there under
OSM's name of the street (Estonia without "tänav": 72.6 → 90.1 %).

The houses OSM has already are still found: of those among 3,000 drawn addresses (IT 393, ES 132, FR 1,315,
PT 247, HR 324, SI 2,214, SK 2,397, FI 1,235, PL 2,644, EE 773), at most 1 % (Estonia: 1.9 %)
have another first answer than before for "street number, town", most of them another OSM object
of the same address or a second street of the name in the town. The register's point is 1–9 m
from OSM's house in the middle, 95 % within 60 m.

### Germany's other states

The theme has fifteen of the sixteen states (Bavaria sells HK-BY). Five we read
ourselves (above); `ov-de` has the other ten (`OVERTURE_STATES`), in use since Germany is in
`regions.sh`. Measured on 2026-12-23 with 1,000 addresses per state, on an index of Germany's
Photon dump and the registers of our own before, the ten states added after:

| State | Addresses used | Covered | R@1 | House numbers added |
|---|---|---|---|---|
| Schleswig-Holstein | 0.95 M | 72.3 → 99.9 % | 71.6 → 98.8 % | 268,598 (28 %) |
| Niedersachsen | 2.54 M | 87.8 → 99.8 % | 86.0 → 97.9 % | 238,460 (9 %) |
| Thüringen | 0.62 M | 69.3 → 99.6 % | 66.7 → 95.4 % | 176,631 (28 %) |
| Sachsen-Anhalt | 0.66 M | 85.9 → 99.4 % | 83.3 → 96.0 % | 115,482 (17 %) |
| Hessen | 1.63 M | 95.4 → 100.0 % | 95.0 → 99.7 % | 73,631 (5 %) |
| Brandenburg | 0.87 M | 95.7 → 99.8 % | 93.6 → 97.4 % | 46,032 (5 %) |
| Mecklenburg-Vorpommern | 0.52 M | 93.0 → 99.9 % | 79.4 → 84.7 % | 38,552 (7 %) |
| Bremen | 0.18 M | 80.6 → 99.8 % | 80.8 → 99.0 % | 32,179 (18 %) |
| Hamburg | 0.28 M | 94.3 → 99.9 % | 94.2 → 99.8 % | 15,126 (5 %) |
| Saarland | 0.33 M | 96.0 → 99.9 % | 91.1 → 94.7 % | 11,130 (3 %) |

Together 1.02 M house numbers, about 24,000 of them on a street OSM lacks.
The index of Germany grows from 1,942 to 1,959 MB (+0.9 %), its build takes as long as before. Converting takes a minute (the
compressed file: 104 MB), conflating 77 s with 1.5 GB on a runner of GitHub's.

Mecklenburg-Vorpommern's R@1 is lower because the query names the cadastral district, which
nobody knows as the town.

Of 1,000 addresses each in the five other states, none is lost from the index; three first
answers changed ("Rosenweg 4 Elsdorf" is in North Rhine-Westphalia and now also in Lower
Saxony), and ten of the 10,000 above, mostly for the same reason (two villages Kartlow with a
"Kartlow 23"). Of the eval's 4,197 German queries one got worse: "2A, Hamburg", a building of
that name.

### A portal that doesn't answer

When the download of one of the five states we read ourselves fails three times and there is no
earlier conversion, `download-addresses.sh` takes that state's rows from Overture instead
(`<id>.jsonl`, with a warning at the end of the log and on the page of a GitHub run; the next run
asks the portal again). A file that was downloaded but doesn't convert still fails the script: then
the publisher has changed something. The fallback is needed for
North Rhine-Westphalia: on 2026-12-23 none of the state's servers (`*.nrw.de`, `it.nrw`) took a
connection from GitHub's runners (three images, three regions of the US, all of Microsoft's
network), while they answered a home connection and the production server.

Overture's copy of that register (release 2026-12-16.0) against the state's own file of the same
day: 4,457,346 different addresses (street, number, town) in the own file, 11,121 of them (0.25 %)
not in the copy. The copy has about 41,000 more: buildings without an
official number, whose quality code Overture drops. Most of those have a small number and look
like any other; the numbers above 1999 are left out for all of Germany (9,378 in North
Rhine-Westphalia, 291,867 in Baden-Württemberg's; the highest real ones are about 1500, in Cologne,
apart from a university campus in Rheinland-Pfalz that numbers its buildings from 9901). Neither has
postcodes. It takes 95 s and 1.8 GB on a laptop.

**Luxembourg** uses the same fallback when the dataset lookup or CSV download fails. On
1 January 2027 the lookup timed out on both runners. The [OpenAddresses source](https://github.com/openaddresses/openaddresses/blob/master/sources/lu/countrywide.json)
reads the shapefile of the same [BD-Adresses register](https://data.public.lu/fr/datasets/adresses-georeferencees-bd-adresses/)
(CC0, no status column). Overture's [copy](https://docs.overturemaps.org/attribution/#luxembourg)
keeps the locality and postcode but lacks the separate municipality. The copy collected on
8 December 2026 yielded 179,077 addresses. Compared by street, number, postcode and locality
with the official CSV of 21 December, 272 addresses were missing and 73 were only in the copy.
Both conversions write `lu.jsonl`, so a successful retry replaces the copy.

**One runner of GitHub's gets no answer, another one does.** On 23 December 2026 `opendata.bosa.be`
(Belgium) took no connection from one build's runner from 23:09 to 23:52 UTC, while another
runner downloaded all three files from 23:33 to 23:41. Two other builds and nine test runners reached
it too. So the "Region data" workflow asks for the registers in a job
of its own (`registers`), and for those still missing at its end once more on another runner
(`registers-again`), while the map's layers are built. If that one gets no answer either, the job fails;
"Re-run failed jobs" then repeats only it and what waits for it.

**Luxembourg or a German state that doesn't answer** has Overture's copy in its place by then. The second runner still
asks for the original file, two tries five minutes apart, and the copy stays if there is no answer. Baden-Württemberg
answered three builds from 25 to 26 December 2026 and not the one of 29 December, whose index then lacked 98,653 of
Germany's house numbers. It doesn't ask when the portal refused (HTTP 4xx, except 408, a timeout: we don't go around that), nor for North
Rhine-Westphalia, which has never answered GitHub (`NO_ANSWER_TO_GITHUB` in `download-addresses.sh`).

**Belgium doesn't come from Overture,** although Overture has the same three registers (CC BY 4.0). Its rows don't
have the registers' `status`, so in Flanders houses that are gone or only planned can't be told from
the others. Overture's release 2026-12-16.0 (collected on 8 December) against the registers of 24 December, by street, number and postcode:

| | The register, `current` only | Not in Overture's copy | Only in the copy |
|---|---|---|---|
| Flanders | 2,765,272 | 52,975 (1.9 %) | 93,250 (3.4 %): 64,635 `retired`, 28,676 `proposed`, 1,175 `rejected` |
| Wallonia | 1,522,984 | 11,166 (0.7 %) | 1,424 (0.1 %) |
| Brussels | 226,776 | 1,187 (0.5 %) | 339 (0.1 %) |

(A number can have two of these statuses, and some differences may be the 16 days between the two.) OSM probably lacks the
retired ones, so they would be added to the search. In Wallonia and Brussels the copy has hardly anything extra. What it lacks in all
three are the second language (Brussels is in French only) and the names of villages within a municipality.

**The registers we do take from Overture:** Overture's layout has no status for any country, and OpenAddresses, which most of them come through,
filters by none in the configurations read. So for those, a status in the file OpenAddresses reads would be lost. The columns of these files
(the first rows, 2026-12-24):

| No status column in the file OpenAddresses reads | Not seen |
|---|---|
| Brandenburg, Mecklenburg-Vorpommern, Niedersachsen (both made from the cadastre's data by OpenAddresses), Saarland, Schleswig-Holstein; Finland, Iceland, Italy, Poland, Portugal, Slovakia, Slovenia, Spain. Croatia: only the date an address is valid from | Bremen, Hessen, Sachsen-Anhalt, Thüringen; Estonia, France. Hamburg: no status in the part read |

That doesn't prove these files hold only existing houses: whether a publisher leaves planned and retired ones out isn't said in them, and their
documentation wasn't found quickly. None of them is known to have Flanders' problem. Before a new country is taken from
Overture, look for a status in its register first.

### Left out

[Publisher terms checked on 2026-12-28](../research/2026-12-licences-geo.md#address-registers),
including Bavaria and the Dutch BAG.

| Country | Covered by OSM alone | Why |
|---|---|---|
| Faroe Islands | 100.0 % | 7 of 26,487 addresses were new |
| Latvia | 99.9 % | 135 of 323,683 were new |
| Denmark | 99.7 % | 2,881 of 2.6 M were new; current DAR attribution terms unconfirmed |
| Norway | 99.5 % | 7,168 of 2.6 M were new |
| Serbia | 96.7 % | 76,852 of 2.5 M were new |
| Czechia | 87.9 % | a village numbers its houses and its holiday cottages apart ("45", "ev. 45"), and Overture's rows don't say which: of 121 addresses that seemed to be missing, a third of those looked at stand in OSM as "ev. 45", and 48 of 2,697 houses OSM has got another first answer, most of them an address of the same number 1–3 km away |
| Lithuania | 93.6 % | towns in the genitive ("Plikių" for Plikiai): 64,915 addresses would show a town's name nobody writes |

### Size and time

One runner of GitHub's (4 cores), per country, one after the other:

| | Convert | Conflate | Build before → with the register |
|---|---|---|---|
| France | 103 s, 1.7 GB | 7 min, 1.8 GB | 14 min 25 s → 20 min 42 s, 6.2 → 5.9 GB |
| Italy | 82–120 s, 1.6 GB | 5–7 min, 1.2 GB | 5 min 40 s → 7–10 min, 6.2 → 5.7–6.1 GB |
| Spain | 49–71 s, 1.6 GB | 3.5–4.5 min, 1.2 GB | 6 min 44 s → 6–9 min, 6.2 → 6.0–6.2 GB |
| Portugal | 10–18 s, 1.5 GB | 26–44 s, 0.6 GB | 61 s → 68–112 s, 1.7 → 1.8–2.1 GB |
| Poland | 48 s, 1.6 GB | 61 s, 1.0 GB | 4 min 24 s → 6 min 48 s, 4.3 → 4.4 GB |
| Finland | 14 s, 1.3 GB | 16 s, 0.5 GB | 1 min 21 s → 2 min 3 s, 2.2 → 2.4 GB |
| Croatia | 5–9 s, 0.7 GB | 8–15 s, 0.2 GB | 20 s → 24–44 s, 0.7 → 0.8–0.9 GB |

(Two runs where there are two numbers: one runner is up to 1.8x as fast as another. Peak RSS;
the build with `--mem-mb 4000`.) The converted file of Italy is 3.17 GB, 262 MB
compressed as we keep it (France 333 MB). DuckDB sorts on up to 4.0 GB of disk (Italy; Spain 2.8 GB), which are
free again before the import. An import needs free, beyond what the dumps ask, about three
times the compressed files (`remote-build.sh` checks it): their part of the index (1.6x), the
conflated lines (1x) and temporary files.

### What the converter does

`scripts/data/overture-addresses.sql` (DuckDB) reads one country's rows from Overture's bucket
and sorts them by town and street, on disk beyond `OVERTURE_ADDRESSES_MEMORY` (1.5 GB).
`convert.ts overture` then holds one street at a time, whatever the size of the country, and
writes compressed `Address` JSONL. The columns are the same for all countries, what stands in
them is not. The rules per country:

- **Names in capitals** (Italy, Spain, Portugal; towns in Finland) are written as
  people do: "VIA XX SETTEMBRE" → "Via XX Settembre", "LOCALITA' CIPRESSINO" → "Località
  Cipressino". Portugal's abbreviated types are spelled out ("TV" → "Travessa"), Spain's
  article is put back in front ("CALLE PRADO DEL" → "Calle del Prado"). The Balearic Islands'
  part of Spain's register says "PUERTO" for every street ("PUERTO MAJOR" is Carrer Major).
- **The number in another column**: Italy's and Spain's letters ("157" + "E"), Saxony-Anhalt's
  and Saarland's. Germany's letters are written small ("40c"). A flat in that
  column is left out, so its house is written once.
- **Not an address somebody can look for**: no number ("S-N"), a farm's name as a number
  (Estonia), Spain's cadastral sectors and plots ("DISEMINADOS", "PARCELA 12").
- **Villages without street names** (Slovakia, Poland): the number belongs to the
  village, which stands in for the street, as in OSM's `addr:place`.
- **The village in the street's name** (Germany): "Hauptstraße (Hohlstedt)", "An den Teichen,
  Carum" become the street and the locality; codes and number ranges in brackets go. Lübeck's
  courtyards ("Große Kiesau 5/"), the number 999 (none yet) those above 1999 and North Rhine-Westphalia's "Pseudostraße" (no street) are left out. In Mecklenburg-Vorpommern the "town" is the
  cadastral district; it shows only on the 0.4 % of addresses whose street OSM lacks.
- **Repeated**: the same number of a street within 150 m is one house (a flat, an entrance).
- **Guessed points**: a point that four or more numbers of a street share is the street's, not
  a house's. Those are left out: the search then shows the street, which is honest.

### Where it contradicts OSM

OSM wins. `geocoder conflate` drops a register's address when OSM has that number on the
street within 1.5 km, whatever the register's point says, and when any OSM house with that
number stands within 30 m, whatever the register's street is called. For these countries the
street names are compared by their parts (`apps/geocoder/src/streets.rs`), since the registers
spell them differently from OSM: "Kolodvorska" is "Kolodvorska ulica", "Via XXV Aprile" is "Via
25 Aprile", "Calle Parra" is "Carrer de la Parra", "Rua S João" is "Rua de São João", "Via A.
Manzoni" is "Via Alessandro Manzoni", but "Via Roma" isn't "Piazza Roma". Without
it, a register's street would stand next to OSM's as a second one. House numbers likewise:
"157/E" is "157e", Slovakia's "236/70" is also "236" or "70". The seven countries above are
compared by whole names, as before.

### Licences

Read at the publishers on 2026-12-23. The legal notice pages and the Android about screen name
every source, the release and the day Overture collected it (`overture.test.ts` fails when one
is missing).

CC BY 4.0: Italy (Istat and Agenzia delle Entrate, ANNCSU), Spain ("CC BY 4.0 scne.es"),
Portugal, Slovenia, Finland. CC0: Estonia, Slovakia. Licence Ouverte 2.0:
France (Base Adresse Nationale). The others have terms of their own:

- **Germany's states**, each at its publisher:
  - Brandenburg: "Alle digitalen Geobasisdaten des Landes Brandenburg sind Open Data"
    ([LGB](https://geobasis-bb.de/lgb/de/geodaten/kosten-lizenzen/)); dl-de/by-2-0, "© GeoBasis-DE/LGB"
    (Verordnung GVBl. II/2020 Nr. 2, § 3).
  - Bremen: "Adressdaten (Hauskoordinaten ohne Postleitzahlen)" are open data, for which "gilt an
    Stelle der AGNB die Lizenz Creative Commons BY 4.0" (so without the postcodes; [decree of 2024-05-22](https://geo.bremen.de/sixcms/media.php/13/2024-05-22_Verf%C3%BCgung_BetroffeneGeobasisdaten_DVO_hvD.pdf)).
  - Hamburg: "Datenlizenz Deutschland Namensnennung 2.0", Freie und Hansestadt Hamburg,
    Landesbetrieb Geoinformation und Vermessung ([record](https://suche.transparenz.hamburg.de/dataset/alkis-adressen-hamburg6)).
  - Hesse: "Jede Nutzung der Geobasisdaten … ist ohne Einschränkung oder Bedingung erlaubt"
    ([HVBG](https://hvbg.hessen.de/open-data), which lists "Georeferenzierte Gebäudeadresse");
    the name dl-de/zero-2-0 is from Overture's list.
  - Mecklenburg-Vorpommern: all downloads without a price are CC BY 4.0; the note
    "©GeoBasis-DE/MV/CC BY 4.0 (Quelle verändert)" ([terms](https://laiv.geodaten-mv.de/afgvk/Sonstiges/Nutzungsbedingungen)).
  - Lower Saxony: open data "können unter den Bedingungen der Lizenz „Creative Commons“
    (CC-BY 4.0) kostenfrei intern und extern genutzt werden", "© GeoBasis-DE/LGLN Jahr, Daten
    geändert" ([AGNB, no. 7](https://www.lgln.niedersachsen.de/download/59483/Allgemeine_Geschaefts-_und_Nutzungsbedingungen_AGNB_.pdf)).
    We credit LGLN in the legal notice and Android's About screen, away from the search results.
    No. 7.2 calls for the operator to [notify LGLN of this use](licence-requests.md#lgln-address-notice).
  - Saarland: dl-de/by-2-0, "© GeoBasis DE/LVGL-SL (Jahr)" (the dataset's metadata).
  - Saxony-Anhalt: the free data (among them "Gebäudereferenzen", which these are: without
    postcodes) are dl-de/by-2-0 ([open data](https://www.lvermgeo.sachsen-anhalt.de/de/gdp-open-data.html)).
  - Schleswig-Holstein: CC BY 4.0, "©GeoBasis-DE/LVermGeo SH/CC BY 4.0 (Quelle verändert)"
    ([terms](https://geodaten.schleswig-holstein.de/gaialight-sh/_apps/dladownload/lizenz.html)).
  - Thuringia: "Lizenz: Creative Commons BY 4.0 … Namensnennung: © GDI-Th" ([record](https://geomis.geoportal-th.de/geonetwork/srv/api/records/666deaca-27ec-4fdf-91b0-253bff94b738));
    Overture's list still says dl-de/by-2-0.
- **Portugal** (INE, "Base Nacional de Moradas", [record in the national geodata
  catalogue](https://snig.dgterritorio.gov.pt/rndg/srv/por/catalog.search#/metadata/1b772914-e3e9-4663-8557-a6aef5aa596a)):
  "Acesso público sem restrições", "Licença de utilização - CC-BY-4.0".
- **Croatia** (Državna geodetska uprava, Otvorena dozvola, Narodne novine 67/2017 no. 1577):
  "Informacije i metapodaci mogu se koristiti u komercijalnu i nekomercijalnu svrhu …
  prilagođavati i povezivati s vlastitim podacima i podacima trećih osoba". Asks for the source,
  its date, a link, and that changes are named.
- **Iceland** (HMS, Staðfangaskrá, the dataset's metadata): "ótímabundna heimild til varanlegrar
  notkunar", also commercially, also to "setja þær saman við aðrar upplýsingar". The note:
  "Byggir á upplýsingum frá HMS", and "Byggt á gögnum frá Byggðastofnun."
- **Poland** (GUGiK, Państwowy Rejestr Granic, geoportal.gov.pl): "Dane PRG są dostępne
  bezpłatnie i do dowolnego wykorzystania." By law too: Prawo geodezyjne i kartograficzne, art.
  40a ust. 2 pkt 1 lit. a (free), art. 40c ust. 3 (name the source).

### A new release

`OVERTURE_ADDRESSES_RELEASE` in `download-addresses.sh` pins the release, because the source
notes name it. Overture's bucket keeps a release for about 60 days. A host that has converted it
keeps using its conversion after that; a new host can't make one any more, and the script fails
and names the releases that are there. To take a new one: change the release there and in the
ten source notes (and the day in Overture's
[attribution list](https://docs.overturemaps.org/attribution/#addresses)), check that list for
changed licences, run the script and compare the counts it prints with the ones above.

## Pipeline

1. `apps/geocoder/addresses/convert.ts`: a register file (stdin) → `Address` JSONL: street
   (names per language), number as OSM writes it ("3a", "18/2"), postcode, town, locality,
   WGS84 point (UTM is converted in `registers.ts`). Pure parsers with unit tests
   (`registers.test.ts`). Repeated entries for a postcode, town, locality, street
   and normalized number keep the first record in input order. The keys live in a
   [temporary SQLite database](https://sqlite.org/inmemorydb.html#temp_db) per
   register. This keeps the index out of the JavaScript heap. SQLite uses a
   32 MiB page cache target and can spill to disk. `download-addresses.sh` sets
   [`SQLITE_TMPDIR`](https://sqlite.org/tempfiles.html#tempstore) to the address
   directory so the spill can use the data disk. Allow space for this index
   during conversion, in addition to the download and JSONL file.
2. `geocoder conflate --index <OSM index>`: per address, skip it if OSM has the number (same
   street within 150 m, any house within 30 m, or the matching OSM street has the number within
   1.5 km, or a named place within 150 m, such as a shop or a school, has the number and
   street as its address); otherwise write a Photon dump line, with the address of the OSM
   street of that name within 1 km (so the build attaches the house to that street) or,
   without one, the register's own names (a hidden street). Reads the index memory-mapped, in
   parallel.
3. `geocoder build` reads the dumps and then these lines. In each street's house numbers a
   register number that OSM has too (within 1.5 km) is dropped (`dedupe_register`): the
   conflated file may be older than the dumps.

Register houses have no OSM id: results carry no `osm_type`/`osm_id` (like postcodes), and the
web app and Android already handle that (`photon.ts`: id from the coordinates).

## Production

- `scripts/data/download-addresses.sh` downloads each register (kept for 30 days:
  `ADDRESSES_MAX_AGE_DAYS`; BOSA and LU publish weekly, the German states quarterly) into
  `data/addresses/raw/<id>` and converts it into `data/addresses/jsonl/<id>.jsonl`. A source
  that fails (a portal under maintenance, a format change that leaves < 1000 addresses) keeps
  its previous conversion, with a warning. **A source that fails and has none fails the
  script** (except [an unreachable portal with a copy in Overture](#a-portal-that-doesnt-answer)),
  and `update-region.sh` and `remote-build.sh`'s search phase then build no index:
  the import takes the `*.jsonl` that are there and can't tell that one is missing, and its
  check before the swap counts documents (a register adds house numbers to streets, hardly
  any documents). On 2026-12-11 production's index lost Berlin's 17,392 house numbers that
  way: Berlin had moved the file into a folder of its zip two days before, the member name
  no longer matched, and the run went on with one `WARNING` line and exit code 0. On such a
  failure the script now prints what the zip holds. `ADDRESSES_ALLOW_MISSING=1` goes on
  without the source (a publisher that is gone for good: take it out of `SOURCES` instead).
- `import-geocoder.sh` conflates them against the live index, then builds the dumps plus the
  conflated lines. The live index holds the previous import's register houses: conflate counts
  only OSM's houses (with an OSM id), so those are written again, not dropped as duplicates of
  themselves. Conflating against the previous index is fine in one direction: the build's
  dedupe catches what OSM added since (262 in the test build). The other one is accepted: a
  house OSM deleted or renumbered since the last import is still skipped as "OSM has it", and
  the register's copy comes back with the next import. Without a usable live index (the first
  import, a fresh `remote-build.sh` build host, an older index format, or one without a
  register's country: 2,000 random addresses of each register are conflated with it first,
  and a country of which none is an OSM house nearby, as AT and CH before their dumps were
  imported, would otherwise be added whole) it builds an OSM-only index first and conflates
  against that (+~10 min). `GEOCODER_ADDRESSES=` (empty) builds
  without registers. `update-region.sh` runs `download-addresses.sh` in its search step; when
  that fails (a register without a conversion, see above), the step fails before the import
  and the live index stays.
- Android offline search: the offline files are cut from the index (`geocoder offline`), so
  they get the register houses without changes; their format already has "no OSM object" for a
  house number (`osm_key` 0; `OfflineGeocoder` then gives the result an id from its street
  and number). A region's file grows by about the share of numbers added (~3 % of all house
  numbers; estimated from the coverage table, up to ~10 % in BW, RP, Wallonia, Flanders and LU).
  Not tried on a device yet. Rebuild the regions after the import.
- Netherlands: OSM has the BAG imported (95 % covered in the sample, misses are mostly
  BAG's suffixes "4-G1", "32-rwzi" that nobody types); importing the 3.7 GB extract is not
  worth it now.

## Interpolation (not built)

For a number that isn't known, Google shows a point between its neighbours. Nominatim has the
same for OSM's `addr:interpolation` ways. We could estimate a point from the known numbers of
the street (same parity, the two nearest numbers) and return it as an approximate house
("Rue de la Gare 10, approximate"), instead of only the street. It needs a UI decision (how to
show that the number is estimated) and its own eval category.
