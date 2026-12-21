# Place data: photos, descriptions, travel guides, reviews, street photos

The sources in this table are fetched by `apps/places` and handed to the browser through our own origin
(ADR 0005). Texts are untrusted and rendered as text, never as HTML.

| What | Source | Licence | Notes |
|---|---|---|---|
| Photos | Wikimedia Commons: OSM `image` and `wikimedia_commons`, Wikidata P18; files that depict the item (structured data P180) taken within 1 km, if the item's coordinates are within 5 km (a chain's item has none, or its head office's); without any of these the Wikipedia articles' lead images (the picked article's, then the OSM tag's), the tagged Commons category, or a file taken within 100 m whose title names the place (labelled "Taken nearby"). Panoramax: the pictures of OSM's `panoramax` tag (and `panoramax:0`…`:3`, which MapComplete adds), and street-level pictures within 25 m that look at the place (±25°) | per file, shown with author and licence | Images through the signed proxy. The lead image only if it is a JPEG on Commons (otherwise usually a locator map or a coat of arms). A place with only a `wikipedia` tag gets its Wikidata item from the article. Commons searches run one at a time (CirrusSearch refuses parallel ones: "too busy"); their answers are kept 3 days. Coverage and precision per category: research/2026-12-place-photos.md |
| Description | Wikipedia summary, else Wikidata description | CC BY-SA 4.0 / CC0 | Two sentences at most. The article in the UI language, else English, else the OSM `wikipedia` tag's language (usually the local one), else de/nl/fr; the answer has the text's `lang` and the card names a language that isn't the UI's ("Wikipedia (in German)"). A Wikidata description only in the UI language or English: they are short ("museum in Germany") |
| Address, phone | Wikidata P6375 (street address, in the UI language if there are several), P281 (postcode), P1329 (phone), from the item the photos already fetch, if it is the place's own (its coordinates within 5 km, as for the photos: a brand's item has none, or its head office's) | CC0 | Only for places (not towns: a municipality's item can carry its town hall's address and phone) where OSM has none: the card shows the geocoder's address when it has a house number, else Wikidata's, else "near ‹street›" (the geocoder's nearest named way, often wrong for areas and stations); OSM's `phone`/`contact:phone`/`contact:mobile`/`mobile` before Wikidata's, which only places without an OSM house number get (a wikidata tag that names the brand would give a shop the head office's number). Shown with a "Wikidata" link to the item. Measured on 98 well-known places: see "Addresses and phone numbers" below |
| Travel guide | Wikivoyage summary, via the Wikidata sitelink (`<lang>wikivoyage`) | CC BY-SA 4.0 | Only towns and sights with an article. Languages in the same order as the description, also named |
| Reviews | [Mangrove Reviews](https://mangrove.reviews) REST API | CC BY 4.0 or CC BY-SA 4.0 / 3.0 per review | A copy of the region's reviews in memory; matched by name (also with the town: "Rijksmuseum Amsterdam") and a 150 m radius, or by `metadata.osm_id`. See [Reviews](#reviews) |
| Street photos | Panoramax federated catalogue (`api.panoramax.xyz`), files from each picture's instance | mostly CC BY-SA 4.0, shown per picture; non-commercial (NC) and no-derivatives (ND) pictures are left out | Nearest picture in a box of 30 m, else 150 m (any direction, not `place_position`); its sequence neighbours and `related` pictures (side streets, other dates) with positions; 360° pictures' full-resolution tiles at `/v1/street/<collection>/<id>/tiles/<col>/<row>`. The image proxy allows the federation's instances (`/api/instances`, refreshed daily, NC instances excluded). An instance may refuse requests after many in a short time (OSM-FR: about 100 in a minute, 2026-12-20; no limit published), and all our visitors are one client to it. After a 429 or 503 the proxy leaves it alone for its `Retry-After` (else 2 s), asks once more, and for a minute fetches tiles one per second; nobody waits over 10 s, then it's a 503 with `Retry-After`. [Research 2026-12](../research/2026-12-street-imagery.md) |
| Street photos (second source) | Wikimedia Commons files with `{{Pano360}}` (search `hastemplate:Pano360 nearcoord:`) | the file's licence (CC BY-SA, CC0…), shown per picture | Only when Panoramax has no 360° picture near the point: 2:1 files with a camera location within 30 m, else 150 m, compete with Panoramax's flat picture. Served as the 3840 px thumbnail through the image proxy; no heading, no neighbours, no tiles |
| Street photo coverage | Panoramax vector tiles (`api.panoramax.xyz/api/map/{z}/{x}/{y}.mvt`, all instances; OSM-FR's `panoramax.openstreetmap.fr/api/map` when it fails) | as above | The "Street photos" map layer: sequences and pictures, z10–15, only tiles in our region; cached (LRU), 4 requests at a time |

## Restaurant prices on web and Android

The web and Android apps bundle a small selection of English Wikivoyage estimates. The
[listing guide](https://en.wikivoyage.org/wiki/Wikivoyage:Listings#Template_parameters)
defines the `eat` price as a complete meal for one. The year shown is the listing's
`lastedit` (when a contributor checked it). These are estimates, and the app hides them
after two years. No search or location goes to Wikivoyage. The result row names the
guide and the card links to the revision and licence.

To refresh [mealPrice.ts](../../apps/web/src/place/mealPrice.ts) and
[MealPrice.kt](../../apps/android/app/src/main/java/org/openwebmap/app/core/place/MealPrice.kt) together,
use the [English Wikivoyage dump](https://dumps.wikimedia.org/enwikivoyage/latest/)
(`pages-articles.xml.bz2`) or the [MediaWiki revisions API](https://en.wikivoyage.org/w/api.php?action=help&modules=query%2Brevisions).
Check the latest revision's Eat section for a dated `{{eat}}` listing with a whole-euro
range for one meal. Skip individual dishes, special offers, ambiguous units and area-wide
price bands. Match the restaurant by name and address, website or coordinates in our
geocoder, then record its OSM type, ID and current name along with the range, check date
and revision ID. Check both the node and the outline when both represent the same
restaurant (Brauhaus Lasser). A name change suppresses the estimate until rechecked.
The web unit tests check that both apps ship the same listings.

The ranges and dates are adapted from English Wikivoyage contributors under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Each revision ID gives
the source at `https://en.wikivoyage.org/wiki/Special:PermanentLink/<id>#Eat`.
Place identities come from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
The December 2026 selection covers 19 restaurants in Germany, Austria and Belgium.
Neither Piazza Rossa nor Waldschänke at Berlin Zoo had a qualifying listing.

## Reviews

Which places have open reviews, and how few: [research/2026-12-ratings-reviews.md](../research/2026-12-ratings-reviews.md).

- **A copy of the region** (`ReviewMirror`, `apps/places/src/reviews.ts`): every Mangrove
  review of a place in the region's box (`/reviews?bbox=2.3,45.6,17.4,55.3`: `REGION` in `region.ts` plus 0.2°, pages of 1000,
  about 7,000 reviews in December 2026) at start and once a day, the new ones every 10 minutes
  (`gt_iat`), and a review written through us at once. The daily reload brings deletions,
  edits and imports of old reviews. `PLACES_REVIEWS_MIRROR=0` goes back to a search by name
  per place card (`/reviews?q=`), which is also the fallback while the copy isn't loaded. It
  is the default of `pnpm dev:places`, which restarts on every saved file and would download
  the region each time; `PLACES_REVIEWS_MIRROR=1 pnpm dev:places` to work on the copy.
- `GET /v1/reviews?name=&lat=&lon=[&osm=][&alt=][&city=]`: a place card's reviews.
- Under [Mangrove's terms, §8](https://mangrove.reviews/terms), each review links to its
  Mangrove page and its own licence. The [standard](https://open-reviews.net/standard/)
  allows CC BY 4.0 (also the default when `metadata.license` is absent) and CC BY-SA 4.0
  or 3.0. We skip unknown licences. The card marks reviews edited for display, including
  excerpts cut to 600 characters. Older clients get the distinct licences in the response's
  shared `license` field.
- `POST /v1/reviews/summary {places: [{name, lat, lon, osm?, alt?, city?}]}` (at most 50):
  count and average per place for result lists, from the copy only, so a list never makes us
  ask Mangrove; null for a place without reviews.
- Left out: reviews written by a program (`metadata.is_generated`, e.g. the "Review
  Summarizer" bot's summaries in Brussels), and records that aren't reviews (claims, reports,
  deletions). An edit replaces the review it names. Reviews by the owner or staff
  (`is_affiliated`) are shown but don't count towards the average.
- Reviews the authors imported from their own Google Maps accounts are shown like the rest:
  their own texts, published by them under CC BY 4.0.
- Hotel classification (OSM `stars` on places to stay, "4 stars superior") is shown next to
  the kind of place; it is the official classification, not a rating by visitors.

## Addresses and phone numbers

The geocoder's address of a place comes from the Photon/Nominatim dumps: a place without its
own `addr:*` gets the nearest named way as its street, and no house number. Checked on
2026-12-06 with 117 well-known places (museums, stations, town halls, hospitals,
universities, malls: the 10 with the most sitelinks per country and kind, Wikidata) of which
98 were found in our index by their `wikidata` tag:

- 47 had a house number of their own (24 the same as Wikidata's P6375, 14 with none in
  Wikidata to compare, 9 different, mostly the visitors' vs. the postal address).
- 51 had none. Of the 32 of those with an address in Wikidata, 21 showed the **wrong street**
  (stations: "Middentunnel", "Stationshal", "Passage souterrain", a cycle path); all 32 now
  show Wikidata's. The other 19 show "near ‹street›".
- Phone: 31 had one in OSM, Wikidata adds 6; 61 have none in either.

Taking the address from inside the place instead (house-numbered buildings or entrances
inside its area, or an addressed building around a station node), tried on the same places
with the dumps' geometries: 4 of the 21 wrong streets get better (Kröller-Müller Museum →
Houtkampweg 6), none worse when only a single street inside counts. Station nodes have no
addressed building around them (Dutch and Belgian addresses are separate nodes) and
campuses span 5–33 streets, so it isn't built (it would be a spatial join in the index build).

## Writing reviews

The place card's "Write a review" form publishes to Mangrove **without an account**, as the
[Mangrove Review Standard](https://open-reviews.net/standard) intends:

1. On first use the browser makes a P-256 key pair (WebCrypto) and keeps it in
   `localStorage` (`owm:mangrove-key`): the device's reviewer identity. It never leaves the
   device; clearing site data makes a new one.
2. The review is signed on the device as an ES256 JWT (`apps/web/src/place/mangrove.ts`):
   header `{alg, typ, kid: public key PEM, jwk}`, payload `{sub: "geo:lat,lon?q=<local
   name>&u=30", rating 0–100 (1★ = 0, 5★ = 100), opinion ≤ 500 chars, iat, metadata:
   {client_id: our origin, nickname?, osm_id?}}`. Written from the standard; the
   `mangrove-reviews` SDK (GPL) is not used.
3. `POST /api/places/v1/reviews {jwt}` checks it (`validateReviewJwt`): a place in our
   region, rating and/or opinion, made in the last 10 minutes, the signature matches the
   key in the header. Same-origin JSON only, 16 KB body limit, 10 reviews per client per
   hour and 500 a day overall. Then it is passed on as the body of Mangrove's
   `POST /submit`, so the browser doesn't contact Mangrove, and the place's cached reviews
   are dropped.

The form says that the review is public (CC BY 4.0) and can't be taken back completely.

Asking at the right moment: when navigation arrives at a place of OSM, the banner asks "How
was …?" with five stars (web: `place/ArrivalRating.tsx`; Android: `ArrivalRating` in
`ui/PlaceCardUi.kt`, on the phone's banner only, not on Android Auto). A tap only picks the
stars; the review is published with a second tap under the same public notice, with the
standard's `is_personal_experience: true`. Places this device rated (by OSM id) aren't asked
about again, and "Don't ask after trips" turns the question off; both are kept in
`localStorage` (`owm:rated-places`, `owm:review-prompt-off`; Android: the app's `reviews`
preferences) and never sent. On a place card
without reviews, five stars stand in for the "write a review" link; a tap opens the form with
that rating chosen.

**The next street photo ahead** (web, `apps/web/src/street/ahead.ts`): a step needs a lookup at
Panoramax (0.6–1.3 s, also for a picture next door) before its file can be asked for. So while
one looks at a picture, the one to walk to next is looked up: on along the way one took last, or
the way one looks after a turn. Its file is loaded if it is a 360° picture (170–400 kB; a flat
one's is 0.3–1.5 MB and waits for the step). The lookup starts once the picture is drawn and the
view rests, the file once the sharp tiles in view are here. Turning another way, closing the
viewer or hiding the page stops both. From each picture at most two lookups and two files are
started, failures included (no retry: the step asks again). A file ahead is asked for with the
header `x-ahead`: for a minute after an instance refused a request, the service answers those
with a 503 without asking it. After such a 503, or one for a sharp tile, the viewer only looks
pictures up until it is opened again. Nothing is fetched ahead with Save-Data, on a connection the browser calls slower than
4g, or, where the browser doesn't say (Firefox, Safari), when the current file took over 3 s.
The service asks Panoramax once for a picture wanted several times meanwhile.

Caching: media 24 h, reviews 30 min, street pictures 6 h, coverage tiles in an LRU (in memory); images on disk.
