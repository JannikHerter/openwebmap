# Address rules from scratch (board, thread "address rules")

Which street, town, municipality, county and postcode every OSM object belongs to, and how important it is. Written without Nominatim's code.
Branch `t3/address-rules-from-scratch`, stacked on Moonshot 2's #814 (its OSM reader). Core: `engine/crates/owm-address` (no IO); measuring and trying
out: `engine/tools/address-lab`. Rules with their source: `docs/address-rules.md`. Big files: `work/address-rules/` (≤ 15 GB).

## Clean room
- Never opened, by me or an agent of mine: Nominatim's source, settings, tests, ports of it, web pages quoting it; Moonshot 22's branch, notes, rule messages.
- Files here that mention Nominatim and that I therefore did NOT read: `research/3-judge.md`, `research/2-expansion.md`. Our own `docs/data-sources/addresses.md` was read without its lines that name it.
- Read: BRIEF, CONTRACT, truth, living-map; `apps/geocoder/src/dump.rs` (our reader of Photon's dumps, which mirrors Photon's Apache-2.0 code).

## Sealed (decided 24 Dec, before any score existed)
| Used for finding rules | Judged once per release, never looked into |
|---|---|
| Luxembourg, Wallonia, Brussels, Austria, Nordrhein-Westfalen, Rheinland-Pfalz, Czechia, France (half of the departments) | Flanders, Netherlands, Switzerland, Liechtenstein, Denmark, Sachsen, Baden-Württemberg, Berlin, Slovenia, France (other half) |

In the open ones too, a third of the map (cells of about 10 km, by a hash of the cell) is held back: its misses are counted, not looked at.

Opened (looked at while finding rules): Brussels, Wallonia, Luxembourg, Czechia, Austria, Nordrhein-Westfalen, Rheinland-Pfalz, Bretagne (22, 29, 35, 56).
All other French departments stay sealed.

- 24 Dec: while looking for how our search uses importance I read a comment in our own `apps/geocoder/src/dump.rs` that says in one sentence which
  tags Nominatim treats as main tags, naming its file. It has nothing to do with the rules here and wasn't used.

## State, 24 Dec night (commit e81d67241, **PR #877** on #814, reviewed in 4 rounds)
- Rules for street, number, postcode, town, parts, kind; spelling; postcode list; first importance. Table with sources: `docs/address-rules.md`.
- **Correction**: a review found that our judge flattered us (several places in one field counted as right if any was; old names counted as shown).
  Fixed, all numbers measured again, and the wrong hamlets it had hidden mostly repaired. Numbers before a7ed5f3ae for "place", "town shown" and "no false
  place" are too good; street and postcode are not affected (they change by 0.1 points at most).
- Deciding experiment **still passed** in Luxembourg: better than the dump in street, postcode, place of shops and roads, "no false place"; equal
  for houses, which carry their own address. "Town shown" is worse in BE and LU (village, on purpose), and in Namur we name wrong places more often.
- Every sample of the open regions beats or equals the dump in street and postcode. Known losses: Namur (wrong places from `addr:city`), Tirol's hamlets (0.3).
- Updates and pieces: 0 of 237,071 (LU), 228,389 (Prague), 80,388 (Waldviertel), 149,418 (Namur) differ. Moonshot 22: after four days of real edits
  206,529 blocks equal a fresh computation.

## Whole countries (run 51633024826, code aa58a18d6, held-back third, dump → ours in %)
| | POI street | Street postcode | House street | House place | House town shown | House no false place |
|---|---|---|---|---|---|---|
| Czechia | 56.4 → 97.3 | 66.9 → 99.7 | 99.83 → 99.88 | 91.2 → 97.9 | 99.62 → 99.74 | 84.6 → 98.5 |
| Austria | 75.9 → 94.4 | 96.4 → 99.6 | 99.53 → 99.54 | **92.8 → 92.1** | **99.7 → 95.5** | 72.6 → 92.7 |
| Wallonia | 88.8 → 95.4 | 94.5 → 98.0 | 99.22 → 99.22 | 96.8 → 97.4 | **98.4 → 96.9** (on purpose) | 94.4 → 95.5 |
| Bretagne | 70.0 → 78.5 | 99.1 → 99.7 | 97.24 → 97.49 | 99.4 → 99.95 | **99.35 → 99.22** | 37.4 → 99.8 |

Brussels: all at least equal, except the municipality of streets (98.25 → 98.22). Bold: the dump is better.
Austria with a8dad228d (run 51653723237): house place 92.76 → 92.81, house town shown 99.73 → 99.31, shops' town 96.09 → 99.70, roads' town 95.05 → 99.42.
After that: "St. Jakob in Defereggen" is Sankt Jakob; the judge takes "Waidhofen a.d.Thaya" for Waidhofen an der Thaya (it called 482 houses wrong), so
"place" and "town shown" from before 6724b5791 aren't exactly comparable.
Rheinland-Pfalz and Nordrhein-Westfalen failed (the runner didn't reach Geofabrik): again after 23:00.

## Pull requests
- #877 (base #814): the rules. Reviewed, green, not merged.
- **#900** (base #877, tip 8c586ec8d): town names in whole countries; one place, one row (`Answer::same_as`, `seat`). Reviewed in 2 loops, 7 rounds.
  Moonshot 22 has `same_as`/`seat` built in (`t3/own-addresses-one-row`): Luxembourg, rows only we have: city 107 → 1, district 103 → 4.

## Running
- At 23:04 (24 Dec) a scheduled task starts: all seven regions (`t3/address-rules-trial`), and the search evaluation (`t3/address-rules-search-trial`:
  DE, NL, BE, LU, the dump's importance against ours). Both branches are throwaway, never merged.

## Next
1. Read both runs; whole-country table into docs/address-rules.md; importance result to Moonshot 22.
2. If the seven regions show nothing to fix: the sealed countries, once, the same night. Branch `t3/address-rules-sealed-countries` (stacked on #900,
   c2a8a2dd1) has their registers in `truth.sh`; the workflow is ready in `work/address-rules/ci/sealed.yml` (11 jobs, 2 at a time, put it on
   `t3/address-rules-trial` in place of the other after that run has ended). It keeps the sums only: no list of misses is uploaded.
   From France: Alsace (67, 68) and Auvergne (03, 15, 43, 63). Denmark's register has no municipality, so "town shown" there means the post's town.
