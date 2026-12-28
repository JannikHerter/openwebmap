# Street-level imagery: coverage, sources, a 360° viewer (2026-12-06)

Google Maps parity gap from the side-by-side test of 2026-12-06: Street View at
Friedrichstraße / Gendarmenmarkt (Berlin) shows a 16384 × 8192 panorama with arrows to
walk, a date picker and the pegman; openwebmap.org said "No street photos near this place
yet" at the same spot and showed 360° photos flat.

## Summary

- **Matching Google's coverage isn't possible with open data today.** Open street-level
  imagery in our region is good in Amsterdam (the city's own panoramas), fair in Brussels,
  patchy in other cities and almost absent on rural roads. Mapillary, the largest
  crowd-sourced collection, can't be used under its terms (see below).
- **Half of the gap was our own bugs.** The places service asked Panoramax only for
  pictures *looking at* the point (`place_position`), and its image proxy only allowed four
  Panoramax instances. Many pictures of our region sit on other instances (OSM Belgium, a
  private German one with all of Riedlingen's). The coverage layer only drew OSM-FR's
  pictures. All three are fixed on this branch: Berlin Mitte, Riedlingen and half of
  Brussels now show pictures that production can't find.
- **The viewer is built.** 360° pictures now show on a sphere: drag or keys to look
  around, arrows on the ground to walk along the sequence and into side streets, other
  dates of the same spot, the full resolution loaded tile by tile, and the position and
  view direction on the map. It's our own WebGL code (about 4 kB gzipped, loaded with the first 360°
  picture) instead of Photo Sphere Viewer with three.js (about 200 kB).
- **Wikimedia Commons' 360° pictures fill in** where Panoramax has no 360° picture
  (added 2026-12-09): at Gendarmenmarkt, the spot of the Google test, the viewer now opens a
  CC BY-SA 360° picture from a Mapillary sequence its photographer re-published on Commons.

## Why "no street photos" at Berlin Mitte

| Cause | Effect | Fix (this branch) |
|---|---|---|
| `/search?place_position=…&place_distance=0-150` | Panoramax returns only 360° pictures and flat ones *facing* the point: 0 results at 52.516, 13.39, where 4 pictures lie within 150 m | Any picture in a box around the point (30 m first, then 150 m), then the nearest, preferring recent and 360° ones and not MapComplete close-ups |
| Image proxy allowed only `*.panoramax.xyz`, OSM-FR, IGN, MapComplete | Pictures on `images.panoramax.osm.be`, `panoramax.multimodall.com` (Riedlingen), `panoramax-ulm.jjbaur.de` (Berlin), `panoramax.multimob.be` (Brussels) were dropped | The hosts of the federation's instances (`api.panoramax.xyz/api/instances`), loaded at start and daily, except instances with a non-commercial licence |
| Coverage tiles from OSM-FR only (the federated ones timed out in 2026-11) | Amsterdam's, Riedlingen's and OSM Belgium's pictures were not drawn | Federated tiles (as fast as OSM-FR on 2026-12-06), OSM-FR as fallback |
| Little data | Berlin Mitte: 2 % of public road length has any picture | Grow coverage, see below |

Checked against production on 2026-12-06: `GET /api/places/v1/street` at 52.516, 13.39 and
at 48.1575, 9.4727 (Riedlingen) returns `null` on openwebmap.org and a picture from the
branch's service.

## Coverage

Method (`data/street-research/coverage.ts`, not committed: a research script): public roads
(motorway … residential, living street) from our basemap at z15, sampled every 25 m; a
sample counts as covered if a Panoramax picture or sequence from the federated catalogue
(all instances) is within 20 m. Areas are 3 × 3 z15 tiles (about 2.3 km square) in cities,
7 × 7 rurally. 2026-12-06.

| Area | Public road km | Any imagery | 360° | Since Dec 2023 |
|---|---|---|---|---|
| Berlin Mitte | 64 | 2 % | 0 % | 2 % |
| Berlin Kreuzberg | 57 | 4 % | 0 % | 4 % |
| Amsterdam centre | 90 | 99 % | 99 % | 97 % |
| Brussels centre | 104 | 74 % | 65 % | 72 % |
| Luxembourg City | 73 | 39 % | 4 % | 38 % |
| Riedlingen (town) | 40 | 14 % | 0 % | 14 % |
| Cologne centre | 82 | 39 % | 0 % | 12 % |
| Ghent centre | 98 | 24 % | 11 % | 23 % |
| Rural: around Riedlingen | 71 | 0 % | 0 % | 0 % |
| Rural: Brandenburg (Barnim) | 17 | 0 % | 0 % | 0 % |
| Rural: Friesland | 42 | 0 % | 0 % | 0 % |
| Rural: Ardennes (BE) | 22 | 31 % | 31 % | 31 % |
| Rural: Ösling (LU) | 72 | 0 % | 0 % | 0 % |

Google: near complete on public roads in all four countries. Who covers what in Panoramax:
Amsterdam is the City of Amsterdam's panoramas (CC BY 4.0, imported into the Dutch test
instance `nl.panoramax.xyz`); Brussels is OSM Belgium volunteers with 360° cameras on
bikes (`panoramax.osm.be`) and `tykayn` on OSM-FR; Luxembourg and Cologne are a few
individuals on OSM-FR; Riedlingen is one person on `panoramax.multimodall.com`. The Ardennes
figure is one long 360° drive through a small sample: don't read it as typical.

