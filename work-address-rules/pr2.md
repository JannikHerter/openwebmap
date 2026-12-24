Our address rules (#877) were measured on samples. On whole countries they had a weakness: in Austria the town on the card was right for 95.5 % of the houses, in Photon's dump for 99.7 %. People write "Rennweg", the municipality is "Rennweg am Katschberg". And the importer (moonshot 22) found every town twice in the search, once as a point and once as a border.

Both are fixed here:

- **The town is what shows the written name**, and where the municipality is the town, "Rennweg", "Rennweg am Katschberg" and "Praha 4" mean the municipality. "Davos Wiesen" stays a village of its own.
- **One place, one row.** An answer can now say `same_as` (this is the same place as that border) and, for a border, `seat` (this is the settlement it is the border of). Only the name itself counts: Vienna is "Wiedeń" in Polish, and Wieden is its 4th district.
- **A place lies only in larger places.** Esch-sur-Alzette isn't in its own quarter.

Nothing uses these rules yet. Every rule has its source and its evidence in `docs/address-rules.md`; none comes from Nominatim's code.

## Verification

All of Austria against its official register, only the third of the map that nobody looked at while finding rules, percent right:

| | Photon's dump | #877 | this |
|---|---|---|---|
| house, town shown | 99.73 | 95.51 | **99.31** |
| house, right village or district | 92.76 | 92.09 | **92.81** |
| house, no wrong place named | 72.56 | 92.74 | **92.50** |
| shop, town shown | 96.09 | 95.60 | **99.70** |
| shop, street | 75.87 | 94.35 | **94.35** |
| road, town shown | 95.05 | 94.86 | **99.42** |

The town shown for houses is still 0.4 points behind. Many of the misses looked at are houses where OSM names another town than the register does. The table was measured before the last two commits; all seven regions are measured again tonight with the final version, and the table in the docs follows then.

- One place: of 781 borders that OSM itself links to a point of the same name, 776 get that point, none another one. In eleven regions every object that gives up its row ends at one that has a row and the same name.
- In pieces as at once: 0 of 970,000 objects differ (Luxembourg, Prague, Vienna, Namur), also after the last change (Luxembourg, Namur).
- 33 tests in `owm-address`, clippy, `pnpm check`.

Tests kept: 4 new ones in `tests/town.rs`, 1 in `names.rs`. Each stands for a mistake that the scores don't show, for example a district that disappears.

Reviewed with review-loop: 7 rounds in two loops with Claude Opus 5.6 High (GPT-6.3 Astra is over its usage limit until 27 December). Verdict: approved. After the approval only its remarks were followed: the lab's judge is stricter for streets again, and three wordings.

Based on #877.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
