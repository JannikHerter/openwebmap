# Address rules

Which street, town, municipality, county and postcode everything in OpenStreetMap belongs to. The code is
`engine/crates/owm-address` (no input or output of its own), measured with `engine/tools/address-lab`. Nothing uses it yet: our
search still takes its data from the Photon dumps, whose addresses Nominatim computed.

## Where the rules come from

Nominatim's code is GPL-2.0-only and ours AGPL-3.0: the two can't be combined. So these rules are written
**without looking at Nominatim's code, settings or tests**, or at anything that quotes them. A rule goes in only with a
source from this list, and the tables below name it:

- **wiki**: the OpenStreetMap wiki, on how things are tagged;
- **register**: official address registers, the list is in `engine/tools/address-lab/truth.sh`;
- **data**: counted in OSM's data;
- **experiment**: tried with and without, or with several values, against a register;
- **black box**: Nominatim's *answers* (Photon's dumps), never how it gets there.

An idea without evidence is marked **assumed** until it was measured.

## The idea

Millions of objects in OSM state their own address. Each is a **witness** for what lies near it. A shop without an address
asks the house it is in; a road asks the houses that name it; only where nobody said anything do distances to
roads and villages decide. So people's own usage gives the names, in each country, and few rules per country are needed.

An answer depends on the object, on the borders around it, and on what is within a fixed distance. Nothing else, and
never on the order in which data came in. That is what makes updates possible.

## Rules

`Why` in `answer.rs` carries the short name in the first column, so `address-lab compare` can say which rule was wrong.

### Street

| Rule | What it does | Source | Evidence |
|---|---|---|---|
| own | `addr:street` | wiki, [Key:addr](https://wiki.openstreetmap.org/wiki/Key:addr:*) | |
| relation | the name of an `associatedStreet` or `street` relation the object is in | wiki, [Relation:associatedStreet](https://wiki.openstreetmap.org/wiki/Relation:associatedStreet) | |
| own place | `addr:place` stands where the street would | wiki, [Key:addr:place](https://wiki.openstreetmap.org/wiki/Key:addr:place) | |
| house, road | every street that a house within 60 m names or that runs there is a candidate. The one with the smallest cost wins: metres to the nearest house that names it + 0.6 × metres to the road. Nobody there: 200 m, then 500 m | experiment | Luxembourg, POIs: 91.5 % right. The weights: next rows |
| 0.6 | how much the road counts | experiment | Luxembourg, POIs: 0.2 → 90.7, 0.4 → 91.2, **0.6 → 91.5**, 1 → 90.8, 2 → 89.2 % |
| what lies inside | a house the object is in counts as 0 m away, and an address inside a building speaks for the building | experiment | Luxembourg, POIs: 91.5 %, with the distance to the building's middle instead 91.4 % |
| never a street | motorways, their ramps, corridors, crossings, race tracks and bridleways | register | Luxembourg: named ones within reach of a register address with that street name: 0 % |
| paths | cycleways, footways, paths, steps and tracks count as 5 × as far | register, experiment | Luxembourg: 9 to 24 % have addresses, residential roads 75 %. As near as others 91.41 %, 5 × 91.50, 10 × 91.55 |
| not roads | bus stops, platforms, rest areas, planned roads carry `highway` too | wiki, [Key:highway](https://wiki.openstreetmap.org/wiki/Key:highway) | 55 % of the wrong POI streets before the rule |

### Postcode

In this order: its own tag (`addr:postcode`, `postal_code`), what most of the 5 nearest witnesses on the same street say, the
postcode area around it, the road's `postal_code`, what most of the 5 nearest witnesses say.

| Rule | Source | Evidence |
|---|---|---|
| the same street before all neighbours | register | Luxembourg: at a corner two streets often have two postcodes. Streets 97.7 % right, dump 64.2 % |
| 5 are asked | experiment | Luxembourg, streets right with 1, 3, 5, 9: 97.4, 97.7, 97.8, 97.8 %; POIs 92.8, 92.7, 92.6, 92.3 % |
| a near one counts more: 1 ÷ (metres + 10) | assumed | |
| a text that can't be a postcode of the country is no postcode | wiki, [Key:addr:postcode](https://wiki.openstreetmap.org/wiki/Key:addr:postcode) | shapes per country: see below |

### Town

In this order: its own tag (`addr:city`, `addr:town`, `addr:village`, `addr:hamlet`), what most of the 5 nearest witnesses on the
same street say, what most of the 5 nearest say, the nearest settlement in the same municipality, the municipality.

| Rule | Source | Evidence |
|---|---|---|
| people's own usage before borders | register | Luxembourg: addresses name the locality, not the municipality. "No false place" 99.9 %, dump 87.3 % |
| a city reaches 6, a town 3, a village 1.5, a hamlet 0.5 as far as distance alone says | assumed | to be fitted from data |
| a text is linked to the settlement of that name within 15 km, else to the border around the object | assumed | |

### Borders

Which `admin_level` is a state, county, municipality or part of one is a table for 46 countries in `country.rs`, from the wiki's
[table of levels](https://wiki.openstreetmap.org/wiki/Template:Admin_level). The municipality is the level that the wiki marks as the EU's "local administrative unit".

### Postcode shapes

`country.rs`, 44 countries. Each agrees with the country's entry in Google's open
[address data](https://chromium-i18n.appspot.com/ssl-address) (CC BY 4.0, only compared, 24 December 2026), Luxembourg, Belgium and
Czechia with their registers too. That data is stricter in places (Liechtenstein only 9485 to 9498) and allows six digits in Serbia.

### When two spellings are one name

`names.rs`: case, spaces, signs and accents don't count, and a letter equals what people type instead of it (ä = ae, ø = oe, ß = ss).
**Assumed**, to be checked against pairs of names from registers and OSM.

## How it is measured

`address-lab compare` answers for a region and scores two things on the same objects: our answers, and those in Photon's dump of
the same day.

- **Truth**: the official register of the country. A house is matched by place and number only (≤ 60 m), never by the street that is to be
  judged. A POI counts if all register addresses within 20 m agree. A road is matched by its name to register addresses ≤ 150 m away.
- **Spelling isn't an error**: a street counts as right if it is, of all register streets within 500 m, the one most like the
  answer. The same for both sides.
- **No false place**: does a field for a smaller place name *another* locality of the register?
- **Held back**: a third of the map (cells of about 10 km, chosen by a hash) is only counted, never looked at while
  looking for rules. Whole countries are held back too.

Known weakness: where a register was imported into OSM, its houses agree with it for that reason. Luxembourg is such a case. POIs and
roads, which have no address of their own, say more there than houses do.

## Results

Luxembourg, 13 December 2026, percent right (dump → ours):

| | Houses | POIs | Streets |
|---|---|---|---|
| Street | 98.97 → 99.02 | 79.58 → 91.50 | |
| Postcode | 98.99 → 98.99 | 54.50 → 92.62 | 64.15 → 97.75 |
| Municipality | 99.91 → 99.99 | 99.46 → 99.98 | 99.63 → 99.77 |
| Locality | 99.95 → 99.94 | 95.50 → 99.54 | 94.31 → 99.73 |
| Town shown | 99.81 → 99.92 | 67.01 → 99.26 | 52.66 → 99.62 |
| No false place | 87.28 → 99.95 | 86.36 → 99.56 | 85.06 → 99.42 |