## Sources

| Source | Licence / terms | In our region | Verdict |
|---|---|---|---|
| **Panoramax** (federation: OSM-FR, IGN, OSM Belgium, `nl.panoramax.xyz`, multimodall, MapComplete, ~30 instances) | Per picture, mostly CC BY-SA 4.0 (IGN: Etalab 2.0, one instance CC0, one CC BY-NC-SA). Open API, no key | Above | **Use** (done). Skip NC/ND pictures: `foxel` (Rhein-Sieg, Oberberg) is CC BY-NC-SA |
| **City of Amsterdam panoramas** ("Kernregistratie Panoramabeelden", data.overheid.nl) | CC BY 4.0 | All of Amsterdam, yearly | Already in Panoramax (`nl.panoramax.xyz`): nothing to add |
| **Wikimedia Commons** 360° (`{{Pano360}}`) | Free licences (CC BY-SA, CC0) | 528 within 2 km of Berlin Mitte, 725 in Amsterdam, none found in Brussels, Luxembourg, Riedlingen. Includes Mapillary 360° sequences re-published on Commons (CC BY-SA, e.g. "Mapillary (eserte)") and a CC0 16384 × 8192 panorama at the Konzerthaus on Gendarmenmarkt (Poly Haven) | **Use** (done 2026-12-09): when Panoramax has no 360° picture near the point, Commons' 360° pictures within 30 m, else 150 m, compete with Panoramax's flat one (`street-commons.ts`). Commons has no camera heading and no sequence: no view cone on the map, no arrows to walk |
| **Mapillary** (Meta) | Images CC BY-SA 4.0, but API access needs a registered app (client token) and is governed by Mapillary's Terms: apps must "materially supplement" Mapillary and "not merely redistribute Content"; serving downloaded images from your own servers requires the Mapillary logo and a link per image; §5 forbids copying/distributing the Services except as permitted; commercial use falls under §12 (purposes that don't clearly include a consumer map app); tiles limited to 50,000 requests a day | By far the largest set in Germany (not measured: needs a token) | **No** (asked 2026-12-09): Mapillary won't allow it because OpenWebMap has turn-by-turn navigation (§5(a)), no exception possible; measured coverage and the answer in [2026-12-mapillary.md](2026-12-mapillary.md). Mapillary contributors own their pictures and can upload them to Panoramax too |
| **KartaView** (Grab) | Images CC BY-SA 4.0 | The [newer API check](2026-12-licences-media.md#street-photos) succeeded, with no recent results at the two sample points | No |
| **Berlin Straßenbefahrung** (new 360° survey 2025) | Senate says the derived geodata will be open data; the 2021/22 images are not public, but OSM contributors may use them for OSM (SenMVKU, 2025-05-20, OSM wiki) | Berlin | Asked 2026-12-10 for the panoramas: not a no, but a legal check (privacy) comes first, and Berlin would publish on its own platform before any Panoramax import ([licence-requests.md](../data-sources/licence-requests.md)). Watch: if Berlin publishes them (dl-de/by or zero), import them into Panoramax like Amsterdam's |
| **Flanders 360° image database** (AGIV/Digitaal Vlaanderen) | Only for GDI-Vlaanderen participants, not public | Flanders | No |
| Cyclomedia, Google, Apple, HERE | Proprietary | – | No |

## Viewer

| Option | Size (gzipped) | Notes |
|---|---|---|
| Photo Sphere Viewer 5.15 (MIT) | 201 kB with three.js | Rich (markers, virtual tours, tiles plugin). Panoramax's own viewer uses it |
| Pannellum 2.5 (MIT) | 17 kB | Own WebGL; not an ES module (a global), little activity |
| Marzipano 0.10 (Apache-2.0) | 49 kB | Amsterdam's viewer; tiles, cube maps |
| **Own WebGL** | ~4 kB | One quad and a fragment shader that maps each pixel's direction to the equirectangular image; tiles drawn into one texture |

Sizes: bundlephobia, 2026-12-06; ours: the source without comments, gzipped.

Built: the own viewer (`apps/web/src/street/SphereView.tsx`, lazy-loaded). What a library
would add beyond it is mostly what we don't need (markers, cube maps, gyroscope). The sharp
part is Panoramax's: its 360° pictures come as 8 × 4 full-resolution tiles (e.g. 8000 ×
4000), so the viewer shows the 2048 px picture at once and, after the view rests for
0.35 s, draws the tiles in view into a 4096 × 2048 texture. 4096 is close to 1:1 at a 75°
view on a 1000 px wide viewer, fits every GPU's texture limit and costs a phone 32 MB.
About 12 tiles (~250 kB each) per new view; the places service caches them on disk like
other images.

