# Places missing from search, the map and photo galleries (2026-12-26)

## Make unnamed facilities searchable first

Within 900 m of central Paris (48.8592, 2.344), [OpenWebMap](https://openwebmap.org/tiles/region.json)
build 20261223 had many more facilities in the map data than in category search.

| OSM tag | Map points | With a name in tiles | Nearby results |
|---|---:|---:|---:|
| `amenity=toilets` | 75 | 0 | 0 |
| `amenity=drinking_water` | 49 | 1 | 1 |
| `leisure=playground` | 10 | 2 | 2 |
| `amenity=atm` | 25 | 7 | 8 |

Count the `pois` layer in the two city-centre archives (`/tiles/{basemap,overlays}.pmtiles`,
z15 x16596–16598 y11271–11273), once per archive and feature ID, within the radius.
Icons may still collide. Compare [reverse search](https://openwebmap.org/api/search/reverse?lat=48.8592&lon=2.344&osm_tag=amenity:toilets&limit=50&radius=0.9)
with each tag. These counts describe the API and tile contents, not public access.

The gap repeats in three other cities. Each cell gives **map points / named points /
Nearby results** for the same 900 m radius. These use the local z15 basemap and
overlays (files dated 19 and 25 December) with all intersecting tiles. The local and
public reverse APIs returned the same counts. Map and search snapshots can differ.

| Centre (latitude, longitude) | Toilets | Drinking water | Playgrounds | ATMs |
|---|---:|---:|---:|---:|
| Berlin (52.517, 13.395) | 18 / 1 / 3 | 6 / 0 / 0 | 14 / 1 / 1 | 26 / 9 / 9 |
| Amsterdam (52.37, 4.90) | 28 / 4 / 4 | 24 / 3 / 3 | 15 / 1 / 1 | 54 / 29 / 31 |
| Vienna (48.2082, 16.3738) | 32 / 2 / 3 | 43 / 1 / 1 | 7 / 0 / 1 | 50 / 3 / 4 |

The [Ville de Paris export](https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/sanisettesparis/exports/json)
had 582 toilets in service and 29 out. Of 27 in service within 800 m, 24 had an OpenWebMap
toilet point within 25 m. A fresh copy of the whole register would mostly duplicate pins.
Use it to check omissions and access instead. Avoid interpreting hours automatically
(e.g. one-minute windows, 168 entries referring to park hours). Its [metadata](https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/sanisettesparis)
specifies [ODbL](https://opendatacommons.org/licenses/odbl/1-0/), requiring credit and
share-alike for a published derivative database.

The geocoder's `build.rs` accepts unnamed POIs with house numbers. Check which others
survive the Photon export, then supplement missing IDs from the existing OSM extract.
Index these kinds for category lookups with access tags, without fabricating a name.
Measure extra index size and verify private facilities stay out before rolling out across Europe.

## Missing food businesses in the UK

The Food Standards Agency [publishes a file per authority](https://api.ratings.food.gov.uk/Help/BestPractices).
Use the `FileName` entries of [Authorities](https://api.ratings.food.gov.uk/Authorities)
(header `x-api-version: 2`). In the [Cambridge City XML](https://ratings.food.gov.uk/OpenDataFiles/FHRS027en-GB.xml)
1,473 records included 683 restaurants/cafés/canteens, pubs/bars/nightclubs and
takeaways/sandwich shops. Of those, 59 lacked coordinates and 107 shared coordinates.

Within 600 m of 52.205, 0.119, compare the 161 geocoded records with named POIs in both
archives (z15 x16393–16395 y10792–10794). Within 150 m, 80 matched exactly after lowercasing,
NFKD and keeping ASCII letters and digits. Another 60 had a possible match (both names at
least four characters, one contains the other or Python `SequenceMatcher` ratio ≥ 0.8).
The remaining 21 included college canteens, alternate trading names and real omissions.
[The Sushi Co](https://orders.thesushico.com/locations/the-sushi-co-cambridge-cambridge/cambridge)
and [The Beefy Boys](https://thebeefyboys.com/locations/) listed the branches themselves.
Neither appeared under those names in Cambridge search (`/api/search/api`, bbox
`0.095,52.18,0.15,52.22`, limit 10).

Use the register as a recurring check against OSM and Overture. Before an import, distinguish
customer entrances from kitchens, check addresses and closures, and resolve co-located
businesses. The [FSA terms](https://ratings.food.gov.uk/terms-and-conditions) and
[OGL 3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
require attribution for reused data. Leave ratings and protected logos out. A registration
alone cannot establish that a business is open to visitors.

## More photos of known places

Place cards now read Wikidata's [interior](https://www.wikidata.org/wiki/Property:P5775)
and [night views](https://www.wikidata.org/wiki/Property:P3451) from the same entity
as the main picture. The item must be within 5 km. Skip deprecated claims and fill
only the slots left after the usual Commons lookups, up to ten files in total.
The [individual file’s terms](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)
apply to the photo even though the Wikidata statements are CC0.

Sample the first ten distinct Wikidata IDs per kind among 35 local reverse results within
20 km for places of worship, museums, railway stations and theatres around Berlin (52.517,
13.395), Amsterdam (52.37, 4.90), Brussels (50.846, 4.35) and Luxembourg (49.61, 6.13).
Of 153 items, 31 had interior images and 21 night views. There were 58 candidates
distinct from P18 on 35 cards. All 24 geotagged files were within 352 m of the place.
Replaying the claims and Commons `imageinfo` through the service found **53 eligible
photos across 32 items** with an artist and a licence the clients can link (CC BY,
CC BY-SA or CC0). A full gallery gains no photos.
Four had [Free Art License](https://artlibre.org/licence/lal/en/) terms and one a
[custom credit](https://commons.wikimedia.org/wiki/Template:Bmz). Those five were left out.
All 35 items already had P18. Some files may also turn up in the slower Commons search.
This improves the variety of views and leaves the [shop-photo gap](2026-12-place-photos.md) open.

[Railway Stations](https://map.railway-stations.org/) is a second option where Commons is sparse.
Its [Belgian listing](https://api.railway-stations.org/photoStationsByCountry/be) had primary
photos for 423 of 565 active stations. The 456 photos including inactive stations all carried
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The [Luxembourg listing](https://api.railway-stations.org/photoStationsByCountry/lu)
was empty. Check each photo's licence and outdated flag and match railway identifiers
before adding a proxy host. First measure how many stations would gain their first photo.
