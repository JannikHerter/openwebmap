# owm-places

Makes the dump that the search index is built from, out of OSM. It is to replace the dumps of
[Photon](https://github.com/komoot/photon) that we download today. **Not in use yet.**

```
OSM ─► compute ─► dump ─┬─► geocoder build
                        ├─► changes, with the dump before
                        └─► score, with somebody else's dump of the same second
```

Which street, town and county a place belongs to is found by [`owm-address`](../../crates/owm-address). The same
input always makes the same bytes: the order is that of the OSM ids, and there are no time stamps.

| Command | What it does |
|---|---|
| `compute [--views <qrank.csv>] <country> <dump> <osm.pbf> [<changes.osc.gz> …]` | Makes a dump of an extract, brought up to date with change files. `country`: two small letters for what lies in no border, or `""` if the extract has the border of its country. `qrank.csv`: page views, see [importance](#importance) |
| `changes <dump before> <dump> <changes>` | The objects whose records were added, changed or removed |
| `score <our dump> <dump> <differences>` | Compares record by record: the share that is equal, by kind and field, and of those with the same street, town and postcode ("letter"). It prints which fields count. Every difference is a line in a file |

## The dump

It has the format of Photon's dumps, one JSON object per line: a header, the names of the countries, then a line for
each place with all its records (a house with three numbers has three). An object with two main tags has two lines.

What differs from a downloaded dump:

- `importance` is our own number, see below
- there are no records for postcodes, and none for the houses along an `addr:interpolation`
- the header doesn't say how old the data is
- a position is a point on the place near its middle; a town isn't shown at its label

**Change files** should be the region's own. The planet's work too, but at the edge they bring in new objects of the
neighbours without the old ones around them, so the result isn't the same as from a fresh extract.

### Importance

How well known a place is decides which Paris comes first. Our number comes from
[QRank](https://qrank.toolforge.org), the page views of Wikipedia for each Wikidata item (one file of 126 MB, CC0, made
from Wikimedia's public statistics). `compute` reads it unpacked: `--views <(zcat qrank.csv.gz)`. A place without a `wikidata`
tag has the number of its kind.

The dumps' own numbers come from links between Wikipedia's articles. In Luxembourg, 97 % of the items in OSM are in
QRank, and the order by page views goes with the order in the dump with a rank correlation of 0.71, for towns 0.86.

## Where the code comes from

`src/tags.rs`, the shapes in `src/extract.rs` and which relations `src/compute.rs` reads are ported from Nominatim's Lua
configuration, `src/records.rs` from Photon. Both are under the Apache License 2.0 (`LICENSE-APACHE`; for the Lua files
Nominatim's README says so), named at the head of each file. The rest is ours.

The other parts of Nominatim are under other licences and nothing here may be made from them: its SQL and its settings are
GPL-2.0-only, which can't be combined with our AGPL-3.0. The address rules are therefore written from scratch, by people
and agents who haven't read them. Please don't explain Nominatim's rules in this folder's code, issues or reviews.
