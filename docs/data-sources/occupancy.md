# How busy a place is

Where an operator publishes live counts as open data, the place card shows the count, the
operator's own scale if it has one, and the usual count per hour, learnt from those counts. No
visitor data and no estimates: a place without such a feed shows nothing. Why there are so few:
[research/2026-12-popular-times.md](../research/2026-12-popular-times.md). Car parks have an
endpoint of their own ([parking.md](parking.md)) and share the history and the chart.

`GET /api/places/v1/occupancy` answers from memory with **every** venue that has a fresh reading
or a chart, by OSM object:

```json
{ "venues": { "w10696509": {
  "source": "Sportamt Stadt Zürich (CC0)", "timeZone": "Europe/Zurich",
  "live": { "updated": "…", "until": "…", "count": 88, "level": { "value": 2, "of": 4 } },
  "typical": { "id": "zurich:SSD-4", "week": [["… 7 × 24 mean counts or null"]], "since": "2026-12-22" }
} } }
```

- **All at once, on purpose.** Every card asks the same question and the app picks its place from
  the answer, so this request doesn't say which card is open. (Asking again within ten minutes
  does say that it is one of the listed venues: their counts are refreshed sooner.) That works up
  to a few hundred venues (~1 KB each before compression). With more, split the list by area, not
  by place.
- **The apps know no publisher.** Credit line, time zone, scale and expiry come with each venue. A
  new publisher needs neither an app release nor new texts.
- An hour gets a bar after two completed days of counts. Readings expire (`until`) after two of
  the publisher's intervals. The apps hide hours the place is closed, when they can read its
  `opening_hours`: sensors count outside them too.

`apps/places/src/occupancy/store.ts` polls the publishers and keeps the history in
`venue-history.json` in the cache folder. `PLACES_OCCUPANCY=0` turns the polling off.

## Publishers

| Publisher | Feed | Licence | Every | Venues |
|---|---|---|---|---|
| Sportamt Stadt Zürich | [`ssd_spo_badi_aktuell`](https://data.stadt-zuerich.ch/dataset/ssd_spo_badi_aktuell) (CSV) | CC0 | 15 min | 6 indoor pools |

- **Zürich** (`occupancy/zurich.ts`): the entrance sensors can count someone repeatedly, the city
  reports counts about 20% above ticket figures. Outdoor pools are left out: their sensors count
  through the winter, when they are closed.

The [28 December recheck](../research/2026-12-licences-other.md#venue-occupancy-and-footfall)
covers the remaining pool, library and pedestrian counters, including the distinction
between a licence for page text and permission to retain and republish measurements.

## Adding a publisher

1. Check the licence allows showing and storing the counts, and that they are measured, not modelled.
2. Write an `OccupancyPublisher` next to `zurich.ts`: a pure `parse`, and the map from the feed's
   ids to exact OSM objects. Never match by name (a pool's stop and bike station can share it).
3. Add it to the list in `apps/places/src/main.ts`, a test with a trimmed sample, and a row above.
