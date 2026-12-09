# Place data: photos, descriptions, travel guides, reviews, street photos

Everything here is fetched by `apps/places` and handed to the browser through our own origin
(ADR 0005). Texts are untrusted and rendered as text, never as HTML.

| What | Source | Licence | Notes |
|---|---|---|---|
| Photos | Wikimedia Commons (OSM `image`, `wikimedia_commons`, Wikidata P18; without any of these, the Wikipedia article's lead image) | per file, shown with author and licence | Images through the signed proxy. The lead image only if it is a JPEG on Commons (otherwise usually a locator map or a coat of arms). A place with only a `wikipedia` tag gets its Wikidata item from the article |
| Description | Wikipedia summary, else Wikidata description | CC BY-SA 4.0 / CC0 | Two sentences at most. The article in the UI language, else English, else the OSM `wikipedia` tag's language (usually the local one), else de/nl/fr; the answer has the text's `lang` and the card names a language that isn't the UI's ("Wikipedia (in German)"). A Wikidata description only in the UI language or English: they are short ("museum in Germany") |
| Travel guide | Wikivoyage summary, via the Wikidata sitelink (`<lang>wikivoyage`) | CC BY-SA 4.0 | Only towns and sights with an article. Languages in the same order as the description, also named |
| Reviews | [Mangrove Reviews](https://mangrove.reviews) REST API | CC BY 4.0 | `geo:` subjects are matched by name and a 150 m radius, or by `metadata.osm_id`. Writing: see below |
| Street photos | Panoramax (`api.panoramax.xyz`) | mostly CC BY-SA 4.0, shown per picture | Nearest picture within 150 m, neighbours in the sequence |
| Street photo coverage | Panoramax vector tiles (`panoramax.openstreetmap.fr/api/map/{z}/{x}/{y}.mvt`) | as above | The "Street photos" map layer: sequences and pictures, z8–15, only tiles in our region; cached (LRU), 4 requests at a time. `api.panoramax.xyz` timed out for tiles |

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

Caching: media 24 h, reviews 30 min, street pictures 6 h, coverage tiles in an LRU (in memory); images on disk.
