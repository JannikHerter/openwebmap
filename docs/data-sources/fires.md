# Wildfires

The map layer "Wildfires" (layers menu, off at first) shows two things from EFFIS, the European
Forest Fire Information System of the Copernicus programme, for the whole map (Europe with
Türkiye, and what lies in the same box):

- **Hotspots**: heat that satellites saw in the last 24 hours. A dot, red up to 6 hours, orange
  after that. Where it is hot all year (a factory, a volcano), a hollow ring.
- **Burnt areas** of the last 30 days, hatched.

`apps/places` polls EFFIS (`src/fires/`) and serves `GET /api/places/v1/fires`. Web:
`apps/web/src/fires/`. Android: `ui/FiresLayer.kt` and `core/model/Fires.kt`, tested with the same
cases (`packages/shared/src/fixtures/fires.json`). `PLACES_FIRES=0` turns the polling off.

## What it can't tell

People may look at this in danger, so the legend says the gist of this in every state, with the
sentence "In danger, call 112 and do what the authorities say":

- **No dot isn't safety.** A satellite looks for a moment, every few hours. It misses small fires
  and those under clouds, smoke or thick trees. With no heat in view the layer says "No satellite
  saw a fire here in the last 24 hours. There can still be one.", never "nothing here".
- **A dot isn't always a wildfire.** It can be a burning field, a factory or a volcano.
- **A dot isn't a point.** The satellite saw heat somewhere in a square: 375 m wide under a VIIRS
  satellite and more to the sides, 1 km for Sentinel-3 and MODIS. From zoom 10 the dots are drawn
  1 km wide, so that they never point at a house.
- **It is always late.** The fire may have moved since.

The legend can be folded to a button, but not while the data is old or unknown. In the Android app's
offline mode the layer isn't there at all, like the other live layers.

## Source and licence

Checked at the publishers on 2026-12-25.

| What | Where | Licence |
|---|---|---|
| Hotspots | WFS `https://maps.effis.emergency.copernicus.eu/gwis`, layer `ms:all.hs.today.points` | EFFIS's [licence page](https://forest-fire.emergency.copernicus.eu/about-effis/data-license): CC BY 4.0 for what the EU owns |
| The detections in it by NASA's processing (VIIRS, MODIS) | the same | NASA's catalogue: free and open, no constraints. We name NASA |
| Burnt areas | WFS `https://maps.effis.emergency.copernicus.eu/effis`, layer `ms:modis.ba.poly` | CC BY 4.0. We simplify the outlines and say so |

No account, no key. The answers may be kept for an hour (`max-age=3600`). We ask for the hotspots
every 30 minutes (one request), and for the burnt areas every 3 hours: only what changed, and once
a day all of the last 30 days in eleven requests, so that those EFFIS took back go away. Until EFFIS
has answered once, `/v1/fires` says 503 and not "nothing": the apps then keep what they have.

**Quirks.** The satellite is the last letter of `CLASS` (`6HOURS_2`): 1 is NOAA-20, 2 NOAA-21,
N Suomi NPP, S and B Sentinel-3, A Aqua, T Terra. Times are UTC and don't say so. Bounding boxes in
the filter are latitude first. About 6 % of the burnt areas kept
burning after they were mapped: the outline is then smaller than the fire (the tap shows both days). A single burnt area in Algeria is 7 MB of points.

**Why not NASA FIRMS directly?** It is the origin of the VIIRS and MODIS detections, and its files
need no key (its API does). EFFIS had 324 of 335 VIIRS detections of the same day (2026-12-25), the
missing ones partly at steelworks, plus Sentinel-3 and the burnt areas. A second source would double
the dots. If EFFIS ever goes, FIRMS's files are the replacement.

## How old

| | Measured |
|---|---|
| EFFIS after the image | 2 h (NOAA-21), 4 h (Sentinel-3): one sample, 2026-12-25 15:11 UTC |
| Between two images anywhere in Europe, January to December 2026 | VIIRS alone: 99.9 % at most 11.3 h. With Sentinel-3: 99.9 % at most 6.4 h, longest 11.5 h |
| A burnt area is mapped after the fire | half within 4 days, a tenth only after 17 |

From this come the limits, the same in both apps:

| After | What the map does |
|---|---|
| 6 h | the dot turns orange |
| 24 h | the dot is gone: satellites have looked again several times |
| 3 h without an answer of EFFIS | "May be out of date" |
| 16 h since the newest image (12 h gap and 4 h delivery) | no dots, "We don't know what is burning" |
| 48 h without burnt areas | none are drawn, and the legend says so |

The newest image is of all Europe, not of the place looked at: EFFIS doesn't say where a satellite
looked and saw nothing. The legend says "anywhere in Europe" for that reason.

The monitor (`/v1/sources`, [hosting.md](../hosting.md#feeds-that-are-too-old)) reports the hotspots
after 6 h without an answer or 18 h without a new image, the burnt areas after a day without an
answer or 21 days without a new one.

## Factories and volcanoes

`apps/places/src/fires/usual-heat.json` has 1,504 squares of 0.01° (about 1 km) in the map's box where a satellite saw
heat on five or more days of 2025 and NASA's yearly review says that it was no vegetation: a
volcano, a fixed source on land, or one at sea. Heat there is a hollow ring with "hot all year".
It isn't left out, because a factory can burn too. Make it anew once a year, when NASA has
the year's files, and when the map's box grows:

```bash
node scripts/data/usual-heat.ts 2025 > apps/places/src/fires/usual-heat.json
```

NASA has no file for North Macedonia, Andorra, Monaco, San Marino, the Faroe Islands, Liechtenstein
and Gibraltar: heat of a factory there looks like a fire.

## How much

| Day (2026) | Hotspots on the map | of them in a square that was hot on ≥ 5 days of 2025 |
|---|---|---|
| 27 August | 14,641 | 1,210 (8 %) |
| 13 August | 14,679 | 1,736 (12 %) |
| 10 April | 2,285 | 655 (29 %) |
| 24 December | 1,235 | 241 (20 %) |
| 20 January | 768 | 561 (73 %) |

(VIIRS and Sentinel-3.) So in summer about one dot in ten is industry or a volcano, in January most
are. Many dots are at the box's southern edge: 9,200 of those on 27 August are in the north of
Algeria, 700 of those on 24 December around the borders of Türkiye, Syria and Iraq.

The answer for the worst day tried (24 hours up to the morning of 28 August: 16,284 hotspots of
all satellites, 2,937 burnt areas): 480 kB, **136 kB gzipped**, one per 15 minutes and user with the layer on. The server keeps 7 MB for it. Reading a
daily round of burnt areas takes 0.9 s of CPU; in a process with a 256 MB heap the largest piece
(21 MB) peaked at 368 MB resident, 113 MB of that before it began. The container has 768 MB.

## Not done

- **Earthquakes.** Another publisher (EMSC), another licence and another legend: not looked into.
- **Fire danger** forecasts, which EFFIS has too.
- **Smoke**, and fires reported by fire brigades: no open data for Europe that we know of.
