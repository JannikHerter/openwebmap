# Nearby facilities without a name (2026-12-27)

Photon's Luxembourg dump dated 19 December contains 172 records for
`amenity=drinking_water`, `amenity=toilets`, `leisure=playground` and `amenity=atm`.
Only five have no name and all five have a house number. The Geofabrik OSM extract
downloaded on 27 December contains 2,162 facilities in these classes, 170 of which
match the dump by OSM type, id and class. Snapshots and borders can differ.

Previously the importer also dropped unnamed records without a house number. Nearby
asks `/reverse` for the closest matches by tag and map cell. It could only return what
the import indexed. Both apps used an address, city or question mark as the title when
the response lacked a name.

## Access and identity

The importer now accepts these four classes without a house number and reads
`data/facilities/places.jsonl` after the dump. It keeps Photon's names and addresses
and adds missing unnamed facilities at their node or the centre of their largest polygon.
Different objects can be very close, even in one building. Only repeat identities within
the same class are suppressed. The apps still combine matches across classes by OSM id.

Nearby accepts typical untagged facilities and explicit public or permissive access.
A missing access tag cannot establish that a site is open to everyone. Of the 1,861
Luxembourg additions, 1,364 lack `access`, 487 have `yes` and 10 have `permissive`.
The importer checks the facility's own tags in both sources. A restriction on access,
pedestrian access or toilet access wins, including customers-only and conditional
access. It skips locked, disused and explicitly broken facilities and rejects drinking
water marked non-potable, conditional or legally unsuitable for drinking. A fee is
allowed. No enclosing property, gate, current hours or seasonal availability is inferred.

The API leaves the name absent. Both apps show the translated kind unless the facility
has a house number. In that case they keep the address title for address searches.
Category-only records get no search words, brand matches or reverse address points.
Restricted and duplicate dump records carry a flag that excludes them from Nearby
before the result limit. Named places remain searchable by name.

## Checks

A full Luxembourg import with the same Photon dump before and after added 147 water
points, 324 toilets, 1,327 playgrounds and 63 ATMs. Two existing playgrounds marked
private and customers-only were excluded from Nearby. The index grew from 16,568,556
to 16,727,341 bytes (+0.96%). Both builds had 172,792 house numbers and 232,822
ordinary reverse points. The offline SQLite files were each 8 MiB.

For 107 name and address queries the first ten OSM ids stayed in the same order.
These included each distinct default name in the four classes and ten other searches
around Luxembourg. Using the Kotlin offline reader on the JVM with SQLite JDBC gave
the same ordered ids as the server before and after for 176 searches, one at each
dump facility for its class plus four in the centre.

The other cities are a replay. For each category, take the existing API results in
the circle as dump inputs with their ids, names, house numbers, coordinates and extras.
Supplement with Geofabrik Berlin and BBBike Amsterdam, Wien and Paris OSM extracts.
Query the rebuilt index at the same centre with `radius=0.9&limit=50` and the
corresponding `osm_tag`. The table shows before → after. Counts of 50 hit the API cap.

| Centre (latitude, longitude) | Drinking water | Toilets | Playgrounds | ATMs |
|---|---:|---:|---:|---:|
| Luxembourg (49.611, 6.13), full dump | 1 → 14 | 0 → 20 | 2 → 8 | 3 → 11 |
| Berlin (52.517, 13.395) | 0 → 6 | 3 → 15 | 1 → 12 | 9 → 25 |
| Amsterdam (52.37, 4.90) | 3 → 24 | 4 → 26 | 1 → 15 | 31 → 50 |
| Vienna (48.2082, 16.3738) | 1 → 43 | 3 → 30 | 1 → 6 | 4 → 50 |
| Paris (48.8592, 2.344) | 1 → 48 | 0 → 50 | 2 → 9 | 8 → 25 |

To check beyond the result limit, query within 100 m of each of the 148 audited
points and check its OSM type and id. All 73 water points were found. Of these, 26
had explicit public access and 47 had no access tag. Of the 75 Paris toilets, 68 were
found (24 public, 7 permissive and 37 untagged). All six customers-only toilets and
one marked `access=no` were absent.

The four replays test coverage and access in those circles. They cannot measure the
cost of a European import or catch every difference between national dumps.

## Rebuilding

Use the updated geocoder for both building and serving. The regional workflow builds
the supplement from the layer extract in the places job and passes it to search.
For a local build with the region OSM extract and Photon dumps already present, run
`STEPS="facilities search" scripts/data/update-region.sh` in the main checkout.
The parallel remote builder uses the previous run's extra inputs when search runs
on the serve host. Use `UPDATE_SERIAL=1` for fresh inputs on the first run.

Build new Android regions with `scripts/data/build-offline.sh` after the swap.
Existing downloads keep their previous search data until updated. `SEARCH_ONLY=1`
only fills missing files. The new app reads the Nearby restriction flag in the
existing record layout. Older apps ignore the restriction flag and can show
a question mark for unnamed results. Map tiles and routing need no changes.
