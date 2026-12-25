# Which country has which data

The map, search, routing, terrain, forecast and street names are there in every served country
(`SERVED` in `scripts/data/regions.sh`). This table is about the rest: what comes from a feed or a
service per country. ✅ the whole country, ◐ a part of it, – nothing. For users the same is on
[openwebmap.org/coverage](https://openwebmap.org/coverage) ([below](#the-page-coverage)), and the README has the
main columns.

<!-- table: node scripts/data/coverage.ts -->

<table>
<tr>
<th>Country</th><th>Timetables</th><th>Delays</th><th>Shared bikes</th><th>Closures</th><th>Speeds</th><th>Aerial photos</th><th>Charging</th><th>Fuel prices</th><th>Parking</th><th>Air</th><th>Warnings</th><th>Rain radar</th>
</tr>
<tr>
<td>Albania</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td>
</tr>
<tr>
<td>Andorra</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Austria</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Belgium</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Bosnia &amp; Herzegovina</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Bulgaria</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td>
</tr>
<tr>
<td>Croatia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Cyprus</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Czechia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Denmark</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Estonia</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Faroe Islands</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Finland</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>France</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">◐</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td><td align="center">✅</td>
</tr>
<tr>
<td>Germany</td><td align="center">✅</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">◐</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Gibraltar</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Greece</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Guernsey</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Hungary</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Iceland</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Ireland</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Isle of Man</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Italy</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td>
</tr>
<tr>
<td>Jersey</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Kosovo</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td>
</tr>
<tr>
<td>Latvia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td><td align="center">✅</td>
</tr>
<tr>
<td>Liechtenstein</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Lithuania</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Luxembourg</td><td align="center">✅</td><td align="center">–</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">✅</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Malta</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Moldova</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Monaco</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Montenegro</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Netherlands</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">◐</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>North Macedonia</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Norway</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Poland</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Portugal</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Romania</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>San Marino</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Serbia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Slovakia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Slovenia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Spain</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Sweden</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Switzerland</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>United Kingdom</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td>
</tr>
<tr>
<td>Vatican City</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
</table>

<!-- /table -->

`node scripts/data/coverage.ts` writes the table, and the README's, from the lists the code runs with, and a test
compares them, so a new source or country has to update it. What a list doesn't know (is this
source for the whole country?) is noted in that script. It also prints how many countries have what:
that isn't here, because every new source changes it, and then every two pull requests with one
would conflict. Keep single countries out of the text below for the same reason.

What the columns mean, and what ◐ stands for:

- **Timetables**: ◐ trains, cities or regions are missing; the apps say so under a result
  ([transit.md](transit.md)). Trains and coaches across a border come from other files too,
  also where the table has nothing.
- **Delays**: live times from the operators (GTFS-RT). ◐ some networks only, or notices without delays.
- **Shared bikes**: also scooters and cars ([GBFS](transit.md#bike-and-scooter-sharing-gbfs)).
  Always ◐: an operator is in or not.
- **Closures**: closures, queues and roadworks that the router knows; **Speeds**: measured speeds or
  traffic states. ◐ some roads, regions or cities ([traffic.md](traffic.md)).
- **Aerial photos** from zoom 11 on. ◐ some regions only. Further out, Sentinel-2 shows a box
  around all of them; which countries it misses is in
  [imagery.md](imagery.md#further-out-sentinel-2-zoom-510).
- **Charging**: ✅ says whether a charger is free, ◐ only some of them do, or none
  ([charging.md](charging.md)).
- **Fuel prices**: ✅ of every station, ◐ the state's maximum price ([fuel.md](fuel.md)).
- **Parking**: free spaces in car parks. ◐ some cities, or some of the car parks ([parking.md](parking.md)).
- **Air**: measuring stations, **Warnings**: of the weather service, **Rain radar**: ◐ the radars don't see all of
  the country, less than a tenth missing doesn't count ([weather.md](weather.md)). For warnings, ◐ only some of them say where they hold.

## The page /coverage

The web app's build makes it, in the six full languages (`apps/web/coverage-page.ts`, texts in
`coverage-texts.ts`), from the same rows as the table: it can't be out of date, and nobody has to edit it
for a new source. A place a source is limited to (`TRAFFIC_PARTS`) shows by its English name until
`places` in `coverage-texts.ts` translates it.

How fresh the data is, only the running services know. The page asks them (`src/coverage-page/live.ts`) and says
nothing where they don't:

- **The map's date**: `version` in `/tiles/region.json` is the Protomaps build, named after the day of its
  OpenStreetMap data (the archive's `planetiler:osm:osmosisreplicationtime` is 04:00 UTC of that day). Both
  apps show it in the settings; the Android app also shows the date of a region saved for offline use.
- **Feeds**: `/v1/sources` of the traffic, places and transit services. When a feed counts as dead is its
  own rule, the same as for the monitor (`scripts/monitor/feeds.py`).
- **Timetables**: `/api/transit/v1/credits?format=json`, the files the last import loaded. A country in the
  list above whose files aren't there says so.

Low-emission zones come from OpenStreetMap everywhere ([lez.md](lez.md)). Street photos, place
photos and reviews are Europe-wide too, as far as people have added them.
