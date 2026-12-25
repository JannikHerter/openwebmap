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
- **Hotel stars** (`stars`) count toward notability and show in the row ("4 stars superior", on places to stay only: [ratings and reviews](2026-12-ratings-reviews.md)).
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
    on. Chips of one group are combined with "or", groups with "and". Each chip is counted
    among the places the other chips that are on leave: picking a chip never empties the
    list. A place the index has under two tags (a museum that is an attraction) is found
    under both kinds, by the server and by the phone's offline search alike.
- **Things to do** (chip) and **Museums** (by words: "Museum", "musées"): tourism attraction,
  museum, viewpoint, zoo, theme park, aquarium, gallery; historic castle, monument; parks.
  Memorials and artworks are left out (thousands of Stolpersteine and small sculptures).
- **Thumbnail and one line** (web and Android): for the first 8 rows that have a `wikidata`,
  `wikipedia`, `image` or `wikimedia_commons` tag, `/api/places/v1/media?brief=1` returns a 120
  px Commons thumbnail (`thumbUrl`) and the Wikidata description (`summary`: "Art museum in
  Amsterdam"). `brief` skips the Panoramax search and the Wikivoyage summary, and the Wikipedia
  summary unless it is needed for a lead image, so it's 2–3 Wikimedia requests per place (cached
  for a day on the server, an hour in the browser). Restaurants rarely have any of the four
  tags, so a restaurant list costs 0–2 such requests.
- **Attribution of the thumbnails** (see below): under a list with thumbnails, "Photos:
  Wikimedia Commons · authors and licences"; a tap opens each row's "© author · licence ·
  Wikimedia Commons", linked to the file's page. The credit comes with the row's own answer, so
  it doesn't depend on the place card's lookup. The place card credits the same first Commons
  file too, and on the web the thumbnail's tooltip has the credit. No "©" for public domain and
  CC0 files. A photo without a licence, or without an author when it isn't public domain or CC0,
  is not shown in a row (its credit would name only the host).
- **Request cost and failures**: a branch's `wikidata` without an article (often the brand's
  item) is left out of the row's request. The places service lets place cards go before rows'
  thumbnails, gives rows only half its waiting line, and answers the same place asked twice at
  once with one lookup. An answer that lacks a source that didn't answer (timeout, 5xx, 429) is
  marked `incomplete`: kept 5 minutes on the server instead of a day, not at all by the clients.
  So is a 403 (Wikimedia's answer to a block) and a body that stalls. Only 400, 404 and 410 (no
  such article, an invalid title) and a body that isn't JSON are answers that are kept. A row's
  photo needs Commons' Artist field for its author ("Own work" of the Credit field names
  nobody).
- **More categories than one question takes**: the geocoder takes at most 16 `osm_tag` values;
  things to do (10 tags) with restaurants, cafés and hotels is 20. Both clients then ask in
  several questions and merge them, nearest first. A place the index has twice is in a list once.
- **Search this area** after moving the map away from the place the list was opened from (it
  was offered only for lists opened from the home screen). The title becomes "Nearby". Back
  returns to the list around the place, with its categories, then to the place. The app's Back
  button goes from any searched area straight to the place's list (on the web as on Android);
  the browser's Back goes through each searched area, a history entry of its own. The old
  area's rows go at once. The map stays where the user put it (no fit to the results) after
  "Search this area", and when a list loads while the user moves the map. Not aligned: back
  from a place card, the web rebuilds the list (its chips and "Search this area" start over,
  like "Open now" always did); Android keeps them.

## Halal, kosher, one brand (2026-12-25)

Counted in the Photon dumps of DE, AT, CH, LI, NL, BE and LU (757,000 places that lists show):

| Tag | Counts |
|---|---|
| `diet:halal` | yes 2,032, only 304, limited 10, **no 3,220** |
| `diet:kosher` | yes 350, only 21, **no 3,288** |
| Gas stations (30,020) | `brand` 78 %, `operator` 50 %, `network` 0 % |
| Charging stations (13,685) | `operator` 85 %, `brand` 46 %, `network` 16 % |

