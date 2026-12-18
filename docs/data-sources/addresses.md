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
  build was VmHWM, which counts both; it now logs them apart. The difference is not the 3 %
  more house numbers themselves: each external sort keeps up to its limit in memory before it
  writes a run (`extsort.rs`; half of `GEOCODER_MEM_MB` while grouping, a quarter while
  indexing), so how full the buffers are at a given moment shifts with the input size, by up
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
| (not yet) | Bremen | LGB Bremen, ALKIS Gebäudeadressen | shapefile | CC BY 4.0 | ~176,000 | needs a shapefile reader |
| (not yet) | Thüringen | TLBG, Hauskoordinaten | `geoportal.geoportal-th.de/hausko_umr/HK-TH.zip` | CC BY 4.0 | ~620,000 | portal under maintenance on 2026-12-06 |
| (not yet) | Hessen, Schleswig-Holstein | HVBG; LVermGeo SH | HK-DE downloads | dl-de/by-2.0; CC BY 4.0 | ~1.6 M; ~955,000 | same format, not downloaded yet |
| (not yet) | Niedersachsen | LGLN, ALKIS per district | 45 GeoPackages | CC BY 4.0 | | needs GeoPackage reading |
| (not yet) | Brandenburg, Mecklenburg-Vorpommern, Hamburg, Saarland | INSPIRE WFS / OGC API only | | dl-de/by-2.0 | | paged services, no file; Brandenburg switched its house-coordinate download off in 10/2026 |
| — | Bayern | no open house coordinates (sold) | | | | OSM only |
| — | Sachsen-Anhalt | open file without postcodes, full data on request only | | dl-de/by-2.0 | ~660,000 | |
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
  `download-addresses.sh` must have its file deleted there too.
- **Mixing with OSM (ODbL)**: the index is a derivative database of OSM; adding CC BY / dl-de
  data to it is allowed (they ask only for attribution, ODbL adds no restriction they forbid).
  We don't contribute the register data to OSM itself (that would need the OSMF's
  compatibility process). The offline search files for Android contain the data as well, so
  the same attribution goes there.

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
  script**, and `update-region.sh` and `remote-build.sh`'s search phase then build no index:
  the import takes the `*.jsonl` that are there and can't tell that one is missing, and its
  country totals can hide even a whole missing city. New indexes store separate counts
  for documents and house numbers per country. The swap rejects a drop of more than 10%
  in either count where both indexes have it. On 2026-12-11 production's index lost
  Berlin's 17,392 house numbers. Berlin had moved the file into a folder of its zip
  two days before. The member name no longer matched, and the run went on with one
  `WARNING` line and exit code 0. On such a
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
  register's country: the first 2,000 addresses of each register are conflated with it first,
  and a country of which none is an OSM house nearby, as AT and CH before their dumps were
  imported, would otherwise be added whole) it builds an OSM-only index first and conflates
  against that (+~18 min). `GEOCODER_ADDRESSES=` (empty) builds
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
- Bremen, Thüringen, Hessen, Schleswig-Holstein, Niedersachsen: same pipeline, need their
  readers (shapefile, GeoPackage) or a retry (Thüringen's portal).

## Interpolation (not built)

For a number that isn't known, Google shows a point between its neighbours. Nominatim has the
same for OSM's `addr:interpolation` ways. We could estimate a point from the known numbers of
the street (same parity, the two nearest numbers) and return it as an approximate house
("Rue de la Gare 10, approximate"), instead of only the street. It needs a UI decision (how to
show that the number is estimated) and its own eval category.
