# Which country has which data

The map, search, routing, terrain, forecast and street names are there in every served country
(`SERVED` in `scripts/data/regions.sh`). This table is about the rest: what comes from a feed or a
service per country. ✅ the whole country, ◐ a part of it, – nothing.

<!-- table: node scripts/data/coverage.ts -->

| Country | Timetables | Delays | Shared bikes | Closures | Speeds | Aerial photos | Charging | Fuel prices | Parking | Air | Warnings | Rain radar |
| --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Albania | ◐ | – | – | – | – | – | – | – | – | – | – | ◐ |
| Andorra | – | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Austria | ◐ | – | – | – | – | ✅ | – | – | – | – | ✅ | ✅ |
| Belgium | – | – | ◐ | ◐ | ◐ | ✅ | ◐ | ◐ | ◐ | ✅ | ◐ | ✅ |
| Bosnia & Herzegovina | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Bulgaria | – | – | – | – | – | – | – | – | – | – | ✅ | ◐ |
| Croatia | ◐ | – | – | – | – | – | – | – | – | – | ◐ | ✅ |
| Cyprus | – | – | – | – | – | – | – | – | – | – | – | – |
| Czechia | ◐ | – | – | – | – | ✅ | – | – | – | – | ✅ | ✅ |
| Denmark | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Estonia | – | – | – | – | – | ✅ | – | – | – | – | ✅ | ✅ |
| Faroe Islands | – | – | – | – | – | – | – | – | – | – | – | – |
| Finland | ✅ | – | – | ✅ | ✅ | – | – | – | – | – | ◐ | ✅ |
| France | ◐ | ◐ | – | ◐ | ◐ | ✅ | – | ✅ | – | – | ✅ | ✅ |
| Germany | ✅ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | – | ◐ | ✅ | ✅ | ✅ |
| Gibraltar | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Greece | – | – | – | – | – | – | – | – | – | – | – | – |
| Guernsey | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Hungary | – | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Iceland | ◐ | – | – | ✅ | – | – | – | – | – | – | – | ✅ |
| Ireland | ✅ | – | – | – | – | – | – | – | – | – | ◐ | ✅ |
| Isle of Man | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Italy | ◐ | – | – | ◐ | – | – | – | ✅ | – | – | ✅ | ◐ |
| Jersey | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Kosovo | – | – | – | – | – | – | – | – | – | – | – | ◐ |
| Latvia | ◐ | – | – | – | – | – | – | – | – | – | ◐ | ✅ |
| Liechtenstein | ✅ | – | – | – | – | ✅ | ✅ | – | – | – | ✅ | ✅ |
| Lithuania | – | – | – | ✅ | ✅ | – | – | – | – | – | ✅ | ✅ |
| Luxembourg | ✅ | – | ◐ | ◐ | ◐ | ✅ | ✅ | ◐ | – | – | ✅ | ✅ |
| Malta | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Moldova | – | – | – | – | – | – | – | – | – | – | ◐ | ✅ |
| Monaco | – | – | – | – | – | ✅ | – | – | – | – | – | ✅ |
| Montenegro | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Netherlands | ✅ | ✅ | – | ✅ | ✅ | ✅ | ✅ | – | ◐ | – | ✅ | ✅ |
| North Macedonia | – | – | – | – | – | – | – | – | – | – | – | – |
| Norway | ✅ | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Poland | ◐ | ◐ | – | – | – | – | – | – | – | – | ◐ | ✅ |
| Portugal | ◐ | – | – | – | – | ✅ | – | ✅ | – | – | ◐ | ✅ |
| Romania | – | – | – | – | – | – | – | – | – | – | ◐ | ✅ |
| San Marino | – | – | – | – | – | – | – | – | – | – | – | ✅ |
| Serbia | ◐ | – | – | – | – | – | – | – | – | – | – | ✅ |
| Slovakia | ◐ | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Slovenia | ◐ | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Spain | ◐ | ◐ | – | ◐ | ◐ | ✅ | – | ✅ | – | – | – | ✅ |
| Sweden | ✅ | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Switzerland | ✅ | – | – | – | – | ✅ | ✅ | – | – | – | ✅ | ✅ |
| United Kingdom | – | – | – | – | – | – | – | – | – | – | ✅ | ✅ |
| Vatican City | – | – | – | – | – | – | – | – | – | – | – | – |
| **All 48** | 9 ✅ 14 ◐ | 1 ✅ 4 ◐ | 0 ✅ 3 ◐ | 4 ✅ 6 ◐ | 3 ✅ 5 ◐ | 12 ✅ 1 ◐ | 4 ✅ 2 ◐ | 4 ✅ 2 ◐ | 0 ✅ 3 ◐ | 2 ✅ 0 ◐ | 19 ✅ 9 ◐ | 39 ✅ 4 ◐ |

<!-- /table -->

`node scripts/data/coverage.ts` writes the table from the lists the code runs with, and a test
compares them, so a new source or country has to update it. What a list doesn't know (is this
source for the whole country?) is noted in that script.

What the columns mean, and what ◐ stands for:

- **Timetables**: ◐ trains, cities or regions are missing; the apps say so under a result
  ([transit.md](transit.md)). Trains and coaches across a border come from other files too,
  also where the table has nothing.
- **Delays**: live times from the operators (GTFS-RT). ◐ some networks only, or (Germany) notices without delays.
- **Shared bikes**: also scooters and cars ([GBFS](transit.md#bike-and-scooter-sharing-gbfs)).
  Always ◐: an operator is in or not.
- **Closures**: closures, queues and roadworks that the router knows; **Speeds**: measured speeds or
  traffic states. ◐ some roads, regions or cities ([traffic.md](traffic.md)).
- **Aerial photos** from zoom 11 on ([imagery.md](imagery.md)). Further out, Sentinel-2
  shows a box around all of them, up to a degree beyond: nothing north of about 60.7° N
  (Iceland, the Faroe Islands, most of Norway, Sweden and Finland), and not Cyprus.
- **Charging**: ✅ says whether a charger is free, ◐ only some of them do (Germany) or none (Belgium)
  ([charging.md](charging.md)).
- **Fuel prices**: ✅ of every station, ◐ the state's maximum price ([fuel.md](fuel.md)).
- **Parking**: free spaces in car parks. ◐ some cities, or some of the car parks ([parking.md](parking.md)).
- **Air**: measuring stations, **Warnings**: of the weather service, **Rain radar**: ◐ the radars don't see all of
  the country, less than a tenth missing doesn't count ([weather.md](weather.md)). For warnings, ◐ only some of them
  can be placed on the map (not those for the sea, say), or no real one was seen yet (Belgium, Ireland, Romania).

Low-emission zones come from OpenStreetMap everywhere ([lez.md](lez.md)). Street photos, place
photos and reviews are Europe-wide too, as far as people have added them.