- Looking around: drag (mouse and touch), wheel and pinch zoom (25–100°), ← → turn,
  + − zoom.
- Walking: arrows on a ring lying on the ground, one per direction: the sequence's
  previous/next picture, and Panoramax's `related` pictures 4–40 m away (other sequences:
  side streets, the other side of a square). ↑ ↓ walk the way one looks / back. The
  view direction is kept when stepping.
- Dates: `related` pictures within 12 m from other months, as a date picker.
- Opening from a place card or the map menu looks towards that place.
- Map: the viewer is docked over the top of the map (not modal); a dot with a view cone
  shows where the picture is and which way one looks, and the map follows when a step
  leaves the visible part.
- No WebGL: the 360° picture is shown flat as before. Flat pictures keep previous/next.

Commons pictures (2026-12-09) open on the same sphere, without arrows (Commons knows no
sequences) and without a view cone (no camera heading: the map shows a dot, and the view
starts at the middle of the picture). The 3840 px thumbnail is loaded at once, about 1.5 MB:
Commons has no tiles. The coverage layer still draws Panoramax's pictures only.

Not done: the Android app still shows 360° pictures flat (`StreetPhotosUi.kt`); it gets
the better search (server side) and the new fields are ignored by its lenient JSON. A
sphere on Android would be the same shader in a `GLSurfaceView`. The "pegman" (drag a
figure onto the map) is covered by clicking the coverage layer and "Street photos here".

## Growing coverage

1. **Ask people in the app.** "No street photos near this place yet" now links to
   Panoramax's guide to sharing pictures (any phone works; GoPro Max is the community's
   360° pick; upload on an instance's website or with the CLI). For Germany there is no
   general community instance yet (forum thread "Deutscher Panoramax Server?", 2026);
   OSM-FR accepts pictures worldwide, `panoramax.multimodall.com` takes Germany and its
   neighbours, OSM Belgium Belgium, `nl.panoramax.xyz` the Netherlands.
2. **Capture apps.** MapComplete (web/Android) and Vespucci upload to Panoramax; the
   German OSM community lends 360° cameras (OSM wiki "DE:Kameraverleih"). A link in
   Settings or the coverage layer's hint could say so.
3. **Public panoramas.** The Amsterdam model: a city publishes its survey panoramas openly
   and Panoramax imports them. Berlin promised open data from its 2025 survey; asked for the
   panoramas themselves on 2026-12-10, it answered "not a no" (a legal check first, its own
   platform before Panoramax). Hamburg's, NRW's and Luxembourg's would be worth asking for too.
4. **Mapillary contributors** own their pictures: they can upload them to Panoramax as
   well (some re-publish on Commons).
5. **Commons 360°** as a second source (done 2026-12-09): fills landmarks and squares in
   Berlin at once. Uploading 360° pictures to Commons (with `{{Pano360}}` and a camera
   location) makes them show up in the app.
6. Uploading through our app (a Panoramax account per user, or one OpenWebMap account
   uploading for everyone) conflicts with "no accounts" and would make us responsible for
   blurring and moderation: not recommended; link out instead.
