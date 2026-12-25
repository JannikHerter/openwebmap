# High and low water

The card of a beach, harbour, marina, slipway or ferry pier shows when high and low water are, for
the next three days, where an official publisher predicts them under an open licence. A wrong tide
is dangerous, so every doubt ends in no answer: a card without tides is normal.

- `GET /v1/tides?lat=…&lon=…` of the places service (`apps/places/src/tides/`), `{}` where there is
  none. Types and the kinds of place that ask: `packages/shared/src/tides.ts` (ported to
  `core/place/Tides.kt`).
- Web: `weather/Tides.tsx`. Android: `TidesRow` in `ui/Weather.kt`. Both hide it when a server
  doesn't know the endpoint.
- Off switch: `PLACES_TIDES=0`. State of each publisher: `/v1/sources` (`tides-de`, …).

## What a card always says

- the station's name and how far away it is, and "not for navigation", without opening it (no
  distance for the Norwegian stations whose place Kartverket doesn't list),
- times on the clock of the place, also for a phone in another time zone,
- what the heights are measured from. A height without a known zero is left out. Without any, the
  range isn't known either, and there is no tide at all,
- that wind and air pressure aren't in it, and that the times here can be 20 minutes or more off the
  station's (not where the publisher has worked them out for the place).

Never shown: tides we computed ourselves, the end of an old prediction (less than a day left),
anything after a gap in the data or a low missing between two highs (it happens: Dukegat and Knock
lacked one each in the night to 1 January 2027), also when that is the very next one (so the one
before it has to be known: after a first start, some German stations wait up to a few hours for it),
and predictions of a publisher who hasn't answered for two weeks. A station that is missing from a
new answer still counts as the nearest where it was, with nothing to show, and its neighbours reach
no further than before.

## Publishers

