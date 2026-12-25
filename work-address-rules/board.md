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

## Whole countries (runs 51674670056 and 51697640083, night to 25 Dec, held-back third)
Table and text: docs/address-rules.md, "Whole countries and states" (branch t3/address-rules-sealed-countries). The dump is better in 6 of 93 numbers:
town shown in Wallonia (3, on purpose) and for Austria's houses (99.73 → 99.35), Brussels: municipality of roads (98.25 → 98.22), street of houses (< 0.01).

Importance in the search (run 51683788053): landmarks 86.3 → 88.4 %; other questions a tie (87 won, 80 lost). Sent to Moonshot 22.

## Pull requests, in merge order (none merged)
t3/engine-foundation, #814, #877 rules, #900 town names and one row per place, #909 moved borders, #924 postcode areas, #926 long rivers. All green and
reviewed. Then `t3/address-rules-sealed-countries` (874f6d6be: registers of the sealed countries, the table): no pull request until the run below is read.

## Running
Run 51702600135 on t3/address-rules-trial (3fbb4f1f0 = 874f6d6be + the workflow), started 25 Dec 02:34: the **sealed countries, once**, 11 jobs, 2 at a time.
Sums only. A job that failed for a technical reason may be repeated ("rerun failed jobs"), the measurement of a region that has a score may not.
The maps are of 19 Dec; Geofabrik keeps about 7 days. If they are gone: one later day for the regions still missing, and say so.

## Next
1. Read the sums, put them into docs/address-rules.md, open the pull request on #926. Rules aren't changed after it because of single misses there.
2. Numbers along `addr:interpolation` (238 lines in Belgium, 2,033 numbers only the import has).
3. Geocoder eval with our addresses; Moonshot 11's register questions; similarity check by somebody who may read both sides.
4. Delete throwaway branches: t3/address-rules-trial, -trial-ready, -search-trial, -search-ready, -moves-trial, -hide (scores first into a durable place).
