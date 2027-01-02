# Names for churches OSM has none for

In 2026-12 the original seven-country region had 111,000 places of worship in OSM, 20,592 of them without a name, half
of those in Austria, Bavaria and Baden-Württemberg. The map draws a church only with its
name, so those were missing. `scripts/data/build-worship-names.sh` looks the names up in other
sources; the 5,035 it finds a name for are on the map and in the search like any other church.
The rest stay hidden.

A name in OSM always wins. The best fix for a missing one is still to add it to OSM: the next
data update takes it from there.

## Sources

| Source | Licence | Read from | Names added |
|---|---|---|---|
| Wikidata religious buildings (Q24398318 and its subclasses) in DE, NL, BE, LU, AT, CH and LI | CC0 1.0 | [QLever](https://qlever.dev/wikidata) (University of Freiburg), one query a country, 1–3 s each. Wikidata's own query service times out on them | 3,096 by OSM's `wikidata=*`, 1,353 by position |
| Baden-Württemberg: Kulturdenkmale der Bau- und Kunstdenkmalpflege (Landesamt für Denkmalpflege) | dl-de/by-2-0 | [WFS](https://metadaten.geoportal-bw.de/geonetwork/srv/ger/catalog.search#/metadata/62325ffd-9b5a-43ff-9525-590a36f2e0fa), the 23,600 entries with a church in their text, 68 MB | 476 |
| Schleswig-Holstein: Denkmalliste (Landesamt für Denkmalpflege) | CC BY 4.0 | [opendata.schleswig-holstein.de](https://opendata.schleswig-holstein.de), a new dataset every week, 52 MB | 7 |
| Flanders: Inventaris bouwkundig erfgoed (Onroerend Erfgoed) | Modellicentie Gratis Hergebruik v1.0 | WFS of mercator.vlaanderen.be, 6 MB | 103 |

Credits: the legal notice (all six languages) and Android's "About". Matching the names to OSM
objects makes `names.jsonl` a derivative database of OSM, so it is under the ODbL.

Downloads are kept for 25 days (`WORSHIP_MAX_AGE_DAYS`), so a monthly update asks each source
once. A source that fails keeps its previous download. A result with < 80 % of the last one's
names is refused (`WORSHIP_ALLOW_SHRINK=1` takes it).

### Lists left out

The [28 December review](../research/2026-12-licences-other.md#heritage-names) checked
the publishers' terms and compared the Swiss inventory with Wikidata.

- **Switzerland**: open for commercial reuse. The KGS inventory matched 19 unnamed
  places in a point-based check. Wikidata already covered all 19.
- **Niedersachsen**: the vector API states CC BY-SA 4.0. No compatible path established
  for the combined ODbL names file.
- **Austria**: CSV by state. The publisher requires permission for commercial use.
- **Hamburg** (dl-de/by-2-0): usable, but it adds a single name.
- **Hessen**: open, but it has addresses and descriptions, no names. **Berlin**: the service
  has no names either.
- **Rheinland-Pfalz**: only a map image service (WMS), no data to download.
- **Bavaria**: the BayernAtlas shows the list, but we found no download with an open licence.
- **Brandenburg**: publishing the data requires prior written permission.
- **Nordrhein-Westfalen**: every municipality has its own list.
- **Sachsen, Sachsen-Anhalt, Thüringen, Mecklenburg-Vorpommern, Saarland, Bremen**:
  no open state-wide list found.
- Not measured: the Dutch
  Rijksmonumenten (only 348 churches there have no name), Wallonia and Brussels (their portals
  didn't answer).

## How a name is found

`scripts/data/worship-names.ts`, for every `amenity=place_of_worship` without a name:

1. **Wikidata's entry that OSM links** (`wikidata=*`).
2. **The monument list's entry at the building**: its outline within 15 m.
3. **A Wikidata entry next to it**: its point within 40 m.

By position (2 and 3) an entry only names the place of worship *nearest* to it, whether that
one has a name in OSM or not. Otherwise the chapel next to a church got the church's name.
Shrines, crosses and grottos (`place_of_worship=wayside_shrine` …) are named only by 1. A church
OSM has twice, as a building without a name and a point in it with one, stays as it is.

A source's title becomes a name (`worshipName`) when it is a church's and says more than the
icon: "Kapelle St. Erhard" from "Kapelle St. Erhard [§ 28 DSchG]", but not "Kapelle",
"Wegkapelle", "Kapellenweg 9" or "Inschrifttafel in der Kapelle". "Evangelische Kirche" counts
as a name: 817 churches in OSM are called just that. Wikidata's label is taken in the
municipality's official language, so that a Walloon village doesn't get a Dutch name.

## How good the names are

We gave the same rules the churches whose name OSM knows and compared. A lower bound: most of
the differences are spellings, or another name of the same church ("St. Rafael" and "St.
Raphael", "Pauluskirche" and "St. Paul").

| Source | Names alike |
|---|---|
| Wikidata, linked from OSM | 91 % |
| Wikidata, by position | 81 % |
| Baden-Württemberg | 83 % |
| Schleswig-Holstein | 95 % (of 60) |
| Flanders | 89 % |

## Where it goes

- `data/worship/names/names.jsonl`:
  `{"osm":"W636356712","name":"Kapelle St. Erhard","source":"de-bw","lon":9.4022408,"lat":48.2333197}`,
  with `wikidata` when OSM has one.
- `build-overlays.sh` gives it to `extra-pois.ts`, which adds those churches to our POI layer
  (`pois_extra` on the map, from zoom 16; the Android app's offline regions too).
- `import-geocoder.sh` gives it to `geocoder build --names` (`apps/geocoder/src/names.rs`). A
  church the Photon dumps have without a name gets it. Most aren't in the dumps at all (1,834 of
  5,035 are), because Nominatim leaves out what has neither a name nor an address: those are
  added, with the town, district and postcode of the nearest place in the dump, at most about
  5 km away. In a test build of Austria the search found all 611 churches named by OSM's
  `wikidata=*`, 610 of them as the first result.
- The search index is built on the serving box, from the names of the last run
  (`remote-build.sh` copies them there): a new name is on the map a month before it is found,
  as with the Overture places. `UPDATE_SERIAL=1` or `SEARCH_ON=build` uses this run's.
- `update-region.sh` runs it as the step `worship`, after the OSM download and before the
  overlays and the search import. If it fails, the last names stay in use and the summary says
  STALE. With `UPDATE_SERIAL=1` the update stops instead
  ([hosting.md](../hosting.md#using-less-disk-during-the-update)).
