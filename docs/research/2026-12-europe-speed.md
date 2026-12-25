# Did the app get slower with 48 countries? (25 December 2026)

Between 22 and 25 December the map went from seven countries to 48, public transport to 23, and search and
routing got new code. This page has the numbers from before and after, and today's as a baseline for the next country.
How to repeat them: [development.md](../development.md#what-do-users-wait-for).

- **Before:** the images of 60fad45b1, live until 23 December. **Now:** c8b22c9c0, live on 25 December.
- Old and new code were asked in turns on the same data on a desktop PC that other work kept busy (load 15 to 75). So the
  direction of a difference is certain, its exact size isn't. Rows marked ᶠ use the fastest of 5 to 12 tries.

## Old and new code on the same data

Milliseconds, middle / slowest 5 % (the slowest one with fewer than 20 questions).

| What | Before | Now | Why |
| --- | --- | --- | --- |
| Search, each letter (index of seven countries) | 3.6 / 8.1 | 1.8 / 3.5 | #803 |
| Search, address | 2.4 / 7.9 | 1.2 / 3.9 | #803 |
| Search, mistyped address (index of 48) | 24 / 58 (just before #840) | 57 / 115 | #840 finds 86 % of them in the first five instead of 0.3 %. Fixed by #967: [below](#on-the-live-server) |
| Search, disk reads for a new address with nothing in memory (seven countries → 48) | 91 | 178 | the bigger index and the new code |
| Car, bike and walk in a city | 22, 24, 7 | 21, 23, 7 | |
| Car, 80–150 km | 396 / 592 | 171 / 236 | |
| Car, 550–580 km, no alternative found ᶠ (two routes) | 549, 337 | 268, 93 | lower bounds (ADR 0023) |
| Car, 650–1,000 km, with alternatives ᶠ (four routes) | 374, 466, 489, 647 | 553, 523, 588, 906 | #843 searches the best route apart from the alternatives. The last one, Groningen–Lugano, is also 7 min longer with the lower bounds (691 instead of 684): the PC's graph lacks the customs fix that the server's has |
| Departure board | 2.7 | 2.2 | |
| Trips between cities, over 400 km ᶠ (three) | 1,502, 763, 658 | 1,517, 1,820, 1,715 | longer walks (#786) and missed changes (#800), searched one after the other |
| Trips across a border ᶠ (three) | 1,148, 233, 632 | 2,036, 472, 1,010 | the same |
| The same six trips, today's MOTIS with the old service ᶠ | | 315, 569, 359, 659, 58, 198 | MOTIS itself got faster |

More data on the same code (one GitHub runner, seven countries → all): routes 0 to 15 % slower in the middle and up to
35 % in the slowest 5 % for 150 to 600 km.

**The web app** itself is about as fast as before. CI's "Web speed" job ([10 rounds](https://github.com/JannikHerter/openwebmap/actions/runs/51752856167))
says "same" for all it measures. `speed`, which counts the work of a simulated phone, says: the search box is there 20 %
sooner (885 → 707 ms), and the card of a search result 11 to 14 % later (135 → 155 ms). The map at that result was 12 % later in one
run and 3.5 % in the next, which counts as the same.
**Android**'s host benchmarks of `core/` are the same but for one navigation step (0.68 → 0.77 ms) and search suggestions (0.085 → 0.097 ms).
Sizes: the web app's first load has 596 → 601 kB of JavaScript, all of it 1,236 → 1,343 kB, the debug APK 87.8 → 86.3 MB.
Map tiles are smaller in cities (zoom 14: 71 → 63 kB unpacked) and larger far out (zoom 4: 44 → 81 kB, terrain 46 → 170 kB), where more countries are in them.

### The limits per client

Since #912 the gateway asks a small container before each route, search and tile
([ADR 0030](../decisions/0030-limits-per-client.md)). Measured with `waits.ts --fastest` through three gateways on the same index and
tiles: the gateway's settings before #912, after it, and after it with the container left out.

- One tile: 1.9 → 2.2 ms. A search: about +0.2 ms. Nobody notices either.
- 30 tiles at once, as a map view asks: 21 → 23 ms in the middle, on a very busy machine (load 60), so the size is uncertain.
- Leaving the container out saves nothing: the time goes into the gateway's extra step, not into the container.

## On the live server

The baseline before Türkiye: 22fffe7d4, 25 December, 10:30 to 10:57, 665 questions in three rounds from a PC in Germany, with the
internet between. Milliseconds: the first round, then the middle and slowest 5 % of the later ones.

| Question | Number | First | Later: middle | Slowest 5 % |
| --- | --- | --- | --- | --- |
| each letter ¹ | 102 | 121 | 121 | 933 |
| address ¹ | 20 | 39 | 1155 | 2846 |
| address, mistyped ¹ | 15 | 60 | 2630 | 11558 |
| place, near ¹ | 10 | 35 | 612 | 1841 |
| place, far ¹ | 10 | 43 | 1411 | 2344 |
| place, mistyped ¹ | 8 | 52 | 786 | 5619 |
| other language or script ¹ | 8 | 37 | 326 | 715 |
| category or chain ¹ | 8 | 35 | 305 | 724 |
| nothing found ¹ | 4 | 34 | 152 | 348 |
| what is here ¹ | 36 | 62 | 84 | 714 |
| car, in a city | 36 | 124 | 78 | 149 |
| bike, in a city | 36 | 156 | 117 | 248 |
| walk | 36 | 68 | 67 | 115 |
| departures | 36 | 43 | 49 | 90 |
| weather | 36 | 118 | 63 | 90 |
| air quality | 36 | 32 | 32 | 53 |
| charging | 36 | 38 | 40 | 120 |
| fuel prices | 36 | 39 | 42 | 63 |
| traffic reports | 36 | 36 | 41 | 165 |
| traffic speeds | 36 | 37 | 39 | 158 |
| car, 80–150 km | 8 | 289 | 130 | 1545 |
| car, 400–700 km | 8 | 711 | 346 | 943 |
| car, over 900 km | 7 | 2570 | 1837 | 3123 |
| car, with stops | 4 | 493 | 404 | 705 |
| bike, 60–250 km | 5 | 1189 | 1173 | 1384 |
| trip, city | 12 | 1020 | 894 | 1451 |
| trip, “Later” | 21 | 1837 | 1571 | 3547 |
| trip, 80–300 km | 6 | 1674 | 1348 | 1790 |
| trip, over 400 km | 4 | 3465 | 2880 | 3485 |
| trip, across a border | 6 | 2302 | 2015 | 3673 |
| map tile | 24 | 60 | 56 | 63 |

¹ The index fell out of memory during the run ([below](#the-index-falls-out-of-memory)). The same 83 searches had been asked twice just before it, so their first
round shows search from memory. The letters and "what is here" weren't, so theirs doesn't.

The questions were corrected after this run (150 m instead of 300 m and today's board for departures, all charging sources, traffic as
the map asks for it, the height profile of long bike rides, border crossings of all routes, Wien–Bratislava instead of Gdańsk–Warszawa,
categories by their tags). So don't compare those rows with a later run.

### The index falls out of memory

Asked on the server itself, 83 searches, milliseconds:

| When | Middle | Slowest 5 % | Slowest |
| --- | --- | --- | --- |
| while a job read the whole index | 255 | 1,921 | 6,592 |
| known questions, after 26 quiet minutes | 9 | 160 | 389 |
| addresses nobody had asked | 95 | 396 | 809 |
| known questions with #967 | 7 | 41 | 95 |

It also happens without such a job. In the baseline above known addresses took 31 to 74 ms in the first round and 0.2 to 5 s in the
second, a mistyped one 21 s: probably the routes, trips and tiles asked in between had pushed the index out. The geocoder then had 332 MB of
its files in memory, all of them on the kernel's "inactive" list, 0 on the "active" one (Valhalla: 1,907 of 2,920 MB active).

The likely reason is `MADV_RANDOM`, which the geocoder sets on its index so that the kernel doesn't read around every page. Linux 6.12
[ignores uses through such a mapping](https://github.com/torvalds/linux/blob/v6.12/include/linux/mm_inline.h) (`vma_has_recency`) when it looks
for memory to free, so these pages look unused and go first. The setting is from 26 November; the bigger index and routes across 48
countries make the memory short more often.

## Not measured

- Old against new **place cards, weather, charging, fuel and traffic**: a second service would ask the public feeds twice. The live times are above.
- **Android on a phone**: start, frame times, memory, search and routes without a network.
- **Frame times** in the browser: they need a quiet machine.
- **Many users at once** after these changes: see the load tests in [2026-12-europe-one-box.md](2026-12-europe-one-box.md).
- Trips on the PC ran without live delays and shared vehicles.
