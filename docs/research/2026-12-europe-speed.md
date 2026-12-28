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
| Car, 650–1,000 km, with alternatives ᶠ (four routes) | 374, 466, 489, 647 | 553, 523, 588, 906 | #843 searches the best route apart from the alternatives. The last one, Groningen–Lugano, is also 7 min longer with the lower bounds (691 instead of 684): the PC's graph lacks the customs fix that the server's has. #997 searches both at once: [below](#long-car-trips-after-997) |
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

### Trips after #1023

The transit service of 60fad45b1 (before), c8b22c9c0 (morning) and 93554f3b8 (now), each with its MOTIS (the last two with the same one) on the PC's timetable. The fastest of 8 tries
in milliseconds, load 25 to 40.

| Trip | Before | Morning | Now | Now − before |
| --- | --- | --- | --- | --- |
| Berlin (city) | 967 | 875 | 490 | −477 |
| Hamburg (city) | 801 | 490 | 323 | −478 |
| München (city) | 846 | 686 | 401 | −445 |
| Köln (city) | 967 | 518 | 353 | −614 |
| Amsterdam (city) | 1797 | 691 | 401 | −1396 |
| Utrecht (city) | 54 | 52 | 58 | +4 |
| Brussel (city) | 51 | 47 | 55 | +4 |
| Zürich (city) | 659 | 553 | 370 | −289 |
| Luxembourg (city) | 450 | 186 | 120 | −330 |
| Köln–Dortmund | 424 | 878 | 472 | +48 |
| Hamburg–Rostock | 893 | 937 | 558 | −335 |
| Amsterdam–Groningen | 1643 | 669 | 410 | −1233 |
| Zürich–Genève | 457 | 990 | 502 | +45 |
| Berlin–München | 1327 | 989 | 576 | −751 |
| Rostock–Freiburg | 652 | 1647 | 1214 | +562 |
| Hamburg–Stuttgart | 485 | 1158 | 746 | +261 |
| Amsterdam–Berlin | 1052 | 1784 | 1352 | +300 |
| Brussel–Köln | 225 | 507 | 284 | +59 |
| Zürich–München | 616 | 952 | 482 | −134 |
| Luxembourg–Frankfurt | 1362 | 1976 | 1184 | −178 |
| Together | 15728 | 16585 | 10351 | −5377 |

