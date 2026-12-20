# Ratings and reviews on place cards (2026-12-06)

Google Maps shows the Rijksmuseum as 4.7 from 117,893 reviews, with topic chips and an AI
summary, and every place in a result list has a rating to sort by. OpenWebMap showed "Write
the first open review" on both test places. This note measures what open data can give, and
records what we built ([places.md](../data-sources/places.md#reviews)).

**Short answer:** Google's review volume can't be matched with open data, not this year and
probably not ever. No open source has more than a few thousand first-hand ratings for the
whole region, and the only real lever is our own users writing them. What we can do is show
every open rating that exists (we missed some), keep machine-written ones out, make rating a
one-tap thing at the moment people have an opinion (arrival), and show the few official
quality signals there are (hotel classification).

## Mangrove coverage, measured

Source: Mangrove's daily dump (`GET https://api.mangrove.reviews/dump`, 67 MB JSON, one
download) on 2026-12-06, and the `bbox` query the service now uses (7,083 reviews in 8 pages).

| | Reviews |
|---|---|
| Mangrove, worldwide | 28,618 reviews (30,367 records with edits, deletions, claims) |
| `geo:` subjects in our bounding box | 7,083 (about 6,300 inside DE/NL/BE/LU) |
| … written by the "Review Summarizer" bot (`is_generated`, all in Brussels) | 917 |
| … imported from the authors' own Google Maps reviews (`original_url` on google.com) | 2,589 |
| … from lib.reviews (CC BY-SA 4.0) | 181 |
| distinct places (name + about 100 m) | 6,866; 97 % of them have exactly one review |
| signed in 2026 | 3,474 (growing: CoMaps, mangrove.reviews and others write now) |

Sampled against what people look at: 1,460 restaurants, cafés, bars, museums, hotels and
bakeries from our search index around the centres of ten cities (Berlin, Hamburg, Munich,
Cologne, Leipzig, Amsterdam, Utrecht, Brussels, Antwerp, Luxembourg) were matched against the
dump with our rules (OSM id, or name and 150 m):

| Category | Places | With any review | Without bot reviews |
|---|---|---|---|
| restaurant | 273 | 4 | 3 |
| café | 326 | 7 | 5 |
| bar | 296 | 2 | 2 |
| museum | 203 | 9 (11 with the town rule) | 9 |
| hotel | 303 | 4 | 2 |
| bakery | 59 | 1 | 1 |
| **total** | 1,460 | 27 (1.8 %) | 22 (1.5 %) |

So about one in 70 central places has a single open review. A "4.7 from 117,893" is out of
reach; "★ 5 (1)" is what open data gives for the few places it covers. Scripts and raw output:
`data/ratings-research/` in the worktree (git-ignored).

Two things we got wrong before:

- **Missed reviews.** Mangrove's Rijksmuseum review is filed as "Rijksmuseum Amsterdam"; our
  name rule rejected it. Reviews often add the town; the service now accepts the place's
  name with its town before or after it (only the town from the search, not any word:
  "Rijksmuseum Shop" stays out).
- **Bot reviews counted.** 917 of the region's reviews are summaries written by a program
  (`metadata.is_generated`, nickname "Review Summarizer"), with no source given; the wording
  reads like a summary of reviews on a commercial platform. They aren't a visit and may be
  derived from data we may not use. They are left out now (they were the open item in
  docs/reviews/score-history.md). Reviews marked `is_affiliated` (by the owner or staff)
  are still shown but don't count towards the average.

## Berlin follow-up (2026-12-20)

Replayed 134 [Mangrove records](https://api.mangrove.reviews/reviews?bbox=13.32,52.49,13.41,52.55&limit=1000)
through the places service with English search results. Two places that showed no ratings
had one each in the existing mirror. Web and Android use the same matching rules for
cards and nearby lists.

- Berlin Zoo at Hardenbergplatz 8 (`way/9393789`) has one first-hand rating about 70 m
  from the pin under “Zoologischer Garten Berlin”. Neither “Berlin Zoo” nor “Zoo Berlin”
  matches it. The full title is already in the place's OSM `wikipedia` tag.
- Hamburger Bahnhof's museum (`node/1860480265`) has a German-language subject and a
  [versioned OSM id](https://mangrove.reviews/standard) ending in `/14`. The daily dump had
  1,736 geo records with versioned ids in the regional box. Many already matched by name.
- Brandenburg Gate (`way/518071791`) still has none. The daily dump had no review of the
  gate by id or name. Nearby reviews include a walking tour and the Bundestag. Widening
  the radius would risk crediting the wrong place.

I also checked the [lib.reviews dump](https://lib.reviews/static/downloads/dumps) of
2026-12-19 for the German and English names and OSM and Wikidata ids of the zoo and gate.
The only hits were a hotel's directions mentioning the Zoologischer Garten train station.

## Other open sources

| Source | What | Licence | Coverage here | Verdict |
|---|---|---|---|---|
| OSM `stars` | official hotel classification (Hotelstars Union) | ODbL | 6,463 of 29,224 hotels (22 %) | **used** on cards and lists ("4 stars superior"). Not a visitor rating |
| OSM `award:michelin` | Michelin stars | ODbL (the selection is Michelin's) | 95 restaurants | not worth it; stale quickly |
| Wikidata `award received` → Michelin star | | CC0 | 408 items (mostly NL/BE) | same |
| Wikidata visitors per year (P1174) | popularity of museums and sights | CC0 | about 290 items | possible ranking signal for sights, not a rating |
| Wikivoyage listings | editors' picks (See/Eat/Drink/Sleep), price range | CC BY-SA 4.0 | towns with articles | a "recommended by Wikivoyage" badge is possible; we already fetch the article. Follow-up |
| lib.reviews | open reviews | CC BY-SA 4.0 | 181, already imported into Mangrove | nothing extra |
| Belgian Food Hygiene Rating (FAVV-AFSCA, Nov 2025) | inspection smileys | site terms: non-commercial reuse only | all of BE | **can't use** under the terms; no export |
| NVWA inspection results (NL) | hygiene inspections of restaurants | nvwa.nl content is CC0, but the data.overheid.nl entry is a placeholder since 2022 | all of NL | no data file. An export was asked for (December 2026); a Woo request if not |
| Topf Secret (DE, foodwatch + FragDenStaat) | hygiene reports people requested under the VIG | per document; no API or bulk licence | patchy | no |
| atproto review apps (e.g. fooodz), Mapky (Pubky, OSM-referenced) | place reviews on other networks | per app | tiny | watch; Mangrove itself links atproto identities (`did:plc`) now |
| Mangrove's Fediverse bridge (social.mangrove.reviews) | posts each review to ActivityPub | Apache-2.0 code | outbound only | no new reviews from it |

Google, Tripadvisor, Yelp, Foursquare and other commercial platforms are out (terms, no
open licence); so is scraping.

## Growing Mangrove

What works for open review networks (CoMaps, OsmAnd's reviews, OpenStreetMap notes) is asking
at the right moment and making it one tap:

1. **Ask after arrival (built).** When navigation reaches a place of OSM, the arrival
   banner asks "How was …?" with five stars. A tap picks the stars; publishing is a second
   tap under the notice that it's public (CC BY 4.0, can't be fully taken back). It isn't asked
   again for a place this device rated, and "Don't ask after trips" turns it off for good
   (both in `localStorage` only). The review carries the standard's
   `is_personal_experience: true`.
2. **One-tap stars on the card (built).** The empty state is five stars instead of a link;
   a tap opens the form with that rating chosen.
3. **Ratings in result lists (built).** Lists show "★ 4.2 (3)" where there are reviews, so
   people see that ratings exist and come from users like them.
4. **Not built, worth considering:** a "places you went" list on the device (from finished
   trips) to rate later; a Wikivoyage "recommended"
   badge; importing more open review sets into Mangrove (it has an import tool) rather than
   into our own store.

Keeping spam out without accounts:

- What we have: the service checks every review (signature, region, age, size), allows 10
  per client and hour and 500 a day overall, and requires JSON from our own pages.
- Mangrove computes a credibility per reviewer (0 to 1, from reviews of reviews) and exposes
  `min_credibility` and per-subject `quality`. Using it would hide new reviewers, who all
  start at 0.5, so we don't filter on it yet.
- A rating after arrival is a stronger signal than one from the card, but it isn't proof:
  the position is the device's own claim. Anything verifiable (a server-signed "was there"
  token) would mean the server learns where people go, which conflicts with ADR 0005 and
  the no-tracking rule. We don't do it.
- Proof of work or Privacy Pass tokens on submit would slow down a flood from one machine.
  Not needed at today's volume.

## The service change

The places service used to search Mangrove by name for each opened card. It now keeps the
region's reviews in memory (`ReviewMirror`): all of them at start and once a day (8 requests
of about 2 MB with `bbox=2.3,47.1,15.3,55.2`), new ones every 10 minutes (`gt_iat`), and a
review written through us at once. Cards and the new `POST /v1/reviews/summary` (lists, up
to 50 places) are answered from it; while it isn't loaded, cards fall back to the old search
and lists get nothing. That's fewer requests to Mangrove than before at any traffic, and it
made list ratings possible. `PLACES_REVIEWS_MIRROR=0` turns it off.

## Reviews imported from Google

2,589 of the region's Mangrove reviews were imported by their authors from their own Google
Maps accounts (Mangrove's import of one's own reviews, `original_url` on google.com); the
Rijksmuseum's one review is one of them. They are the authors' own texts, which they publish
under CC BY 4.0 themselves, not data we take from Google, so they are shown like any other
review (decided December 2026). Leaving them out would be one more rule in `selectReviews`.

## Android

The service changes (mirror, bot filter, affiliated reviews out of the average) reach the
Android app without an update. The app has the rest too (`core/api/Reviews.kt`,
`ui/PlaceCardUi.kt`): the town in the lookup, the arrival question on the navigation banner
of the phone (not on Android Auto's screen: that is for driving), one-tap stars on the card,
and "★ 4.2 (3)" and hotel stars in the nearby lists. Rated places and "don't ask" are kept in
the app's own preferences.
