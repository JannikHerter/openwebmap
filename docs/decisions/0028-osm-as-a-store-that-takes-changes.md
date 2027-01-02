# 0028 — OSM as a store that takes changes, and map tiles made from it in place

Status: accepted (2026-12-25)

## Context
Map, search and routing are built monthly from separate downloads. An edit in OSM reaches our users after
up to 35 days. OSM publishes its changes every minute: an edit is 62 s old on average when its file is
there, 88 s in the 95th percentile.

Looked at:
1. **Rebuild daily**: simple, but a day old at best, and it moves the whole planet or continent for the
   small part of it that changed.
2. **Existing tools** (osm2pgsql + Tilekiln, Overpass, OSM Express, imposm): PostgreSQL or a store 8–12
   times the size of the OSM file, which doesn't fit next to our services. None of them publishes a
   comparison of an updated database with a new one.
3. **A store of our own that takes changes** (chosen), with everything the apps use as a view of it.

## Decision
- **The rule**: everything stored is a function of the current OSM data, never of how it got there. So a
  store that took a million changes has to equal, byte by byte, one built from nothing.
  `owm-living compare` checks that, and stays the judge of every change to this code.
- `engine/tools/owm-living` keeps the objects by place in quadtree cells, each way with its nodes'
  positions in it. Blocks are never changed: a commit writes the new ones to a pack and switches a
  small manifest, so a crash leaves the old version whole. Small packs are put together, up to 4 GB: making one pack
  of all of Europe's store filled a runner's disk. So what is replaced in a large pack stays there until the next build.
- **Map tiles are a view of it**: Protomaps' basemap schema, ported to Rust and compared with the original
  Java. A tile depends only on what is inside its window: shapes are cut first and simplified
  after. A change is drawn as it was and as it is, and only tiles that see a difference are drawn.
  What Planetiler does to the shapes after the schema (what is too small, how lines are joined and rounded)
  is done the same way, so that the same street names have room as on today's map.
- The first zooms (0–11) are drawn from simplified copies in larger cells, kept up to date the same way.
- **A tile reads little more than its own area**, or every edit gets expensive. What would make it read further is kept
  apart, put together: forests and parks that are relations of ways from all over a province, and the names that are
  drawn far from where they belong. An edit that is too small to be seen on a zoom doesn't draw its tiles.
- **Minutes are taken by a fork.** The minutely changes are the planet's; a region's own daily files know
  better what happens at its border. So one store takes the daily files (the base), and the one that is used is a
  fork of it that takes the minutes since. It starts again from each new base, so an error can't stay
  or add up. Packs are never changed, so both share them.
- **Several countries: a new build once a month, and only minutes in between** (2026-12-25, not built yet). Geofabrik's
  daily files are each country's own, and one for all of Europe would miss what the minutes miss: a street that comes
  in over our outer border with old nodes from outside. No change file has their positions, only a new build does. So
  such a mistake can last a month there. In Germany's test day there was none (0 of 5,243,614 blocks). The build runs
  on a runner: for twelve countries it takes 3 h 37 min and 10.4 GB of memory. Comparing it with the old store shows
  what the month got wrong. While they are switched there have to be two stores, 33 GB each.
  **Open: all of Europe.** Its OSM files are twice as large (30.8 GB instead of 15.4). By that a build would need about
  21 GB of memory, more than a free runner has (16), about 7 hours, more than one job may take (6), and two stores
  about 130 GB, more than the server has room for next to its other data. All three are estimates, not measured.
- **An edit may take about two minutes to the map.** One is OSM's own: its file is there 62 s after an edit on average.
- **Protomaps' rules for single places stay** (one university's zoom, the named seas, the zooms by Wikidata item in
  `places.csv`), although we write none ourselves: each one left out would be one more difference to today's map, and to
  the original that ours is compared with.
- **"The same" means two things here.** Two builds of *ours* from the same OSM data are equal, byte by byte: that is the
  rule, and it is tested. Our tiles and *Protomaps'* aren't equal. They have the same schema, so our map style draws
  both, but they differ in what is known to be left out (see Consequences) and in the bytes.
- The ocean, the land and the landcover aren't single OSM objects. They come from Protomaps' archive.
- It is a program for our own machines: files, `curl` and C code (zstd, libdeflate) are fine here, and so are temporary
  files: a new store is sorted in them. What has to fit into memory is mostly the nodes' positions (6 to 7 bytes each).
  Nothing in a client depends on it.

## Consequences
- Nothing uses it yet. The monthly update stays as it is until the whole way to the users is there and
  measured.
- Search and routing data are the next views. Until then this makes only map tiles.
- What an edit may do before somebody looks at it (vandalism) isn't decided here.
- A new version of the schema, of zstd or of the static layers means a new store, not an update.
- How often people read about a place (Protomaps' QRank) isn't loaded: it counts as 0 everywhere. So stations, airports,
  parks, peaks, sights and universities that many read about come at a later zoom than on today's map.
- Shields of roads in the US and the Netherlands need the country of a road. The original reads it from a file
  of borders whose licence isn't stated, so ours leaves it open for now.
- Points for administrative areas (`pois`, kind `administrative`) are left out: no style of ours draws them,
  and each edit of a border way would put a whole country's outline together again.