Together the trips are faster than before 23 December. Three are clearly slower: Rostock–Freiburg, Amsterdam–Berlin and Hamburg–Stuttgart. The server takes
about two to three times as long as this PC ([below](#amsterdamberlin-by-train-32-to-38-s)), so there it is probably half a second to over a second, on trips that take 2 to 4 s: people can
notice that. The 5 to 60 ms of the others nobody notices. In return the answers have longer walks and ways on after a missed change.

### Long car trips after #997

The router of 60fad45b1 (before), c8b22c9c0 (main) and #997, on one GitHub runner with the graph of 48 countries, one question at a time in turns, the
fastest of three tries. Milliseconds, middle / slowest 5 %, on 26 December.

| Trips, with two alternatives | Number | Before | Main | #997 |
| --- | --- | --- | --- | --- |
| Car, 500–1,000 km | 240 | 205 / 406 | 252 / 608 | 204 / 460 |
| Truck, 500–1,000 km | 39 | 180 / 330 | 250 / 616 | 183 / 382 |
| Car, over 1,000 km | 40 | 345 / 520 | 460 / 593 | 451 / 544 |
| Car, under 500 km, leaving now | 40 | 105 / 329 | 42 / 74 | 42 / 73 |
| Car, under 500 km, no time | 39 | 74 / 261 | 88 / 281 | 71 / 287 |

- The car answers are main's, all of them, and the trucks' first routes too. Their costs aren't comparable: c8b22c9c0 is from before
  `speed-penalty.patch`, which leaves a penalty out of them.
- Computing time for 120 of the car trips: 25.5 s before, 32.6 s on main, 30.9 s with #997. With four questions at once on the runner's four
  cores there is no core left for the second search, and #997 is as fast as main: 13 s, before 10 s.
  Since then at most two such second searches run at once ([ADR 0023](../decisions/0023-lower-bounds-for-long-routes.md)); one question at a time that changes nothing.
- Over 1,000 km the drives are slower than before, by about 0.1 s. #997 doesn't change that.

### The limits per client

Since #912 the gateway asks a small container before each route, search and tile
([ADR 0030](../decisions/0030-limits-per-client.md)). Measured with `waits.ts --fastest` through three gateways on the same index and
tiles: the gateway's settings before #912, after it, and after it with the container left out.

- One tile: 1.9 → 2.2 ms. A search: about +0.2 ms. Nobody notices either.
- 30 tiles at once, as a map view asks: 21 → 23 ms in the middle, on a very busy machine (load 60), so the size is uncertain.
- Leaving the container out saves nothing: the time goes into the gateway's extra step, not into the container.

## On the live server

**The baseline before Türkiye** (48 countries): 93554f3b8, 25 December, 15:30 to 15:53, ten minutes after the restart. 704 questions in
three rounds from a PC in Germany, with the internet between. None failed. Milliseconds: the first round, then the middle and slowest 5 %
of the later ones. "Morning" is 22fffe7d4, 10:30 to 10:57, before #984, #1020 and #1023 (– where the question has changed since).

| Question | Number | Morning: middle / slowest 5 % | First | Later: middle | Slowest 5 % |
| --- | --- | --- | --- | --- | --- |
| each letter | 102 | 121 / 933 | 47 | 28 | 49 |
| address | 20 | 1155 / 2846 | 23 | 34 | 53 |
| address, mistyped | 15 | 2630 / 11558 | 50 | 76 | 168 |
| place, near | 10 | 612 / 1841 | 20 | 28 | 37 |
| place, far | 10 | 1411 / 2344 | 26 | 39 | 74 |
| place, mistyped | 8 | 786 / 5619 | 29 | 41 | 120 |
| other language or script | 8 | 326 / 715 | 21 | 27 | 36 |
| chain | 3 | – | 21 | 26 | 29 |
| nothing found | 4 | 152 / 348 | 22 | 21 | 24 |
| category nearby | 8 | – | 91 | 20 | 22 |
| what is here | 36 | 84 / 714 | 25 | 16 | 21 |
| car, in a city | 36 | 78 / 149 | 68 | 53 | 123 |
| bike, in a city | 36 | 117 / 248 | 106 | 85 | 188 |
| walk | 36 | 67 / 115 | 42 | 41 | 65 |
| departures | 36 | – | 21 | 24 | 61 |
| weather | 36 | 63 / 90 | 83 | 38 | 55 |
| air quality | 36 | 32 / 53 | 16 | 17 | 24 |
| charging | 36 | – | 17 | 20 | 49 |
| fuel prices | 36 | 42 / 63 | 18 | 20 | 41 |
| traffic reports | 36 | – | 20 | 20 | 42 |
| traffic, roads | 36 | – | 17 | 18 | 70 |
| traffic, speeds | 36 | – | 17 | 19 | 34 |
| car, 80–150 km | 8 | 130 / 1545 | 138 | 101 | 1137 |
| car, 400–700 km | 8 | 346 / 943 | 383 | 266 | 735 |
| car, over 900 km | 7 | 1837 / 3123 | 1638 | 1569 | 2455 |
| car, with stops | 4 | 404 / 705 | 331 | 330 | 566 |
| bike, 60–250 km | 5 | – | 821 | 917 | 1095 |
| trip, city | 12 | 894 / 1451 | 543 | 570 | 973 |
| trip, “Later” | 21 | 1571 / 3547 | 896 | 1082 | 2823 |
| trip, 80–300 km | 6 | 1348 / 1790 | 832 | 932 | 1078 |
| trip, over 400 km | 4 | 2880 / 3485 | 1812 | 2266 | 2463 |
| trip, across a border | 6 | 2015 / 3673 | 1004 | 1128 | 3548 |
| map tile | 24 | 56 / 63 | 30 | 30 | 35 |

Almost every row is about 20 ms faster than in the morning, also the ones whose code didn't change (weather, tiles). That is probably the
connection, not us. So a difference of 20 ms between two runs says nothing.

**Searches asked on the server itself**, one after the other:

| When | Searches | Middle | Slowest 5 % | Slowest | Over 300 ms |
| --- | --- | --- | --- | --- | --- |
| for the first time | 166 | 38 | 341 | 1,098 | 9 |
| again, also after the 20 minutes of everything else | 249 | 5 | 37 | 142 | 0 |
| all | 415 | 16 | 147 | 1,098 | 9 |

The condition for the next country, 95 % under 300 ms and none over 2 s, is met over all searches, and by those from outside too (672: 27 / 90 ms,
slowest 736). It isn't met for first-time searches alone: at least eight of the nine slow ones have a typo.

To repeat it after the next country: ten minutes after the restart, the 83 new and the 83 known searches twice each on the server, `waits.ts` with
three rounds, the known ones again.

### Amsterdam–Berlin by train: 3.2 to 3.8 s

The same service with its requests to the live MOTIS and Valhalla timed one by one (three tries, 25 ms of internet in each):

| Part | When (ms) |
| --- | --- |
| Walks around both ends (Valhalla) | 0–450 the first time, then remembered |
| MOTIS: the whole trip | 0–1,650 |
| MOTIS: the whole trip with longer walks, which needs the first answer | 1,750–3,420 |
| MOTIS: ways on after missed changes, 12 small searches next to the second one | 1,700–2,500 |
| Walks at the stops of the answer (Valhalla) | up to 500 the first time |

So nearly all of it is two searches of the whole trip, one after the other. Missed changes add nothing here. A desktop PC (i5-12400F) takes 0.7 to 0.8 s for each
instead of 1.3 to 1.6 s: the server's timetable makes it look at 10 to 15 % more, the rest is probably the slower processor. It isn't the disk: MOTIS had
to read from it about 100 times in the whole 20 minutes.

### The index falls out of memory

Asked on the server itself, 83 searches, milliseconds:

| When | Middle | Slowest 5 % | Slowest |
| --- | --- | --- | --- |
| while a job read the whole index | 255 | 1,921 | 6,592 |
| known questions, after 26 quiet minutes | 9 | 160 | 389 |
| addresses nobody had asked | 95 | 396 | 809 |
| known questions with #967 | 7 | 41 | 95 |

It also happens without such a job. In the morning's run known addresses took 31 to 74 ms in the first round and 0.2 to 5 s in the
second, a mistyped one 21 s: probably the routes, trips and tiles asked in between had pushed the index out. The geocoder then had 332 MB of
its files in memory, all of them on the kernel's "inactive" list, 0 on the "active" one (Valhalla: 1,907 of 2,920 MB active).

The likely reason is `MADV_RANDOM`, which the geocoder sets on its index so that the kernel doesn't read around every page. Linux 6.12
[ignores uses through such a mapping](https://github.com/torvalds/linux/blob/v6.12/include/linux/mm_inline.h) (`vma_has_recency`) when it looks
for memory to free, so these pages look unused and go first. The setting is from 26 November; the bigger index and routes across 48
countries make the memory short more often.

**Fixed** by #984, which locks up to 300 MB of the used pages, and #1020, which reads what is missing side by side. After 20 minutes of routes, trips and tiles the 83 known
searches took 8 ms in the middle, 38 ms in the slowest 5 % and 93 ms at most.

## Not measured

- Old against new **place cards, weather, charging, fuel and traffic**: a second service would ask the public feeds twice. The live times are above.
- **Android on a phone**: start, frame times, memory, search and routes without a network.
- **Frame times** in the browser: they need a quiet machine.
- **Many users at once** after these changes: see the load tests in [2026-12-europe-one-box.md](2026-12-europe-one-box.md).
- Trips on the PC ran without live delays and shared vehicles.
