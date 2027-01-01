# Map style

Our own MapLibre style for the Protomaps tiles ([ADR 0015](decisions/0015-own-map-style.md)).
The web app builds it at runtime (`apps/web/src/map/style.ts`); the Android app ships an
export of it. Terms (Map style, POI, POI category, Road number, Shield) are in
[GLOSSARY.md](../GLOSSARY.md).

## Where things are

| File (`apps/web/…`)              | What                                                                  |
| -------------------------------- | --------------------------------------------------------------------- |
| `src/map/basemap/palette.ts`     | Colour tables: `WARM_LIGHT`, `DARK`, POI category and shield colours  |
| `src/map/basemap/layers.ts`      | Ground, roads, paths, buildings, boundaries, labels; layer order      |
| `src/map/basemap/pois.ts`        | Every POI kind: category, tier, icon (`POI_KINDS`, `DETAIL_ICONS`)    |
| `src/map/basemap/shield-table.ts` | Road shields: one row per country, which numbers look how, and the sources |
| `src/map/basemap/shields.ts`     | Road shields: parsing `ref`, a row turned into expressions, layout    |
| `scripts/native-shields.ts`      | The Android app's shields without the shield tiles                    |
| `map-icons/`                     | The vendored CC0 POI icons ([README](../apps/web/map-icons/README.md)) |
| `public/map-sprites/<version>/`  | The built sprite (generated, `build-sprites`; the folder is its hash)  |
| `src/map/style.ts`               | Puts it together with overlays, satellite, terrain, the world backdrop |

The tiles are Protomaps' schema **v4** (`version` in the PMTiles metadata);
`scripts/data/download.sh` refuses an extract with another major version. A new major
version can rename kinds and layers: check this style against it before raising
`TILE_SCHEMA_MAJOR`.

## Slim tiles

`data/tiles/basemap.pmtiles` has less in it than Protomaps': the layers, features, attributes and
ids that no version of our apps reads are left out, everything else is as it was (geometries,
order, tiles, format). That is a sixth to a fifth of the bytes: 86.6 → 69.3 MB around Köln,
258 → 214 MB around Luxembourg, and a quarter off the heaviest tenth of Köln's zoom 15 tiles.
`download.sh tiles` does it while it downloads (`scripts/data/convert-tiles.sh slim <url>`, Rust,
`apps/tiles`): the tool reads Protomaps' file itself, with the same few range requests as
`pmtiles extract`, and writes only the slim archive, byte for byte what it would make of an extract.
The shields' tiles are built from the slim one: every road they read is in it. All of Europe
(16.4 million tiles stored): 43.5 → 36.7 GB in 23 minutes on 4 cores, download included, with at most 0.7 GB of memory.

- **What is kept** is in `apps/tiles/keep.json`: rules of a filter, zooms and attributes, one per
  line. `apps/web/scripts/basemap-keep.ts` works them out from every style the web app and the
  Android app can build, from the styles of **every Android version released** (installed apps read
  the same archive; the rules of `android-<version>` are never taken out) and from the code that
  opens tiles itself: the link preview (`PREVIEW_READS`), the search in saved maps, spoken
  landmarks, clicks and 3D buildings (`CLICKED`).
- **How** `owm-tiles` decides: a feature stays if a rule takes it, or might (`within` isn't worked
  out). It keeps the attributes those rules read, and what the filters need to answer as before:
  every filter is asked again on the cut feature.
- Tiles of zoom 14 are the deepest of a downloaded region and of zoom 15 the deepest online: they
  are drawn at every zoom further in, so what those zooms need stays in them.
- **Ids** cost a tenth of a town's tile. POIs keep theirs (`setFeatureState`), buildings only near a
  building part and at a tile's edge. So `feature.id` is `undefined` for most buildings.
- `world-low.pmtiles` is left as it is.

**When a change needs something new** (a layer, a kind, an attribute, a lower zoom), a test fails
until `pnpm --filter @openwebmap/web basemap-keep` has written the new list. The tiles on the server
don't have it until they are built again with that list: **build and swap in new tiles first, then
deploy the change**, or let the style do without for a month. The archive says which rules made it
(`openwebmap:slim` in its metadata, `pmtiles show`). Without a new list nothing needs a rebuild.

`node apps/web/scripts/compare-slim.ts <full> <slim>` checks an archive against the one it was made
from with MapLibre's own evaluator: the same features for every layer of every style, the same value
for every property. `--styles=<dir>` adds the styles of a released app.

## Tiles left out

An archive can leave out the deep tiles of an area that is only there to look around in, and the apps
enlarge the coarser tile there. That is so since Türkiye, the first served country of `COARSE_AROUND` (Georgia and Armenia are the others).

