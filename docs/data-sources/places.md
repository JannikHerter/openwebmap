# Place data: photos, descriptions, travel guides, reviews, street photos

Everything here is fetched by `apps/places` and handed to the browser through our own origin
(ADR 0005). Texts are untrusted and rendered as text, never as HTML.

| What | Source | Licence | Notes |
|---|---|---|---|
| Photos | Wikimedia Commons (OSM `image`, `wikimedia_commons`, Wikidata P18) | per file, shown with author and licence | Images through the signed proxy |
| Description | Wikipedia summary, else Wikidata description | CC BY-SA 4.0 / CC0 | Two sentences at most |
| Travel guide | Wikivoyage summary, via the Wikidata sitelink (`<lang>wikivoyage`) | CC BY-SA 4.0 | Only towns and sights with an article |
| Reviews | [Mangrove Reviews](https://mangrove.reviews) REST API | CC BY 4.0 | `geo:` subjects are matched by name and a 150 m radius, or by `metadata.osm_id`. Writing links to Mangrove's site (keys stay with the user there). The TypeScript SDK is GPL-2.0-only and not used |
| Street photos | Panoramax (`api.panoramax.xyz`) | mostly CC BY-SA 4.0, shown per picture | Nearest picture within 150 m, neighbours in the sequence |

Caching: media 24 h, reviews 30 min, street pictures 6 h (in memory); images on disk.
