# 0017 — No elevation tiles on the serve host: heights from the graph and the terrain archive

Status: accepted (2026-12-10); amended 2026-12-12 (the hiking Stages)

## Context
The routing build samples SRTM ("Skadi") elevation tiles into the graph: grades for the bike
and walking costing (`use_hills`) and the heights along every edge. Until now the serve host
also kept the raw tiles (`data/valhalla-elevation`, 94 × 25.9 MB = 2.44 GB for DE + NL + BE +
LU, ~29 GB for Europe by the terrain extract's size) and mounted them into Valhalla, for
`/height` and, as the docs said, for the routes' elevation profiles. The box also keeps the
terrain archive (`data/tiles/terrain.pmtiles`, Mapterhorn, z12 ≈ 12 m per pixel, 1.5 GB;
Europe 18 GB) for the map's hillshade, 3D relief and contour lines: elevation stored twice.

Reading Valhalla 3.9.3 (`tyr/serializers.h` `get_elevation`, `thor/triplegbuilder.cc`
`SetElevation`) and measuring (research/2026-12-elevation.md):

- A route's `elevation_interval` profile is read from the graph (heights along each edge at
  ≤ 32 m spacing, 0.25 m precision, node heights; bridges, tunnels and ferries interpolated
  at build time), never from the elevation tiles. With an empty elevation folder 80 random
  bike and walking routes (192 legs with alternates, 76,264 samples) and 13 hand-picked ones
  came back byte-identical.
- The only runtime reader of the tiles is `/height`, and the only caller is the places
  service's weather card (`mosmix.ts`): it prefers a forecast station at about the place's
  height. No client calls `/height`.
- Valhalla's compressed tiles (`.hgt.gz`, `.hgt.lz4`, 33–36 % of the size) are no way out:
  each worker unpacks a whole 26 MB tile into its own cache (up to 50 per worker), so
  anonymous memory went from 0.23 to 1.8 GB with 16 tiles and 4 workers, and a cold `/height`
  from 8 to ~100 ms (gz) or ~30 ms (lz4).

## Decision
1. **The serve host keeps no elevation tiles.** Compose no longer mounts
   `data/valhalla-elevation` into Valhalla, the gateway no longer exposes `/api/route/height`,
   and `remote-build.sh`'s fetch no longer copies the tiles to the serve host. The build host
   keeps them (`build-routing.sh` unchanged); a fresh build host downloads them (seed still
   copies them from a serve host that has them).
2. **The weather card's ground height comes from the terrain archive**, in the places service
   (`apps/places/src/terrain`, since 2026-12-12 `packages/shared/src/terrain`): a PMTiles reader and a lossless WebP (VP8L) decoder of our own
   (Node has no image decoder; `sharp` would add ~30 MB of native code for this one use),
   bilinear on z12, the last 16 decoded tiles kept. Valhalla's `/height` stays as the fallback
   where the terrain has no height (no archive in a development setup, or outside it).

## Consequences
- 2.44 GB less on the serve host now, ~29 GB for Europe _(estimate)_; nothing more in RAM
  (the tiles were never in the page cache in four days of use).
- Route profiles are unchanged (same bytes). The weather card picks the same station as with
  SRTM at 99.1 % of 1,529 random points; the differences are mostly the Rhenish open-pit
  mines (SRTM from 2000 is up to 300 m too high there) and the sea: the terrain is the better
  model. The decoder matches libwebp bit for bit on 247 real terrain tiles.
- A height lookup that needs a new tile is slower: p50 7.5 ms / p95 24 ms (decoding the tile
  down to the needed row, ~6 ms CPU) against 3.4 / 12 ms for a cold `/height`, measured back
  to back; with a cached tile it costs nothing. Next to a forecast fetch from DWD and the
  round trip to the user this is small.
- The terrain archive becomes a dependency of the places service (a read-only mount of
  `data/tiles`; a terrain update is picked up within a minute).
- Not done here: building the graph's heights from the terrain archive instead of SRTM. It
  would make the profiles better (on flat Dutch routes the app shows 16–33 m of climbing
  where the terrain has 0–10 m) and the build would need no SRTM download, but it changes
  bike routing (grades) and needs its own comparison.

## Amendment (2026-12-12): the hiking Stages
The context missed a caller: the transit service timed the Stages of hikes by public
transport (`apps/transit/src/hikes.ts`, #179) with heights from `/height` every 50 m. On the
serve host every height came back null, the service took that for flat ground, and every
Stage showed "↑ 0 m ↓ 0 m" with a DIN time on the flat (alpine Stages hours too short). So
the transit service now reads the terrain archive too (`apps/transit/src/heights.ts`; the
reader moved to `packages/shared/src/terrain` for both services; `data/tiles` was mounted
already), `/height` only where the terrain has no height. A point with no height at all
leaves the climb unknown: the answer has no `ascentM`/`descentM`, and the clients show none.
On 424 Stages of random routes the terrain's ascent is a median 43 m below SRTM's (Spreeweg
in Berlin: 10 m against 221 m); ~40 ms more per answer, ~85 MB more memory
(docs/data-sources/transit.md#hikes).