**Where.** The map is one rectangle around all served countries (islands far from it have [their own](rollout-europe.md#remote-islands), always whole), so a country at its edge adds much more than itself: Türkiye adds everything east
of 34.7° E up to the North Cape's latitude. `COARSE_AROUND` in `scripts/data/regions.sh` names such countries. With one of them, the tiles
below zoom 10 stay only where they touch

- the box around all the *other* served countries: what had full detail without this country keeps it, or
- the country's own box and half a degree around it.

`regions.sh` gives that as `COARSE_OUTSIDE` to `convert-tiles.sh`, which passes it on to `owm-tiles` for the basemap and the terrain
(`apps/tiles/src/leave_out.rs`). Tiles that are left out are never downloaded from Protomaps. The terrain's extract comes whole and gets smaller when it is converted.
The archive's metadata name the rule (`owm:coarser_tiles`, `pmtiles show`). The terrain's also name the boxes it was cut to when the region has islands far away
(`owm:boxes`): the header has only one box around all of them, and `download-terrain.sh` takes an archive again only for what it surely has. A real cut at the edge (Syria's coast, 36–37° E, 34.7–35.8° N): basemap 19.0 → 8.9 MB,
terrain 18.8 → 11.8 MB, every tile with full detail byte for byte the same. `COARSE_AROUND=""` makes the whole map.

**The switch waits for the web app.** `download.sh tiles` and `download-terrain.sh` ask the web app that runs (`WEB_URL`, by default the gateway on this
machine) for `/coarser-tile.txt` before they leave anything out, and `swap-staged.sh` asks again before it puts such an archive into service.
`region-update.sh` asks before each part, so search and layers of the new country don't go live alone. A web app that doesn't know the mark has no such
file. Then they stop and say what to do. Where nothing listens (a first setup) the download goes on, and `swap-staged.sh` waits for a gateway that runs. With such an archive in service, don't go back to a web app from before 25 December 2026.
A build host's tiles (`TILES_ON=build`) go live without that look, so `remote-build.sh` has them made whole.

A left-out tile isn't simply missing: it is the eleven bytes `owm:coarser`, compressed like the
archive's other tiles (`packages/shared/src/coarser-tile.ts`). All of them can share one copy.

| In the archive | Web app | Android app |
|---|---|---|
| `owm:coarser` | the coarser tile, enlarged: `pmtiles.ts` answers 404, and MapLibre goes up zoom by zoom because the source is `sparse` | the same: MapLibre Native can't read the tile and keeps the coarser one. Tried with the released 0.9.0: online, with a downloaded region and in the 3D view |
| no entry (open sea) | empty, as before | empty, as before |
| a tile that fails to load | an error as before: never replaced by a coarser one through this, and asked for again | as before |

- **The web app must be deployed before the first such archive.** Versions before this say "The map can't be loaded right now" at zoom 17.
  Released Android apps are fine.
- **The coarser tile has to be there.** Leave out a tile only with a real one above it, and keep the basemap whole up to zoom 10 at least:
  an area saved offline reaches 5 zooms up from the view, at most from zoom 15.
- **Road shields** end at zoom 10 in such an area: their tiles are built from the basemap's roads, and there are none.
- **Contour lines** end a tile before the edge on the web: each tile needs its eight neighbours.
- What reads tiles itself (search in saved maps, contours, height profiles, the link preview's image) takes a left-out
  tile for none.
- Android's 3D view reads tiles in a WebView and has an answer of its own (`TerrainTiles.answer`): 404 for a left-out tile, zero bytes
  for a missing one and for one that couldn't be read.

## POIs

Each kind in `POI_KINDS` (361 of them) has a **POI category**, which sets the circle and label
colour, and a **tier**, which sets the zoom it appears from. A kind that isn't listed is not
drawn (benches, street lamps, trees …). The `pois` layer keeps its id: the app looks POIs up by
it (map clicks, category search, navigation; Android `MapController`), and by `pois_extra`'s
(`POI_LAYERS`).

**Two POI layers.** The basemap leaves out what is tagged only `healthcare=*` or `office=*`:
physiotherapists, psychotherapists, lawyers, insurance agents, tax advisors, government offices
and the Jobcenter (in central Köln 30 % of the health places and nearly all offices; 212,000
named places in the region, 2026-12). `scripts/data/extra-pois.ts` makes points of them for
`overlays.pmtiles` (layer `pois`, [map-layers.md](data-sources/map-layers.md)), drawn by
`pois_extra`: the same look, right below `pois` so the basemap's POIs are placed first. The
same layer has unnamed toilet areas, the places of worship whose
name only Wikidata or a monument list has ([worship-names.md](data-sources/worship-names.md)),
and the shops, doctors and offices only Overture Maps knows (ADR 0020,
[overture-places.md](data-sources/overture-places.md)): their kinds are marked `both`.

**Playground icons come only from `pois_extra`.** The basemap's points lack access tags.
The overlay checks the [Nearby access rules](research/2026-12-nearby-facilities.md#access-and-identity)
on OSM nodes, ways and relations, including named playgrounds. This leaves one playground
icon per eligible object. The land-use fill still shows the physical area regardless of access.

- A kind says which layer has it (`layer`: the basemap's by default, `"extra"`, `"both"`), and
  each layer's expressions list only its kinds: the style stays within its size budget
  (`basemap.test.ts`). The extra layer starts at tier 3 at the earliest: a university's office
  (`office=university`) isn't the university.
- Kinds that come only from the extra layer have their own block in `POI_KINDS`; most offices
  share the briefcase icon.

| Tier | From zoom | Examples                                                         |
| ---- | --------- | ---------------------------------------------------------------- |
| 1    | 13        | hospital, university, station, airport, castle, zoo              |
| 2    | 15        | fire station, police, town hall, school, supermarket, hotel      |
| 3    | 16        | restaurant, café, bakery, pharmacy, doctors, bus stop, playground |
| 4    | 17        | hairdresser, most shops and services, dentist, car repair        |

- Named POIs first. Unnamed ones only from zoom 17, and only toilets, playgrounds, drinking
  water, ATMs and parking (`unnamed` in `POI_KINDS`): people look for these without knowing a
  name.
- The tiles carry the POIs by zoom 15 (Protomaps' `min_zoom` only thins out lower zooms), but
  of what is mapped as an area only the named ones. The extra layer supplies unnamed toilet
  areas and all eligible playgrounds.
  Offline maps on Android are cut one zoom lower (14), so tier 3 and 4 POIs in dense towns
  can be missing offline.
- Categories: food & drink, shopping, services, health, public & emergency, education,
  culture & sights, transport, nature & leisure, lodging. Each has a light and a dark colour
  (`POI_COLORS`), chosen to be told apart from each other and from the road and traffic colours.
- `kind_detail` picks a more specific icon: a place of worship's religion, a restaurant's or
  fast food's cuisine, a pitch's sport (`DETAIL_ICONS`).
- Look: a white icon on a coloured circle with a thin ring, the label beside it in the same
  colour (`text-variable-anchor`: right, left, below, above). Kinds without an icon (forests,
  nature reserves) are a label only.
- While a list of places is open (a category, a chain) or the card of one of its results, the
  web app leaves only landmarks (tier 1), with the public transport layer on the stops too.
  Around a single place found by searching it leaves tiers 1 and 2 and the stops. The open
  place keeps its name (`src/map/QuietPois.tsx`). A town, street or park found by searching
  keeps all POIs. The Android app doesn't do this yet.

## Road shields

`ref` holds a road's numbers separated by `;`, written differently per country ("B 10" in
Germany and Luxembourg, "N230" in the Netherlands and Belgium). The route relations add
`shield_text`, read before the ref (a Belgian way tagged only "E25" on the A602; at Liège
"E25;E40;E42" on the A3, where only the first three numbers fit), and their E numbers as
`network_N`/`shield_text_N` (`e-road`, relations 1–4; up to two are shown). A shield shows
the number without the space after its letters ("B 312" → B312, "L 170 R" → L170 R), and a
number that comes twice (in the ref and a relation, "A 8" and "A8", or twice in the ref) is
shown once. A bare relation number ("1" on the Antwerp ring R1) is left out when the way
has a ref, and so is a `shield_text` holding a list ("A8;A16;E42"). A number is letters
(one or two, or three capitals for the Bavarian district roads, "HAS 23"), then a digit; a
ref that doesn't start like that is a name ("Am Bach") or a motorway exit ("Ast 9 A 10")
and gets no shield.

- **Country** by the middle of the road piece (`countryAt`, `packages/shared`, all of Europe), not
  by the number: `A12` exists in Germany, the Netherlands and Belgium. The build of the shield
  tiles asks once per piece, so the number of countries costs the map nothing. At sea and where a
  country has no row: the neutral shield.
- **Up to three shields** side by side, one symbol layer per slot. Slot 1 is placed first, so it wins collisions.
  E numbers go last, except in Belgium, where they come first. Each number shows from its own
  zoom (below); the ones shown close up without gaps and are centred together (by their
  estimated widths: 0.62 em per character, the fit padding, and the sprite's margin outside
  its content box, which also counts in collisions: an e2e test checks that MapLibre places
  every shield of a group) on the middle of
  each piece of road (`line-center`: the same point in every slot's layer; with `line`
  MapLibre joins touching pieces per layer, and the slots would drift apart where a second
  number begins).
- **Spacing:** a motorway is a dozen pieces in a zoom 9 tile, each with its own shield, so a
  shield keeps room free around it (`icon-padding`: 16 px at zoom 9–10, 8 px from 13; none
  further out, where the town names, placed first, leave room for few shields anyway), which
  thins out the same road's shields (Erfurt at zoom 9: the A71 four times, not seven). Only
  on a group's outer sides: between its own shields the room stays at 2 px. Wider spacing
  hid streets' only shields in Köln, and the POIs and street names placed after the shields.
- **Colours and shapes** follow the signs, one row per country in `shield-table.ts`. A number no
  source gives a colour for keeps the neutral white shield, and so do all numbers of a country
  without a row. A **hexagon** has its points at the top and bottom (Germany's Zeichen 405), an
  **octagon** is a rectangle with cut corners. All shapes are our own drawings. The sources:
  [Americana's shield definitions](https://github.com/osm-americana/openstreetmap-americana/blob/main/src/js/shield_defs.js)
  ("Americana" below, CC0; only its colours), the sign rules themselves, or a wiki page about them.

  | Country | Shields | Source | Neutral: no source |
  | ------- | ------- | ------ | ------------------ |
  | AL | A green octagon | Americana | SH |
  | AT | A, S, B blue; L white, black border | [StVO § 53](https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10011336), Americana | |
  | BA | A green; M blue | Americana | R |
  | BE | N blue; A, B, R white, black border; E numbers first | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Belgium) | |
  | BG | A green; others blue | Americana | |
  | BY | М, Р red | Americana | Н |
  | CH, LI | A red hexagon; main roads blue | [SSV Art. 56](https://www.police.be.ch/content/dam/police/dokumente/police-be-ch/d/sicherheitsunternehmen/signalisationsverordnung-de.pdf) (signs 4.56–4.58) | |
  | CY | A dark green hexagon, yellow number; B, E, F blue, yellow number; no E-road numbers | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Cyprus) | |
  | CZ | D red; others blue | Americana, [Wikipedia](https://de.wikipedia.org/wiki/Straßensystem_in_Tschechien) | |
  | DE | A blue hexagon (only on motorways and trunks: Augsburg's district roads are "A" too); B yellow | [StVO Anlage 3](https://www.gesetze-im-internet.de/stvo_2013/anlage_3.html) (Zeichen 405, 406) | L, St, S, K |
  | DK | 1–2 digits yellow; 3 digits white, black border | [BEK 425/2023](https://www.retsinformation.dk/eli/lta/2023/425) | O (ring roads) |
  | EE | 1–2 digits: main roads red, others yellow | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Estonia) (652a, 652b) | 3 digits and more |
  | ES | motorways blue; N red; the regions' roads orange, green or yellow by class. A letter after the hyphen (Extremadura's "EX-A1") reads as a name: no shield | [OSM wiki](https://wiki.openstreetmap.org/wiki/ES:Normalización), [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Spain) | |
  | FI | 1–39 red; 40–99 yellow; 3 digits white, black border; 4 and more blue | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Finland) | |
  | FO | white, black border | Americana | |
  | FR, MC | A, N red; D yellow; M (métropoles) blue; C white, black border | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Roads_in_France) | |
  | GB, GG, IM, JE | M and A(M) blue; A on trunk roads green, yellow number; other A, B white, black border; no E numbers | [Wikipedia](https://en.wikipedia.org/wiki/Great_Britain_road_numbering_scheme), Americana | |
  | GR | Α green hexagon; ΕΟ blue | Americana | provincial roads |
  | HR | A green hexagon; D blue; 4 digits yellow; L white, black border | Americana | |
  | HU | M blue; 1–3 digits green | [Wikipedia](https://de.wikipedia.org/wiki/Straßensystem_in_Ungarn) | 4 digits and more |
  | IE | M blue; N green, yellow number; R, L white, black border; no E numbers | [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_the_Republic_of_Ireland), Americana | |
  | IS | white, black border | Americana | |
  | IT, SM, VA | A green octagon; SS, SP blue | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Italy) (fig. II 257–259) | SR |
  | LT | A red; 1–3 digits yellow; 4 blue | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Lithuania) | |
  | LU | A, B blue; N red; CR yellow | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Roads_in_Luxembourg) | |
  | LV | A red; P blue | Americana | V |
  | ME | A green; M blue | Americana, [the A-1's sign](https://commons.wikimedia.org/wiki/File:Wegschild_Montenegro_A-1.svg) | R |
  | MK | A green hexagon | Americana | R |
  | NL | A red; N yellow; S white, black border | Americana | |
  | NO | national roads green; county roads white, black border | [Skiltforskriften](https://lovdata.no/dokument/SF/forskrift/2005-10-07-1219) (723.13, 723.15) | |
  | PL | A, S, 1–2 digits red; 3 digits yellow | Americana, [Wikipedia](https://de.wikipedia.org/wiki/Straßensystem_in_Polen) | |
  | PT | A blue; IP green; others white, black border | [Decreto Regulamentar 22-A/98](https://www.madeira.gov.pt/Portals/27/Documentos/Legislacao/1998_10_01_DecReg_22A_98_AprovaoRegulamentodeSinalizacaodoTransito_RST.pdf) | |
  | RO | A green; DX, DN red; DJ blue; DC yellow | Americana, [Wikipedia](https://de.wikipedia.org/wiki/Straßensystem_in_Rumänien) | |
  | RS | A green hexagon | Americana | all others |
  | SE | blue | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Swedish_national_road) | |
  | SI | A green hexagon; H blue; others yellow | Americana, [Wikipedia](https://en.wikipedia.org/wiki/Road_signs_in_Slovenia) (III-80 to III-82) | |
  | SK | D, R red; others blue | Americana, [Wikipedia](https://de.wikipedia.org/wiki/Straßensystem_in_der_Slowakei) | |
  | TR | O orange hexagon; others blue | [KGM's sign standard](https://www.kgm.gov.tr/SiteCollectionDocuments/KGMdocuments/Trafik/erismekontrollukarayollarindatrafikisaretlemestandartlari.pdf), Americana | |
  | UA | М blue, on motorways green | Americana, [Wikipedia](https://de.wikipedia.org/wiki/Fernstraßen_in_der_Ukraine) | Н, Р, Т |
  | XK | R on motorways and trunks green hexagon | Americana | N, other R |
  | AD, GE, GI, MD, MT | | | everything |

  E numbers are green with a white number everywhere (Zeichen 410 in Germany, 4.56 in Switzerland).

- **Zooms** per number, also in the table: motorways and E roads from 6, national roads from 9,
  regional from 11, everything else from 13. A country's lower class that runs on trunk and
  primary roads often starts at 9 too. From 11, E numbers show only on roads without another number:
  zoomed out they help find the way across countries, closer in the national number is the one on
  the exit signs (and a dual carriageway showed "A9 E49 E51" twice). Belgium keeps them, its signs
  show them first; Britain, Ireland and Cyprus don't sign them, so the map doesn't show them there.
- **A new country, or a colour that turned out wrong**, is a change to its row, with the source: no
  code, no new layer. Then `build-shields.sh` for the web (step 3 [below](#changing-the-style)) and
  the export for Android. Only a look that doesn't exist yet needs a line in `SHIELD_LOOKS`
  (`palette.ts`, at the end: the looks' order is part of the strings below) and `build-sprites`.
  Rules are per country and network, never for one road.
- Shield images are stretchable sprites (`icon-text-fit`), one per look. The text colour is
  inside `text-field` (`format`), not a data-driven `text-color`: MapLibre sends a data-driven
  paint expression along with every tile, and this one cost a third of the frame rate while
  panning.
- Every layout property repeats the parsing, so it is kept small: each number becomes one
  string with its zoom and look in front, a character each ("6aA8": zoom 6, blue, "A8"), and the slots
  and zoom steps only move those strings around. The filter only checks that a road has enough
  numbers for the slot; whether a shield shows at the zoom is up to the layout (an empty text
  without an icon draws nothing).
- **Worked out ahead of time**: with the expressions for four countries in the style, every
  MapLibre worker parsed 525 kB of them before it laid out the first tile (~500–600 ms on a
  laptop, several times that on a phone), and evaluated them for every road of every tile.
  `scripts/data/build-shields.sh` (run by
  `download.sh tiles` on each new basemap, before it is swapped in) evaluates them once instead,
  with MapLibre's own evaluator (`shield-values.ts`, `apps/web/scripts/build-shield-tiles.ts`),
  and writes `data/tiles/shields.pmtiles` (layer `shields`): per basemap tile the road pieces
  that show a shield at its zoom, with the basemap's geometry, and per slot `text1`–`text3`,
  `color1`–`color3`, `look1`–`look3` and `offset1`–`offset3` (ems, left out when 0); `alone`
  marks the neutral shields. `color` is always one of the six looks of the first version, so an
  installed app without the later ones (orange, the hexagons …) draws the nearest; `look` is there
  only where the shield has a later one. The map's layers (`shieldTileLayers`, source
  `owm-shields`) only read
  them: one per slot for all countries, and one for the neutral shields (more room on
  their sides, placed first). The number of layers and the style's size don't grow with the
  number of countries. Outside the
  region the neutral shields come from the world overview by expressions
  (`backdrop-roads_shields`).
  The builder reads the archive one directory at a time and sends each worker at most
  128 tile addresses per batch. A worker gets its next batch after SQLite has accepted
  its results. Long runs of identical tiles still get evaluated at every coordinate.
  The archive records the zooms that actually contain shields. The build script runs
  `pmtiles verify` before replacing the previous archive.
- **Android uses the same shield tiles online**. Downloaded regions only contain basemap
  extracts, so there, offline from the tile cache, and on a server without the shield archive the
  app works the shields out itself. Both the phone and Android Auto remember this per server
  until the app process restarts. All of Europe's expressions would be megabytes in the style, so
  `export-native-style.ts` writes a template, `local-shields.json` (`native-shields.ts`), with the
  layers once and each country's parts and outline, and the app fills it in for at most four
  countries (`core/shields/ShieldTemplate.kt`): the one in the middle of the map and those with the
  most area around it. When the map's middle enters another country, the style is built again.
  Here the country is MapLibre's `within` on the borders simplified to ~2 km: a road across a
  border gets the neutral shield, and one within ~2 km of it can get the neighbour's. MapLibre
  reprojects an outline for every road in every layer, so a bounding box says no first and a few
  rectangles well inside the country say yes.

## Place names

The tiles can carry a place (`places`, kind `locality`) one zoom before its `min_zoom`: most
towns from 7, many villages from 10, hamlets from 12. Collisions alone left zoom 7 with more names than
8 (172 against 144 between Strasbourg and Munich, desktop), so below 8 a place shows early
only with roughly 10,000 people or more (`population_rank` 6): 140 names there. Rank 7
(~20,000) halved them, but left little more than Salzburg and Hallein in the Alps on a phone.
At 10, where the villages arrive, the names keep more room around them (`text-padding` 14
instead of 8): 116 names instead of 152 in Upper Swabia. MapLibre takes the padding at the
tile's zoom, a whole number, so the curve changes 10 only; 9 and 11 keep 7 and 9.

## Close zoom

House numbers from 17 (18 in the full tilted map, buildings' `addr_housenumber`), one-way arrows from 16,
paths dashed by type (footway, cycleway, track, steps, bridleway) from 14, car parks from 15,
building outlines, and village and town names larger and in Medium. Road tints stay pale on
purpose: the traffic layer (with a dark casing) draws green to red on top.

## Tilted map

On the web, tilt the full map with the cube or open a link such as
[`#map=17.1/48.2345/9.4015/25/61`](https://openwebmap.org/#map=17.1/48.2345/9.4015/25/61).
Above 10° the style switches while the camera tilts, so the newly visible tiles only
need laying out once. With Terrain selected it waits until the end of the animation,
since changing the terrain would stop the camera. The flat map's building fill becomes
a short ground shadow. A tap looks up the building itself. The full map draws opaque
buildings in one pass. Aerial views keep their translucent buildings and the light map skips them.

Tilted driving uses the same scene without requesting ground imagery. The route and
lane markings draw in front of the buildings. The shader fades walls and trees near
the vehicle using distance along the camera axis. The white turn arrow keeps its own
depth ordering in front of a bridge or roof. Leaving guidance restores the usual
labels, shadows and materials. See also [the native phone and car map](android.md#3d-buildings).

**What is measured and what is guessed.** The basemap supplies outlines, parts,
some heights and addresses. At zoom 14 it merges many neighbours. Draw only the
skyline (24 m and up) and parts there. At 15 and above the worker loads
`models3d.ts` for the detailed view. The page loads the lighting and materials
in `shading3d.ts` on the first tilt. Start the new style immediately so the workers
can build the meshes while those shaders download. Wait to draw the meshes until
the renderer understands their vertex format. If either download fails, fall
back to plain buildings and the usual platform fills and railway markings.

* Keep any mapped height, including the roof. Where it is absent, use the size of
  the outline, the addresses in it and the density and heights of the neighbourhood.
  A small unnumbered building may be a shed, a long one in a farmyard a barn.
  In a tall street check for narrow bays attached along one side of a house.
  At a source boundary, an addressed block can have more evidence on one side.
  Share the taller estimate across slices with the same id when matching parts,
  capped at 18 m. Use 8 m where there is little to go on. Estimates live in the
  feature index and feature state. The source tiles stay unchanged.
* Fit gables, sloping sides or a recessed top to intact outlines. Keep a plain
  extrusion for courtyards, uncertain shapes and outlines cut by the source tile.
  A house usually has a ridge along its length. In a row of narrow houses, look
  for a long wall shared with a similar neighbour and turn the ridge across it.
  When MapLibre cuts the tile again at higher zooms, retain the original ring
  and neighbourhood so both sides agree, even without a building id. A copy
  that only touches the edge from the buffer must add no walls.
* Parts replace an outline only if at least one reaches the ground and their
  combined area accounts for half the footprint. Areas can overlap. This protects
  the main building when only a porch or rooftop extension is mapped.
  A broad upper part with room for several storeys can carry windows and house
  numbers above a podium. A stack of occupied floors can include shallow
  or round sections. Look for adjoining storeys and shafts through the centre.
  A nearly circular upper part can get a low dome when it carries no other
  storey and no shaft passes through its centre. A cut through
  the outline rules out a dome. Where the cut hides the floor plan, require
  at least 24 m of upper floors and as much height as the podium beneath them.
* Use Christian places of worship to recognise churches. Tall narrow parts can
  become steeples and wide round drums can carry domes. When a point and its
  enclosing building share an id, a tower across a source tile boundary
  can use the same church outline after the map settles. A small chapel with a
  recognisable entrance and apse can get a ridge turret when it has no height.
  A projecting square front can suggest a tower. At a crossing, the roof of
  the transept can join the nave along four valleys.
  These forms, the materials, windows and lighting are **illustrations**.
  The tiles do not carry the roof type, use or architectural details.
* Use nearby tracks and platforms to tell a long platform roof from a station
  building. A hall needs several crossings of rail platforms. Use the complete
  footprint for the vault and cut its surface at the tile boundaries. Keep
  unmeasured rooms under low vaults. Give smaller station buildings alongside
  the tracks upper floors and a pitched roof. A station pin alone proves none
  of these shapes. Check several sections along a curved canopy against the
  same platform and place the posts along the bend.
* A small outline containing a matching stop can become a shelter. A food
  counter needs a detached outline for a kiosk. Check neighbouring walls
  before cutting the tile. Industrial areas help identify round storage tanks and
  broad warehouses. A school site can distinguish a classroom block from a
  barn. A building over water at a pier may be a boathouse. A long tapered
  outline wholly in the water can be a vessel.

The window pattern is calculated in the building shader from the position on the wall.
It fades before individual windows become too small to draw. There are no window meshes
or animations. With Terrain selected, elevation colours below the water
and hillshade use the same height tiles. The sky and distant haze follow the map's day
and night colours. Hills and buildings are lit from the west-northwest.
This is a fixed light, independent of the Sun and shade layer.

Woods and forests get a canopy from zoom 15 and scrub gets low bushes from 16.
These are illustrations of the mapped areas. Individual positions and species are
generated. The worker samples the polygons on a grid fixed to the world, skipping
holes and leaving gaps along paths, roads and railways, except in tunnels. Each crown
and its shadow share two triangles. Keep the canopy next to the buildings in the
style so Terrain can draw them together without drawing the ground twice.

From 16.5 a [small colour tile](data-sources/imagery.md#ground-colours-in-3d)
blends into the ground under roads, water, shadows and labels. Match the vector
tile size and distance settings. Detailed meshes use only zoom 17 photos.
Fade in their tints and garden trees between camera zooms 17 and 17.25.
Coarser meshes, including those near the horizon, keep their illustrated roofs.
Coarser photos only tint the ground since they can blend neighbouring roofs
together and move garden trees. Where there are orthophotos, the shader samples
the same point for all vertices of a roof to choose a clay or slate tint. Flat blocks use a point inset from the longest
wall. Pitched roofs use the average of their corners, which can fall outside
a concave footprint. At 17 a bright neutral sample can trigger four more
samples per vertex. Little contrast along both axes suggests a flat roof
and can flatten an inferred gable. Skip this test across photo tile edges. From 17,
dark green patches can also pick out crowns in gardens
and parks. Coarse satellite colours only tint the ground. Data Saver and slow
connections skip the source entirely. In its absence the vector fills and mapped
woods still work.

The existing fills carry the ripples on water, grass and rows in fields. Mapped banks
get a light edge. Draw river and canal lines first so they only show where the water
has no mapped surface. Road widths and stripes indicate road class. They don't give
lane counts or legal restrictions. The route shields, one-way arrows and dotted
pedestrian crossings come from the tiles. At close zooms the worker keeps more of
each road beyond the tile edge so the whole carriageway fits across a seam.
Street names and one-way arrows draw above routes and traffic. From 35° of tilt,
street names and house numbers test against the depth of foreground buildings.
Give each number the height of its own building, even for flat roofs.
Leave courtyard openings clear. The text faces the screen, but its depth
follows a horizontal plane just above the roof so the near edge of a building
cannot cut its own number in half. With Terrain selected, draw traffic
lines before the canopy to keep them in the same pass as the road.
Traffic report icons still draw above the buildings.

From zoom 16 the tracks follow the rail lines, except in tunnels. When a line
doubles back at a switch, end each branch at full width. The shader draws
sleepers and rails on the ballast. At 19 the rails have their own profile
too. Match each platform edge to a nearby parallel track on its outside, so
an island served by underground tracks can stay below the square. A small grid
keeps this search local even at a terminus. Some viaducts are mapped as
buildings under the rails. Look for a pair of tracks running the length of a
low structure, with bridge tags at multiple points. Show masonry arches
under these tracks and carry them across gaps between supports. Raise
adjoining platforms and their unmeasured shelters with the tracks.
Bridge decks, ramps and guardrails follow the mapped lines. Skip an inside
guard where parallel spans overlap. With Terrain on, draw solid road and path
decks on the ground beneath the dashed markings and directions. For railways,
sample heights along the tracks. Give viaducts, their rails, platforms and
shelters a common slope sampled every 16 elevation pixels. At street crossings
and along shared roads, recess the ballast and continue the rails on the
pavement with the directions and traffic. A street passing below a railway
bridge leaves that bridge intact. Embedded tram rails stay on the pavement.
Heights, gauges, widths and clearances are approximate.

Piers follow the shoreline polygons or lines. The map adds football goals and
tennis nets on rectangular pitches whose dimensions fit, unless a mapped sport
contradicts the estimate. A large courtyard matching a mapped pitch can have
sloped stands facing the field. The lines and surface patterns are calculated on the
GPU. These features share the landscape and transport layers with platforms
and rails and need no extra tiles.

**Coverage.** The same rules apply everywhere the basemap has detailed tiles. A
[coarser tile](#tiles-left-out) has no local streets or houses to draw. Terrain needs
the elevation archive too. For a wider map without changing the countries in routing
and search, set `REGION_BBOX` for the [region update](hosting.md#region-data-from-github-actions).
For example, preview a box reaching the Azores, the Canaries and Svalbard without
downloading anything with

```sh
REGION_BBOX=-32,27,70,82 bash -c '. scripts/data/regions.sh; tiles_area; region_json preview'
```

Check the size before building. A custom box disables the coarser margins, and every
extra area inside it costs storage and build time. Keep `TILES_REGION` unset for a
rectangle. Publish the matching basemap, shields, terrain and `region.json` together.
Changing only the bounds in the browser would leave the extra area empty.

**When updating MapLibre**, check `apps/web/maplibre-buildings.ts`. Like the label rule
below, it changes the installed code as Vite loads it. If a hook moves, compare the
`fill`, `line`, `symbol` and `fill_extrusion` shaders, `drawFillTiles`, `drawLineTiles`,
`drawExtrusionTiles`, `drawSymbolElements`, `WorkerTile.parse`, `FeatureIndex.loadVTLayers`,
`FillExtrusionBucket.addFeature` and `sliceVectorTileLayer` under
MapLibre's `src/`. Keep the extrusion vertex format in sync with `maplibre-roofs.ts`,
`maplibre-woods.ts` and `maplibre-structures.ts`. The renderer selects the extra
surface and road shaders by layer id when the style includes `owm-canopy`. Keep
the shader import out of MapLibre's own dependencies. Otherwise the bundler
can move its shared preload helper into MapLibre and delay the search box.
`maplibre-buildings.test.ts` runs the installed worker's clipping and extrusion functions,
and `e2e/drawing.e2e.ts` checks the pixels in a browser. Check both the dev server and a
production build since Vite bundles the worker separately.

## Names keep their direction

MapLibre turns a name along a road over when its last letter is left of its first, and decides
that anew in every frame. In navigation the map is turned with the road, so the road ahead runs
straight up the screen, exactly between the two, and each tiny turn of the map turned its names
over and back. Now a name keeps the direction it was drawn with until it reads more than 20°
past the vertical. The first time a name is drawn nothing is different, so a still map looks as
before. (Seen on the web when cycling, walking, or driving with 3D switched off: the 3D driving
view shows no street names. The Android app has the same rule in its MapLibre,
`apps/android/maplibre/patches/0024-*`.)

**How it gets into MapLibre.** No release has an option for it (6.23.1, December 2026).
`apps/web/maplibre-label-direction.ts` is a Vite plugin that changes MapLibre's file while Vite
loads it: it finds the rule (`requiresOrientationChange` in MapLibre's `src/symbol/projection.ts`)
by the parts the minifier leaves alone and calls our `turnsOver` instead. Every build goes through
it, the dev server's and the e2e tests' too; for that the dev server doesn't pre-bundle MapLibre
(`optimizeDeps.exclude`). A `pnpm patch` would do the same, but MapLibre ships minified: the patch
would be a 700 kB line, to be made again for every version.

**After a MapLibre upgrade** there is normally nothing to do. If the rule isn't found exactly
once, the build, the dev server and `maplibre-label-direction.test.ts` (which runs MapLibre's own
label code) stop with an error that names this section. Then compare `requiresOrientationChange`
in the new version's `src/` with the pattern `RULE`. Once MapLibre has an option of its own (for
MapLibre Native: maplibre/maplibre-native#4904), set that and delete the plugin.

**What it doesn't do.** A name can still turn over when the zoom level changes or its tile is
loaded again, because the new tile's copy of it starts afresh, and while turning at a junction,
when it would otherwise read clearly upside down.

## Satellite

Imagery begins at zoom 5 (`apps/places/src/imagery.ts`: a Sentinel-2 mosaic, from 11 aerial
photos). Below it satellite shows the normal light or dark map; from 5 the imagery, under
light translucent roads and light labels on a dark halo (the dark flavour's, `forSatellite`
in `style.ts`). It is one set of layers, not two: each property that differs switches at
zoom 5 (`untilImagery`: a `step` on the zoom, or the switch added to a curve over the zoom,
or a curve that starts above 5 cut to its first value), and the ground under the
imagery (land use, water, earth) and the casings end there. Shields and one-way arrows keep
their look. The Android app ships `satellite.json` and `satellite-dark.json`.

## The lite map

Where the browser draws WebGL on the CPU (no graphics driver, for example a Flatpak browser
whose NVIDIA runtime is older than the driver) or with Settings → Map detail → Light, the map
is simpler (`lite` in `buildStyle`). It is also drawn at Full HD at most while it moves, and
with the screen's own pixels once it rests (up to 2560 × 1440, `sharpenAtRest` in
`src/map/software.ts`). If labels look smeared at rest, check that first: Settings says when
the CPU draws the map.

## Changing the style

The start map (`src/first`, [ADR 0024](decisions/0024-start-map-in-the-page.md)) draws this style too,
with an interpreter for the expressions the area, line and place name layers use. A new kind of
expression there fails `src/first/style.test.ts`: add it to `src/first/expression.ts`. After a change
of the default view, or of what shows at zoom 5 to 7, run `node apps/web/scripts/first-map.ts`.

1. Edit `palette.ts`, `layers.ts`, `pois.ts`, `shield-table.ts` or `shields.ts`.
2. After a change to POI kinds, icons, shields or colours: `pnpm --filter @openwebmap/web
   build-sprites` (writes `public/map-sprites/<version>/`, the version being the files' hash,
   `sprite-version.ts`, and the Android sprite).
3. `pnpm --filter @openwebmap/web export-native-style` (Android; a test fails while stale).
   After a change to `shield-table.ts` or `shields.ts` (which number at which zoom, colours, texts, slots): rebuild
   the shields' tiles, `scripts/data/build-shields.sh` (main checkout; in a worktree
   `node apps/web/scripts/build-shield-tiles.ts <basemap> <out.mbtiles>` + `OWM_TILES`): the
   web map reads the values from them.
   A layer, kind or attribute the style didn't use before: `basemap-keep`, and new tiles before
   the deploy ([Slim tiles](#slim-tiles)).
   New lines or symbols of a map layer: also in its legend (`src/map/legend.ts`,
   [map-layers.md](data-sources/map-layers.md#legends-and-states)).
4. `pnpm check`, then compare the reference views with a run from before the change:

   ```bash
   pnpm dev:web   # needs the gateway (pnpm infra:up)
   pnpm --filter @openwebmap/web reference-views after   # --only=geisingen-z17,stuttgart-z11 for some
   # the same views of the old code: its dev server in a second checkout (git worktree) on
   # its own port, photographed by this checkout's script (the URL that Vite prints there)
   pnpm --filter @openwebmap/web reference-views before "$before_url"
   ```

   They go to `data/style-reference/<label>/` (13 views + live traffic, light/dark,
   desktop/mobile).
5. `pnpm --filter @openwebmap/web perf` against the old style for anything that adds layers or
   large expressions, and `speed` (`--only=load,jump`, development.md#is-my-build-slower) for
   how long the first view takes and how much more the workers have to do. `perf` measures frame
   times, not how long the workers take to lay out a tile.

The style must stay valid (`validateStyleMin`, tested) and within its budgets: 140 kB for the
web map, 681 kB for the Android app's, and its layer counts (`map.style.*` in
`scripts/ci/perf-budgets.json`, CI's `budgets` job, development.md#performance-budgets). It is built
in the browser, not downloaded, so the size is what MapLibre parses and compiles, once per
worker. The Android figure is the style with the shields of DE, FR, BE and CH filled in;
other sets of four are up to ~11 % more.

The web map lays out its tiles in up to four workers (half the cores, `gl.ts`): MapLibre 6
uses one outside Safari, and every tile then waits for the one before. In Zen on 12 cores,
ten views took 18.5 s with one worker and 10 s with four.
On Android without shield tiles most of it is the shields: every shield layer carries the
country outlines, and every layout property repeats the reading of the numbers.

**Expressions are evaluated per feature, and a `var` isn't cached**: MapLibre evaluates the
bound expression again each time a `var` is read, so a `let` only saves writing it out.
Layered `let`s that each read the one before several times cost multiplicatively; the
shields once took 120 ms per road and Köln's tiles never finished. `shields.ts` reads the
road's properties (cheap) where it needs them and an expensive value only a few times. The
most expensive roads (in Germany and Belgium) take 3–5 ms, a road with one number 0.4 ms. A
test counts how often their shields read the road's properties, which grows with every
re-evaluated `var`: 8,000–15,000 times now, 1.3–4.1 million with the layered `let`s, at most
50,000 (both took 0.2–0.4 µs per read, so roughly 20 ms). It counts rather than times, so a
busy machine doesn't fail it. A value
used in several places is still bound in a `let`, for the size: the style holds each shield
expression ~40 times.

**A list in an `in` is copied per feature on Android**: MapLibre Native copies it twice each time
it is evaluated. Write `["in", x, ["literal", […]]]` as usual: the export turns it into a `match`
with the same answer, which looks the value up in a hash table.

**The areas that fade in have no `minzoom` on purpose** (`landuse_park`, `_farm`, `_residential`,
`_industrial`, `_commercial`), although their tiles are laid out while they are still transparent.
Until a tile is loaded, one from further out stands in for it, on Android usually the one four zooms
up, which is always downloaded along (those in between only stand in if they are stored on the phone).
A `minzoom` takes the areas out of that tile, so they show up late: starting them one or two zooms
below their fade, the first look near Paris at zoom 11.9 differed in 76 % of the pixels. Low enough
for no first look to change (four below the fade), it leaves out 0–2 % of the fills. What did cost
was drawing them while transparent: our MapLibre for Android leaves that out (patch `0010`,
docs/android.md#our-maplibre), as MapLibre GL JS does.
