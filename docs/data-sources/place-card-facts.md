# Small facts on the place card

Details that OpenStreetMap has about a place and that fit into a word or a line. They come with the
search answer (`EXTRA_TAGS` in `scripts/data/import-geocoder.sh`), so the card asks nobody for them.
Web: `apps/web/src/place/cardFacts.ts`, `attributes.ts`, `PlaceHours.tsx`, `PlaceLocalTime.tsx`.
Android: `core/text/CardFacts.kt`, `OsmLabels.kt`, `ui/CardFactsUi.kt`.

| Fact | Tag | In Europe | Shown |
|---|---|---|---|
| Floor | `level` | 1,616,000 | Beside the kind of place. Not for the ground floor alone (46 % of the values) or more than three floors |
| Kitchen's hours | `opening_hours:kitchen` | 6,000 | A row of its own, when they aren't the house's hours |
| When the hours were checked | `check_date:opening_hours` | 340,000 | Under the hours, as a month: when at most 12 months ago, or 36 and more |
| Dogs | `dog` | 102,000 | With the features: welcome, on a lead, outside only, not allowed |
| Changing table | `changing_table` | 56,000 | With the features, only when there is one (62 % of the values say no) |
| Instagram, Facebook | `contact:instagram`, `contact:facebook` | 200,000 and 313,000 | One row of links |
| Local time | none, from the time zones | | Under the kind of place, only where the clocks differ from the device's |

Counts: Geofabrik's taginfo for Europe, December 2026.

## Why these rules

- **The check date** says most at its ends. In our search dumps (Austria, the Benelux countries,
  Switzerland, a third of Germany) about half of the dates are from the last twelve months and one in
  eight is three years old or older. In between it would be a line that changes nobody's plans.
- **Links to social networks** are for the places without a website: 28 % of those with such a page
  in the same dumps. The link's text is the network's name, so its address must be on that network;
  anything else in the tag is dropped, and so are tracking parameters. The card loads nothing from
  either network: the browser goes there on a tap, without a referrer.
- **`facebook` and `instagram` without `contact:`** (28,000 and 4,000) aren't in the index.

## When they arrive

`level` and `opening_hours:kitchen` have been in the index for long. The others need a search index
built after December 2026, and offline regions cut from it. Until then the apps show nothing in
their place. In a test build of Luxembourg the new tags made the index 0.03 % larger.
