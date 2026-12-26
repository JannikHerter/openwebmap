# owm-places

Makes the geocoder's records from OSM, to replace the dumps of [Photon](https://github.com/komoot/photon) that
the search index is built from today. **Not in use yet.**

```
OSM ─► extract ─► places.jsonl ─► (the address rules) ─► addresses.jsonl ─► records ─► records.jsonl
                                                                                          │
                                     a dump of the same second ─► score ◄─────────────────┴─► changes
```

Which street, town and county a place belongs to is found by a program of its own, which isn't here. Everything
between the steps is a file with one JSON object per line. The same input always makes the same bytes: the order
is that of the OSM ids, and there are no time stamps.

| Command | What it does |
|---|---|
| `extract <places> <osm.pbf> [<changes.osc.gz> …]` | Finds the places in an extract, brought up to date with change files |
| `records <places> <addresses> <records>` | Puts names and addresses together, as Photon does |
| `changes <records before> <records> <changes>` | The places that were added, changed or removed |
| `score <records> <dump> <differences>` | Compares with an unpacked dump: the share of equal rows, by kind and field, and of those with the same street, town and postcode ("letter"). It prints which fields count and what isn't compared |

## The files

Positions are `[longitude, latitude]` in units of 1e-7 degrees, as whole numbers. An id is the object and the tag that
makes it a place, `W61510151/highway`: one object can be several places.

**places.jsonl** has lines of four kinds, by their field `is`:

- `place`: `id`, `key` and `value` of its main tag, `admin_level`, `name`, `address` and `extra` (tags), `shape`
- `street`: a relation that says which `houses` belong to which `streets`
- `interpolation`: a way along which house numbers are to be filled in, `value` says how
- `postcode`: a `postcode` that isn't on a place, an `area` or not

A `shape` is a `point`, or a `line` or an `area` with a list of lines. The lines of an area are closed, and a point is in
the area if it is inside an odd number of them.

**addresses.jsonl** has one line per place that is to be shown: `id`, `country` (two small letters), `center`, `kind` (house,
street, locality, district, city, county, state, country, other), `postcode`, and `parts`: the `id` and `kind` of what
it is in. Of two parts with the same kind the first is taken, the other can still be searched for.

**records.jsonl** has Photon's fields for names and addresses, but the index builder can't read it yet. In Photon's
format the lines are wrapped, the object and its main tag have fields of their own instead of `id`, `name` has all
names instead of the local one, and the position is in degrees. Still missing: the main tag's value, importance,
bounds, extra tags, and records for postcodes and for the houses along an `interpolation`.

**Change files** should be the region's own. The planet's work too, but at the edge they bring in new objects of the
neighbours without the old ones around them, so the result isn't the same as from a fresh extract.

## Where the code comes from

`src/tags.rs` and the shapes in `src/extract.rs` are ported from Nominatim's Lua configuration, `src/records.rs` from
Photon. Both are under the Apache License 2.0 (`LICENSE-APACHE`; for the Lua files Nominatim's README says so), named at
the head of each file. The rest is ours.

The other parts of Nominatim are under other licences and nothing here may be made from them: its SQL and its settings are
GPL-2.0-only, which can't be combined with our AGPL-3.0. The address rules are therefore written from scratch, by people
and agents who haven't read them. Please don't explain Nominatim's rules in this folder's code, issues or reviews.
