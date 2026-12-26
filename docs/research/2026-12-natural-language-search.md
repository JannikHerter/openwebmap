# Natural-language search (2026-12-06)

Google Maps understands "pizza near me", "cafe open now" or "cheap Italian restaurant": a
list of nearby places of that kind, filtered. OpenWebMap answered "pizza near me" with
nothing at all, and "cafe open now" with the villages Owen and Oben (side-by-side test,
`data/gmaps-parity/findings.md` of the main checkout). Single category words already worked
("Apotheke" → "Pharmacies · Nearby", `matchCategory` in `ui/categories.ts`), and the nearby
list had an "Open now" chip.

## What other open map apps do

| App | How | Modifiers ("open now", "vegan", "near me") |
|---|---|---|
| **iD tagging schema** (ISC) | presets with `terms` and `aliases` per language (`dist/translations/<lang>.json`); `amenity/restaurant/pizza` = `amenity=restaurant` + `cuisine=pizza`, aliases "Pizzeria" | none: it is an editor's preset list |
| **Organic Maps / CoMaps** `data/categories.txt` (Apache-2.0) | OSM type → synonyms per language; a digit before a synonym sets the prefix length for autocomplete; an exact match switches to category search around the view | none; "pizza" only as a synonym of `shop-fast_food` (de "Pizzeria"), no cuisine types, no diet or wheelchair words |
| **OsmAnd** (`poi_types.xml`, phrases in the app; GPLv3) | POI types and `poi_additional` values (cuisine, wheelchair …) with translated phrases | filters in the POI search UI, not parsed from the query |
| **Nominatim special phrases** (OSM wiki, CC BY-SA 2.0) | "Apotheke in der Nähe von", "Bar in" → `amenity=pharmacy` with operator `near`/`in` | `in`/`near` only |
| **Photon** | no query understanding; `osm_tag` filters for clients | — |
| Google "Ask Maps", Apple | LLM / proprietary ranking with price levels, ratings, busyness | (proprietary data) |

No open app parses modifiers out of the query. The pieces exist though: category words
(ours, iD, Organic Maps), Nominatim's in/near operators, and the OSM tags behind each modifier
are in our search index already (`EXTRA_TAGS` in `scripts/data/import-geocoder.sh`:
`opening_hours`, `cuisine`, `diet:*`, `outdoor_seating`, `wheelchair`, `takeaway`,
`delivery`, `internet_access`, `payment:*`).

How much data is there? The 50 nearest restaurants and fast-food places around Köln Dom
(local index, 2026-12-06): `cuisine` 78 %, `opening_hours` 72 %, `outdoor_seating` 68 %,
`wheelchair` 62 %, `takeaway` 38 %, `diet:vegan` 30 %.

## Options

1. **Rule-based query understanding in the client** (chosen). Word lists for categories,
   cuisines, modifiers, "near me" and location prepositions in EN/DE/NL/FR; longest phrase
   first; the query is understood only if every word is, otherwise it is a normal search.
   ~4.5 KB gzipped in the web bundle, no request, works offline, the same in the Android
   app. Can't understand free phrasing ("somewhere quiet to work with a laptop").
2. **iD presets wholesale.** More category words (hundreds of presets × 4 languages), but
   ~100 KB+ and full of editor words ("deep dish", "table", "drive-in") that would turn names
   into categories. Better to borrow terms from them by hand (ISC allows it), as was done for
   the categories.
3. **A small self-hosted open-weights LLM** that only emits a JSON filter (category, cuisine,
   tag filters, location), e.g. a 0.5–1.5 B model with grammar-constrained output (llama.cpp).
   Understands free phrasing and typos. Costs: 1–2 GB RAM and 100–500 ms CPU per query on the
   16 GB box that already runs everything (`docs/research/2026-11-cost-reduction.md`), a
   request per keystroke or only on Enter, no offline use, nondeterministic answers that need
   their own eval. Only worth it for the long tail, as a fallback behind option 1 on Enter.
4. **Geocoder-side parsing** (in `apps/geocoder`): one place for web and Android, but the
   Android offline search would need it ported again, and every query pays for it.

## What was built

