# Walking on German farm and forest tracks

OpenStreetMap's [`access=agricultural`](https://wiki.openstreetmap.org/wiki/Tag:access%3Dagricultural)
restricts all modes by purpose. A mapper can use `vehicle=agricultural` to restrict vehicles
alone. When a marked walk follows a track with the broader tag, Valhalla can send walkers
on a long detour, even where the sign only restricts driving.

Germany generally allows recreational walking on paths in the open countryside
([§ 59 BNatSchG](https://www.gesetze-im-internet.de/bnatschg_2009/__59.html)) and in forests
([§ 14 BWaldG](https://www.gesetze-im-internet.de/bwaldg/__14.html)). State and local
restrictions can still apply. [Signs 250 and 260](https://www.gesetze-im-internet.de/stvo_2013/anlage_2.html)
restrict vehicles. A hiking route is evidence that people walk there, but it can be out of
date. This is a routing assumption, never a reason to bulk edit OpenStreetMap.

## What goes into the graph

During `scripts/data/download.sh merge`, `walking-access.ts` adds `foot=yes` to a
`highway=track` or `highway=path` with `access=agricultural`, `forestry` or both when
at least one of these applies.

- The way belongs directly to a walking or hiking route with a trail symbol or explicit
  waymarking. Only the main route counts, including forward and backward members.
- The way itself carries `traffic_sign=DE:250` or `DE:260`. A sign at a junction might
  refer to another road, so a sign on a node alone cannot open a path.

The way keeps any existing foot rule. Conditional access, pedestrian bans and locked
gates veto the change, including on intermediate nodes. Bollards, blocks, lift gates
and barriers for bicycles or motorcycles can still be part of a walk. Valhalla applies
their own access rules separately. Other barriers veto the change.

The merge stops if Osmium cannot retrieve all the requested nodes. Every node of
the way must fall in Germany according to the shared country boundaries, which
can be off by about 330 m. Other access values, including `private` and `no`, stay as mapped.

Valhalla 3.9.3 first drops ways without a permitted mode in `graph.lua`. For the ways
it keeps, `pbfgraphparser.cc` can grant bicycle access based on mountain-bike difficulty
or even a description. To keep a new walking connection from also opening a bicycle
shortcut, the routing copy omits `mtb:scale`, `mtb:scale:uphill`, `mtb:scale:imba` and
`mtb:description` on these ways unless a vehicle mode already has explicit permission.
On those existing routes the ratings also affect the surface Valhalla uses.

The merge reads the German extract after applying closures and applies the additions
once, after merging overlapping country extracts. It keeps the original access tags
for vehicles, all geometry and the snapshot date. The downloaded files, OpenStreetMap
and imported GPX tracks stay unchanged. Routing changes take effect after rebuilding
the graph and, for offline use, the routing packs.
