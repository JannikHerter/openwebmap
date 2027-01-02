# Walking on German farm and forest tracks

OpenStreetMap's [`access=agricultural`](https://wiki.openstreetmap.org/wiki/Tag:access%3Dagricultural)
restricts all modes by purpose. A mapper can use `vehicle=agricultural` to restrict vehicles
alone. When a farm or forest track has the broader tag, Valhalla can send walkers
on a long detour, even where the sign only restricts driving.

Germany generally allows recreational walking on paths in the open countryside
([§ 59 BNatSchG](https://www.gesetze-im-internet.de/bnatschg_2009/__59.html)) and in forests
([§ 14 BWaldG](https://www.gesetze-im-internet.de/bwaldg/__14.html)). State and local
restrictions can still apply. [Signs 250 and 260](https://www.gesetze-im-internet.de/stvo_2013/anlage_2.html)
restrict vehicles. OpenWebMap uses the general right of recreational access as a
routing assumption. An agricultural or forestry restriction can be genuine, and
the map can omit a local closure. This inference cannot establish permission on
the ground and should never be used to bulk edit OpenStreetMap.

## What goes into the graph

During `scripts/data/download.sh merge`, `walking-access.ts` adds `foot=yes` to
German `highway=track` and `highway=path` ways with `access=agricultural`, `forestry`
or both. This includes unmarked paths and connectors without a mapped traffic sign.

The filter skips service access such as driveways, areas, indoor ways, fords,
seasonal and informal paths, military features, construction, mapped obstacles
and trails marked invisible or impassable. It leaves
other access values, including `private` and `no`, as mapped. Any existing foot rule
on the way takes precedence. Conditional access, pedestrian bans and locked gates
veto the change, including on intermediate nodes. Bollards, blocks, lift gates and
barriers for bicycles or motorcycles can still be part of a walk. Valhalla applies
their own access rules separately. Other barriers veto the change.

Osmium includes referenced nodes in the filter output. Every node of a way must be
present and in Germany according to the shared country boundaries, which can be
off by about 330 m. A missing or disallowed node skips the entire way.

Valhalla usually gives pedestrians and wheelchair users the same access. Inferring
a walking connection says nothing about wheelchair suitability. In the routing
copy only, the filter adds `wheelchair=no` where no wheelchair value is mapped to
keep the existing restriction for that profile. It preserves mapped values.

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