| Feed | Publisher | Licence | What | Heights from |
|---|---|---|---|---|
| `tides-de` | [BSH](https://gdi.bsh.de/ldproxy/rest/services/WaterLevelForecast), water level forecast (OGC API) | CC BY 4.0, named in the API and in every feature | 82 gauges on the North Sea and its rivers, six days ahead; asked every 12 hours (5.7 MB: the API has no smaller answer) | the gauge's zero; we subtract `chartdatum_relative_to_gaugezero`, so chart datum |
| `tides-nl` | [Rijkswaterstaat](https://data.overheid.nl/dataset/22214-astronomische-waterstandsreeksen-rijkswateren), WaterWebservices (`GETETBRKD2`: computed highs and lows) | public domain | 101 locations in the catalogue, 87 answer; weekly, one after the other | NAP |
| `tides-ie` | [Marine Institute](https://erddap.marine.ie/erddap/info/IMI_TidePrediction_HighLow/index.html), ERDDAP | CC BY 4.0 | 38 stations, in steps of 5 minutes; weekly | OD Malin |
| `tides-dk` | [DMI](https://www.dmi.dk/friedata/dokumentation/oceanographic-observations-data), `tidewater` | CC BY 4.0, no key | 112 stations in Denmark, 11 in the Faroes; few have a tide of a metre; weekly | a zero the API doesn't name; we subtract `lowAstronomicalTide`, which is measured from the same one (over two years the lowest prediction lies 1–7 cm above it) |
| `tides-no` | [Kartverket](https://kartverket.no/en/api-and-data/tides-and-water-level-data), `tideapi.php` | CC BY 4.0 | any place on the coast, asked when someone looks at one, kept for half a day | chart datum |

Germany's API also has the official forecast **with** the wind (`forecast_value`). It isn't shown: it
is new several times a day, and it is a different thing from a tide table. The Baltic gauges have
no tide and give no events.

**Norway** decides itself what is near: its zones say from which station a place's tide is computed
and by how much it is shifted (`delay`, `factor`; the card says "adjusted to this place"). We take only
answers whose quality it has rated (`qualityFlag` 1 or 2) and with at least 50 cm between high and
low. Our server sends the place, rounded to about 100 m, and nothing about who asks; the privacy
page says so.

## Which station is near enough

The nearest station alone isn't an answer. Westerland and Munkmarsch are 6 km apart, on two sides of
Sylt, and their tides over two hours; the two sides of the Roompot lock 600 m and 88 minutes. So
each station gets a **reach** (`near.ts`):

1. Its predictions are compared with those of every station within 30 km: by how many minutes do
   the highs differ, by how many the lows (the worse of the two, median over about a week)?
2. The steepest of these changes per kilometre says how far from the station the time is off by
   15 minutes. That is its reach, at most 10 km; 5 km without a neighbour.
3. Stations with less than a metre between high and low have none. Near the points in the sea where
   the tide vanishes the predictions are unsure (at Arklow, two models of the Marine Institute differ
   by 145 minutes), and there the wind matters more than the tide.
4. A place asks only its nearest station, and only if it lies on the open sea: within 300 m of the
   basemap's `ocean`, with no other water nearer (`sea.ts`). The IJsselmeer and the Grevelingen lie
   next to tidal water and have none. Some harbour basins and the Oosterschelde are drawn as water of
   their own and get nothing either: the map can't say what a lock closes.

### How far off it is

Measured on 2026-12-25 with the predictions of the coming weeks:

| Check | Answered | Median | 90 % | Most |
|---|---|---|---|---|
| 219 Irish bathing places with a prediction of their own from the Marine Institute's other model (`imiTidePredictionEpa`) | 73 | 5 min | 20 min | 25 min |
| Each station taken away and asked for as a place (`tides-near.ts`), 201 stations | 28 | 8 min | 57 min | 88 min |
| The same with the nearest station within 10 km, without the reach | 127 | 10 min | 50 min | 180 min |

In the second row, everything over 19 minutes is one of two locks (Roompot, Rozenburg) whose other
side was the station taken away. In service both sides are known and keep each other's reach short.
The third row is why the rule exists. 20 to 25 minutes at Irish bathing places is where the
publisher's own two models differ, 1 km apart (Dunmore).

To measure again, from what a running service keeps, without asking anybody:

```bash
node apps/places/scripts/tides-near.ts [<cache folder>/tides.json] [--shift=10,15,20]
```

### How much coast it covers

OSM's beaches, harbours with marinas, and ferry piers on the open sea, 2026-12-25. Only places
whose nearest station has a tide of at least 50 cm count in the first five rows.

| | Beaches | Harbours, marinas | Ferry piers |
|---|---|---|---|
| Germany (North Sea) | 222 of 356 | 122 of 147 | 106 of 120 |
| Netherlands | 79 of 240 | 28 of 42 | 28 of 31 |
| Ireland | 459 of 1,560 | 42 of 86 | 41 of 74 |
| Denmark | 5 of 59 | 6 of 41 | 4 of 5 |
| Faroes | 12 of 111 | 1 of 13 | 1 of 17 |
| Norway (sample of 107) | 12 of 33 | 24 of 37 | 27 of 37 |

In Norway, all 30 places looked at between 61.5° and 66° N had an answer; in the south most have a
tide of less than 50 cm. Together with the coasts without an open source (the United Kingdom,
France, Spain, Portugal; estimated from samples, southern England not counted) that is about an
eighth of the beaches, two fifths of the harbours and half of the ferry piers on western Europe's
tidal coast.

Known gaps where a source exists: Sylt's beaches (the reach is 700 m and the gauge 1.5 km offshore), the
west coast of Denmark, long stretches of Ireland between its stations.

## Left out

| Country | Publisher | Why |
|---|---|---|
| United Kingdom | UKHO, Admiralty Tidal API | needs an account; the free tier forbids keeping the answers; not an open licence |
| France | SHOM | tide predictions are sold under a licence |
| Spain | Instituto Hidrográfico de la Marina, `ideihm.covam.es/api-ihm/getmarea` | works without a key, but for non-commercial use only |
| Belgium | MDK and waterinfo.be | has predictions to 2029, but its disclaimer allows information and non-commercial use only |
| Portugal, Iceland, Jersey | – | no open prediction found (not searched to the end) |

Texts to ask: [licence-requests.md](licence-requests.md#tide-predictions). For coasts without a tide
worth the name (Baltic, Mediterranean) nothing is planned.

## Adding a publisher

A pure parser in `stations.ts` with a real, trimmed answer in `apps/places/test/fixtures/tides/`, an
entry in `TIDE_SOURCES` and one in `feeds.ts`. The apps need no update: the credit and the datum's
name come with the answer. Then run `tides-near.ts` and look at the largest errors.
