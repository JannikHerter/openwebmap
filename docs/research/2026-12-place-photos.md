# Photos on place cards (2026-12)

Google Maps: 721,978 photos of the Rijksmuseum, 5,018 of Curry 36, a cover photo for almost
every shop and restaurant (tested 2026-12-06). OpenWebMap before this work: 2 and 3 photos
from Commons. Is there open data that comes closer, and how wrong is it?

## Measured coverage

`apps/places/scripts/photo-coverage.ts`: the 8 nearest places of 12 categories around the
centre of Berlin (Kreuzberg), Köln, Freiburg, Amsterdam, Utrecht, Brussels, Gent and
Luxembourg: 749 places, from the geocoder's reverse search (what the nearby list shows, not
the well-known places a name search ranks first). Each is asked for its media with the
parameters the web app sends. "Own photo" = a photo of the place, not a street view.

| category | own photo, before | own photo, after | street view only, before → after | photos per place (with any), before → after |
|---|---|---|---|---|
| restaurant | 2% | 11% | 38% → 8% | 1.0 → 2.7 |
| café | 3% | 6% | 47% → 19% | 2.5 → 2.3 |
| fast food | 0% | 3% | 45% → 17% | – → 2.0 |
| bar | 0% | 2% | 30% → 14% | – → 1.0 |
| supermarket | 0% | 6% | 39% → 6% | – → 1.5 |
| bakery | 0% | 3% | 42% → 17% | – → 1.5 |
| clothes | 0% | 0% | 30% → 8% | – |
| pharmacy | 0% | 11% | 33% → 9% | – → 1.6 |
| hotel | 8% | 20% | 31% → 5% | 1.0 → 1.7 |
| museum | 67% | 75% | 13% → 3% | 1.3 → 2.9 |
| station | 96% | 100% | 0% → 0% | 1.2 → 5.2 |
| place of worship | 73% | 77% | 5% → 0% | 1.2 → 3.6 |
| **all** | **19%** | **24%** | **30% → 9%** | **1.3 → 3.4** |

"After" is this branch's run (`data/photo-coverage/prototype.json`) with the final name rule
applied to its matches, and the street-view rule at 20 m (the code uses 25 m, to allow for
the ~6 m the media cache rounds coordinates to). 24 Commons searches of the run were
refused as "too busy" (see below), so the "after" numbers are a little low.

What the tags give: 20% of the sample has a `wikidata` tag, 13% `image`/`wikimedia_commons`,
1% `panoramax`/`mapillary`. Among restaurants, cafés, shops and bars it is 0–3%.

**Matching Google is not possible with open data.** Google's photos are uploads by its
users and by business owners. No open source holds photos of ordinary shops and restaurants:
Commons has the buildings and sights, Panoramax and Mapillary have the street. What open data
can do is show more of what exists for the well-known places, find the few Commons photos of
small places, and stop showing street views of the wrong building.

## Precision (a wrong photo is worse than none)

Checked by looking at the pictures (contact sheets in `data/photo-coverage/`):

| source | right |
|---|---|
| Street views within 60 m, ±45° (before) | ~4 of 15 show the place; the others a road, a tunnel, the shop next door |
| Street views within 25 m, ±25° (after) | of those 15, 6 pass: 3 show the place, 1 unclear, 2 the neighbour; 3 right ones are lost |
| Commons files that depict the item (P180), within 1 km | 11 of 12 (the 12th shows the building at the edge) |
| Commons geosearch ≤ 100 m, distinctive name words in the title | 33 of 65 places right |
| … and the name's type word ("Apotheke", "Hotel") in the title too | 39 places kept, of which ~3 clearly wrong ("St-Jean" → a photo of Jean-Yves Le Drian, "Anspach" → Boulevard Anspach), 3–4 doubtful |
| OSM `panoramax` tag | right by construction (a mapper chose the picture); 2 places in the sample |

