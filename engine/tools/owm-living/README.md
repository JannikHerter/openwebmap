# owm-living

Keeps OSM's data as a store of objects, takes OSM's change files into it, and redraws the map tiles that look
different after them. Why and how: [ADR 0028](../../../docs/decisions/0028-osm-as-a-store-that-takes-changes.md).
Nothing in production uses it yet.

```bash
cd engine && cargo build --release -p owm-living

owm-living build luxembourg.osm.pbf store        # a new store out of an extract
owm-living tiles store base.pmtiles              # all its map tiles; base: a Protomaps archive, for ocean and landcover (it has to stay there)
owm-living apply store 4927.osc.gz 4928.osc.gz   # takes changes, and redraws the tiles that differ
owm-living follow folder luxembourg.poly https://download.geofabrik.de/europe/luxembourg-updates
                                                 # keeps folder/live up to date by the minute; folder/base is the store built above
owm-living compare store other-store             # equal, byte by byte?
owm-living export store map.pmtiles 5.7,49.4,6.6,50.2
```

Extracts and their daily change files: [Geofabrik](https://download.geofabrik.de).

## Several countries in one store

`follow` can't keep that one right yet: the daily files are each country's own, and what one of them deletes can still be
in its neighbour. What is decided instead: a new build once a month, and only the planet's minutes in between
([ADR 0028](../../../docs/decisions/0028-osm-as-a-store-that-takes-changes.md)). By hand:

```bash
# 1. the extracts of one and the same day, by its date (`-latest` can be another day for each), and their outlines
curl -LO https://download.geofabrik.de/europe/liechtenstein-261225.osm.pbf -LO https://download.geofabrik.de/europe/liechtenstein.poly
curl -LO https://download.geofabrik.de/europe/monaco-261225.osm.pbf -LO https://download.geofabrik.de/europe/monaco.poly
# all of OSM's changes up to this time are in an extract. It has to be the same for all of them: 2026-12-25T21:21:35Z
osmium fileinfo -g header.option.osmosis_replication_timestamp liechtenstein-261225.osm.pbf
osmium fileinfo -g header.option.osmosis_replication_timestamp monaco-261225.osm.pbf
osmium merge -o map.osm.pbf liechtenstein-261225.osm.pbf monaco-261225.osm.pbf
cat liechtenstein.poly monaco.poly > map.poly
# 2. the store. It is at sequence 0: the merged file doesn't say any more which changes are in it
owm-living build map.osm.pbf store
owm-living tiles store base.pmtiles
# 3. the planet's last minute that isn't later than that time: 7430858
curl -L https://planet.openstreetmap.org/replication/minute/007/430/858.state.txt
# 4. a fork that knows it has that minute, and the minutes after it, 60 at a time
owm-living fork store live 7430858
curl -Lo 7430859.osc.gz https://planet.openstreetmap.org/replication/minute/007/430/859.osc.gz
curl -Lo 7430860.osc.gz https://planet.openstreetmap.org/replication/minute/007/430/860.osc.gz   # and so on
owm-living minutes live map.poly 60 7430859.osc.gz 7430860.osc.gz
```

The minute in step 3 has to be the right one. A later one leaves a gap: what was edited in between is missing. An earlier
one can bring things that don't belong there: a point that came into the region and left it again before the extract
was made isn't in the extract, but the store keeps it once it has seen it. Both last until the next build.

## Where is what

| File | What |
|---|---|
| `pbf.rs`, `osc.rs` | read OSM's files |
| `cell.rs`, `kv.rs`, `blocks.rs`, `store.rs` | the store: cells, packs of blocks, what is in a block, reading |
| `build.rs`, `apply.rs` | a new store, and changes to one. They share only the encoding of the blocks |
| `sorter.rs` | sorts what doesn't fit into memory, for a new store |
| `follow.rs`, `region.rs` | follows OSM by the minute, and what of the planet's changes belongs to a region |
| `places.rs` | which relations a tile has to look at |
| `schema/` | which features an object becomes (Protomaps' basemap, see `LICENSE-protomaps`) |
| `draw.rs`, `geometry.rs`, `tile.rs`, `mvt.rs` | an object's shapes, and a tile out of them |
| `lines.rs` | joins a tile's lines, so that a road is one long line with room for its name (from Planetiler, see `LICENSE-planetiler`) |
| `far.rs` | simplified copies for the first zooms, and for the close ones what would make a tile read far beyond its edges |
| `dirty.rs`, `tiles.rs` | which tiles a change touches, and drawing them |
| `base.rs`, `pmtiles.rs` | layers from a finished archive, and writing one |

## Two stores: right, and early

OSM publishes its minutely changes only for the whole planet, and a store of one region can't know everything they
mean at its border: a new street there can use an old node from outside. Geofabrik's daily files for the region know
it, a day late. So `follow` keeps two stores. `base` takes the daily files. `live` is a fork of it (the packs are
shared, so it takes hardly any space) plus the minutes since. When a new day comes, a new fork takes the place of the
old one, and with it goes whatever the minutes got wrong. The log says how much that was. The old one stays a day
longer, to go back to.

## What isn't on the map

Where OSM's data has a mistake, or we don't have all of it, the store has what OSM says, and the map leaves it out:

- A road has a gap where the position of a point isn't known (at the region's border, see above).
- An area or a line in more than about four million tiles of zoom 15 isn't drawn (`MOST_TILES` in `draw.rs`): a wood
  as large as a continent is a mistake or vandalism. The program says it when a change brings one. It is a rule
  about the thing itself, so a new store leaves out the same ones.

## The rule, and how it is tested

Everything stored depends on the current OSM data alone, never on the order of changes. So no clock, no random
numbers, no order of a hash map, and only arithmetic that gives the same bits on every machine.

`tests/history.rs` makes random edits and compares the store with a rebuild after each batch. In a crowd of
changes a missed one isn't noticed, so most batches there are a single small edit. When real data shows a
difference, add the edit there as a test of its own: `a_spike_that_goes_away_is_a_change` is one.
