# Which trains can get live updates?

Checked 26 December 2026. The [running timetable's credits](https://openwebmap.org/api/transit/v1/credits)
at 09:05 UTC listed 26 countries plus cross-border services. The checkout already selected files
from 29 countries, also Estonia, Greece and Hungary. Countries here are the publishers' countries.
A train can cross a border, and one city's buses can be a country's only file.

Before this change, `python3 scripts/data/transit-feeds.py shell` selected 473 timetable files
and 261 realtime URLs. Of those URLs 246 came with France's files. The others were attached
to files of Bulgaria, Germany, Hungary, the Netherlands, Poland and Spain. These include alerts
and vehicle positions, so they overstate the number of sources of delays. For national rail the
best next candidates from this check are Norway and Finland.

## Spain

**Added two realtime feeds.** The running credits listed Renfe's
[suburban timetable](https://data.renfe.com/dataset/horarios-cercanias) and its
[other trains](https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia).
The two realtime files already used for the France–Spain connection have an `_LD` suffix and
cover a different service. The new [trip updates](https://data.renfe.com/dataset/horarios-viaje-cercanias)
and [alerts](https://data.renfe.com/dataset/incidencias-avisos) belong to `es-renfe-cercanias`.
Renfe identifies each dataset as CC BY 4.0. The credits name Renfe Operadora and link to
[its realtime catalogue](https://data.renfe.com/dataset?res_format=GTFS-RT).

- At 08:56 UTC all 361 updates matched a trip running that Saturday. Of these, 355 gave one
  arrival time each and six cancelled a trip. None gave a service date, so MOTIS
  finds [the day](../data-sources/transit.md#delays-that-cant-be-right) of each trip. (The relay held them
  back overnight at the time.)
- The import dropped 2,388 of 130,290 trips already covered in full in the other timetable.
  MOTIS matched 357 of 361 updates (98.9%), including all six cancellations. The four misses
  were for dropped trips. Of the 351 matched arrival times, 197 equalled the timetable.
  The others ranged from 27 minutes early to 47 minutes late. These are differences from
  schedule, not measurements of prediction accuracy.
- At 08:58 UTC all 68 alerts had a description and no headline. MOTIS resolved all 378
  targets (339 lines and 39 stops). The transit service can use a description alone.

To repeat, save the two protobuf responses from the catalogue once. Decode with the
[GTFS Realtime schema](https://gtfs.org/documentation/realtime/proto/). Check trip IDs against
`trips.txt` and the operating day's service IDs, trimming padding. Compare each reported arrival
to `stop_times.txt` in Europe/Madrid. For the import check, run
`transit-prepare-feed.py suburban.zip prepared --first-day 2026-12-26 --days 60 --not-in ld.zip`
on the two timetable downloads in a scratch directory, using the sample date. Import just
`prepared` with the project's MOTIS 2.11.4 image and replay both responses as its two
`rt` URLs over loopback. Read `total_entities_success` and `alert_total_resolve_success`
in the server log. This checks one snapshot in isolation. It doesn't establish uptime.

## What to try next

1. **Norway.** [Entur's national trip updates](https://developer.entur.org/pages-real-time-api/)
   at 09:02 UTC matched 6,661 of 6,672 trip IDs and 144,798 of 144,860 stop IDs in the
   Norwegian file before our operator exclusions. But 591 dates used hyphens, outside the
   [GTFS-RT format](https://gtfs.org/documentation/realtime/reference/#message-tripdescriptor).
   Test these in MOTIS, especially on rail, and handle them before enabling. Entur's
   [API terms](https://developer.entur.org/pages-intro-authentication/) require an
   `ET-Client-Name` header, which the relay doesn't send. They describe NLOD for most APIs.
   Confirm the specific licence for realtime and send that header only to Entur.
2. **Finland.** [Fintraffic](https://www.digitraffic.fi/en/railway-traffic/) specifies CC BY 4.0
   and pairs `gtfs-rt-updates` with `gtfs-passenger-stops.zip`. At 09:01 UTC **0 of 101** trip
   IDs matched the national file we use. All 101 matched that separate rail file. Of 721 stop
   updates, 616 had a matching ID, 88 had only a sequence number and 17 named unknown stops.
   Check the sequences and compare service days, boarding rules and transfers before replacing
   the rail portion of the national file. Loading both risks duplicate trains.
3. **Madrid.** [CRTM's catalogue](https://datos.crtm.es/) separates other towns' buses from
   [EMT's city buses](https://www.arcgis.com/home/item.html?id=868df0e58fca47e79b942902dffd7da0).
   Its [terms](https://www.crtm.es/licencia-de-uso) require credit with a link, identifying
   processed data and keeping it current. The EMT file had 239 lines and 87,827 trips.
   87,791 trips also had a frequency row. On line 1 two trips departing at 07:00 and 07:50
   shared the same 07:00–07:59 interval and 32-minute headway. Check against published
   departures before expanding those intervals or dropping them.
4. **Basque Country.** The three previously untested
   [Moveuskadi files](https://opendata.euskadi.eus/catalogo/-/moveuskadi-datos-de-la-red-de-transporte-publico-de-euskadi-operadores-horarios-paradas-calendario-tarifas-etc/)
   have no January service. Recheck Etxebarribus and Lejoan Busa after the year changes.
   The Puente Colgante calendar ended on 30 October.