- `apps/web/src/search/intent.ts`: `parseQuery(query)` → `{ intent?, searchText }`. An intent
  has `categories` (one, or several: "Bäckerei oder Café"), `cuisine` (21: pizza, italian,
  kebab, sushi …), `filters` (open, allDay, vegan, vegetarian, glutenFree, outdoor,
  wheelchair, takeaway, delivery, wifi, cards), `nearMe`, `location` ("in Köln", "bij het
  station", "près de la gare") and `notes` for words OpenStreetMap can't answer: **price**
  ("cheap", "günstig", "goedkoop", "pas cher": no usable price data in OSM), **rating**
  ("best": Mangrove reviews are too sparse) and **duty** ("Notdienst", "van dienst", "de
  garde": emergency rosters aren't open data; we show pharmacies open now and say so). A
  cuisine or a diet word alone means restaurants; "Notdienst" alone a pharmacy.
  Without an intent, `searchText` drops a trailing "near me" / "open now" from the name
  search ("Ikea in der Nähe" → "Ikea", "Starbucks near me" → "Starbucks").
- Guards against turning names into categories: every word must be understood ("Pizza Hut",
  "Café de Paris", "Frans Hals Museum" stay name searches); prepositions that start many
  names are not location words ("Hotel am Dom", "Café im Park"); a location only after a
  category; while typing, a begun word counts from 3 letters (5 for a category: "Metz").
  When the query names a location, the name search still gets the whole query: it may be a
  name ("Café am Markt").
- Search box (`PlaceInput`): the intent is the first option, e.g. "Pizza — Restaurants ·
  Open now · Near Köln"; "near me" asks for the position (falls back to the map), "in Köln"
  looks Köln up first. Nearby panel: the search's cuisine and filters are chips that can be
  switched off, the notes are shown above the list.
- Geocoder: `osm_extra=key:v1,v2|key2:v3` on `/reverse`, our only addition to Photon's API
  (docs/architecture.md). It checks the stored extra tags, so no index rebuild. Without it the
  50 nearest restaurants were filtered down: **3 pizza places** around Köln Dom; with it the
  50 nearest pizza places, **27 within 1 km**. 2–23 ms per lookup, 130 ms for 20 km around
  Berlin (cold). The Android app's offline index (`OfflineGeocoder`) knows the parameter too.
  The client filters what comes back the same way, so a server without the parameter still
  gives correct, if fewer, results.
- A cuisine also asks the name search for its word near the centre (`q=pizza` with the
  category's `osm_tag`s): places named for it but without a `cuisine` tag ("Pizzeria Roma"),
  and the only way to find pizza places in dense areas while a server lacks `osm_extra` (in
  central Berlin none of the 50 nearest restaurants was one).
- Android: `core/model/QueryIntent.kt` (word lists generated from the web file into
  `QueryIntentWords.kt`), the search row, `AppViewModel.openIntent`, the chips and notes in
  the nearby panel, strings in four languages.
- Eval set: `apps/web/src/search/intent-cases.json`, 107 queries in four languages with the
  expected intent, incl. names that must stay names and known gaps (marked `gap`). Both the
  web test and the Android `QueryIntentTest` run it.

## Gaps and next steps

- ~~No ice cream, playground … categories~~: since 2026-12-25 some 245 more kinds, from one generated table
  for both apps ([below](#more-kinds-of-place-2026-12-25)).
- ~~"pizza Köln"~~ without a preposition: understood when the rest is a town.
- **Places without a name** aren't in the search index (`place()` in `apps/geocoder/src/build.rs`), and most
  playgrounds and toilets have none. Share with a name in OSM: playgrounds 9 %, drinking water 9 %,
  recycling 7 %, defibrillators 10 %, toilets 5 %. Asking for these kinds works, but the lists are short.
- **"near me" and "open now"** are understood in English, German, Dutch and French only.
- **Opening hours at other times** ("open late", "open Sunday") need an opening-hours
  question at a time other than now.
- Free phrasing → the LLM fallback (option 3), measured against this eval set first.

## More kinds of place (2026-12-25)

The apps knew 19 kinds in four languages. iD's schema has the names of all of them in every
language we have, but option 2's worry holds: taken wholesale, its words turn names into
kinds. What makes it work:

- **A list of kinds picked by hand** (`scripts/data/place-kinds-list.ts`): what somebody looks for, with
  places in the index. No bench, vending machine or information board.
- **Names and aliases only**, not the schema's `terms`. Our own words fill the gaps.
- **The categories' words come first.** The table is only asked about what they don't know, so
  nothing understood before changes.
- **The app's language first.** Words of the other twelve count too (someone in Poland types "apteka"
  into an English app), except those under four letters or that are also a town's name.
  Tried with the 18,215 European towns over 5,000 people in GeoNames: 7 to 16 of them, depending on the
  language, are taken for a kind, nearly all of them real words of that language ("Strand").
- **Town and kind side by side** ("Köln Apotheke") is only a guess until the geocoder says that Köln is
  a town and has no place with that very name. A kind a town has one of ("Flughafen Köln",
  "Zoo Berlin") stays a name.

Size: 46 kB (Brotli) in a chunk that loads with the first use of the search field.
