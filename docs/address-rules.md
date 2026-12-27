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

`Why` in `answer.rs` carries the short name in the first column, so `address-lab compare` can say which rule was wrong. The numbers in
"Evidence" are the share of right answers with that value; the one in bold is used. They come from samples in six countries: Luxembourg,
Vysočina (CZ), Namur (BE), Tirol (AT), the Eifel (DE) and Finistère (FR). Later ones came from Germany's east: the Harz around Wernigerode
and Anhalt around Köthen and Bitterfeld (both Sachsen-Anhalt), the Mark around Bad Belzig, and Cottbus (both Brandenburg).

### Street

| Rule | What it does | Source | Evidence |
|---|---|---|---|
| own | `addr:street` | wiki, [Key:addr](https://wiki.openstreetmap.org/wiki/Key:addr:*) | |
| relation | the name of an `associatedStreet` or `street` relation the object is in | wiki, [Relation:associatedStreet](https://wiki.openstreetmap.org/wiki/Relation:associatedStreet) | 98.8 % right in Finistère |
| own place | `addr:place` stands where the street would | wiki, [Key:addr:place](https://wiki.openstreetmap.org/wiki/Key:addr:place) | |
| house, road | every street that a house within 60 m names or that runs there is a candidate. The one that costs least wins: metres to the nearest house that names it + 0.6 × metres to the road, for a house with a number 1 × metres. Nobody there: 200 m, then 500 m | experiment | the next rows |
| 0.6 | how much the road counts | experiment | POIs with 0.2, **0.6**, 1: LU 92.3, **92.9**, 92.1; FR 81.8, **84.1**, 83.9; CZ 97.9, **97.3**, 96.5 |
| 1 for houses | a house with a number stands on its own street, a shop without one in somebody else's house | experiment | hidden houses with 0.6 and **1**, with the row "a number twice" ([below](#a-street-without-any-address)): LU 96.4 → **96.6**, Cottbus 93.6 → **94.1**, Mark 94.9 → **95.2**; whole streets 93.3 → **94.1**, 93.0 → **93.2**, 90.9 → **91.3**. For shops 1 is worse in all five regions (Cottbus 96.2 → 95.5, Tirol 96.1 → 95.1) |
| a road no house names | costs 35 m instead of the metres to a house, if no house stands along it (nearer to it than to any other road) | experiment | POIs with 15, **35**, 70: LU 91.7, **92.9**, 93.0; FR 81.2, **84.1**, 84.4; AT 95.5, **96.0**, 95.9 |
| … houses along it name another street | costs 50 m: it is a back road | experiment | POIs with 20, **50**, 90: CZ 95.9, **97.3**, 97.5; AT 93.3, **96.0**, 96.4; whole streets without address 92.4, **90.3**, 87.7 |
| … houses along it have a number and no street | costs 10 m: the street isn't finished in OSM. With both kinds of house: their average | experiment | FR, POIs with 0, **10**, 35: 82.8, **84.1**, 83.3; whole streets without address 92.2, **90.3**, 77.3 |
| the next number | a street gains 15 m if houses on it within 40 m have a number at most 4 away on the same side (4 between 2 and 6). In Czechia and Slovakia the number of the street, not that of the village (5 of "123/5") | experiment; wiki, [Key:addr:streetnumber](https://wiki.openstreetmap.org/wiki/Key:addr:streetnumber) | single houses whose address was hidden, with 0 and **15**: 93.1, **95.4**; whole streets 91.2, **90.3** |
| a number twice | a street costs 30 m more if another house on it within 200 m has this one's number already (5 of "123/5" in Czechia and Slovakia). In the same municipality, and in the same part of it where parts have borders: the next village can have a street of the same name. Another house: more than 20 m away and not on this one's outline, as shops and entrances of one house have its address too | register: of 334,000 addresses in Cottbus, Tirol, Waldviertel, Vysočina and Namur only 157 have a street and number that is there again 5 to 150 m away, all in Vysočina; in Prague 32 of 107,000 numbers of a street are there again 20 to 200 m away. **Assumed**: the 200 m and the 20 m | hidden houses with 0 and **30**: LU 95.8 → **96.4**, Cottbus 92.6 → **93.6**, Mark 94.4 → **94.9**; whole streets 91.7 → **93.3**, 91.7 → **93.0**, 89.3 → **90.9**. 50 instead of 30: at most 0.1 more or less |
| two names of one road | with `name:left` and `name:right` the side of the object decides, before anything else: a house across the road has the other name | wiki, [Multilingual names](https://wiki.openstreetmap.org/wiki/Multilingual_names) | Brussels, houses |
| what lies inside | a house the object is in counts as 0 m away, and an address inside a building speaks for the building | experiment | LU, POIs: 91.5 %, with the distance to the building's middle 91.4 % |
| never a street | motorways, their ramps, corridors, crossings, race tracks and bridleways | register | LU: named ones within reach of a register address with that street name: 0 % |
| paths | cycleways, footways, paths, steps and tracks count as 5 × as far | register, experiment | LU: 9 to 24 % have addresses, residential roads 75 %. POIs with 1, **5**, 10: LU 92.8, **92.9**, 92.9; AT 95.9, **96.0**, 96.0 |
| not roads | bus stops, platforms, rest areas, planned roads carry `highway` too | wiki, [Key:highway](https://wiki.openstreetmap.org/wiki/Key:highway) | 55 % of the wrong POI streets before the rule |

### House number

Its own tag, also `addr:conscriptionnumber` and `addr:streetnumber`; several are divided by `;` or `,`
([Key:addr:housenumber](https://wiki.openstreetmap.org/wiki/Key:addr:housenumber)). An object without one has the number of the smallest
outline that has one on the same street and contains **all** of the object, but for 1 m, because walls that both have are seldom drawn alike
(**assumed**): a shop is in its house, a village isn't, nor is a café that stands in the corner of an L. Only what is a house itself (see
"What an object is") gets one: a pond in a yard has no number. Luxembourg, POIs
whose number the register confirms: 46 %, dump 38 %.

### Who may speak: borders

A house across the road can be in another town, with another postcode. So only witnesses in the same section say something about town, part
or postcode (the smallest part of a municipality with a border), or in the same municipality where there are no sections. Source: register.

Where no border is a municipality, the smallest larger one with a city or town of its name in it is: Berlin and Prague are states, Trier is a
county. Source: wiki ([table of levels](https://wiki.openstreetmap.org/wiki/Template:Admin_level): in Germany level 6 is "Landkreis /
kreisfreie Stadt"). The city's middle can be 40 km away: **assumed**, enough for Berlin, which is 45 km wide.

### Postcode

In this order: its own tag (`addr:postcode`, `postal_code`), the postcode area around it, what most of the 5 nearest witnesses on the same
street say (where houses have a hamlet and no street: in the same hamlet), the road's `postal_code`, what most of the 5 nearest witnesses say.

| Rule | Source | Evidence |
|---|---|---|
| the area (`boundary=postal_code`) before the neighbours | wiki, [boundary=postal_code](https://wiki.openstreetmap.org/wiki/Tag:boundary%3Dpostal_code) | FR: 99.97 % of the houses it decides are right |
| the same street before all neighbours | register | LU: at a corner two streets often have two postcodes |
| 5 are asked | experiment | LU, streets with 1, 3, **5**, 9: 97.4, 97.7, **97.8**, 97.8 %; POIs 92.8, 92.7, **92.6**, 92.3 % |
| a near one counts more: 1 ÷ (metres + 10) | assumed | |
| a text that can't be a postcode of the country is no postcode | wiki, [Key:addr:postcode](https://wiki.openstreetmap.org/wiki/Key:addr:postcode) | shapes per country: see below |

### Town

The town is what people write on a letter. Its own tag first (`addr:city`, `addr:town`, `addr:village`, `addr:hamlet`). Then it depends on the
country, which OSM itself says. Of the objects with `addr:city` in a village of another name than its municipality, this many name
the municipality (`address-lab towns`):

| Tirol | Waldviertel (AT) | Eifel | Finistère | Prague | Vysočina | Liège | Luxembourg | Namur |
|---|---|---|---|---|---|---|---|---|
| 99.7 % | 91.4 % | 99.8 % | 98.1 % | 95 % of 20 | 88 % of 17 | 80.7 % | 21.3 % | 11.3 % |

So the municipality is the town, except in Belgium and Luxembourg (`country::town`), and in the Netherlands, whose borders of level 10 are the
"woonplaatsen" of addresses (wiki, [table of levels](https://wiki.openstreetmap.org/wiki/Template:Admin_level); not measured yet). There: what most of the 5 nearest witnesses on the
same street say, what most of the 5 nearest say, the section, the nearest village in the same municipality, the municipality.

In Denmark, Slovenia, Switzerland and Liechtenstein the town is that of the post office, which belongs to the postcode. It is no
municipality, often in another one, and the village isn't it. Sources: [Da:Adresser](https://wiki.openstreetmap.org/wiki/Da:Adresser)
("By (Postdistrikt): Postnummerets navn"), [Slovenia's import](https://wiki.openstreetmap.org/wiki/Slovenia_Address_and_Building_Import)
("postal area name", the village beside it as `addr:village` or `addr:place`), and swisstopo's
[recommendation](https://www.cadastre-manual.admin.ch/dam/de/sd-web/0GCx0raEJjas/Empfehlung-Gebaeudeadressierung-de.pdf) ("ist die Ortschaft
nicht mit der politischen Gemeinde gleichzusetzen"; also Liechtenstein's, in the same register). There: what most of the 5 nearest
witnesses with the same postcode ("DK-8000" is "8000") on the same street say, then those with the same postcode, then those
that name none, on the map or not ("Aarhus C"). Those with the same postcode count from the next municipality too, but not from abroad: the
post doesn't care for municipalities. `addr:village` is never the town there, but a part. The nearest village is always one too.

| Rule | Source | Evidence |
|---|---|---|
| a city that is a state (Berlin, Prague) is the town too | register | Prague, streets: town right 64.1 → 99.9 % |
| an `addr:city` that is only the section's name ("Praha 5") is a part, not the town, unless a village or hamlet of that name is in the section | register | Prague, houses, town shown: 97.8 → 99.9 % |
| a neighbour's town counts only if a settlement or border has that name | experiment | "Praha 5 - Radotín" isn't a place |
| where villages have borders, a neighbour's word counts only for a village inside the same one, never for a hamlet | register | Namur, streets, town shown: 96.6 → 98.0 %; no false place 95.7 → 97.2 %. In Luxembourg, without such borders, hamlets are towns: 98.4 % without them, 99.0 % with |
| a text is linked, within 15 km, to the settlement in the same municipality that shows this name, else to the municipality or the part of it with a border that shows it, else to a settlement that has it, here or elsewhere, else to a state or county of this name, else it stays as written | experiment | Waldviertel, houses, town shown: 97.3 → 99.8 %. The border "Katastralgemeinde Kapellerfeld" has "Kapellerfeld" only as `official_name`, and the village "St. Wolfgang" has the municipality's "St. Wolfgang im Salzkammergut". "Salzburg" written in the next village is the city, not the state around both |
| where the town is a village or the post's, one that is on the map under another name is shown as people write it: "Nykøbing F" is the town, and the answer has the map's Nykøbing Falster beside it (`town_place`) for translations and the search. That holds for every other name the map has, an official or old one too; which of them it mostly is isn't counted yet. A postcode has the map's name, since its houses can write several | experiment, on the sums of Denmark only | houses, town shown: Denmark 98.80 → 99.94 %, POIs 98.97 → 99.87 % (before the changes of the review, see [below](#the-second-time)); no change in Namur and around Liège |
| where the municipality is the town, a settlement in it whose name is the municipality's with or without an addition, or with a word shortened ("St. Jakob" for Sankt Jakob, not the other way round), or such a name that no settlement within 15 km and no border around has, means the municipality: "Rennweg" in Rennweg am Katschberg, "Grünbach bei Freistadt" in Grünbach. The settlement stays as a part; what a longer name adds is lost if it isn't on the map. Not "Davos Wiesen" in Davos, where another settlement within 15 km has the municipality's name | register | houses, town shown, in the part of the map that was looked at: Waldviertel 93.7 → 99.9 %, Mühlviertel 96.8 → 99.1 %. Tried and left out: names with other words missing ("Spittal/Drau") or only spelled alike, which won nothing and cost 2.4 points in the part of the Waldviertel nobody looks at |
| there, the municipality's name with a number after it ("Praha 4", "Praha 412") means the municipality too | register | Prague, houses, town shown: 99.86 → 99.99 % |
| "Blankenburg" with the `name:suffix` "(Harz)" is also called "Blankenburg (Harz)" (`Tags::full_name`), as a second name beside `name`. Only places, not roads. Not with a `name:prefix`, which says what a place is ("Stadt", "Ortsteil") | register. The wiki ([Key:name:prefix](https://wiki.openstreetmap.org/wiki/Key:name:prefix)) treats both alike: a map should show them with the name of a place, most other applications should ignore them | Harz, municipality right: houses 94.1 → 99.99 %, roads 82.1 → 99.95 %. 8 of Sachsen-Anhalt's municipalities have one, and "Bernau" + "bei Berlin" |
| there, the municipality's name with a title before it ("Hansestadt Kyritz") means the municipality, if no place has the whole name | data | 3,409 houses in Kyritz, 256 in Havelberg |
| what is shown is `name` and `name:<language>`, whole | data | "Zlín - centrum" isn't Zlín, though " - " divides two languages in "Rue Neuve - Nieuwstraat" |

### Houses along a line

Some houses are on the map only as a line from one number to another, with
[`addr:interpolation`](https://wiki.openstreetmap.org/wiki/Addresses#Interpolation). `Evidence::houses_along` gives the houses between as
objects that can be asked about like any other. There are few: about 470 lines in all the open regions together, 79 of them in Sachsen-Anhalt.

| Rule | Source | Evidence |
|---|---|---|
| the numbers of the row (`odd`, `even`, `all`, `alphabetic`, or a step) lie evenly between two corners that are houses | wiki | see below |
| what the line says itself (`addr:street`, `addr:postcode`, …) is about its houses, whatever its ends say | **assumed**: the wiki wants no such tags on a line, but where they are, they can't mean anything else | data: 9 of 45 lines around Vienna have both, none of the 87 in the other samples |
| nothing if the ends name two streets, two hamlets without a street, or one of each | **assumed**: nobody knows where one ends | |
| nothing with `addr:inclusion=potential`: such houses may not exist. With `estimate` they stay, though some may not exist either | wiki | |
| not a number that is on the map itself (7b is 7B) on that street, or without a street where the number would be | wiki: a mapped house wins | |
| not a number that comes twice on the same street, as around a yard from 1 to 9 and back | meaning of the words | |
| nothing if the houses would be less than 3 m apart: one number is wrong | register | of the neighbours in Belgium's register 1 in 100 are closer |

Do these houses exist? Asked of the registers where they know the street: 324 of 369 in Sachsen-Anhalt, 44 of 57 in Vienna, 30 of 30 in Tirol, 4
of 12 around Namur, in sum **402 of 468**. Of Sachsen-Anhalt's lines `odd`, `even` and `alphabetic` all 143 do; the missing ones are on lines
with `all`. Outside of Namur half are within 3 to 5 m of the register's point, nine of ten within 5 to 37 m (Namur: 26 and 80 m, of 4 houses). That is worse than what we accept for a shop's
number ([below](#results)), and still in: a shop shows its number to everybody, but a house between two others is only found by who
searches for it, and that number exists. The dump has such rows too: 396 of our 416 in Sachsen-Anhalt, Tirol and around Namur.

### Parts of a town

| Rule | Source | Evidence |
|---|---|---|
| the village that a section has its name from ("Sart-lez-Spa" of "Sart") | register | Liège, streets: place right 94.0 → 96.0 % |
| … but a section can have several villages, and then its name, or a house that repeats it, doesn't say which: the nearest village and the nearest settlement in it are parts too, where the town is only as exact as the municipality. The nearest can be a hamlet, see below. Not in a section called after a suburb: that is the suburb | register | Anhalt: place right for roads 93.0 → 96.1 %, POIs 95.2 → 97.0 %, houses 95.0 → 95.3 %; in the third nobody looks at 98.7 → 99.7, 99.1 → 100 and 99.8 → 99.9 %. "No false place" stays within 0.1 points. Nothing changes in Namur, Vysočina and Tirol |
| … that a hamlet can be the nearest there helps around Liège, whose register names some with hundreds of houses (Mehagne), and costs a little where the register names none | register | Liège, place right: houses 98.59 → 98.87 %, POIs 98.95 → 99.06, roads 98.29 → 98.46; in the third nobody looks at 97.31 → 97.68, 95.84 → 96.86 and 96.68 → 96.97. The Mark, no false place: houses 99.27 → 98.90 %, POIs 98.94 → 98.41, roads 98.83 → 98.05; in the third nobody looks at houses 99.86 → 99.84, the others the same. "No false place" also falls around Liège and Cottbus, by less than 0.1 |
| the nearest is never a farm or a house on its own (`place=farm`, `isolated_dwelling`): what is near it isn't in it | register | Tirol, no false place: roads 98.12 → 98.29 %, houses 99.01 → 99.05, place right for POIs 98.48 → 98.55 (nobody looks at). No number falls in nine samples |
| all settlements whose outline the object is in | wiki, [Key:place](https://wiki.openstreetmap.org/wiki/Key:place) | |
| what its own tags or most neighbours name (`addr:suburb`, `addr:quarter`, `addr:neighbourhood`, `addr:hamlet`, `addr:place`, and `addr:village` beside an `addr:city`), if that is in the same municipality and isn't only the section's name ("Praha 12") | wiki, [Key:addr](https://wiki.openstreetmap.org/wiki/Key:addr:*) | Prague, POIs: place right 90.9 → 95.2 % |
| … asked are houses within 200 m, and one that has `addr:place` instead of a street only by objects on that same place | wiki, [Key:addr:place](https://wiki.openstreetmap.org/wiki/Key:addr:place) | Waldviertel, houses, no false place: 91.9 → 98.2 %. Few houses in a town name a part of it, all in the hamlet beside it do |
| … a small border counts as named by it only if it shows this name: "Kamegg" is news next to "Katastralgemeinde Kamegg" | register | Waldviertel, houses: place right 96.3 → 97.5 % |
| else the nearest village and the nearest settlement of any size but a farm (above), both inside the smallest border. Not where the town is already a village | register | Tirol, houses: place right 96.4 → 97.2 % |
| if only a hamlet is known, or a written name that isn't on the map, the nearest village too, inside the same part of the municipality with a border | register | Waldviertel, houses: place right 97.1 → 97.8 %, no false place 99.4 → 98.9 %; only for hamlets 97.4 %. Not beside a suburb, which changes no score. Without the condition on the border Vysočina loses 0.6 points of "no false place" and gains nothing |
| "nearest" is the distance ÷ a radius: city 6, town 3, village 1, hamlet 0.7, suburb 1.5, quarter 0.8, neighbourhood 0.5 | experiment | Tirol, houses: village 1.5 → 97.1, **1** → 97.3; hamlet 0.5 → 97.2, **0.7** → 97.3. City, town and quarter: assumed |
| a settlement or border lies only in places larger than itself, a farm also in a hamlet | meaning of the words | Esch-sur-Alzette's middle is in its quarter Brill |

### What an object is, and what it has no address for

`Kind`, in the words of Photon's dumps. Source: wiki ([Map features](https://wiki.openstreetmap.org/wiki/Map_features)) and black box (which
`address_type` the dump of Luxembourg gives to which tag, 228,000 rows).

| Kind | Objects |
|---|---|
| house | what has a number, a building, and everything people visit: shops, offices, sights, sports grounds, also a tree or a spring |
| locality | farms, neighbourhoods, squares, named housing or industrial estates (`landuse=residential`, `industrial`, …) |
| district, city | settlements: a village is a city if it gives its municipality the name. Borders: as their settlement ([one place](#one-place-twice-on-the-map)), else by the role of their level |
| other | water, forest, fields, peaks, parks, nature reserves; islands, whatever else they are |

Only a house has a street from the houses and roads around it; a village or a forest isn't on a street. A city, county or state has a
postcode only if it says so itself, because the one at its centre isn't the only one.

A river or a forest longer than 10 km (from end to end, not along its bends) has a town and a postcode only if it says so itself, and no parts
of a town: it isn't in the village at its middle. Source: data.
Around Namur, Cottbus, in the Eifel, Tirol and Vysočina, 32 of 37 such objects of more than 15 km with the kind "other" lie mostly outside the
municipality of their middle, of those with 10 to 15 km 20 of 39, with 7 to 10 km 27 of 61, with 5 to 7 km 57 of 169. In a city that is a state or county itself it keeps the
town: the Havel stays in Berlin (**assumed**). The border of a part of a municipality stays in it,
however long, and so does a postcode's area; a single line of a border doesn't, it runs between two. A large island is treated like a forest (**assumed**: these
regions have none, and an island that is one municipality, like Texel, loses it if it is mapped apart from the border).

### One place, twice on the map

A town is in OSM as a point and as a border, a merged village often as a border in a border. Who searches for it wants it once. So an
answer can say `same_as`: the object that is the same place and has the row. A border says with `seat` which settlement it is the
border of: that one knows what kind of place it is and where its centre is. The row takes the higher importance of the two, because the link to
Wikidata can be on either.

| Rule | Source | Evidence |
|---|---|---|
| a border and a settlement are one place if their `name` is the same (with or without the `name:suffix`) and the settlement is inside the border, at most 7.5 km from its middle; of several the largest | data: 781 borders in Liège, Namur, Brussels, Prague and Vysočina that OSM links to a point of the same name ([roles](https://wiki.openstreetmap.org/wiki/Relation:boundary#Relation_members) `label` and `admin_centre`) | the same point for 776, none for 5, never another |
| only a municipality, what is inside one, or a city that is a state or county itself, never a country | names | Namur is a town, a municipality and a province. The province is another place |
| only `name` counts, no other language | data | Vienna is "Wiedeń" in Polish, and Wieden is its 4th district |
| a border inside a larger one of the same `name` is that one, if both have the same settlement (a village Berg and a hamlet Berg in one municipality are two places) and their middles are at most 7.5 km apart; without a settlement, if the larger one is a level that people write | names | Prague's cadastral areas, Belgium's former municipalities |
| the row is the border's: only it has an extent, for the map to zoom to | experiment | the rule leaves out 226 points in Luxembourg. In Photon's dump all 226 borders have a row, 135 of the points have none and 91 are there twice. In Czechia the dump has both for every third pair |
| one line of a border ("France - Luxembourg") is no place | wiki, [Tag:boundary=administrative](https://wiki.openstreetmap.org/wiki/Tag:boundary%3Dadministrative) | |

7.5 km is half of the 15 km that a settlement is felt: two that could be the one of a border then always know of each other, also when a country is computed in pieces.

### Borders

Which `admin_level` is a state, county, municipality or part of one is a table for 46 countries in `country.rs`, from the wiki's
[table of levels](https://wiki.openstreetmap.org/wiki/Template:Admin_level). The municipality is the level that the wiki marks as the EU's "local administrative unit".

One level is left out against the wiki: Luxembourg's 9, communes that were merged away. Each had several villages, so its name was the
register's place in 0 of 63 cases (Belgium's level 9: 94 %). Without it "no false place" went from 95.7 to 99.4 %.

Germany's level 11 counts only if a place with its name lies inside the border. The wiki's [German page](https://wiki.openstreetmap.org/wiki/DE:Grenze) calls the level a
statistical division (which should be `boundary=statistical`), its table of levels a part of a Gemarkung, and nobody writes those. That is so in Münster, where 8 of 76 such borders have a place of
their name, and mostly in Cologne (9 of 29). But in Sachsen-Anhalt 74 of 161 have one, villages among them. (A border that is tagged as a place itself isn't counted here; its addresses have it as a settlement.) What it is worth was measured only on the sums of Sachsen, a state
held back: the register's place is right for 95.40 % of the houses with all borders of this level, 89.27 % without. Around Dessau, in the Mark, Cottbus, the Harz and Anhalt nothing changes.

The country decides which of these tables counts. It is the one whose border (level 2, with `ISO3166-1`) is around the place. A file may lack a part of that border,
and then nothing is inside it. So without one the country is the front of a state's or province's
[ISO3166-2](https://wiki.openstreetmap.org/wiki/Key:ISO3166-2) code, which begins with the country's: "NL-UT" is in the Netherlands. All 541 borders with such a code in the twelve
countries here have this form. Only without both it is the country that the caller names. `address-lab borders <store>` shows how much of each country's border a file has and where it is open.

### Postcode shapes

`country.rs`, 44 countries. Each agrees with the country's entry in Google's open
[address data](https://chromium-i18n.appspot.com/ssl-address) (CC BY 4.0, only compared, 24 December 2026), Luxembourg, Belgium and
Czechia with their registers too. That data is stricter in places (Liechtenstein only 9485 to 9498) and allows six digits in Serbia.

### When two spellings are one name

`names.rs`. **The same**, everywhere: case, spaces, signs and accents don't count, and a letter equals what people type instead of it
(ä = ae, ø = oe, ß = ss). A name in two languages ("Rue Neuve - Nieuwstraat") is also each of its halves
([wiki](https://wiki.openstreetmap.org/wiki/Multilingual_names)).

How often that isn't enough: `address-lab spelled` lists the houses whose `addr:street` no road within 500 m has. In eleven regions it is
0.1 to 1 % of them, in Finistère 2.5 %. So there is no table of abbreviations for each language, only a rule for
**probably the same**, which links such a house to a road within 200 m and is never used farther away:

- the numbers in both are the same ("Souběžná II" isn't "Souběžná III"), and
- word by word they are equal or one is the short form of the other: it ends with a dot, begins with the same letter, and its letters come in
  the word in the same order. That covers "St." for Sankt and Saint, "Dr." for Doktor and Docteur, "Str.", "M." for Maria; or
- 85 % of their pairs of letters are the same. Data: of the pairs above 0.85 in the list nearly all are one street ("Rue Capitaine
  Fernémont", "Rue du Capitaine Fernémont"), below 0.8 many aren't ("Lindengasse", "Liniengasse").

It only finds the road (for its name in other languages); using it to choose streets for objects without an address made that 0.1 to 0.3 points worse.

### The list of postcodes

`postcodes.rs`: each postcode at the middle of the objects that state it. Counted in whole numbers, so pieces and edits add up to the same
list. Luxembourg: 4,129 of the register's 4,200, the same as the dump; the middle is 4 m (median) from the register's.

An area with a postcode of its own ([boundary=postal_code](https://wiki.openstreetmap.org/wiki/Tag:boundary%3Dpostal_code)) counts like one
more house, at its middle. Mappers leave the postcode out at the houses where such an area says it: in Brussels no house states 1080 or
1081. Of the register's postcodes the list has, without → with the areas: Brussels 18 → 25 of 26, Liège 92 → 95 of 95, Namur 61 of 61.

A postcode's town is the one most of its objects are in, by their own answers, not the one at its middle: the middle of 6830 Bouillon is in the
village Ucimont. The municipality, county and state are those most objects in that town have, and no smaller place is named: a postcode is seldom that of
one village. Towns of one name count as one: near a town's point houses have that as their town, more than 15 km away its border. Counting only what houses say themselves in `addr:city` is worse: in Vysočina often just those in the villages say it.

`address-lab postcodes <store> <country> <register>` asks both rules about every postcode with 20 addresses or more in the register, and compares the
town with the municipality, the village and the post's town that most of these addresses have. A postcode that isn't in our list would count as wrong; none
is missing. In ten samples (Namur, Liège, Brussels, Tirol, Vienna, the Waldviertel, Vysočina, Prague, the Mark, Cottbus):

| | Postcodes | Both rules right | Only the town of most | Only the town at the middle | Both wrong |
|---|---|---|---|---|---|
| seen | 323 | 288 | 24 | 2 | 9 |
| in the third nobody looks at | 209 | 193 | 7 | 4 | 5 |

So the town of most is right for 96.6 and 95.7 % of them, the town at the middle for 89.8 and 94.3 %.

### Importance

`importance.rs`, 0 to 1: how many people want to know about a place. (log10(views) − 1) ÷ 8, so ten times the readers is an eighth more.

| Rule | Source | Evidence |
|---|---|---|
| views: how often the articles of its Wikidata item are read in a year | [QRank](https://qrank.wmcloud.org) (CC0), made from Wikimedia's public page views | Luxembourg: correlates with the dump's importance (0.77), and the dump has none for half of the places with a few hundred views (Chambre des Députés, "The Family of Man") |
| and at least: from the population, 51 × people^0.605, and a quarter of that | data | 1,648 places with both in ten regions: correlation 0.76 |
| and at least: from the kind, what 9 of 10 with an article have | data | the same ten regions, table in the code |
| a shop's, office's or restaurant's article is its chain's: at most 5,000 | **assumed** | "E.Leclerc" was the third most important place of Luxembourg |
| streets: 25 | **assumed** | |

The scale (− 1, ÷ 8) is close to the straight line through the dump's numbers (black box: 0.126 × log10(views) − 0.126), so that the
weights of our search still fit.

## How it is measured

`address-lab compare` answers for a region and scores two things on the same objects: our answers, and those in Photon's dump of
the same day.

- **Truth**: the official register of the country (`truth.sh`; sources and licences in
  [data-sources/addresses.md](data-sources/addresses.md), and for judging only: Czechia's RÚIAN from ČÚZK, France's Base Adresse Nationale, Denmark's register as Overture hands it on, Sachsen-Anhalt's from its publisher and Brandenburg's as OpenAddresses keeps it
  ([licences](data-sources/addresses.md#licences)), and the borders of the Dutch
  municipalities from Kadaster, CC BY 4.0). A house is matched by place and number only (≤ 60 m), never by the street that is to be
  judged. A POI counts if all register addresses within 20 m agree. A road is matched by its name to register addresses ≤ 150 m away.
- **What is asked**: every object of the dump that is a house, a POI or a road *on the map*, whatever the dump calls it. Its number and a road's
  name come from the map too, never from one of the two answers. Places, borders, land and water aren't asked about. What the register can't judge,
  because no address of it can be meant, or two streets' alike, is counted and printed: around Cottbus 1.3 % of the houses, 17 % of the roads and
  65 % of the POIs. What the dump leaves out isn't asked about either.
- **Rows about one object**: the dump often has several, in Vysočina for 17,582 of 76,028 objects: a Czech house has one with its street and one with
  its village. The dump is right if one of them is. (Until 26 December 2026 the last one counted.)
- **Addresses at one spot**: those of one street and number that are about equally near speak together. What they don't agree about isn't judged; any of
  their towns may be shown.
- **Spelling isn't an error**: a street counts as right if it is, of all register streets within 500 m, the one most like the
  answer. A town or village counts with a word shortened too ("Waidhofen a.d. Thaya"), and "Aaby" is "Åby". The same for both sides.
- **Town shown**: is the town on the card one that people there use: the register's place, its municipality or the post's town? Whoever always says the
  municipality is right by this measure, so it can only show a wrong town, not which of the three is the best one.
- **Post's town**: is it exactly the one that a letter has? "Aarhus" isn't "Aarhus C" here. Only where the register says it: Brandenburg, France, Belgium,
  Luxembourg, the Netherlands, Denmark, Switzerland, Liechtenstein and Slovenia. The registers of Austria, Czechia and the other German states don't.
- **No false place**: is one of the smaller places named *another* locality of the register? Ours are judged one by one, the dump's field by
  field.
- Only `name` (with its `name:suffix`) and `name:<language>` of an object count as named, because the dump shows no others.
- The Belgian register's marks that tell two post offices apart ("Liège_", "Cuesmes (7033)") are taken off first.
- **Held back**: a third of the map (cells of about 10 km, chosen by a hash) is only counted, never looked at while
  looking for rules. Whole countries are held back too: Flanders, the Netherlands, Denmark, Switzerland, Liechtenstein, Slovenia, Berlin,
  Sachsen, Baden-Württemberg, Alsace and Auvergne. Only their sums are looked at. The first time was
  [blind](#countries-nobody-had-looked-at). The rules changed after it, so later numbers aren't.

A whole country is judged in pieces (`country.ts`). Each has the names of all places in the register, the register's addresses 1.7 km around it, houses
and roads 7 km around, settlements and borders 40 km around, and all borders of level 7 and larger. So the size of the pieces shouldn't matter. No margin can
guarantee that: osmium takes what has a point in a box, so a road without a point for 14 km, or a village 80 km wide, could be missing in a piece, and
so could a road's neighbours if the dump had the road 0.7 km from where the map has it. `score.txt` says how close the largest ones come: in five
regions 7 km (Tirol), 40 km (Cottbus) and 0.3 km. That finds what is in some piece, not a road that no piece has. The proof is
to cut the same region into other sizes:

| region | pieces | scores | misses |
| --- | --- | --- | --- |
| Luxembourg | 1, 4 and 16 | the same | the same 6,147 |
| Brandenburg | 1, 8 and 32 | the same | the same 145,689 |

(26 December 2026, Brandenburg with commit `4a02208b4`, Luxembourg with the same version on a laptop. Beside the scores, one object of 953,246 in
Brandenburg counts as "land and water" in one piece and as "not in the extract" in 8 and in 32. Probably a forest or lake so large that none of its
corners is near its piece. Such objects aren't asked about.)

It was not so until 26 December 2026: a piece knew only the places in it, and a wrong village from the next piece didn't count as wrong. The tables under
"Results" are from before that until all regions are measured again. The extract has only what has a name or an address:

```bash
osmium tags-filter country.osm.pbf -o osm.pbf 'nwr/name,name:*,alt_name,old_name,loc_name,official_name,short_name,int_name' \
  'nwr/addr:*' nwr/postal_code nwr/boundary=postal_code r/type=associatedStreet,street
```

Known weakness: where a register was imported into OSM, its houses agree with it for that reason. Luxembourg is such a case. POIs and
roads, which have no address of their own, say more there than houses do.

Not known yet: how good the answers are in the countries without a register here, and how much memory a country like Germany needs. The lab holds a sample
with all its objects and evidence in memory and is not made for that: `Evidence` takes what is near a piece, and answers and
[postcodes](#the-list-of-postcodes) can be added up piece by piece.

## Updates, and countries in pieces

`Thing::looks_at()` says where an object's answer comes from: its middle, for a road its line, for a line of
`addr:interpolation` all around it. `Thing::reach()` says how far a change can be felt: 500 m around the object for a house or road, 15 km for a settlement (40 km for a city), the whole area for a
border. If something changes, the answers inside its reach (before and after the change) are computed anew, no others. `Thing::evidence()` is the object with only the tags
the rules read: if an edit leaves that as it was, only the object itself is asked again.

When somebody moves a piece of a border, that would be everything inside it. `change::felt()` knows the old and the new state and says
where answers can really differ. An answer reads three things of a border besides its tags:

- whether the object is inside: only in the strip between the old and the new line;
- whether a house or a village near the object is inside: only within the reach of the houses and villages in the strip;
- its middle, for finding the town it is the border of. The middle would move with every corner, so `centre()` rounds it to about 50 m, or
  to a 64th of the outline's size if that is more (**assumed**; the scores of the eleven regions are the table's in "Results" with it too).
  If it moves all the same: 15 km around it.

An outline of a settlement works alike, but if its rounded middle moves, its whole reach is felt. Changed tags also mean the whole reach.
`address-lab moves` moves corners of a tenth of a region's outlines and compares all answers before and after:

859 outlines moved in six regions, all with the same version of the rules, **0 answers differ where nothing was felt**. Asked again per move, by
`reach()` → by `felt()`:

| | Moved | Corners by up to 5 m | 50 m | 500 m |
|---|---|---|---|---|
| Namur | 83 | 6,174 → 111 | 10,382 → 1,094 | 2,874 → 708 |
| Vysočina | 86 | 12,272 → 43 | 5,060 → 15 | 12,137 → 5,990 |
| Waldviertel | 237 | 373 → 24 | 2,092 → 40 | 1,220 → 96 |
| Eifel | 206 | 17,084 → 1,899 | 19,233 → 3,994 | 20,738 → 18,252 |
| Tirol | 53 | 7,053 → 4,158 | 22,672 → 3,892 | 20,285 → 19,574 |
| Cottbus | 194 | 3,988 → 67 | 8,270 → 46 | 2,574 → 371 |

Moves by hundreds of metres save less: more villages change sides, and more middles move, and each of them is felt for 15 km.

`address-lab pieces` proves it. It cuts a country into squares, gives each square only what its reach can feel, and compares with the
answers of the whole at once, for everything with a name or an address and the houses along lines: Namur in 286 pieces (149,424 objects, 12
houses along lines), Tirol in 428 (126,787, 30) and Vienna with its surroundings in 623 (355,194, 143). **0 differ**. Before there were houses
along lines also Luxembourg in 46 (237,071), 0 too. With a reach
made smaller on purpose the comparison fails, so it does look.

## When the address was never there

Registers imported into OSM make a comparison too easy. So we hid addresses in Luxembourg's OSM data (`hide.ts`: every tenth address, and all
addresses of every twentieth street), let Nominatim import the rest, and asked both for what was hidden. Six times, each with another choice of what
is hidden (26 December 2026, map of 21 December, `b96299523`). Right, Nominatim → ours, bold where Nominatim is better:

| | houses | Street | Postcode |
|---|---|---|---|
| a single house | 70,922 | 91.6 → 96.7 % | 69.7 → 97.1 % |
| a single house (held back) | 27,169 | 92.0 → 96.8 % | 71.9 → 97.5 % |
| a whole street | 37,099 | 91.9 → 94.1 % | **31.8 → 29.9 %** |
| a whole street (held back) | 13,466 | 91.8 → 94.5 % | **41.2 → 39.8 %** |

For the street of a whole hidden street ours is better in each of the six, by 1.3 to 2.7 points (held back 1.8 to 3.8). For the postcode Nominatim is.

### A street without any address

Where no house of a street has an address, Nominatim was a little better at first: 91.9 against 91.5 % for the street, held back 91.8 against 91.7 %. Our rules then sometimes believed a neighbour on the next street more than the
nearest road. Two rules came of it: a street has [each number once](#street), and to a house with a number its road counts more. Ours before → after, with
two of the six choices, and the same test in two open regions of Brandenburg (there without Nominatim):

| Street right | one house | (held back) | a whole street | (held back) |
|---|---|---|---|---|
| Luxembourg | 95.8 → 96.6 | 95.7 → 96.7 | 91.7 → 94.1 | 92.4 → 95.1 |
| Cottbus | 92.6 → 94.1 | 92.7 → 93.8 | 91.7 → 93.2 | 91.0 → 93.1 |
| Mark | 94.4 → 95.2 | 94.5 → 94.9 | 89.3 → 91.3 | 87.5 → 89.0 |

The postcode of a street without any stays a guess in Luxembourg, where most postcodes are of one street only. Around Cottbus it is right for 98.8 %, in the
Mark for 99.9 %.

An older test had missed that (89.5 → 91.6 %): there a street was the same spelling in the same town, so some
neighbours with another spelling or town still knew the hidden name.

## Results

Percent right, dump → ours, bold where the dump is better, empty where the register doesn't say it.

### Whole countries and states

Measured on the night to 25 December 2026, with the map of 19 December and the dump of 20 December. As in the samples below, only the third
of each map counts that nobody looked at while finding rules (Brussels has no such cell, so all of it is shown): 4.5 million houses.

| | POI, street | POI, place | House, place | House, postcode | Street, postcode | House, town shown | House, no false place |
|---|---|---|---|---|---|---|---|
| Wallonia | 88.8 → 95.4 | 94.4 → 96.2 | 96.8 → 97.4 | 96.2 → 99.0 | 94.5 → 98.0 | **98.4 → 96.9** | 94.4 → 95.5 |
| Brussels | 88.3 → 97.6 | | | 98.0 → 99.9 | 97.6 → 97.8 | | |
| Czechia | 56.4 → 97.3 | 79.6 → 92.7 | 91.2 → 97.9 | 99.9 → 99.9 | 66.9 → 99.7 | 99.6 → 99.9 | 84.5 → 98.5 |
| Austria | 75.9 → 94.3 | 91.8 → 94.2 | 92.8 → 93.3 | 99.9 → 99.9 | 96.4 → 99.6 | **99.7 → 99.3** | 72.6 → 92.5 |
| Nordrhein-Westfalen | 89.1 → 96.8 | | | | | | |
| Rheinland-Pfalz | 86.9 → 96.6 | | | | | | |
| Bretagne | 70.0 → 78.5 | 98.6 → 99.8 | 99.4 → 99.9 | 99.4 → 99.7 | 99.1 → 99.7 | 99.3 → 99.8 | 37.4 → 99.8 |

The table shows the most telling of 93 numbers. The dump is better in six of the 93:

- Wallonia: the town shown for houses, POIs (97.35 → 96.66) and roads (96.73 → 95.42), on purpose (see below).
- Austria: the town shown for houses. In many of the misses OSM names another town than the register.
- Brussels: the municipality of roads, 98.25 → 98.22, and the street of houses, by less than 0.01.

In the other two thirds of the maps it is also better in Austria for the place of houses (92.58 → 92.43), and in Bretagne for the town
shown of houses (99.70 → 99.61) and the municipality and the place of roads (99.76 → 99.73).

Brandenburg came later, with the map of 21 December and the rules made after the blind test below (but before a hamlet could be the nearest place in a section with a village), so it isn't one of the 93. It was opened for the villages that Sachsen
showed were missing: 276,814 houses in the third nobody looked at. The dump is better there in three of 18 numbers, by 0.02 points at most:
the postcode of houses and roads and the town shown for houses.

| | POI, street | POI, place | House, place | House, postcode | Street, postcode | House, town shown | House, no false place |
|---|---|---|---|---|---|---|---|
| Brandenburg | 88.9 → 96.6 | 97.7 → 99.1 | 99.6 → 99.8 | **99.97 → 99.95** | **99.4 → 99.4** | **99.97 → 99.95** | 92.4 → 99.2 |

### Countries nobody had looked at

The countries held back, measured blind in the night to 25 December 2026 with the rules of commit 874f6d6be: 20.8 million houses, only the sums looked
at. The dump is better in 33 of 183 numbers.

| | POI, street | POI, place | House, place | House, postcode | Street, postcode | House, town shown | House, no false place |
|---|---|---|---|---|---|---|---|
| Liechtenstein | 83.3 → 95.2 | 96.1 → 96.8 | **99.9 → 95.6** | 99.9 → 99.9 | 85.1 → 99.5 | **99.9 → 99.9** | 89.0 → 99.9 |
| Switzerland | 77.7 → 93.4 | **94.4 → 93.2** | **99.6 → 98.7** | 98.3 → 99.2 | 83.6 → 98.3 | **99.7 → 99.5** | 88.4 → 98.3 |
| Netherlands | 74.5 → 94.7 | 94.4 → 99.8 | **100 → 99.8** | 99.8 → 99.9 | 57.6 → 97.6 | **100 → 99.8** | 98.7 → 99.9 |
| Denmark | 80.8 → 98.7 | **70.3 → 62.5** | **100 → 98.1** | 100 → 100 | 75.1 → 99.9 | **100 → 70.0** | 66.2 → 97.2 |
| Slovenia | 77.4 → 92.3 | 91.5 → 92.4 | **87.3 → 73.3** | 99.2 → 99.2 | 84.8 → 97.5 | **92.0 → 78.1** | 64.5 → 70.6 |
| Flanders | 88.5 → 95.4 | 98.4 → 99.2 | 98.6 → 99.2 | 98.9 → 99.6 | 98.8 → 99.0 | **98.5 → 98.4** | 94.7 → 99.7 |
| Berlin | 91.0 → 96.0 | 98.2 → 99.6 | 99.8 → 99.9 | 99.9 → 99.9 | 98.0 → 98.0 | 100 → 100 | 58.3 → 59.0 |
| Sachsen | 88.4 → 97.3 | **93.2 → 83.5** | **95.5 → 88.6** | 99.8 → 99.9 | 96.1 → 99.1 | **98.5 → 98.5** | 77.2 → 90.6 |
| Baden-Württemberg | 81.9 → 94.1 | | | | | | |
| Alsace | 78.8 → 89.7 | 99.5 → 99.9 | 99.8 → 99.9 | 99.6 → 99.7 | **99.3 → 99.3** | 99.8 → 99.9 | 53.8 → 99.9 |
| Auvergne | 78.2 → 85.5 | 99.3 → 99.8 | 99.3 → 99.9 | 99.5 → 99.9 | **99.6 → 99.6** | 99.2 → 99.5 | 35.6 → 99.3 |

What this found that the other countries couldn't show:

- **Denmark, Slovenia, Switzerland, Liechtenstein**: the town is the post's, not the municipality (POIs, town shown: Denmark 64.8 → 3.6).
  See [Town](#town).
- **Sachsen**, also Slovenia: the village is missing or another one. Neither German state in the table above has villages in its register.
- The rest is small: up to 0.3 points for the town in Flanders and the Netherlands, less than 0.05 for roads in Alsace and Auvergne, 0.9 for
  the places of roads in Berlin.

#### The second time

In the night to 26 December 2026, with the same map and the same dumps. This is **not blind any more**: the rules changed because of the first
time, and again in this night because of the sums and because of counts of what kind the losses are ("the name is on a border of level 11 around the
house"). Nobody looked at a single miss or at the map there.

The dump is better in 15 of 183 numbers, by 0.9 points at most. The regions were measured one after the other while the last rules were made; each has a score with
all rules that concern it (commit 31b389e58). A review then changed four things that these numbers don't have yet: borders of level 11 count only with a place of their name; the
judge takes the post's town only as the town, not as a part of it; a place that has the written name only under another key is no part of the address any more, which can cost
"place"; and a farther place that shows the written name no longer wins over one here that has it.

| | POI, street | POI, place | House, place | House, postcode | Street, postcode | House, town shown | House, no false place |
|---|---|---|---|---|---|---|---|
| Liechtenstein | 83.3 → 95.2 | 96.1 → 99.8 | 99.9 → 99.9 | 99.9 → 99.9 | 85.1 → 99.5 | **99.9 → 99.9** | 89.0 → 99.9 |
| Switzerland | 77.7 → 93.4 | 94.4 → 99.4 | 99.6 → 99.7 | 98.3 → 99.3 | 83.6 → 98.3 | **99.7 → 99.6** | 88.4 → 96.7 |
| Netherlands | 74.5 → 94.7 | 94.4 → 99.9 | 100 → 100 | 99.8 → 99.9 | 57.6 → 97.6 | 100 → 100 | 98.7 → 99.9 |
| Denmark | 80.8 → 98.7 | 70.4 → 99.9 | 100 → 100 | 100 → 100 | 75.1 → 99.9 | 100 → 100 | 66.2 → 92.6 |
| Slovenia | 77.4 → 92.3 | 91.5 → 94.0 | 87.3 → 89.4 | 99.2 → 99.2 | 84.8 → 97.5 | **99.8 → 99.6** | 70.7 → 87.3 |
| Flanders | 88.5 → 95.4 | 98.4 → 99.2 | 98.6 → 99.2 | 98.9 → 99.6 | 98.8 → 99.0 | **98.5 → 98.4** | 94.7 → 99.7 |
| Berlin | 91.0 → 96.0 | 98.2 → 99.6 | 99.8 → 99.9 | 99.9 → 99.9 | 98.0 → 98.0 | 100 → 100 | 58.3 → 59.0 |
| Sachsen | 88.4 → 97.3 | 93.2 → 94.7 | **95.5 → 95.4** | 99.8 → 99.9 | 96.1 → 99.1 | **98.5 → 98.3** | 77.2 → 90.5 |
| Baden-Württemberg | 81.9 → 94.1 | | | | | | |
| Alsace | 78.8 → 89.7 | 99.5 → 99.9 | 99.8 → 99.9 | 99.6 → 99.7 | **99.3 → 99.3** | 99.8 → 99.9 | 53.8 → 99.9 |
| Auvergne | 78.2 → 85.5 | 99.3 → 99.8 | 99.3 → 99.9 | 99.5 → 99.9 | **99.6 → 99.6** | 99.2 → 99.5 | 35.6 → 99.3 |

What changed in the rules between the two: the town of the post, villages in a part of a municipality, hamlets, the town as people write it, and level 11 in Germany.

**The judge changed too**, for both sides: it knows Slovenia's post towns now, and takes "Aaby" for "Åby". Slovenia's register names the post's
town beside the village, and the judge had left it out, so that it counted the right town as wrong. With the old judge our
second score there was 73.7 % (dump 92.0 %). It also raised "no false place" there: the dump's from 64.5 to 70.7 %, ours from 69.4 to 87.3 % (with the written names, which came at the same time).

The 15 are:

- Berlin, no false place: roads (62.72 → 61.87) and POIs (72.22 → 72.12).
- Sachsen, houses: the municipality (99.12 → 98.85), the town shown (98.52 → 98.34) and the place (95.47 → 95.40). Most of the lost places are suburbs that
  the map has only as a point: the dump names the nearest, we don't always.
- Flanders, town shown: roads (98.55 → 98.26) and houses (98.48 → 98.37), mostly where a house names no town itself.
- Town shown of houses in Slovenia (99.79 → 99.58), Switzerland (99.74 → 99.58) and Liechtenstein (99.98 → 99.92).
- Roads in Alsace (municipality, place, town shown, postcode) and Auvergne (postcode), by 0.04 at most.

What got worse since the first time: in Sachsen the town shown for houses (98.47 → 98.34, dump 98.52) and no false place (90.57 → 90.48, dump 77.24). And fewer houses are free of a false place in Denmark (97.2 → 92.6, dump 66.2) and Switzerland (98.3 → 96.7, dump 88.4), since the nearest village is
named there. It is the price for the places that were missing.

### Samples

24 December 2026, only from the third of each map that nobody looked at while finding rules. No rule was
fitted to the Eifel or Finistère before their first score, except who names the town.

| | POI, street | POI, place | House, place | House, postcode | Street, postcode | House, town shown | House, no false place |
|---|---|---|---|---|---|---|---|
| Luxembourg | 83.3 → 93.4 | 94.1 → 97.3 | 98.3 → 98.3 | 99.4 → 99.5 | 67.5 → 98.3 | **98.8 → 98.3** | 87.4 → 98.5 |
| Liège | 89.4 → 96.2 | 96.2 → 96.8 | 96.1 → 96.9 | 85.8 → 98.4 | 84.8 → 98.4 | **97.7 → 97.0** | 94.4 → 96.7 |
| Namur | 86.1 → 92.0 | 94.8 → 96.4 | **85.0 → 84.6** | 95.3 → 96.4 | 92.0 → 98.2 | **89.2 → 87.9** | **91.8 → 84.5** |
| Vysočina | 44.1 → 98.6 | 96.1 → 100 | 99.3 → 99.9 | 100 → 100 | 81.2 → 100 | 98.4 → 100 | 91.6 → 99.9 |
| Prague | 84.7 → 96.5 | 60.3 → 77.5 | 66.0 → 88.4 | 99.1 → 99.9 | 42.5 → 99.1 | **99.9 → 99.9** | 82.2 → 91.4 |
| Vienna | 92.1 → 94.0 | 98.1 → 99.0 | 97.5 → 99.9 | 100 → 100 | **99.2 → 99.2** | **100 → 100** | 91.3 → 99.3 |
| Tirol | 85.3 → 96.2 | 96.8 → 98.5 | **99.3 → 99.0** | 100 → 100 | 99.5 → 99.5 | 100 → 100 | 91.9 → 99.0 |
| Waldviertel | 48.1 → 96.4 | 92.6 → 97.4 | 96.4 → 97.8 | 100 → 100 | 99.5 → 99.8 | **99.9 → 99.8** | 75.0 → 98.9 |
| Eifel | 84.9 → 95.6 | | | | | | |
| Finistère | 67.1 → 76.6 | 99.1 → 100 | 99.7 → 100 | 99.7 → 99.9 | 99.8 → 99.8 | 99.7 → 99.8 | 12.1 → 99.9 |

Bold: the dump is better. What those are:

- **Town shown**: right is the register's village or its municipality. The dump always shows the municipality, which is right by
  definition. In Belgium and Luxembourg we show the village as people there do, and sometimes the wrong one of two.
- **Namur**: `addr:city` of the houses names another village than the register does (Arsimont for Falisolle). We repeat it, and
  the dump leaves it out more often.
- **Tirol, place**: small places inside a village (a hamlet of Maurach): we name the hamlet and leave the village out.

What we leave out on purpose: the house number of a shop that only has an address point beside it, as nearly everywhere in Czechia (there we
know 4 % of the shops' numbers, the dump 2 %). Shops that do state their number show what the nearest address would be worth: within
3 to 6 m, with no other number nearly as close, it is theirs for 94 % in Prague, 86 % in Vienna and 85 % around Liège, and for fewer farther
away. No number is better than one that is wrong for every seventh shop. The building's outline could tell, but the rules don't read
buildings without a name or an address.

What the rules can't know: in Finistère's countryside a house's number is its distance along a road ("Route de Quimper 2400"), and where OSM
has no address nobody can guess the road.
