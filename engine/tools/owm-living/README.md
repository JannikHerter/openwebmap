# owm-living

Keeps OSM's data as a store of objects, takes OSM's change files into it, and redraws the map tiles that look
different after them. Why and how: [ADR 0028](../../../docs/decisions/0028-osm-as-a-store-that-takes-changes.md).
Nothing in production uses it yet.

```bash
cd engine && cargo build --release -p owm-living

owm-living build luxembourg.osm.pbf store        # a new store out of an extract
owm-living tiles store base.pmtiles              # all its map tiles; base: a Protomaps archive, for ocean and landcover (it has to stay there)
owm-living apply store 4927.osc.gz 4928.osc.gz   # takes changes, and redraws the tiles that differ
owm-living compare store other-store             # equal, byte by byte?
owm-living export store map.pmtiles 5.7,49.4,6.6,50.2
```

Extracts and their daily change files: [Geofabrik](https://download.geofabrik.de).

## Where is what

| File | What |
|---|---|
| `pbf.rs`, `osc.rs` | read OSM's files |
| `cell.rs`, `kv.rs`, `blocks.rs`, `store.rs` | the store: cells, packs of blocks, what is in a block, reading |
| `build.rs`, `apply.rs` | a new store, and changes to one. They share only the encoding of the blocks |
| `places.rs` | which relations a tile has to look at |
| `schema/` | which features an object becomes (Protomaps' basemap, see `LICENSE-protomaps`) |
| `draw.rs`, `geometry.rs`, `tile.rs`, `mvt.rs` | an object's shapes, and a tile out of them |
| `lines.rs` | joins a tile's lines, so that a road is one long line with room for its name (from Planetiler, see `LICENSE-planetiler`) |
| `far.rs` | simplified copies for the first zooms |
| `dirty.rs`, `tiles.rs` | which tiles a change touches, and drawing them |
| `base.rs`, `pmtiles.rs` | layers from a finished archive, and writing one |

## The rule, and how it is tested

Everything stored depends on the current OSM data alone, never on the order of changes. So no clock, no random
numbers, no order of a hash map, and only arithmetic that gives the same bits on every machine.

`tests/history.rs` makes random edits and compares the store with a rebuild after each batch. In a crowd of
changes a missed one isn't noticed, so most batches there are a single small edit. When real data shows a
difference, add the edit there as a test of its own: `a_spike_that_goes_away_is_a_change` is one.