- **Halal and kosher** are attribute chips like "Vegan". `yes` and `only` pass. `limited` (some
  dishes) and `no` don't, and the place card says nothing about those two. The search index
  gets both tags with the next build (`EXTRA_TAGS`). Until then neither chip shows.
- **Unknown is not "no"**: while a filter hides places that don't say, the list says that others
  may fit too. That holds for every tag filter.
- **Brand chips** are in lists where the place's brand matters (gas and charging stations,
  supermarkets, cash machines), not where people choose by food or sight. The three most
  frequent have a chip, the rest are behind "More brands" (a city has 10 to 40). There are none
  when each brand has one place. A brand chip says whose place it is, not that a fuel or charging
  card works there.
- **A charging station's brand is its operator**, else its `brand`: the live feeds have only the
  operator.
- **One brand, several spellings**: compared without case, accents and punctuation, and a longer
  name joins the shorter one it begins with if the list has both ("Aral AG", "Shell Express", a
  feed's "BP FERMIN FERNANDEZ"). For 96 % of the gas stations this gives the same groups as
  `brand:wikidata`, so that tag isn't in the index. Most of the rest are Total and
  TotalEnergies, which stay two. Known mistake: "Netto Marken-Discount" joins "Netto", another
  chain, where a list has both (1 % of the supermarkets).
- **Looks further**: of 1,500 sampled lists with 50 rows a halal chip would leave one row, a brand two or
  three, though the median has 24 halal places within 20 km. So these filters ask the search
  again (`osm_extra`, 1, 3, 8, then 20 km, until 20 are found) and add the answer to the list
  while they are on. That took 2 to 110 ms, up to 0.6 s on a cold cache. Charging stations found
  this way have no live counts: an answer has at most 500 stations, and the near ones could miss
  theirs.
- **An empty list names the filter to blame** ("No place here matches: Aral") and takes only that
  one off.
- **Privacy**: a chosen diet or brand is only in the browser tab's history or the app's memory,
  not in the link and not saved. Looking further sends it to our own server with the search.

## Limits (vs. Google)

- No ratings, so no "4.8 ★" and no rating filter. Notability is a weak substitute for
  restaurants.
- No price level, no "Reserve a table" or "Order online" (commercial integrations).
- No AI one-liner ("Cozy choice for classic burgers & fries"). The Wikidata description only
  exists for notable places.

## Attribution of the row thumbnails

The photos are Commons files under CC BY / CC BY-SA 2.0–4.0 (and some CC0 or public domain).
What the licences ask:

- **CC 4.0** (§3(a)(2)): the conditions "may be satisfied in any reasonable manner based on the
  medium, means, and context", and "it may be reasonable to satisfy the conditions by
  providing a URI or hyperlink to a resource that includes the required information".
- **CC 2.0/3.0** (§4(c)): credit "reasonable to the medium or means You are utilizing"; there is
  no explicit link example, but no rule that the credit sits on the picture either.
- **Commons** (Commons:Reusing content outside Wikimedia): credit the author (not the uploader),
  name the licence and link to it where the licence asks for that.
- Nothing in the licences or Commons' guidance is about thumbnails or small images.
- Wikipedia does the same thing: its search suggestions and link previews show thumbnails with
  no credit, and the credit is one click away on the file page.

So the credit one tap away, in a list under the rows that names each photo's author and
licence and links to its page, is a reasonable manner for a 56 px row (the 4.0 text names a
link to the information as an example). A tooltip alone was not enough: there is no hover on a
phone. Pointing to the place card alone wasn't either: its lookup is a second request that can
fail while the row's thumbnail is cached. This is a reading of the licence texts, not legal
advice.

Rows show only Creative Commons and public-domain photos: GFDL-only files (rare; Commons no
longer takes new photos under the GFDL alone) ask for the licence text, more than a row's credit
gives. The place card still shows them; it has the same question (not changed here).

## Open questions

- Wikidata sitelink counts as a finer notability signal: needs an import step (Wikidata dump
  or query service → a `sitelinks` extra tag). Worth it once sights matter more.
- Mangrove ratings for the list: only with a bulk export of all Mangrove `geo:` reviews kept
  in the places service, and with Mangrove's agreement. Today there are too few reviews to
  matter.
