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
| Licence | per photo, see [Licences](#licences). Photos with another licence than the four we know are left out (one server has CC BY-NC-SA) |
| Also asked | our Valhalla (which road, which limit), the OSM API (is the road still as it was; read only, 200 ways per request). A German list is about 15 requests. That API is [for editing](https://operations.osmfoundation.org/policies/api/): before this runs regularly, read the ways from an extract instead |

### Using it

```bash
apps/signs/check-area.sh 6.12 49.59 6.16 49.63 findings.geojson   # west south east north
```

It needs the local Valhalla (`VALHALLA_URL`, default `http://localhost:8002`) with the area in its
graph. A city takes seconds: DuckDB reads only the area's part of the dump. Every finding has the
way, the limit on the map (`null`: none tagged, `"unlimited"`: tagged as having none) and on the sign, how many photos and drives saw it, and three
photos with the sign's box, the most readable one first, so a person can look:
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
   readers drive, and that goes on after it. The limit is looked up at five points 3 to 45 m after the sign, because a sign
   speaks for the road after it and the map's limit may start a little later.
4. **What is left out**: signs in fewer than 3 photos; under 0.42 m (car parks, roadworks); limits
   below 20 km/h (yards); beyond the road's end or up to 14 m before it, and at junctions where the next
   road has another name; at a fork or beside a parallel road, a service road or a track, when the
   other one has the sign's limit; signs the cameras saw while they drove on another road; limits
   right below a roadworks sign.
5. **The road in OSM today** (`osm.ts`). Left out when it has the sign's limit by now. `edited`
   says when somebody edited the road after the last photo. That is no proof that it is right: of
   75 errors confirmed by eye in Amsterdam, 56 had survived a later edit.

German photos are read with Panoramax' French sign model. Speed limits look the same in both
countries; for other signs its codes are not reliable there.

### How good it is

**A bit less than two of three findings are right.** We judged random findings by eye, from the photo and
the map: is this limit for everybody, on the named road, and does the map say something else?

| Sample | Right | Wrong | Can't tell |
|---|---|---|---|
| All lists of December 2026 together, these rules | **26 of 42 (62 %, 95 % interval 47 to 75 %)** | 10 | 6 |
| Germany, before the rules about junctions and service roads | 28 of 42 (67 %) | 9 | 5 |
| Germany, also before the roadworks rule, two samples | 46 of 84 (55 %) | 29 | 9 |
| Luxembourg City and seven French towns, an earlier version | 26 of 40 (65 %) | 9 | 5 |

"All lists": rectangles around the Netherlands, Belgium, Germany, and Austria with Switzerland. They
hold 4,047 findings on 3,846 roads, three quarters of them in the part of France that the rectangles
cover. The one around Germany: 28,566 signs placed, 9,330 agree with the map, 2,518 findings on
2,387 roads, 715 of them in Germany. A list depends on the router's map: signs in a country
that isn't in its graph have no road.

Where there is a register, prefer it ([Flanders](#flanders)).

What goes wrong, and why a person has to look:

- **Panels below the sign** ("22-6 h", "lorries only"). Panoramax' data doesn't say when a speed sign has one,
  so a limit for some looks like a limit for all. In 508 signs from the German list, 104 had a panel.
- **Roadworks.** The rule only knows them when the men-at-work sign hangs right above the limit
  and was recognised. (What it drops, it drops rightly: 12 of 12 random Dutch signs were at roadworks.)
- **Yards and car parks** with road-sized signs, and signs at a junction where the road ends.
- **Old photos.** The sign may be gone, so look at `last`.

## Checking the findings in the web app

Layers → **Speed limits to check** shows the findings as dots, and asks one question each: does
the sign's limit apply on this road, for every car at any time? An arrow on the map shows the road
that is meant. The card cuts the sign out of its photo, with the space below it, where a panel would
hang, and says when that photo was taken. Yes and No need that photo on the screen, or
somebody who says they know the place. (A register's sign has no photo.)

**Panels are what people miss.** Of the first 55 Yes, 5 were wrong, and 4 of those were signs with "22-6 h" below
them. So Yes also needs an answer to "What hangs below the sign?", and hours or vehicles there
rule it out. The answer is saved with it (`below`). The card shows the photo with the sign from the front
(`evidence` in `main.ts`): by height alone, as before, 31 % of 2,627 signs were seen from the side, now 4 %.

```bash
node apps/signs/src/publish.ts speed-signs.json photos.geojson flanders.geojson \
  --answers sign-answers.json --answers sign-answers-2.json
```

- **The list** is one file, `data/tiles/speed-signs.json` (`SignChecks` in `packages/shared`), served
  as `/tiles/speed-signs.json`. A server without it doesn't offer the layer. To try a list without
  touching the shared data: `OWM_TILES=<its folder> pnpm dev:web:agent`. All findings of December
  2026 (5,147) are 395 KB compressed, loaded when the layer is on. It carries its licence and
  credits, and the layer shows them and links the list.
- **Answers stay in the browser** (`localStorage`, `owm:sign-opinions`). "Save answers" writes them to
  `sign-answers.json`; the next `publish.ts` takes any number of these files. When the browser has
  no room for them, the card says so, and the file still has all of them.
- **An answer belongs to one sign** (`sameSign`, `packages/shared/src/signs.ts`): the same limit on
  the same road, at most 15 m away and for the same direction, and in a register the same entry.
  So it finds its sign in a later list, and doesn't count for the sign across the road. When two
  signs of a list could be meant and neither is the very one, it counts for none, and both are asked again.
  When lists put one sign on two roads, each road is a question with answers of its own.
- **One answer is an opinion.** The sign stays a question for everybody else. Only when two people
  say yes and nobody says no, it is shown to everybody as a speed sign; after two people's no
  it is asked nobody any more. On their own map, people see their own answer before that of the others. A
  random id in the file (`person`) keeps two files of one person from counting twice: the newest (`saved`)
  replaces the others, because an answer may have been taken back. Whoever makes the list has to know whom
  the files are from: the id proves nothing.
- **A confirmed sign is only drawn on the map.** Routes and the limit shown while driving still
  come from OpenStreetMap: the finding knows where the sign stands, not where its limit ends.
- The photos and their credit come through `apps/places` (`/v1/street`), like the street photo
  viewer's. When Panoramax' catalogue is down, the card says so.

## Licences

Read on 2026-12-26 at their publishers. A list joins all three sources, so **it may only be passed on
under the ODbL 1.0, with the credits it carries** (`license`, `sources` and `photographers` in the
file, `credit` per photo; `sources.ts`).

| Source | What it says |
|---|---|
| Panoramax, [terms for the federation](https://api.panoramax.xyz/llms.txt) | "Pictures are published under LO 2.0 […] or CC-BY-SA 4.0 — always check the `license` field"; "CC-BY-SA derivatives (including derived databases, datasets and AI models) must be published back under LO 2.0, CC-BY 4.0 or ODbL 1.0"; "Attribution is mandatory" |
| [Licence Ouverte 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) (IGN's photos) | reuse and combining allowed; name the source and the date of its last update; made to be compatible with any free licence that asks for attribution |
| Flanders' register, [Modellicentie Gratis Hergebruik 1.0](https://www.vlaanderen.be/digitaal-vlaanderen/onze-oplossingen/open-data/voorwaarden-voor-het-hergebruik-van-overheidsinformatie/modellicentie-gratis-hergebruik) | any lawful reuse, also adapted and commercial (art. 3); name the publisher and, if possible, the year (art. 4); nothing may look official; compatible with licences that ask for attribution, "zoals" OGL, Licence Ouverte, CC BY 3.0, ODC-BY |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) (way, name and limit of each road) | ODbL 1.0: a database derived from it stays under the ODbL |

The ODbL is the only one of the licences Panoramax allows that OSM allows too. The two government licences
ask for no more than credit. Neither names the ODbL itself; that they fit is our reading of
"compatible with licences that ask for attribution".

## Flanders

| | |
|---|---|
| Publisher | Flemish government, Department of Mobility and Public Works |
| Data | WFS `https://opendata.apps.mow.vlaanderen.be/opendata-geoserver/ows`, layers `awv:Verkeersborden.Vlaanderen_Borden` (1.7 million signs) and `…_OpstellingenAanzichten` (the side of the post, with its direction) |
| Refresh | days; signs of December 2026 were there in December |
| Licence | [Modellicentie voor gratis hergebruik 1.0](https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0) ([what it asks](#licences)), as the publisher's catalogue says (checked 2026-12-24): free reuse with credit; the publisher is on [OSM's list of contributors](https://wiki.openstreetmap.org/wiki/Contributors) |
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
- **How good it is:** 36 random findings of 2026, looked at on the map (not at the place): 31 named the right
  road, 3 the wrong one (a sign just before a junction where its road ends), 2 were unclear. The rules that
  came after that drop those three. Signs put up in 2026: 1,102 findings on as many roads.
- **Not used: the "derived speed regimes"** (`awv:Afgeleide_snelheidsregimes`), one value per
  road. Of 30 places where it differs from OSM it was right in 8, OSM in 16.
