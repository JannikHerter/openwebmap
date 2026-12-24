# Speed limit signs: where is the map wrong?

`apps/signs` compares real signs with the speed limits our router uses and lists the roads where
the limit is probably wrong or missing. The signs come from two sources:

- **open street photos** (Panoramax): it works out where the signs in them stand, on which road and
  for which direction,
- **the sign register of Flanders**, which has that and the day each sign was put up.

The result is a **list for a person to check**. It changes nothing by itself: not our map, not
OpenStreetMap. No automatic edits and no automatic notes: OSM's
[rules for automated edits](https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct)
ask for a discussion with the community first, and [some findings are wrong](#how-good-it-is).

## Open street photos

| | |
|---|---|
| Source | [Panoramax](https://panoramax.fr), the open street photo federation |
| Data | the weekly dump `https://api.panoramax.xyz/data/geoparquet/panoramax.parquet` (27 GB, 126.7 million photos in December 2026, sorted by place) |
| What we take | position, direction, time, field of view, and the boxes with sign codes Panoramax' own detector wrote into `semantics`. No photo is downloaded |
| Licence | per photo: CC BY-SA 4.0 or Licence Ouverte 2.0. Panoramax' rules ask for what is derived in bulk (databases, models) to be published under LO 2.0, CC BY 4.0 or ODbL |
| Also asked | our Valhalla (which road, which limit), the OSM API (is the road still as it was; read only, 200 ways per request) |

### Using it

```bash
apps/signs/check-area.sh 6.12 49.59 6.16 49.63 findings.geojson   # west south east north
```

It needs the local Valhalla (`VALHALLA_URL`, default `http://localhost:8002`) with the area in its
graph. A city takes seconds: DuckDB reads only the area's part of the dump. Every finding has the
way, the limit on the map and on the sign, how many photos and drives saw it, and the nearest
photos with the sign's box, so a person can look:
`https://api.panoramax.xyz/#focus=pic&pic=<picture>`.

**Don't walk areas through Panoramax' search API.** Their
[rules](https://api.panoramax.xyz/llms.txt) forbid it (the dump is there for that), and it
answers 429.

### How it works

1. **Box to line of sight** (`sightings.ts`). The camera's direction and field of view turn a box
   into a compass bearing and an apparent size.
2. **Lines to a sign** (`place.ts`). A sign stands where the lines of several photos cross, at a
   distance that fits its size (0.28 to 1.25 m). The box is narrower than high when the sign is
   seen from the side, which says where it looks.
3. **Sign to road** (`roads.ts`, `compare.ts`). The road beside the sign that runs the way its
   readers drive. The limit is looked up at five points 3 to 45 m after the sign, because a sign
   speaks for the road after it and the map's limit may start a little later.
4. **What is left out**: signs in fewer than 3 photos; under 0.42 m (car parks, roadworks); limits
   below 20 km/h (yards); beyond the road's end; at a fork or
   beside a parallel road, when the other road has the sign's limit; signs the cameras saw while
   they drove on another road.
5. **The road in OSM today** (`osm.ts`). Left out when it has the sign's limit by now. `edited`
   says when somebody edited the road after the last photo. That is no proof that it is right: of
   75 errors confirmed by eye in Amsterdam, 56 had survived a later edit.

German photos are read with Panoramax' French sign model. Speed limits look the same in both
countries; for other signs its codes are not reliable there.

## Flanders

| | |
|---|---|
| Publisher | Flemish government, Department of Mobility and Public Works |
| Data | WFS `https://opendata.apps.mow.vlaanderen.be/opendata-geoserver/ows`, layers `awv:Verkeersborden.Vlaanderen_Borden` (1.7 million signs) and `…_OpstellingenAanzichten` (the side of the post, with its direction) |
| Refresh | days; signs of December 2026 were there in December |
| Licence | [Modellicentie voor gratis hergebruik 1.0](https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0), as the publisher's catalogue says (checked 2026-12-24): free reuse with credit; the publisher is on [OSM's list of contributors](https://wiki.openstreetmap.org/wiki/Contributors) |
| Gaps | some towns are missing (Leuven, Hasselt, Sint-Niklaas, Genk) |

```bash
node apps/signs/src/register.ts 2026 findings.geojson   # the signs put up in 2026
```

Quirks (`flanders.ts`):

- **Ask for the default Lambert 72 coordinates.** In degrees the service rounds to three decimals,
  about 100 m.
- `hoek` is the sign's direction in radians. The convention isn't documented; compared with
  photos of 84 of the signs, the face looks to `180° - hoek`.
- `datum_plaatsing` is `01/01/1950` where nobody knows. A date can also be the day a sign was
  entered or replaced.
- The value is somewhere in the free-form `parameters`. Signs whose parameters say anything we
  don't know are left out.
- **Not used: the "derived speed regimes"** (`awv:Afgeleide_snelheidsregimes`), one value per
  road. Of 30 places where it differs from OSM it was right in 8, OSM in 16.