The usual failure of the name match: shops named after their street or square. Names
without a type word stay the weak case ("St-Jean", "Anspach", "der freiBurger"). Sending the
place's street and dropping matches whose words are all in it would catch most of them
(not built: the web app's `Place` from a map click has no street).

## Sources considered

| Source | Coverage | Precision | Licence / terms | Decision |
|---|---|---|---|---|
| OSM `image`, `wikimedia_commons`, Wikidata P18, article lead image, Commons category | sights, stations, churches; 0–3% of shops | high | per file (CC, PD) | already used |
| **Commons structured data: files that depict the item (P180)** | places with Wikidata: 1.3 → 3.4 photos each | high, with a 1 km distance (without it, paintings a museum lent show up) | per file | **built** |
| **Commons geosearch + name in the title** | +5 pp of all places (pharmacies, hotels, landmarks' restaurants) | medium; see above | per file | **built**, with the type-word rule |
| **OSM `panoramax` tag** | 1% (MapComplete users add it) | high | per picture (mostly CC BY-SA 4.0) | **built** (the geocoder already indexes the tag) |
| Panoramax street views pointing at the place | 30% at 60 m/±45°, 9% at 25 m/±25° | low → medium | per picture | **made stricter** |
| Mapillary | much denser street imagery than Panoramax in DE/NL/BE | as Panoramax: a street view | CC BY-SA, but under Meta's terms: an API token from a registered Mapillary/Meta developer app, Mapillary logo + link, "not merely redistribute", no unapproved data gathering; thumbnail URLs from the Graph API (signed CDN URLs, expiry unknown) | not built: needs a registration only the operator can do, and terms that fit our proxy only loosely. Only worth it for `mapillary=*` tags (rare) or as a street view, which is the weakest kind of photo anyway |
| Wikidata for chains (`brand:wikidata` → logo P154) | every chain store (Lidl, dm, Albert Heijn …) | a logo is right but not a photo | logos on Commons are mostly "PD-textlogo", trademarks still apply | not built: `brand:wikidata` isn't in the geocoder's extra tags (needs a reindex), and a logo in the photo gallery looks like a mistake. Better as a small badge next to the name |
| Name Suggestion Index (brand name → Wikidata) | as above, without the tag | medium (same name, other brand) | BSD-3 | not needed if `brand:wikidata` is indexed |
| Flickr CC, Openverse | some | low (no link to the place) | mixed, licence per photo; Openverse aggregates | not built: no reliable link to the place |
| Thumbnails in result lists | 24% of places have a photo at all, ~5% of restaurants/shops | – | attribution per photo is hard to show in a list | built on main meanwhile (PR #27), from the tags only (see below) |

### Thumbnails in lists

Built on main meanwhile (PR #27, the nearby list): the first 8 rows ask the places service with
`brief=1` and only the tags that name a picture or an item (`wikidata`, `wikipedia`, `image`,
`wikimedia_commons`; no position, no name), and the credits sit in a line under the list.
This branch keeps that cheap: `brief` runs none of the new Commons searches (depicts,
name-matched nearby files), which go one at a time and would let 8 rows block a card. So
rows get the item's own photos, not the extra ones. Giving rows the name match would cost a
2-second geosearch per row; for the lists where Google's thumbnails matter (restaurants,
shops) 89–97% of the entries would still show none.

## Photos from users (no account on our side)

- **Wikimedia Commons**: uploads need a Wikimedia account (OAuth); anonymous uploads are not
  possible. We could deep-link to the Upload Wizard with the place's category, but then
  someone still has to link the file to the OSM object.
- **Panoramax**: uploads need an account on an instance (OAuth; the OSM-France instance takes
  an OSM login). MapComplete does the whole flow: OSM login, upload to
  panoramax.mapcomplete.org, then it sets `panoramax` (more pictures: `panoramax:0`,
  `panoramax:1` …) on the object. **These are the pictures this branch now shows**, so a
  link "Add a photo" that opens the object in MapComplete closes the loop without any
  account or storage on our side. The photo appears on our card after the next geocoder
  import (the tag comes from the index).
- An upload endpoint of our own (photos under an OpenWebMap account on Panoramax) would make
  us the uploader of record for strangers' pictures: moderation, takedowns, personal data
  (faces are blurred by Panoramax, but not everything). Against ADR 0004/0005's spirit; not
  recommended.

## Rate limits and load

- Commons search (`list=search` with `haswbstatement`, `list=geosearch`) runs on
  CirrusSearch, which refuses parallel searches from one client ("cirrussearch-too-busy-
  error"); even one at a time, 24 of ~800 were refused during the run. The service now
  runs them one at a time, retries once, and lets at most 4 wait. Each has a deadline of
  4 s from joining the line (one search ahead and its own): too busy, too many in line or
  too late, and the card goes without the extra photos rather than waiting. That answer is
  kept for an hour (not the day of a complete one, nor the 5 minutes of one that lacks a
  source: under load that would ask again all the time). Another error of the search
  (MediaWiki sends them with a 200 too) counts the same, not as "no files".
- Only searches that can find something are asked: no geosearch for a name no title can
  name (coordinates, a type word alone), none for a dropped pin or a nameless POI (the
  clients send no name: a pin's is the nearest place's, a bench's is "Bench"). A tapped
  label or a link first shows a card without tags and a moment later the place with them;
  the clients wait 400 ms before asking for a card without tags, so the first request
  doesn't put a search in the line that the second one then waits behind.
- A geosearch takes ~2 s. A place without links now costs one Panoramax search and one
  geosearch (in parallel); one with a Wikidata item one more search. Throughput for
  uncached places is bounded by the search queue (~0.5 per second). The search answers are
  kept 3 days by URL (the item and the exact position are in it), titles only, at most 500
  (2–8 MB, 40–58 MB at worst): the same place asked in another language or by another name
  spelling costs no search. An answer that comes after its card stopped waiting is kept too,
  and two cards asking the same search at once share it.
  With more users, a cache per ~100 m cell would share them between neighbours too.
- Answers whose search was skipped say so (`skipped`): the browser keeps them 5 minutes
  (on top of the service's hour), not the hour of a complete one.
- Panoramax: one more request (`/api/search?ids=`) only for objects with a `panoramax` tag.

## Recommendation

1. Ship the server changes (depicts, name-matched nearby files, `panoramax` tag, stricter
   street views). The cards of sights and stations get 3–5 photos instead of one; about one
   in ten restaurants, pharmacies and hotels gets a photo it didn't have; street views that
   showed the wrong building mostly go away.
2. "Add a photo" on the card → MapComplete for that object (**built**, web and Android). A
   MapComplete theme opens only objects one of its layers matches (tested: a pharmacy opens
   in `healthcare` with "Please log in to add a picture"; a museum opens in no theme, not
   even the broad `onwheels`), so the link picks the theme by the main tag (shops, food,
   cafes_and_pubs, healthcare, hotels, stations) and is missing for other places. No
   `language=` parameter: it would override the user's own choice in MapComplete.
3. `panoramax:0`…`panoramax:3` in the geocoder's extra tags (**done**; they arrive with the
   next import). The Photon dumps keep every tag. In the Belgian dump 476 objects have
   numbered keys (3,500 the plain one; 23 only numbered ones); `panoramax:0` is the most
   common (474), then `:1` (160), `:2` (64), `:3` (31). Netherlands: 866 plain, 58 `:0`.
   The clients send all of them joined in the `panoramax` parameter; the service shows at
   most 3. **`brand:wikidata` not indexed**: its use would be spotting a branch whose
   `wikidata` is the chain's item (its logo, other branches' photos), but that happens
   5 times in Belgium and 18 times in the Netherlands among 108,000 objects with a
   `wikidata` tag, while the tag sits on every chain store. For those few, the service
   uses the files that depict an item only when the item's coordinates (P625) are within
   5 km of the place: of 27 chain items 25 have none (Rossmann, Kruidvat), REWE and
   Carrefour have their head office's; all 148 sample places with an item are within 176 m
   of its coordinates. A REWE near REWE's head office still passes.
4. Photos found by name nearby are labelled on the card ("Taken nearby", web and Android):
   about one in seven of them is wrong or doubtful, and the label says they aren't linked to
   the place. The "Add a photo" link says (as its tooltip, on the web) that the photo shows
   after the next update of the map data: the `panoramax` tag reaches the card through the
   search index.
5. Not now: Mapillary (registration, terms), the new searches for list thumbnails (cost, coverage).
