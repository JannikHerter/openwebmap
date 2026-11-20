# UX benchmark (2026-11-20)

Same flows in Google Maps (web), Mapy.com, OsmAPP (open source, OSM only) and OpenWebMap:
restaurants near Köln Dom, the place card of *Brauhaus Früh am Dom*, Köln Hbf → Düsseldorf Hbf.
Screenshots were taken locally for comparison and are not committed (third-party content).

## What the others show that we don't

### Place card
| | Google | Mapy.com | OsmAPP | OpenWebMap (before) |
|---|---|---|---|---|
| Photo | large hero + gallery | hero + "add photo" | Wikimedia Commons + logo | ❌ none |
| Description | 1–2 sentences | Wikipedia excerpt | — | ❌ |
| Rating / reviews | ★ + count, review tab | 1 review | — | ❌ |
| Opening hours | open/closed + closing time, expandable week | same | same | ✅ (week collapsed) |
| Reservation / menu | "Tisch reservieren" | — | — | ❌ |
| Attributes (vegan, terrace, payment, wheelchair, toilets) | "Info" tab | — | details list | only wheelchair |
| Email, Wikipedia | — | email | email, Wikipedia, Wikidata | ❌ |
| Street-level image | Street View thumbnail | 3D view | Mapillary/Panoramax | ❌ |
| Building highlighted on map | — | outline | — | pin only |

OSM itself has much of this for well-mapped places. For *Früh am Dom*: `image` (Commons, CC BY-SA),
`wikidata`, `wikipedia`, `cuisine`, `diet:vegan/vegetarian`, `outdoor_seating`, `indoor_seating`,
`payment:*`, `toilets:wheelchair`, `wheelchair:description`, `email`. We imported only a few of
them into the search index and displayed fewer.

### Category list ("restaurants nearby")
Google: per result **open/closed + next change**, cuisine/type, address, photo, rating;
filters (price, rating, opening hours); labelled pins on the map. Ours: name + distance only
(the list was built from map-tile POIs, which carry no tags).

### Directions
Google: travel time **on each mode tab**, "leave now / depart at / arrive by", time labels on the
route lines, route coloured by traffic, "fastest despite more traffic than usual", transit.
Ours: per-mode times only after switching, no depart-at, plain route lines.

## Open data sources (checked)

| Need | Source | Licence | Notes |
|---|---|---|---|
| Photos | Wikimedia Commons via OSM `image` / `wikimedia_commons` / Wikidata P18 | mostly CC BY-SA / CC BY | needs author + licence attribution |
| Street-level photos | Panoramax (`api.panoramax.xyz`) | CC BY-SA 4.0 | 5 photos in front of Früh (2019); coverage patchy |
| Description | Wikipedia REST summary, Wikidata description | CC BY-SA | only for notable places |
| Details | OSM tags via Photon `extra` | ODbL | re-import with more tags (done) |
| Ratings / reviews | Mangrove Reviews (open) | CC BY 4.0 | very sparse — not worth showing yet |

There is **no open equivalent of Google's photos and reviews** for ordinary restaurants: that is
Google's user network. Commons + Panoramax cover notable places and streets with imagery.

## Privacy

Loading images and texts directly from Wikimedia/Panoramax would send every user's IP to third
parties (we promised not to, ADR 0004). So they go through our own `places` service, which
fetches, caches and serves them (ADR 0005).

## Plan

1. **Place card**: photo(s) with attribution, description, attribute chips (vegan, terrace,
   payment, toilets, …), menu/reservation/email/Wikipedia links, opening hours visible. ✅ next
2. **Nearby list**: open/closed + closing time, cuisine, "open now" filter, labelled map pins,
   list ↔ map highlight. ✅ next
3. **Directions**: per-mode times on tabs, depart-at, time labels on route lines, traffic-coloured
   route.
4. **Navigation**: speed limit, lane guidance and exit signs (Valhalla has them), recenter after
   panning, route overview.
5. Later: reviews (Mangrove), user photo uploads (Panoramax/Commons), transit (Transitous).
