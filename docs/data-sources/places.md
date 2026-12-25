# Place data: photos, descriptions, travel guides, reviews, street photos

Everything here is fetched by `apps/places` and handed to the browser through our own origin
(ADR 0005). Texts are untrusted and rendered as text, never as HTML.

| What | Source | Licence | Notes |
|---|---|---|---|
| Photos | Wikimedia Commons: OSM `image` and `wikimedia_commons`, Wikidata P18; files that depict the item (structured data P180) taken within 1 km, if the item's coordinates are within 5 km (a chain's item has none, or its head office's); without any of these the Wikipedia articles' lead images (the picked article's, then the OSM tag's), the tagged Commons category, or a file taken within 100 m whose title names the place (labelled "Taken nearby"). Panoramax: the pictures of OSM's `panoramax` tag (and `panoramax:0`…`:3`, which MapComplete adds), and street-level pictures within 25 m that look at the place (±25°) | per file, shown with author and licence | Images through the signed proxy. The lead image only if it is a JPEG on Commons (otherwise usually a locator map or a coat of arms). A place with only a `wikipedia` tag gets its Wikidata item from the article. Commons searches run one at a time (CirrusSearch refuses parallel ones: "too busy"); their answers are kept 3 days. Coverage and precision per category: research/2026-12-place-photos.md |
| Description | Wikipedia summary, else Wikidata description | CC BY-SA 4.0 / CC0 | Two sentences at most. The article in the UI language, else English, else the OSM `wikipedia` tag's language (usually the local one), else de/nl/fr; the answer has the text's `lang` and the card names a language that isn't the UI's ("Wikipedia (in German)"). A Wikidata description only in the UI language or English: they are short ("museum in Germany") |
| Address, phone | Wikidata P6375 (street address, in the UI language if there are several), P281 (postcode), P1329 (phone), from the item the photos already fetch, if it is the place's own (its coordinates within 5 km, as for the photos: a brand's item has none, or its head office's) | CC0 | Only for places (not towns: a municipality's item can carry its town hall's address and phone) where OSM has none: the card shows the geocoder's address when it has a house number, else Wikidata's, else "near ‹street›" (the geocoder's nearest named way, often wrong for areas and stations); OSM's `phone`/`contact:phone`/`contact:mobile`/`mobile` before Wikidata's, which only places without an OSM house number get (a wikidata tag that names the brand would give a shop the head office's number). Shown with a "Wikidata" link to the item. Measured on 98 well-known places: see "Addresses and phone numbers" below |
| Facts (how high, how old, by whom, how many people) | The same Wikidata item, up to four by the kind of place; the elevation of peaks, passes, huts and viewpoints from OSM's `ele` first | CC0 / ODbL | Doubtful values are left out, counts only with their year. See [Facts](#facts) |
| Travel guide | Wikivoyage summary, via the Wikidata sitelink (`<lang>wikivoyage`) | CC BY-SA 4.0 | Only towns and sights with an article. Languages in the same order as the description, also named |
| Reviews | [Mangrove Reviews](https://mangrove.reviews) REST API | CC BY 4.0 or CC BY-SA 4.0 / 3.0 per review | A copy of the region's reviews in memory; matched by name (also with the town: "Rijksmuseum Amsterdam") and a 150 m radius, or by `metadata.osm_id`. See [Reviews](#reviews) |
| Street photos | Panoramax federated catalogue (`api.panoramax.xyz`), files from each picture's instance | mostly CC BY-SA 4.0, shown per picture; non-commercial (NC) and no-derivatives (ND) pictures are left out | Nearest picture in a box of 30 m, else 150 m (any direction, not `place_position`); its sequence neighbours and `related` pictures (side streets, other dates) with positions; 360° pictures' full-resolution tiles at `/v1/street/<collection>/<id>/tiles/<col>/<row>`. The image proxy allows the federation's instances (`/api/instances`, refreshed daily, NC instances excluded). An instance may refuse requests after many in a short time (OSM-FR: about 100 in a minute, 2026-12-20; no limit published), and all our visitors are one client to it. After a 429 or 503 the proxy leaves it alone for its `Retry-After` (else 2 s), asks once more, and for a minute fetches tiles one per second; nobody waits over 10 s, then it's a 503 with `Retry-After`. [Research 2026-12](../research/2026-12-street-imagery.md) |
| Street photos (second source) | Wikimedia Commons files with `{{Pano360}}` (search `hastemplate:Pano360 nearcoord:`) | the file's licence (CC BY-SA, CC0…), shown per picture | Only when Panoramax has no 360° picture near the point: 2:1 files with a camera location within 30 m, else 150 m, compete with Panoramax's flat picture. Served as the 3840 px thumbnail through the image proxy; no heading, no neighbours, no tiles |
| Street photo coverage | Panoramax vector tiles (`api.panoramax.xyz/api/map/{z}/{x}/{y}.mvt`, all instances; OSM-FR's `panoramax.openstreetmap.fr/api/map` when it fails) | as above | The "Street photos" map layer: sequences and pictures, z10–15, only tiles in our region; cached (LRU), 4 requests at a time |
| Street photo dots on Android and web | Panoramax search and Commons `{{Pano360}}` together | CC BY, CC BY-SA, CC0, public domain or Etalab 2.0, with a proxyable image | `/v1/street/viewpoints` searches around the rounded map centre at zoom 16 (180 m) and narrows the search at zoom 18 (70 m). Up to 100 Panoramax and 50 Commons records per search. A busy area may have more photos than the search lists. From zoom 17 the web app also draws the coverage tiles' dots across the screen and looks up the tapped photo by its id. The tiles carry no licence: a photo we may not show opens the nearest one we may. |

## Reviews

Which places have open reviews, and how few: [research/2026-12-ratings-reviews.md](../research/2026-12-ratings-reviews.md).

- **A copy of the region** (`ReviewMirror`, `apps/places/src/reviews.ts`): every Mangrove
  review of a place in the region's box (`/reviews?bbox=2.3,45.6,17.4,55.3`: the region of `region.ts` plus 0.2°, pages of 1000,
  about 7,000 reviews in December 2026) at start and once a day, the new ones every 10 minutes
  (`gt_iat`), and what is written, edited or deleted through us at once. The daily reload brings
  imports of old reviews and the edits and deletions made elsewhere: Mangrove never lists those in
  a `bbox` query for new ones. `PLACES_REVIEWS_MIRROR=0` goes back to a search by name
  per place card (`/reviews?q=`), which is also the fallback while the copy isn't loaded. It
  is the default of `pnpm dev:places`, which restarts on every saved file and would download
  the region each time; `PLACES_REVIEWS_MIRROR=1 pnpm dev:places` to work on the copy.
- `GET /v1/reviews?name=&lat=&lon=[&osm=][&alt=][&wikipedia=][&city=]`: a place card's reviews.
- Under [Mangrove's terms, §8](https://mangrove.reviews/terms), each review links to its
  Mangrove page and its own licence. The [standard](https://open-reviews.net/standard/)
  allows CC BY 4.0 (also the default when `metadata.license` is absent) and CC BY-SA 4.0
  or 3.0. We skip unknown licences. The card marks reviews edited for display, including
  excerpts cut to 600 characters. Older clients get the distinct licences in the response's
  shared `license` field.
- `POST /v1/reviews/summary {places: [{name, lat, lon, osm?, alt?, wikipedia?, city?}]}` (at most 50):
  count and average per place for result lists, from the copy only, so a list never makes us
  ask Mangrove; null for a place without reviews.
- Web and Android send the place's OSM `wikipedia` tag alongside its OSM id. A review
  within 150 m that has no object id can match the full article title after normalising case, accents and
  punctuation. This uses the tag already on the search result and makes no extra requests.
  The service also recognises Mangrove's `type/id/version` as `type/id`.
- **Photos** a review carries go through the image proxy (`photos` in the answer), at most five and
  only from Mangrove's own store (`files.mangrove.reviews/<hash>`; anything else a review names is
  never fetched). In the dump of 2026-12-24, 643 of the 16,911 current reviews between Portugal and
  Finland had photos: 1,159 in that store and 3 on a host that no longer exists. They have the
  review's licence and stand next to its credit. Adding photos to a review isn't possible here (a
  decision about moderation comes first).
- Left out: reviews written by a program (`metadata.is_generated`, e.g. the "Review
  Summarizer" bot's summaries in Brussels), and records that aren't reviews (claims, reports,
  deletions). An edit replaces the review it names. Reviews by the owner or staff
  (`is_affiliated`) are shown but don't count towards the average.
- Reviews the authors imported from their own Google Maps accounts are shown like the rest:
  their own texts, published by them under CC BY 4.0.
- Hotel classification (OSM `stars` on places to stay, "4 stars superior") is shown next to
  the kind of place; it is the official classification, not a rating by visitors.

## Visitor access on web and Android

The card uses the selected sight’s own OpenStreetMap `access=private` or `access=no`
on historic and tourism features, parks and gardens. It skips conditional rules and
conflicting pedestrian access. These tags reach new search indexes after the next
geocoder import. A restriction on one feature says nothing about nearby paths,
viewpoints or separately mapped buildings.

## Facts

`apps/places/src/facts.ts` picks at most four facts from the Wikidata item the photos already
fetch. The client names the kind of place (`cat=man_made=tower`, only with a `wikidata` or
`wikipedia` tag), the service answers `facts: {items, url}` with numbers in metres and m², and the
clients write them in the user's language and units (`place/facts.ts`, `core/place/Facts.kt`).
A client leaves out facts it has no words for, and one that doesn't send `cat` gets none. Names (an
architect, a style) are items of their own: one more request, only for places that have some.

| Kind | Facts, best first |
|---|---|
| Town, village, district | population (year), area, elevation |
| Peak; pass, viewpoint; hut | elevation, prominence; elevation; elevation, year, capacity |
| Lake; river; waterfall; cave | area, depth, elevation, length; length; height; length, depth |
| Building, church, castle, tower, station | height, dates from, opened, architect, style |
| Bridge; dam | length, then as a building; height, length, years |
| Stadium; theatre, cinema | capacity, opened, architect; also founded |
| Museum, library; university; zoo | founded, opened, visitors (year), architect; founded, students (year); founded, area, visitors |
| Park, nature reserve | area, founded, opened |
| Artwork, memorial, fountain | created by, year, height |

A wrong number is worse than none, so these are **left out**:

- values that disagree by more than 3 % when none is preferred (a town with elevations of 228, 316 and
  820 m), are over (P582), "about" (P1480), or of a part (P518). Only a height may be one of a part, since
  most are ("to the tip", "of the towers"): the highest counts;
- population, visitors and students without a year, or older than 20 years;
- numbers without a unit we know, and impossible ones (a tower of 3 km is a slip of the unit);
- a list of more than three architects, and a style without a name in the user's language;
- **facts of another thing**: the item must be within 5 km (not for borders, rivers, lakes, peaks and parks);
  a building's may have no residents, headquarters or employees (41 % of the town halls in the sample are
  tagged with their municipality's item), nobody's date of birth, and an institution's must not have ended;
- everything about a **concentration camp** (by the kind of item, P31): the museum there is often tagged
  with the camp's item, and "Opened 1943" would be its first line.

Coverage, by 60 places of each kind with a `wikidata` tag in Germany, Austria, Switzerland and
Luxembourg (24 well-known ones and 36 at random, December 2026): a population for 95 % of the towns and
78 % of the villages; an elevation for 86 % of the peaks, 91 % of the huts and 93 % of the passes; an area for
78 % and a depth for 40 % of the lakes; a length for 93 % of the rivers and 60 % of the bridges; a capacity for
88 % of the stadiums; a height for 35 % of the towers and 8 % of the churches. OSM's `ele` is on 88 % of the
60,000 peaks there, most of which have no item. It is in the search index from the next geocoder
import on (`EXTRA_TAGS`); until then those peaks show nothing and the others Wikidata's.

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
   `localStorage` (`owm:mangrove-key`): the device's reviewer identity. It leaves the device
   only as a [backup](#the-key-and-its-backup); without one, clearing site data loses it.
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

### Editing and deleting

Whoever has the key that signed a review can edit and delete it. The answer of `/v1/reviews` has
each review's `kid` (the public key, which Mangrove publishes with it) and `id`; the card shows
"Edit your review" and "Delete your review" under those signed with a key of this device. That
also works for reviews written before this existed, and the server isn't told whose device asks.

Both are JWTs like a review, sent to the same `POST /v1/reviews`: `sub: urn:maresi:<id>`,
`action: "edit"` or `"delete"`. The rules, from the standard and Mangrove's source (December 2026):

- `id` is always the signature of the review's **first** version. Naming an edit is refused.
- An edit **replaces the whole review**; what it leaves out is gone. So the form starts from
  `GET /v1/reviews/original/:id`, the latest version as it was signed, asked of Mangrove and not
  of our copy (`editPayload` in `mangrove.ts`). The card's text won't do: it has lost its line
  breaks. Photos, the OSM id and the other metadata are repeated.
- An edit must change something, and the one with the latest `iat` counts.
- Mangrove checks that the same key signed it, and deletes a deleted review's photos.

`validateReviewJwt` accepts for an edit what another app may have written (1,000 characters,
photos, longer metadata), and for a new review still no photos. Our copy of a deleted review and of
its photos goes at once, and a reload that was under way brings back neither the review nor the
version before an edit. (Without the copy, with `PLACES_REVIEWS_MIRROR=0` or before it has loaded,
the photos stay in the image cache until it needs the space.)

Never test this on Mangrove itself: `apps/places/test/mangrove-stand-in.ts` has its rules, and the
tests of the service and of the web app run against it.

### The key and its backup

Settings → "Your reviews" saves the key as a file, after a warning, and restores it. It is a file
of its own and not part of the export of saved places: people pass that one on, and whoever has the
key can write and delete as its owner. The file is a JWK as mangrove.reviews saves it (so a key also
works there), or a JWK Set for several keys. Web and Android read each other's.

A device can have several keys. Its own signs new reviews; restored ones stay beside it (web:
`owm:mangrove-other-keys`) and change the reviews they signed. So restoring never costs anyone the
key they have.

Android made its key in the Android keystore until December 2026, which never gives a key out. Such
a key still edits and deletes what it signed, on that phone; new reviews are signed with a key
that can be backed up (`data/ReviewKeys.kt`).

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
