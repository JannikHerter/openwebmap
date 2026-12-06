# Nearby results: order, filters, "things to do" (2026-12)

The gap (side-by-side test, 2026-12-06, "restaurants" at Mehringdamm, Berlin): Google ranks
by relevance and rating, shows a photo, a one-line description and filter chips (rating,
price, hours, cuisine), and has "Things to do" and "Museums". We sorted by distance, had one
filter ("Open now"), no photos and no sights category.

## What open data can rank and filter by

Counted on the geocoder's answers (`/api/search/reverse?osm_tag=…`, which already carries
the `extra` tags of `scripts/data/import-geocoder.sh`):

| Tag | Restaurants, Mehringdamm 1 km (50) | Sights, Brandenburger Tor 1 km (32) |
|---|---|---|
| `cuisine` | 42 | – |
| `wheelchair` | 37 | some |
| `opening_hours` | 35 | most museums |
| `outdoor_seating` | 35 | – |
| `diet:vegetarian` / `diet:vegan` | 25 / 18 | – |
| `takeaway` | 10 | – |
| `wikidata` | **1** (Curry 36) | **22** |
| `fee` | – | a few |

- **Filters** work well from OSM in a city: cuisine, vegetarian/vegan, outdoor seating,
  wheelchair, takeaway are tagged on a third to most of the places. A filter hides the places
  without the tag, so in a sparsely mapped village it hides more than it should. That's why
  chips are offered only for tags that some of the results actually have.
- **Notability**: a Wikidata item (or a Wikipedia article) works for sights (two thirds have
  one in Berlin, a third in Amsterdam) and for well-known restaurants. Most restaurants have
  nothing. "Relevance" therefore mostly means "nearest, with the few notable ones moved up",
  plus a small bonus for well-mapped places (opening hours, website, diet tags: a sign that a
  mapper looked recently).
- **Ratings**: Mangrove (CC BY 4.0) is the only open source of ratings, and it has almost no
  reviews in our region (none for the Rijksmuseum or Curry 36). It can only be asked per place
  by name. Asking for 50 rows would mean 50 requests to a small community service for
  practically no answers. Not used for the order.
- **Price**: OSM has no common price tag for restaurants (`price:*`, `charge`, `fee` are rare
  or something else). There's no price filter.
- **Hotel stars** (`stars`) count toward notability and show in the row ("4★").
- **Wikidata sitelinks / page views** would be a finer notability signal ("how many
  Wikipedias have an article"). They aren't in the Photon dumps, and adding them means a
  Wikidata dump step in the import. Possible later (see Open questions).

## Other open apps

- **OsmAnd**: about 23 filters for "Cafe and restaurant" (cuisine, diet, outdoor seating,
  wheelchair, takeaway, delivery, payment, open now…) from fixed per-category lists. Sorting by
  distance, or by "rating" for its "Popular places", which are ranked from Wikidata/Wikipedia.
- **Organic Maps**: a ranking with a popularity signal (no documented formula), Wikipedia
  places searchable with "?wiki".
- **Cartes.app**: categories with cuisine subcategories, shown from zoom 13.
- **OsmAPP**: category search from the iD presets via Photon, no ranking beyond that.

None of them has ratings. All of them use OSM tags for filters, and the ones that rank use
Wikidata/Wikipedia as the notability signal. That's what we do too.

## What was built

- `apps/web/src/ui/nearbyRank.ts` (+ Android `core/model/NearbyRank.kt`):
  - `notability(tags)`: Wikidata item 1 (not counted on a branded place without an
    article: often the brand's item), Wikipedia article 0.5, picture 0.25, stars 0.1 each, up
    to 0.3 for details.
  - `relevance = notability − log2(1 + distance / 150 m)`: a museum with an article 450 m away
    comes before a plain one 150 m away, not before one 50 m away.
  - Only for categories marked `ranked` (restaurants, cafés, hotels, things to do, museums).
    Fuel, charging, parking, pharmacies, cash machines, toilets and post stay nearest first.
    A "Nearest first" chip switches it off.
  - `filterOptions`: chips from the tags of the results: kinds (Museum / Park / Viewpoint,
    Restaurant / Fast food) when there are several, then vegetarian, vegan, gluten-free,
    outdoor seating, wheelchair access, takeaway, free entry, then the six most common
    cuisines. A chip shows when some results have the tag but not all, and always while it is
    on. Chips of one group are combined with "or", groups with "and".
- **Things to do** (chip) and **Museums** (by words: "Museum", "musées"): tourism attraction,
  museum, viewpoint, zoo, theme park, aquarium, gallery; historic castle, monument; parks.
  Memorials and artworks are left out (thousands of Stolpersteine and small sculptures).
- **Thumbnail and one line** (web): for the first 8 rows that have a `wikidata`, `wikipedia`,
  `image` or `wikimedia_commons` tag, `/api/places/v1/media?brief=1` returns a 120 px Commons
  thumbnail (`thumbUrl`) and the Wikidata description (`summary`: "Art museum in Amsterdam").
  `brief` skips the Panoramax search and the Wikivoyage summary, so it's 2–3 Wikimedia requests
  per place (cached for a day on the server, an hour in the browser). Restaurants rarely have
  any of the four tags, so a restaurant list costs 0–2 such requests.
- **Search this area** after moving the map away from the place the list was opened from (it
  was offered only for lists opened from the home screen). The title becomes "Nearby".

## Limits (vs. Google)

- No ratings, so no "4.8 ★" and no rating filter. Notability is a weak substitute for
  restaurants.
- No price level, no "Reserve a table" or "Order online" (commercial integrations).
- No AI one-liner ("Cozy choice for classic burgers & fries"). The Wikidata description only
  exists for notable places.

## Open questions

- Wikidata sitelink counts as a finer notability signal: needs an import step (Wikidata dump
  or query service → a `sitelinks` extra tag). Worth it once sights matter more.
- Mangrove ratings for the list: only with a bulk export of all Mangrove `geo:` reviews kept
  in the places service, and with Mangrove's agreement. Today there are too few reviews to
  matter.
- Attribution of the row thumbnails: the author and licence are in the picture's tooltip, the
  place card shows them in full. Is that enough for CC BY-SA at 56 px, or should the list say
  "Photos: Wikimedia Commons" under it?
- Thumbnails on Android: the core logic is ported, the row thumbnails aren't yet (needs the
  image cache in a list row).
