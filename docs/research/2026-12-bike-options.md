# Bike options: what they change on real trips

Measured on 2026-12-25 to decide which options a bike route gets. OpenMapX offers a gravel bike, "quiet
roads", "smooth surfaces" and two levels of "avoid hills".

**Result:** a gravel bike, "Avoid busy roads" and "Avoid unpaved ways" (city and electric bikes). No switch for hills.

## How

71 trips in DE, NL, BE, LU, AT and CH: the 27 of `apps/web/scripts/alternatives-compare.ts`, and 44 more in
towns (12), the countryside (12), hills (12) and over 35–110 km (8). Each was asked at the local Valhalla
(3.9.3, seven countries, without lower bounds) as the apps ask, one request at a time, and its line looked up with
`trace_attributes`. The climb is computed as in the apps.

- **Main roads**: motorway to secondary, without a cycle lane or a way of its own. **Fast**: 60 km/h and more, likewise.
- **Not paved**: everything Valhalla calls compacted, gravel, dirt or path.
- **Other way**: trips with more than 5 % of the route on other roads.

## City bike

Sums over the 71 trips, 1,795 km:

| | other way | time | time per trip: median / 90 % / most | main roads | fast roads | not paved | cobbles | climb |
|---|---|---|---|---|---|---|---|---|
| today | | 6,328 min | | 252 km | 178 km | 29 km | 8.7 km | 9,568 m |
| `use_roads` 0 (**Avoid busy roads**) | 43 | +4 % | +1 / +8 / +30 % | **164 km** | **105 km** | 65 km | 11.8 km | 9,819 m |
| `use_roads` 0.1 | 30 | +3 % | 0 / +6 / +28 % | 189 km | 131 km | 56 km | 10.8 km | 9,646 m |
| `avoid_bad_surfaces` 0.8 | 3 | 0 % | 0 / 0 / 0 % | 256 km | 180 km | 27 km | 8.7 km | 9,592 m |
| `avoid_bad_surfaces` 1 (70 trips) | 6 | 0 % | 0 / 0 / +6 % | 263 km | 182 km | 25 km | 9.9 km | 9,568 m |
| road bike's surfaces at 18 km/h, 0.5 (**Avoid unpaved ways**) | 16 | 0 % | 0 / +2 / +24 % | 273 km | 187 km | **6.5 km** | 8.0 km | 9,499 m |
| both | 47 | +3 % | +1 / +6 / +29 % | 205 km | 141 km | 9.4 km | 8.8 km | 9,769 m |
| `use_hills` 0 | 10 | 0 % | 0 / 0 / +2 % | 260 km | 181 km | 29 km | 8.3 km | 9,366 m |

- **`avoid_bad_surfaces` alone does next to nothing.** Valhalla counts a surface as bad from the worst one a bike
  type is allowed on: for a city bike that is dirt, so gravel paths are never bad. At 1 it also refuses a trip in
  Hannover ("no path"). With the road bike's rules, at the city bike's speed, four fifths of the unpaved metres go.
- **It is not "smooth".** Cobbles stay (8.7 → 8.0 km): Valhalla counts them as paved. So the option is called
  "Avoid unpaved ways". The time on a gravel path that stays is a little longer than without the option.
- **Quiet ways are often gravel** (29 → 65 km), and on 28 trips the usual way is the quiet one already. In the
  hills it can be a long way round: Malmedy → Vielsalm 130 instead of 101 min. So the apps say on each trip what
  the options change: time, main roads, unpaved, climb.
- **Hills**: 2 % less climb in all, 4 % in the hills. A switch that does nothing on 61 of 71 trips would only disappoint.

## The other bikes

| | time | main roads | not paved | dirt, gravel, path |
|---|---|---|---|---|
| road bike | 4,478 min | 495 km | 4.6 km | 1.7 km |
| … `use_roads` 0 | 4,776 min | 216 km | 19 km | 3.0 km |
| … `use_roads` 0.25 (**Avoid busy roads**) | 4,626 min | 296 km | 7.9 km | 1.2 km |
| … `avoid_bad_surfaces` 0.5 (1 other way) | 4,480 min | 498 km | 4.2 km | 1.4 km |
| e-bike | 5,216 min | 228 km | 35 km | 4.1 km |
| … avoid busy roads | 5,406 min | 139 km | 70 km | 9.3 km |
| … avoid unpaved ways | 5,219 min | 262 km | 8.2 km | 1.4 km |
| **gravel bike** (`Cross`, `avoid_bad_surfaces` 0) | 5,774 min | 215 km | 61 km | 24 km |
| … avoid busy roads | 5,976 min | 147 km | 88 km | 37 km |
| `Cross` with Valhalla's 0.25 | 5,759 min | 227 km | 53 km | 17 km |
| mountain bike | 7,110 min | 175 km | 128 km | 48 km |
| … avoid busy roads | 7,306 min | 123 km | 175 km | 84 km |

- The gravel bike lies between city and mountain bike. No route of these takes stairs.
- "Avoid unpaved ways" isn't offered for a road bike (it does already) nor for gravel and mountain bikes.

## How much OSM says about surfaces

Of the metres of today's city bike routes 91 % have a `surface` tag (main roads 96 %, cycleways and paths 94 %,
streets 85 %, tracks 82 %). Of the metres Valhalla calls unpaved only 52 % have one or a `tracktype`: the rest is
its guess from the kind of way. Away from such routes it is less: in Austria 54 % of the streets, 42 % of the paths and
27 % of the tracks (another 53 % have a `tracktype`), in Luxembourg 92, 61 and 46 %. So the apps say under the option that
an unknown surface is guessed.

## Left open

The router's [lower bounds](../decisions/0023-lower-bounds-for-long-routes.md) are made for the four older kinds of bike. A
gravel bike and rides with these options go up to 300 km instead of 450, and take the seconds that all long rides took before.
The bounds could serve two of them without new files. Every road costs a gravel bike at least what it costs a mountain
bike of the same speed, and the road bike's surfaces cost at least the city bike's; `NothingCheaper` would have to know that.
