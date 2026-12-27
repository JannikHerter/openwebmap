# OpenWebMap

An open-source, web-first map built on OpenStreetMap, with live traffic from public open-data
feeds. A web app and an Android app share one server stack; the Android app also works
without a connection.

## Language

### Offline

**Offline region**:
The downloadable package of one area for the Android app: its map, its routing tiles and its
**Region search index**, all of one build.
_Avoid_: Offline map, offline area, map download

**Region search index**:
The part of an **Offline region** that lets the phone find places, addresses and categories
in that area without the server.
_Avoid_: Search file, offline index, search pack

**Offline search**:
A search the phone answers from a downloaded **Region search index** instead of the server.
_Avoid_: Local search, phone search

### Map

**Map style**:
How the map itself is drawn: colours, roads, labels, icons, **POIs**, buildings. Not the app's
panels, buttons or search bar around it.
_Avoid_: Appearance, theme, design (for the map)

**POI**:
A single place on the map that has a kind, such as a fire station, a hairdresser or a bakery.
_Avoid_: Place marker, pin

**POI category**:
One of ten groups every **POI** kind belongs to, such as Food & drink, Health or Public &
emergency. It sets the colour the POI is drawn in.
_Avoid_: POI type, POI group, class

**Road number**:
The official number of a road, such as A 8, B 312, L 253 or N201. It is independent of the
**Street name** and often runs through several streets.
_Avoid_: Ref, road name, street name (for numbers)

**Street name**:
The name of a street, such as Kettenacker Straße. One road with a **Road number** can have a
different street name in every village it passes.
_Avoid_: Road name, road label

**Shield**:
The badge a **Road number** is drawn on, shaped and coloured after the road's country and network.
_Avoid_: Road badge, ref label

### Directions

**Trip**:
What the user asks directions for: the start, the destination, the stops in between, the
**Travel mode** and its options.
_Avoid_: Journey, request

**Route**:
The way the router finds for a **Trip**: the line on the map with its distance, time and
turn-by-turn steps. A Trip can have several alternative Routes.
_Avoid_: Path, track, directions (for the line itself)

**Travel mode**:
How the user travels on a **Trip**: by car, by bike, on foot or by public transport.
_Avoid_: Profile, costing, transport type

**Round trip**:
A **Trip** that ends where it started, with stops in between that make a loop.
_Avoid_: Loop route, circular route

**Parked car**:
Where the user left their car, remembered on this device only: one spot, set by hand or when
a car **Trip** arrives, with a note and the end of the parking time.
_Avoid_: Parking (that is a car park), parking pin

### Outdoor

**Outing**:
A day out planned from door to door: the **Approach**, the **Tour** and the **Return**,
in that order and with one overall time.
_Avoid_: Outdoor trip, multimodal route, adventure, excursion

**Tour**:
The outdoor part of an **Outing**, on foot or by bike, between its own start and end. The
start and end can be different places.
_Avoid_: Hike route, trail, track (for the whole Tour)

**Stage**:
A day-length piece of a long waymarked route, such as the Rheinsteig, between two places
that can be reached by public transport. A **Stage** can be the **Tour** of an **Outing**.
_Avoid_: Section, leg, part

**Approach**:
How the user gets from their start, usually home, to the start of the **Tour**.
_Avoid_: Arrival, outward journey, getting there

**Return**:
How the user gets from the end of the **Tour** back home, or wherever they go next.
_Avoid_: Way back, return journey, homeward trip
