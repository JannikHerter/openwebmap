Our search takes its addresses from Photon's dumps, and those are computed by Nominatim. Its code is GPL-2.0-only and ours AGPL-3.0, so we can't build it in, and a change in OpenStreetMap reaches our search only with the next dump. This is a set of rules of our own, written from scratch, that says for every object in OSM which street, town, municipality, county and postcode it belongs to, and how important it is.

**Nothing uses it yet.** It is a library and the tool that measures it. Stacked on #814, whose reader of OSM data the tool uses.

## The idea

Millions of objects in OSM state their own address. Each is a witness for what lies near it: a shop without an address asks the house it is in, a road asks the houses that name it, and only where nobody said anything do distances decide. So few rules per country are needed.

- `engine/crates/owm-address`: the rules, without any input or output. An answer depends only on what is within a fixed distance, so it can be computed for a piece of the map, and again after an edit, with the same result.
- `engine/tools/address-lab`: scores our answers and the dump's on the same objects against official address registers.
- `docs/address-rules.md`: every rule with its source and its evidence. ADR 0029 has the decision and why.

**Clean room:** no line of Nominatim's code, settings or tests was opened. Sources are OSM's data and wiki, official registers, and experiments.

## Results

Percent right, dump → ours, 24 December 2026, only from the third of each map that nobody looked at while finding rules:

| | Shop, street | Shop, place | House, place | Street, postcode | House, no wrong place named |
|---|---|---|---|---|---|
| Luxembourg | 83.3 → 93.4 | 94.1 → 97.3 | 98.3 → 98.3 | 67.5 → 98.3 | 87.4 → 98.5 |
| Liège | 89.4 → 96.2 | 96.2 → 96.8 | 96.1 → 96.9 | 84.8 → 98.4 | 94.4 → 96.7 |
| Namur | 86.1 → 92.0 | 94.8 → 96.4 | **85.0 → 84.6** | 92.0 → 98.2 | **91.8 → 84.5** |
| Prague | 84.7 → 96.5 | 60.3 → 77.5 | 66.0 → 88.4 | 42.5 → 99.1 | 82.2 → 91.4 |
| Vienna | 92.1 → 94.0 | 98.1 → 99.0 | 97.5 → 99.8 | **99.2 → 99.2** | 91.3 → 99.3 |
| Tirol | 85.3 → 96.2 | 96.8 → 98.5 | **99.3 → 99.0** | 99.5 → 99.5 | 91.9 → 99.0 |
| Finistère | 67.1 → 76.6 | 99.1 → 100 | 99.7 → 100 | 99.8 → 99.8 | 12.1 → 99.9 |

Bold: the dump is better. The full table with these cases explained is in the document.

**Not there yet:** whole countries (running on GitHub), countries that were sealed from the start (Netherlands, Flanders, Switzerland, Denmark, …), and our search on these addresses.

## Verification

- `address-lab pieces`: answers from the whole map at once and from pieces, compared. Luxembourg, Namur, Tirol: 0 of 513,275 objects differ. The thread that builds the import found 0 differences after four days of real edits in Luxembourg.
- Tests kept: 28. 16 of them are the rules, each on a small invented town, with the data in both orders. Five of those were run against the code before a fix and failed there.
- `pnpm check`, `cargo clippy --all-targets`, `cargo fmt --check`.
- No speed or size of any app changes: nothing calls this code.

Reviewed with review-loop: 4 rounds with Claude Opus 5.6 High (GPT-6.3 Astra was not available: its usage limit lasts until 27 December). Verdict: approved. Its most important finding was in the measuring tool, which had counted some wrong places as right. All numbers above are from after that fix. One optional test was declined: the section half of "a written town is the one around it before a namesake" has none of its own. One commit came after the approval, 88ee409e3: logarithms from the `libm` crate (already used by #814), because the system's can differ in the last digit from machine to machine. Its output for 60,000 objects of Luxembourg is byte for byte the one before.

Created with Claude Opus 5.6 in Claude Code (T3 Code).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
