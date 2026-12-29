# Places from Overture Maps (shops, doctors, offices OSM lacks)

OSM in our region misses many small shops, doctors' practices and offices: in central Köln
OSM has 427 named health places, Overture knows 660 more. The map and search take them from
the **Overture Maps Foundation**'s places theme, without the ones OSM has (ADR 0020).

| | |
|---|---|
| Publisher | Overture Maps Foundation, https://overturemaps.org |
| Data | the places theme, `s3://overturemaps-us-west-2/release/<release>/theme=places/type=place/*` (GeoParquet, public, read anonymously; ~1 GB read for our region) |
| Refresh | monthly releases; `build-overture.sh` takes the one in its `RELEASE` (2026-12-16.0), which a person moves on after a look at the new one ([below](#a-new-release)), once a month with the other data (`update-region.sh` step `overture`) |
| Licence | per source: CDLA-Permissive-2.0 (Meta, Microsoft, BrightQuery, Uberall, PinMeTo, Krick, DAC, OpenTravel, RenderSEO, Birdeye), Apache-2.0 (Foursquare), CC0 1.0 (All the Places); what we publish is ODbL (below) |
| Attribution | map: "© OpenStreetMap, Overture Maps Foundation" (the overlays source); place card: "Overture Maps Foundation · <source> (<licence>)"; legal notice and the Android app's About: the sources, the licences, the Foursquare NOTICE (`apps/web/public/foursquare-places-notice.txt`; the app links it on GitHub) |

## Licence

[RenderSEO and Birdeye](../research/2026-12-licences-geo.md#overture-places) were added
to the checked list on 2026-12-28.

We checked the following terms in December 2026.

- **Overture's places are open.** The theme is CDLA-Permissive-2.0 except two sources:
  Foursquare's under Apache-2.0, All the Places' under CC0
  ([attribution page](https://docs.overturemaps.org/attribution/)). None is non-commercial,
  none adds terms. CDLA-Permissive-2.0 asks only that the agreement's text goes with the
  data when the data is shared (§ 2.1, a link does), and puts no conditions on "Results"
  (what is made with the data). Apache-2.0 asks for a copy of the licence, notices of
  changes and Foursquare's NOTICE kept in full ([NOTICE](https://opensource.foursquare.com/places-notice-txt/)):
  we serve the NOTICE with our change notice at `/foursquare-places-notice.txt` and link the
  licence. Overture says the places theme holds no OSM data.
- **Leaving out what OSM has makes it an ODbL database.** The OSMF's
  [Horizontal Map Layers guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Horizontal_Map_Layers_-_Guideline)
  (2014) names this very case: a layer with "only those restaurants not present in the OSM
  layer" is derived from OSM and has to be shared. The
  [Collective Database guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Collective_Database_Guideline_Guideline)
  (2016, its example 3) says the same of a third-party set deduplicated against OSM. Doing
  the dedupe in the client wouldn't escape it: a Produced Work from a Derivative Database is
  still one (ODbL § 4.4 c). So the filtered set is an ODbL **Derivative Database**, used
  publicly (map tiles and search: Produced Works).
- **That is allowed**: none of Overture's licences forbids putting the data under the ODbL
  (CDLA-Permissive and Apache are permissive, CC0 has no conditions). The index has been a
  derivative database of OSM with CC BY and dl-de data in it since the address registers
  ([addresses.md](addresses.md)).
- **What the ODbL asks of us** (§ 4.4, 4.6): the derived database under the ODbL, and the
  database or "the method of making the alterations" offered. The method is this repository
  (`scripts/data/build-overture.sh`, `overture-places.sql`, AGPL-3.0, public), linked from
  the legal notice; the inputs are public (Overture's release, Geofabrik's extract).
- Overture asks to be credited as "© OpenStreetMap contributors, Overture Maps Foundation"
  where both are shown.

## How it is built

`scripts/data/build-overture.sh` (~6 min, ~4 GB RAM, after the OSM download):

1. **DuckDB** (command line tool, pinned version and checksum, into `data/bin/duckdb`) reads
   the release's places straight from S3: the region's box, an address in one of our
   countries (`OVERTURE_COUNTRIES` in `regions.sh`), Overture's `confidence` ≥ 0.8
   ([why](#the-confidence-limit)), not closed, with a name and a category.
2. **Category → OSM tag** (`scripts/data/overture-categories.ts`, ~280 rows): the deepest
   category of a place's taxonomy that the table lists, as `key=value` (and a cuisine for
   the icon). Hospitals are dropped (too important for a guess), and so are holiday flats,
   ATMs, delivery services; places none of whose categories is listed (schools, churches,
   transport, parks, fuel: OSM has them; events, clubs, parcel lockers, the bare
   `shopping`: no place to go to, or a junk drawer) too. Firms and trades are listed
   ([below](#firms-and-trades)), the broad firm categories only for search (`SEARCH_ONLY`).
   Only the sources whose licence we checked are taken (a list in
   `overture-places.sql`): a new one is left out, with a warning in the log, until it is
   added there. Every value is a POI kind the map draws in its extra layer (test).
3. **Leaving out what OSM has**: OSM's named shops, amenities, offices, health places,
   crafts, tourism, leisure and clubs (also `disused:shop`/`disused:amenity`: a shop OSM
   knows is closed isn't open in Overture either), factory sites (`man_made=works`,
   `industrial=*`) and named industrial, commercial and retail land (a firm is often OSM's
   "Liebherr-Werk Ehingen" area), as points with every name they go by
   (`overture-osm.ts`): `name`, `alt_name`, `official_name`, `short_name`, `old_name` and
   `disused:name` (a renamed shop, `name=Neu` with `old_name=Alt`, is often still "Alt" in
   Overture; a closed one's name is often `disused:name` or `old_name` by then). An
   Overture place is OSM's if one of them is within 200 m and has the same brand
   (`brand:wikidata`), one of its names ≥ 0.9 alike (Jaro-Winkler on folded names), or within
   150 m one name contains the other (only OSM's current `name`, or its brand when it
   has no name, at least four characters each), or within 150 m a name that shares a rare
   word with OSM's `name` or brand (one in ≤ 300 names of the region, not "praxis", "gmbh",
   "restaurant" …: "Physiotherapie Schwaderlapp" is OSM's "Praxis Schwaderlapp"), or within
   30 m any word. The word rules use a closed shop's last name when it has no current
   name. A substring of an alias alone is too weak. A locksmith "im Realkauf" can be
   next to a supermarket once called "Real". Alt and official names often carry
   the town ("A&O Dortmund Hauptbahnhof"), and with their words a test build dropped 2,153
   more places, 12 of a sample of 20 the wrong ones (a massage parlour next to a bakery that
   is also "… Wiedikon").

   The last two columns of `stats.csv` count listings per source, once across all nearby
   names. `alias_only` is the part of `in_osm` that only a similar alias identified.
   `alias_fragment_only` counts listings that only the old containment rule would have
   removed. They still go through Overture's own duplicate check. A match by another
   rule, including the address check below, takes precedence over both counts.

   A listing can also have the right address but a point kilometres away. One car dealer
   in München landed on Marienplatz and answered a dropped pin there. Even outside the
   200 m radius the build leaves out a listing when its name matches a folded OSM name or
   brand and the full website (ignoring trailing slashes), postcode and street address
   all agree. Overture's number range can start at OSM's house number ("5-9" matches "5").
   This needs the address and website on the named OSM object itself. Other branches
   sharing the website keep their own addresses.

   Then Overture's own doubles (the same name within
   50 m, mostly one place from two of its sources): the surer one stays.
   The comparison grid widens its longitude cells to cover 200 m even at the
   most poleward edge of the region. Folding keeps Unicode letters so two
   neighbouring shops with Cyrillic names and the same number stay distinct.
   DuckDB stores each candidate and its words once and checks the eight
   neighbouring cells during the joins. On a 170,000-place fixture this cut
   the work database after a checkpoint from 46.15 to 24.92 MB. With the
   same grid and folding on both sides, the two exports and source counts
   matched byte for byte.
4. **Out**: `data/overture/places.geojsonl` (points: `kind`, `kind_detail`, `name`, `overture`
   = the source; id = a hash × 10 + 4, which no OSM point of the layer has; not the
   search-only places) and
   `data/overture/search/places.jsonl` (Photon dump lines without an OSM id: the tag, name,
   one-line address as the street, city, postcode, website, phone, `overture:id`,
   `overture:source`). A result with < 80 % of the last one's places is refused (a changed
   schema, a read cut short); `OVERTURE_ALLOW_SHRINK=1` takes it.

`build-overlays.sh` puts the points into `overlays.pmtiles` (layer `pois`, next to the OSM
extra POIs), `import-geocoder.sh` the lines into the search index. The kinds Overture adds
are marked `both` in `POI_KINDS` (`apps/web/src/map/basemap/pois.ts`): the extra layer
draws them, from tier 3's zoom at the earliest (a supermarket only Overture knows: zoom 16,
OSM's: 15). Small shops stay at zoom 17.

A failed build (S3 down, a new schema) doesn't fail the update: tiles and search take the
last places, if any, and `update-region.sh`'s summary says STALE for the step. With
`UPDATE_SERIAL=1` the update stops instead
([hosting.md](../hosting.md#using-less-disk-during-the-update)).

With `remote-build.sh` the search index is built on the serve host before the build host
has built this month's places: it takes those of the run before (fetched to
`data/overture/search/`), so for a month a new place is on the map but not yet found, and a
click on it opens a card from the map label (name, kind and the source's credit).
`UPDATE_SERIAL=1` or `SEARCH_ON=build` keeps them in step.

## Firms and trades

Until 2026-12 the table left out firms and trades, so a search for "Sailer GmbH" in Ehingen
(Donau), a machinery manufacturer that OSM has only as an unnamed building, found nothing,
although Overture has it (Microsoft, confidence 0.98). Of the places Overture is sure of,
1.9M in our region were dropped for their category, more than for any other reason. The
ones people look up by name, now listed:

- **Trades** (147k before leaving out OSM's): builders, electricians, joiners, painters,
  heating, roofers, plumbers, tilers, gardeners, as `craft=*`, on the map at zoom 17.
- **Offices of a kind**: IT, engineers, architects, designers, advertising agencies,
  consultants, translators, surveyors, publishers, logistics, wholesalers, on the map.
  Temp agencies are `office=company`: `office=employment_agency` is the Arbeitsagentur's
  kind (tier 3, a town hall icon).
- **Search only** (`SEARCH_ONLY`): the broad categories, `b2b_service`, `manufacturer`,
  `professional_service`, `corporate_or_business_office`, `legal_service`,
  `real_estate_service` … as `office=company` (process servers and developers aren't
  lawyers or estate agents, who have categories of their own), `financial_service` as
  `office=financial` and `building_or_construction_service` as `office=construction_company`.
  They hold factories like Sailer, but also one-person businesses registered at home and
  more wrongly filed places ("Wirhd"); as briefcases all over industrial estates and housing
  they would clutter the map. A narrower listed category under them wins, with its map,
  and so does a place of a narrower category over the same place from another source in a
  broad one.

Left out still: `printing_service` (mostly clubs and associations in a sample), event
planning, the bare `shopping` (closed department stores among real shops), farms.

Measured with `overture-places.sql` on four areas (release 2026-11-18.0, OSM from Overpass
with the build's tags, 2026-12-18):

| Area | Added before | After | of them search only | Left out as OSM's factory site or land |
|---|---:|---:|---:|---:|
| Ehingen (Donau) + Alb-Donau (9.55,48.18–9.95,48.40) | 859 | 1,471 | 264 | 35 |
| Ulm (9.93,48.36–10.05,48.43) | 1,383 | 2,258 | 375 | 20 |
| Deventer (6.12,52.22–6.21,52.28) | 597 | 1,017 | 190 | 1 |
| Wels (13.98,48.13–14.08,48.19) | 570 | 871 | 188 | 32 |

That is 65 % more places in search and 35 % more on the map there; towns are richer in
firms than the region. For the region: 731k more places of our kinds before leaving out
OSM's (382k of them for the map, 349k search only), so an estimate of ~0.55–0.62M more in
search and ~0.3M more on the map once 75–85 % of them remain, the search index ~0.35 GB
bigger (going by the first Overture places' +0.6 GB for +0.95M). The first full build
tells; check there too that `in_osm` of the kinds listed before doesn't drop (a word in
more names stops counting as rare).

Of the 87 places left out as OSM's factory site or land in Ehingen, Ulm and Wels, nearly all
were right (Liebherr-Werk, Uzin Utz, ZwickRoell, Fronius); one was wrong ("Ulrich
Werbeagentur" next to "ulrich medical"). Named buildings would leave out ~4 % more (the
firm's building, "Werz Zerspanungstechnik"), but taking every building into
the OSM pass is too heavy (osmium would write out all the region's buildings): a firm and
its named building can both come up in search. So can a big works whose middle is more than
200 m from Overture's point (Liebherr-Werk Ehingen: OSM's area and Overture's
"Liebherr-Werk Ehingen GmbH" at the gate); comparing with the area itself instead of its
middle would catch them.

## A new release

The build takes the release in `RELEASE` (`build-overture.sh`), not the latest. A release
can change a source's data a lot: in 2026-12-16.0 Foursquare's places in our region grew
from 380k to 1.46M, of any category (around Ehingen 221 → 1,031). Taking the latest release
would have put them on the map unseen.

The log names a newer release when there is one. To take it:

1. Build with `OVERTURE_RELEASE=<new> scripts/data/build-overture.sh` and compare
   `data/overture/stats.csv` with the table under Numbers below: a source that grew or shrank
   by more than a few percent changed its data.
2. Look at a sample of such a source's new places (name, category, address) and at how many of
   its pharmacies and restaurants OSM has ([below](#the-confidence-limit)), and decide whether
   the limit or the category table needs a change for it.
3. Put the release into `RELEASE`, with the new numbers here, in a pull request.

Step 1 replaces the places in `data/overture`, which the next search import and overlays build
read. Not taking the release: `OVERTURE_ALLOW_SHRINK=1 scripts/data/build-overture.sh` brings
the pinned release's places back (a source that shrinks back would trip the 80 % check).

S3 keeps a release for about 60 days (two releases), so a pinned release lasts until about two
months after its date: look at each new one within a month. Once `RELEASE` is gone, the build
fails with a message saying so, and the last places stay (STALE above) until a newer one is
taken.

## The confidence limit

OSM has nearly all pharmacies and most restaurants of our region, so a source whose
pharmacies OSM mostly lacks lists many that are gone, or in the wrong place. The share OSM
has, by Overture's confidence (release 2026-12-16.0, OSM extract 2026-12-11):

| Confidence | Source | Pharmacies OSM has | Restaurants OSM has | Places of our kinds |
|---|---|---:|---:|---:|
| 0.77–0.80 | BrightQuery | 14 % | 12 % | 27,699 |
| 0.77 | Foursquare (all its places) | 47 % | 26 % | 1,106,096 |
| 0.77–0.80 | Meta | 51 % | 31 % | 36,506 |
| 0.80–0.90 | BrightQuery | 84 % | 60 % | 325,699 |
| 0.80–0.90 | Meta | 59 % | 36 % | 181,127 |
| 0.80–0.90 | Microsoft | 56 % | 36 % | 95,615 |
| 0.90–0.98 | BrightQuery | 55 % | 36 % | 452,002 |
| 0.90–0.98 | Meta, Microsoft | 75–76 % | 44–51 % | 495,719 |
| ≥ 0.98 | BrightQuery, Meta, Microsoft | 76–93 % | 51–81 % | 1,016,690 |

So the limit is 0.8 (0.77 until release 2026-11-18.0). It leaves out 64k places of Meta and
BrightQuery and all of Foursquare's, which have one confidence, 0.77. The 262k of them that were already in 2026-11-18.0
are better than the new ones (58 % of the pharmacies, 35 % of the restaurants), about as good
as the weakest we keep, but nothing in the release tells them from the new ones: of the new
ones with a website OSM has 36 % of the pharmacies, of those without 40 %, and of those another
source is sure of (the same phone number nearby) 45 %. Foursquare stays in the list of checked
sources: saved places and links name it, and a later release may tell its places apart.

The confidence of a place can change between releases: 230k BrightQuery places of our kinds
went from a flat 0.5 in 2026-11-18.0 to 0.8 or more in 2026-12-16.0, among them 16,600
doctors OSM lacks. They are as good as BrightQuery's others: OSM has 76 % of the pharmacies
in both.

## Numbers (release 2026-12-16.0, OSM extract 2026-12-11)

These measurements predate the addition of RenderSEO and Birdeye.

| Source | Places of our kinds | Already in OSM | Overture's doubles | Added |
|---|---:|---:|---:|---:|
| BrightQuery | 1,198,812 | 291,684 | 849 | 906,279 |
| Meta | 955,718 | 482,127 | 3,538 | 470,053 |
| Microsoft | 412,322 | 123,095 | 967 | 288,260 |
| Uberall | 89,197 | 39,586 | 252 | 49,359 |
| All the Places | 36,229 | 20,358 | 149 | 15,722 |
| Krick, PinMeTo, DAC, OpenTravel | 11,104 | 4,251 | 9 | 6,844 |
| **All** | **2,703,382** | **961,101** | **5,764** | **1,736,517** |

291,467 of them are search only. With 2026-11-18.0 and the limit at 0.77 it was 1,724,967, of
other kinds: 200,557 Foursquare places went, hardly any of them replaced by another source's.
Doctors grew by 35 % (43,582 → 58,649), Overture's bakeries shrank by 41 % (13,570 → 8,052),
supermarkets and banks by a quarter, cafés by 17 %, restaurants by 6 % (OSM's own stay). Only
Germany has more places than before (+5 %), the Netherlands 7 % and Belgium 9 % fewer.

The rest was measured with 2026-11-18.0, before the firms and trades (1,093,803 places added).

Comparing OSM's other names (`old_name`, `alt_name` …, not only `name`) took out 4,900 more
places in all (1,098,703 → 1,093,803 on the same inputs), 25 in Köln centre (4,460 → 4,435).
In a random sample of 20, 18 were OSM's place under another name (mostly renamed: Penny →
Netto, Marktkauf → E-Center, McDonald's → Burger King, Dänisches Bettenlager → JYSK); the
two that weren't: a locksmith "im Realkauf" next to a Kaufland with `old_name=Real`, and a
restaurant named after the theatre next door. The areas below are from a run before that,
and before names in capitals were folded (which took out 309 places in all).

| Area | Named OSM places | Overture adds | of them health | shops | food | services |
|---|---:|---:|---:|---:|---:|---:|
| Köln centre (6.90,50.925–6.98,50.965) | 8,036 (427 health) | 4,467 | 660 | 1,244 | 858 | 1,202 |
| Köln-Porz (7.04,50.88–7.08,50.89) | 331 (46 health) | 127 | 27 | 33 | 16 | 38 |

Sizes: `overlays.pmtiles` 629 → 693 MB (+64 MB, +10 %, the same OSM extract); `pois.pmtiles`,
the `pois` layer alone for the Android app's offline regions, 13.5 → 82.9 MB, its cut for
Nordrhein-Westfalen 2.5 → 15.8 MB (that region's map is 673 MB, its routing tiles 1.7 GB); the search
index (DE + NL + BE + LU) 5.7 → 6.3 GB, 6.97 M → 7.93 M documents, its build ~29 → ~33 min and its peak memory 3.14 → 3.45 GB.

**Search quality** (`apps/geocoder/eval`, holdout set, 3,177 queries, the index with and
without the places; no ranking code changed): everything equal except prefix_3 R@5
43.5 → 42.5, prefix_60pct R@1 64.0 → 63.0, name_city R@1 96.4 → 96.0, category_near R@1
100 → 94.1 (R@5 99.8), all R@1 77.4 → 76.9. Each of the 18 queries that changed is an
Overture place answering first where the set expects an OSM one, because its ground truth
knows only OSM (so after a ranking change, compare with Photon on an index built without them,
`GEOCODER_OVERTURE=`, as Photon's dump is): 13 "hotel/pharmacy … near here" where an Overture place of that kind is
nearer (a hotel 47 m away before OSM's at 87 m, which stays second), a branch of the same
chain nearer the bias point, a brewery called "Goedendag" for "Goedendag". Latency: /api
p50 13.6 → 17.6 ms, p99 94 → 127 ms.

## Quality and limits

- Overture's sources are business listings: some are closed or moved (the `confidence`
  threshold and `operating_status` take out the worst), some sit at the building's address
  point rather than the door. The card says the place isn't in OSM and where it's from;
  "Report a problem" leaves an OSM note saying so (`(Overture Maps place, not in OSM: <id>)`),
  for a mapper to add the place, or to map it as closed (`disused:shop=*`), which drops it
  at the next build.
- A place keeps its source and id wherever it travels: in a link (`ov=<source>&ovid=<id>`,
  also the URL of the open card), a shared list and an exported GeoJSON file
  (`"<source>/<id>"`). The apps take only a source the build checked (`OVERTURE_SOURCES`,
  kept equal to the SQL's list by a test); anything else is a plain pin. A place tapped on
  the map knows its source from the tiles but its id only from search (the tiles leave it out
  for size): saved while search can't answer, it is kept by its coordinates, and two such
  places in one house become one in a shared list.
- A fifth of the German phone numbers have the country code twice ("+49 49 2203 92610" for
  02203 92610; half of Foursquare's): the build drops the second one, except where
  Ostfriesland's 049 area codes make it ambiguous (~5,700 numbers keep it). Other
  countries' numbers are left as they are (their doubled-looking ones, +31 31…, +41 41 …,
  are real area codes).
- Fixes in OSM win: once OSM has the place, the next build leaves Overture's out.
- The Android app's offline regions have them, on the map (the region's `pois.pmtiles`, cut
  from the overlays' `pois` layer) and in search (cut from the search index).
