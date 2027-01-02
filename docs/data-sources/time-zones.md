# Time zones

Which clock a point keeps: for "open now", departure times sent to Valhalla, arrival times,
parking charts and the forecast. Times are reckoned and shown on the clock of the place they
belong to. Where that differs from the device's clock, the apps say "local time".

- **Source:** [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder),
  release 2026f, `timezones-now.geojson.zip`. Valhalla's `timezones.sqlite` is built from the
  same project and release, so the apps and the router agree.
- **Licence:** ODbL ("The outputted data is licensed under the Open Data Commons Open Database
  License (ODbL)", README). The borders come from OpenStreetMap, which the map and the legal
  pages credit already.
- **What we keep:** only the lines where the clock changes, each with the zone on its left and
  right, for Europe with its islands and the Caucasus (Iceland and the Azores to 48° E). 86 kB of text,
  in the repo. Nothing is downloaded at runtime and no service is asked.
- **Update:** only when a border or a country's rules change. The commands are at the top of
  `scripts/data/time-zones.ts`; it writes the files for the web app, the services and Android
  in one go, and a test checks that they hold the same borders. Another one fails when a country of
  `regions.sh`'s table lies outside the box and has another clock than Berlin's, which its places would get
  (Svalbard lies outside, and has Berlin's).

## How a lookup works

1. A grid of whole degrees (`packages/shared/src/zone-grid.ts`) answers wherever no border
   crosses the square: most of Europe, without loading anything.
2. Else the borders decide (`zone.ts`): the first one straight north of the point, and which
   side of it the point is on. At sea the nearest coast's zone counts.
3. Outside the box it is the region's zone (`REGION_TIME_ZONE`).

The web app has the grid in its bundle and loads the borders (54 kB) only near one
(`apps/web/src/lib/zone.ts`). The places service imports both (`zone-at.ts`). The Android app
has a port, `core/geo/Zones.kt`; both are tested with the same 76 real places near borders
(`packages/shared/testdata/zones.json`).

Summer time and offsets are not in our data. They come from the runtime's time zone database
(`Intl`, `java.time`).

**The names are for reckoning, never for showing.** Countries whose clocks agree from now on
are one zone: Lisbon, Dublin and the Canaries answer `Europe/London`, Helsinki, Bucharest and
Kyiv `Europe/Athens`, Istanbul `Europe/Moscow`. Times in the past can therefore be wrong.

## How exact it is

Compared with the source's polygons at random points (2026-12-23, when it ended at 45° E), along every border in the
box, those in North Africa and the Middle East included:

| Distance from a border | Same zone |
|---|---|
| 25 m | 83.2 % |
| 50 m | 95.0 % |
| 100 m | 98.1 % |
| 250 m | 98.95 % |
| 1 km | 99.5 % |
| anywhere in the box | 99.99 % |

Every wrong answer in Europe was within 57 m of a border: the lines are simplified to 60 m on
land. The ones farther away are outside Europe, where the lines are simplified to 2 km, as they
are at sea.
No square the grid calls certain was wrong. A lookup in the borders takes about 0.14 ms.

## Who uses it

- **Valhalla's `date_time`** has no zone of its own: it is the clock at the start for a
  departure and at the destination for an arrival. Both apps convert to that place's clock.
- **Arrival times** are on the destination's clock (Tallinn → Helsinki, Spain → Portugal).
- **Public transport** times are on each stop's clock, with a note when it isn't the device's.
- **Opening hours, parking charts and the forecast** use the zone of the place.
- **Rain radar, wind and temperature maps** use the clock at the map center for the selected frame.
  During web navigation the camera seldom settles, so radar keeps the device clock.
- **Not** the feeds of one country (`air/uba.ts`, `fuel/official.ts`, the traffic service's
  schedules, transit fares): they keep their publisher's zone. Times about the device itself
  (when a shared location ends, "parked since") stay on its clock.
