# owm-places

Makes the dump that the search index is built from, out of OSM. It is to replace the dumps of
[Photon](https://github.com/komoot/photon) that we download today. **Not in use yet.**

```
OSM ─► compute ─► dump ─┬─► geocoder build
                        ├─► changes, with the dump before
                        └─► score, with somebody else's dump of the same second
living store ◄─► records, apply, follow: the same records, kept up to date by the minute ─► since: what changed
```

Which street, town and county a place belongs to is found by [`owm-address`](../../crates/owm-address). The same
input always makes the same bytes: the order is that of the OSM ids, and there are no time stamps. (`compute` writes houses
and streets that can get their town's postcode after all others: it knows the towns' postcodes only then.)

| Command | What it does |
|---|---|
| `compute [--views <qrank.csv>] <country> <dump> <osm.pbf> [<changes.osc.gz> …]` | Makes a dump of an extract, brought up to date with change files. `country`: two small letters for what lies in no border, or `""` if the extract has the border of its country. `qrank.csv`: page views, see [importance](#importance) |
| `changes <dump before> <dump> <changes>` | The objects whose records were added, changed or removed |
| `score <our dump> <dump> <differences>` | Compares record by record: the share that is equal, by kind and field, and of those with the same street, town and postcode ("letter"). It prints which fields count. Every difference is a line in a file |
| `records [--views <qrank.csv>] <store> [<dump> [<time>]]` | The same inside a store of [`owm-living`](../owm-living): makes all records if there are none of this version or there are new page views, and writes them as a dump, or to a pipe if it is `-`. `<time>`: how old the data is, for the dump's header |
| `prepare [--views <qrank.csv>] <store>`, `share <n>/<of> <store> <file>`, `join <store> <files…>` | What `records` does, on several machines: see [a large store](#a-large-store) |
| `apply <store> <changes.osc.gz> …` | Takes the region's daily files into the store, records included. Each has to be the next one: their names are the numbers |
| `follow <folder> <region.poly> <daily url> [once]` | `owm-living follow` with records: keeps `<folder>/live` up to date with OSM |
| `mark <mark> <store>` | Remembers in the folder `<mark>` how the store is now, for `since` |
| `since <mark> <store> <changes>` | Which records changed since `<mark>`, with what they are now, and sets the mark anew |
| `check <store> <new store>` | Makes all records anew in a fork of the store, and compares byte by byte |

## Records that follow OSM

`src/living.rs` keeps the records in the living store, in pieces of about 6 km. The address rules say how far each object
can be felt (`Thing::reach`) and where an object's own address comes from (`Thing::looks_at`). So

- a piece is made from what reaches it, never from the whole country in memory
- after a change only the objects that look at where it is felt are asked again. A new house number is felt for 500 m, a
  village for 15 km, a border in all of its area

**What is stored is a pure function of the OSM data.** After any edits it has to be, byte for byte, what a new store gets.
A test with random edits checks it, and `check` a real store. In Luxembourg after four days: 206,529 blocks, none differ.

A house without a postcode, near which nobody says one, gets that of its town if nearly all houses there have the same, or
else that of its municipality. The other houses there can be far away, and one edit there could change all of them. So its
record is stored without a postcode, with the names of the two. The store counts for each of these places which postcodes its
houses have, and in which pieces some have none. `records` and `since` put the postcode in when they write a record. If a
place has another postcode now, `since` also looks at the pieces where nothing else changed.

A reader that wants only what changed, like a search index, keeps a mark: `owm-places mark <mark> <store>` puts a fork of the
store there, which shares its files and takes no space. `since` compares the two, and only then the new one takes the old
one's place. So nothing is lost if the reader was away, if the run was stopped, or if the live store started again from a new
day. Each line has the id of an object, a postcode (`lu 1234`) or a country (`country lu`: its names, which no other record
has), `added`, `changed` or `removed`, and all the records it has now. A store whose records aren't finished is refused.

The reader removes the file once what it has made of it is safe on the disk. Until then `since` refuses to write another one there:
the mark has gone on, so these changes are nowhere else. If a run was stopped after it had set the mark, the next one hands out its
changes, says so, and a further one has what came after them.

A store with records takes changes only through this program: `owm-living` alone would leave them as they were, and refuses.
After a new version of the rules or the format (`VERSION`) `records` makes them all again.

The page views for the importance are in the store too (60 MB): of all Wikidata items, because the next edit can link any of
them. They stay as they are until `records --views` brings newer ones, which makes all records again.
When following, stop `follow` and run it on `base`: `live` has them from the next day on.

## A large store

All records of twelve countries take one GitHub runner three hours, and Europe's would take longer than a job may run there. So the work
can be split: `prepare` once, then on each machine a copy of the prepared store and `share 1/4 …`, `share 2/4 …`, then `join` with the
files of all. The store is then the same, byte for byte, as after `records`. Every preparation has its own number (`prepared` in the
manifest), and every change of the data takes it away: `share` and `join` refuse a store that wasn't prepared last, and `join` takes only
a whole set of shares of this preparation.

All of Europe (47 extracts of 25 December 2026, without Belarus, Russia and Ukraine), on runners with 4 cores and 16 GB:

| Step | Time | Memory |
|---|---|---|
| `prepare` | 51 min | 2.6 GB |
| four times `share`, two at a time | 1:02 to 1:22 h each | 3.0 to 4.7 GB |
| `join` | 4 min | 3.4 GB |
| writing the dump (`records <store> -`) | 8 min | 0.7 GB |

That made 141,785,172 records, 7.0 GB in the store, before Czech and Slovak houses had records of a second address.

## The dump

It has the format of Photon's dumps, one JSON object per line: a header, the names of the countries, then a line for
each place with all its records (a house with three numbers has three). An object with two main tags has two lines.
A Czech or Slovak house on a street mostly has two addresses, "Kopečná 274/36" and "Staré Brno 274" (`Answer::in_place` of the
address rules), and records of both in its line. A Czech one has only the first where neither it nor a house near it says which
part of the town it is in.

What differs from a downloaded dump:

- `importance` is our own number, see below
- a postcode is in the middle of the houses that have it, and its box is two standard deviations of theirs to each side. An area of
  its own (`boundary=postal_code`) counts like one house
- a postcode is in the town that most of its houses are in, as the address rules say (`postcodes::answer`). It can also be found
  with every other town that one house in 20 is in
- the records of a house's second address have `"second": true`: the search finds the house with it, but shows a named place, and
  what is at a point of the map, with the first
- houses that are on the map only as a line from one number to another (`addr:interpolation`) have the line's id, and
  `"on_line": true`: the search then shows them without an id, or all of them were one place for the apps. Which numbers
  there are and where decide the address rules (`Evidence::houses_along`)
- a place with a `name:suffix` has the whole name as another one: "Blankenburg (Harz)"
- if a town's border and its point spell a name in two ways, it has both
- a house keeps the town as it is written there ("Nykøbing F"), and can also be found with the names of the place on the map that is
  meant (Nykøbing Falster, `Answer::town_place`)
- the header says how old the data is only if `records` was told
- a position is a point on the place near its middle; a town isn't shown at its label

**Change files** should be the region's own. The planet's work too, but at the edge they bring in new objects of the
neighbours without the old ones around them, so the result isn't the same as from a fresh extract.

### Importance

How well known a place is decides which Paris comes first. The number is made by the address rules
([address-rules.md](../../../docs/address-rules.md)) from the place's kind, its population and the page views of its article. Those are
[QRank](https://qrank.toolforge.org)'s, by Wikidata item (one file of 126 MB, CC0, made from Wikimedia's public statistics). `compute`
and `records` read it unpacked: `gzip -t qrank.csv.gz && zcat qrank.csv.gz | owm-places records --views /dev/stdin <store>` (they can't
see that a file is cut off, `gzip -t` does). Without it, only the kind and the population count.

The dumps' own numbers come from links between Wikipedia's articles. With ours the search finds a well-known place first a
little more often: 88.4 % of 388 landmarks in Germany and Benelux, 86.3 % with the dumps' (December 2026).

## Where the code comes from

`src/tags.rs`, the shapes in `src/extract.rs` and which relations `src/objects.rs` reads are ported from Nominatim's Lua
configuration, `src/records.rs` from Photon. Both are under the Apache License 2.0 (`LICENSE-APACHE`; for the Lua files
Nominatim's README says so), named at the head of each file. The rest is ours.

The other parts of Nominatim are under other licences and nothing here may be made from them: its SQL and its settings are
GPL-2.0-only, which can't be combined with our AGPL-3.0. The address rules are therefore written from scratch, by people
and agents who haven't read them. Please don't explain Nominatim's rules in this folder's code, issues or reviews.
