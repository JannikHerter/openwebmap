# Elevation without elevation tiles on the serve host (2026-12-10)

Part of the scale-up experiments (`2026-12-server-limits.md`, `scripts/bench/footprint.py`).
Question: can the serve host do without `data/valhalla-elevation` (94 SRTM `.hgt` tiles,
2.44 GB for DE + NL + BE + LU, ~29 GB for Europe by the terrain extract's size) without
worse elevation profiles or slower answers? Result: yes, ADR 0017. Measured on the dev
machine (12 cores at load 40–70 from other threads: timings are noisy, A and B were run back
to back and repeated). Scripts and raw results:
`~/.t3/projects/openwebmap/data/research/scale-2026-12/elevation/` (`scripts/`, `results/`).

## Who reads the elevation tiles

- **Route profiles do not.** Valhalla 3.9.3 answers `elevation_interval` from the graph
  (`tyr/serializers.h` `get_elevation` over the trip's edges; `thor/triplegbuilder.cc`
  `SetElevation` decodes the heights the build stored per edge: ≤ 32 m apart, 0.25 m steps,
  node heights at the ends; bridges, tunnels and ferries interpolated by
  `mjolnir/elevationbuilder.cc`). An experiment Valhalla (`valhalla_service` on the real
  graph, `--memory 3g`, read-only mounts) with the full elevation folder and with an empty
  one gave byte-identical answers for 13 hand-picked routes (flat Netherlands, Limburg, Alps
  foothills, Luxembourg valleys; bike and walk) and for 80 random bike/walk routes with
  alternates and 3-stop trips (192 legs, 76,264 samples, none without data).
- **`/height` does** (`loki` worker's `skadi::sample`). Its only caller is the places
  service's weather card (`mosmix.ts`, the station at about the place's height). No client
  calls it, and the gateway exposed it for nothing.

So `2026-12-server-limits.md`'s "no `/height` or bike/walk profile since the reboot" read
too much into the empty page cache: profiles never touch the tiles.

## Option (a): Valhalla's compressed tiles

`skadi/sample.cc` reads `.hgt.gz` and `.hgt.lz4` (lz4 is compiled into the image). Each
loki worker keeps its own cache of up to 50 tiles, each unpacked whole into a 26 MB `malloc`.
Same 16 tiles, 4 server threads, `results/bench-formats.jsonl` (order raw gz lz4 lz4 gz raw):

| | disk (16 tiles) | `/height` cold p50/p95 | warm, 4 clients p50/p95 | anonymous memory | bike route + profile p50 |
|---|---|---|---|---|---|
| raw `.hgt` | 396 MB | 8.1–9.9 / 20–24 ms | 3.5–8.6 / 22–31 ms | 0.23 GB | 31–42 ms |
| `.hgt.gz` (gzip -6) | 131 MB (33 %) | 88–100 / 163–189 ms | 4.6–5.9 / 42–63 ms | **1.8 GB** | 27–63 ms |
| `.hgt.lz4` (-9) | 143 MB (36 %) | 25–32 / 46–73 ms | 3.8–4.8 / 40–42 ms | **1.8 GB** | 30–53 ms |

Route latency is the same within the noise (profiles don't read the tiles). Packed tiles
trade disk for 1.6 GB more memory per 16 tiles touched (worst case 4 workers × 50 × 26 MB =
5.2 GB) and slower cold lookups. Not worth it.

## Option (b): heights from the terrain archive

The map already ships `terrain.pmtiles` (Mapterhorn: 1 m lidar DTMs of every German state,
AHN, Flanders, Wallonia, Luxembourg, Copernicus GLO-30 elsewhere; z12 ≈ 12 m per pixel,
lossless WebP, Terrarium encoding).

Profile quality, the 13 routes sampled every 30 m (`results/compare-profiles.json`; RMS
against terrain z12; climb as the app computes it, median of 5 then a 5 m hysteresis):

| route | climb today (graph) | SRTM direct | terrain z12 | RMS graph vs z12 |
|---|---|---|---|---|
| Utrecht–Amersfoort | 33 / 38 m | 33 / 38 | 10 / 6 | 4.3 m |
| Amsterdam–Haarlem | 16 / 18 m | 19 / 18 | 0 / 0 | 3.0 m |
| Rotterdam–Gouda | 16 / 19 m | 17 / 22 | 6 / 5 | 3.3 m |
| Amsterdam–Utrecht | 26 / 24 m | 24 / 22 | 10 / 11 | 2.4 m |
| Maastricht–Valkenburg | 88 / 74 m | 97 / 84 | 89 / 69 | 3.1 m |
| Murnau–Garmisch | 119 / 105 m | 122 / 108 | 90 / 75 | 3.6 m |
| Füssen–Neuschwanstein (walk) | 214 / 59 m | 221 / 65 | 204 / 41 | 7.9 m |
| Bad Tölz–Lenggries | 35 / 12 m | 36 / 14 | 38 / 12 | 3.1 m |
| Berchtesgaden–Königssee (walk) | 71 / 53 m | 73 / 53 | 66 / 47 | 4.0 m |
| Vianden–Diekirch | 115 / 135 m | 119 / 135 | 106 / 114 | 5.3 m |
| Esch-sur-Sûre–Wiltz | 217 / 164 m | 237 / 185 | 205 / 149 | 8.9 m |
| Echternach–Berdorf (walk) | 210 / 0 m | 217 / 5 | 208 / 0 | 13.8 m |
| Luxembourg Grund–Kirchberg (walk) | 49 / 7 m | 48 / 6 | 48 / 7 | 5.6 m |

The graph's profile is SRTM (RMS 0.3–1.1 m against sampling the tiles directly). The terrain
is the better model: SRTM's noise reads as 16–33 m of climbing on flat Dutch routes, and on
1,529 random points the largest differences are the Hambach and Garzweiler open-pit mines
(SRTM from 2000: 95 m, terrain: −208 m) and the North Sea. Profiles from the terrain in the
clients, though, would lose the build's bridge and tunnel interpolation and cost each
client ~60–125 kB per z12 tile along the route plus decoding (web and Android): not done.
Better: build the graph's heights from the terrain (see Follow-ups).

For the weather card (`results/points.json`, `scripts/mosmix_choice.py`): the station with
terrain z12 heights is the same as with SRTM at 1,516 of 1,529 points (99.1 %; z10: 99.2 %;
with no height at all: 84.7 %). |terrain − SRTM| p50 2.6 m, p95 20 m.

## What was built

`apps/places/src/terrain/`: a lossless WebP decoder (RFC 9649; bit-identical to libwebp on
247 real terrain tiles of zooms 5–12, and on 24 generated fixtures covering palettes,
alpha and every transform), a PMTiles v3 reader, and `terrainHeight` (bilinear on z12,
decoding a tile only down to the row it needs, 16 tiles kept). The weather card asks it
first and Valhalla's `/height` only where it has no height. Valhalla, the gateway and the
deploy script no longer use the elevation tiles on the serve host.

Agreement with an independent Python sampler on the real archive: max 1.36 m, at tile edges
(the TS code uses the edge pixel instead of the neighbour tile). End to end, places with
Valhalla unreachable: Torfhaus (790 m) gets Schierke, not the Brocken, as documented.

### Latency and memory, before/after (`scripts/height-ab.ts`)

Same 200 random points per round, 3 rounds, fresh container and both files dropped from the
page cache per round, A and B alternating; every lookup needs another tile (worst case: in
real use nearby places share tiles):

| | cold p50 / p95 | warm page cache p50 / p95 | CPU in places, p50 |
|---|---|---|---|
| before: places → Valhalla `/height` (raw `.hgt`) | 3.4 / 11.6 ms | 1.8 / 6.3 ms | 1.4 ms |
| after: `terrainHeight` in places | 7.5 / 23.6 ms | 6.2 / 20.7 ms | 5.9 ms |
| after, the same tile again | 0.0 ms | 0.0 ms | – |

(An earlier run at load ~65, before decoding only the needed rows: after 24.9 / 126 ms,
before 7.3 / 44 ms.) So a weather card whose tile isn't cached waits ~4 ms longer at p50,
~12 ms at p95 — next to a DWD fetch of hundreds of ms on a station not yet cached, and a
round trip to the user. Memory: up to 16 × 1 MB of decoded tiles in places (heap 15 MB, array
buffers 13 MB after the run); Valhalla saves its 26 MB-per-tile risk of option (a) and
nothing else (raw tiles were page cache only).

### Disk

`footprint.py --compare baseline-dev.json`: all served data 52.64 → 50.21 GB (−2.44 GB,
−5 %; the tiles now count as a build input). For Europe the projection drops from 308 to
279 GB _(estimate: the baseline's projection minus its 29.25 GB of elevation)_. The serve
host's existing copy has to be deleted by hand once this is deployed (hosting.md#seed).

## Follow-ups

- **Graph heights from the terrain archive** (build host): write 1″ `.hgt` tiles from
  `terrain.pmtiles` z12 before `build-routing.sh` and drop the SRTM download (Europe: ~29 GB
  less on the build host, no AWS download). Better profiles and grades (numbers above);
  changes bike routing through `use_hills`, so it needs a route comparison before/after.
- The phone's offline routing tiles are cut from the graph, so offline profiles should have
  heights too; `OfflineRoutingTest` still says the phone has none. Worth a check.
