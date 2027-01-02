# Routes from static files

The routing part of the engine ([ADR 0026](decisions/0026-engine-on-the-device.md)): the user's own device finds the way and loads only small parts of static files.
Switched off in the web app ([one use](#in-the-web-app)), not in the Android app yet. It answers the fastest way by car, with live traffic if it has a file of it, and the best one by bike, on foot or in a wheelchair, by the same rules and costs as our Valhalla.
Roads that are open and turns that are allowed only at certain hours count as open and allowed, and the answer says `"hours": true` if its way has one: whoever needs to be right then asks a server.
In Belgium that is one route in six. An answer without it is right at any hour.

| | |
|---|---|
| `engine/crates/owm-route` | the search, without any input or output of its own |
| `engine/crates/owm-ffi`, feature `route` | the job `route` for WebAssembly, JSON in and out (`owm-route/src/ask.rs`) |
| `engine/tools/route-build` | builds the files from a Valhalla graph; `route-ask` reads them and compares |
| `engine/tools/route-lab` | measures how large hierarchies get and what live speeds and wishes change |

## How a route is found

One has to remember things on the way: a turn restriction that has begun, or, by bike and on foot, that streets that lead nowhere are only for the end of the way. So the search doesn't run on junctions but on
**states**: a directed road plus what is remembered (`states.rs`). All rules are in that graph, and a plain hierarchy on top of it works.

The hierarchy counts tenths of a second. So it only says where to look, and of two ways that take nearly the same time the engine may take the other one. For cars its costs are those of
one that drives 140 km/h at most. The apps' "eco" (100 km/h at most) is a vehicle of its own, `car-eco`: the best way for it is often elsewhere.
Roads that a usual car (1.6 m high, 1.9 m wide, 2.7 m long, 0.8 t) doesn't fit through are closed to cars (`Block::limits`), also where a route begins or ends: Valhalla allows them there.

1. Snap both ends. A list by map cell says which blocks a route from there needs, so they are loaded together. Within 5 m of a junction, or where the nearest point is one,
   the route can begin or end on each of its roads, as with Valhalla. The answer says for each end how far away it is, and if a nearer road doesn't count, how far that one is and why:
   `"to": {"away": 812, "missed": {"away": 9, "why": "closed"}}`. `island`: no road leads there. If at least 50 junctions are cut off like that, trips among them work.
   An end with no usable road within 9.6 km has no route. Valhalla looks further and doesn't say so.
2. Search around both ends up to the hierarchy, then climb it from both sides. The hierarchy ends above cells of at most 512 states, about 170 junctions (`--cell`). Smaller cells mean
   less searching around the ends and larger files. All states of a road are in the hierarchy or none of them: the search around the destination runs backwards and needs that. A short trip stops early: it reads the search blocks up to the lowest one above both ends and three
   more. Every way over the blocks left out has to go up into them and come down again. If the cheapest way up plus the cheapest way down costs more than the best way
   found, they can't matter. Otherwise the search reads more of them.
3. The hierarchy names the blocks of the graph the best way passes.
4. Search exactly in those blocks. That gives the roads and the line.

**Fast roads.** In the middle of a long route almost no road matters: long ways use one in fifteen. So a hierarchy's shortcut says whether it begins high up (at least 65,536 states
below its lower end, `--fast`). All turns behind such shortcuts are in the section `fast`, by block of the graph, with their costs worked out and with their lines. In the middle the last
search reads only these, near the ends whole blocks, and where the way changes from one to the other both. The route is the same one as from whole blocks.

## Closed roads and live speeds

One small file for everybody says what is different right now (`owm-route/src/live.rs`): `live.car`, made anew all the time and loaded whole, so loading it says nothing about a trip.
It has the speed of each road that is measured, as a share of its usual speed, and the closed roads. It also has the hierarchy's shortcuts that this changes: first those that closed roads
change, then those that speeds change on top of that. It counts only together with the hierarchy it was made for: a device that still has the release before needs a live file for that one.

The rules are Valhalla's. A measured speed says little about later: it counts less the later one gets to that road and nothing after an hour. (Bit by bit: Valhalla counts in whole km/h, so at 6 km/h a second more or less can make minutes on a long road.) A closed road stays closed. A route begins and ends on
the nearest road that isn't closed or cut off by closed ones; the file lists those too. Where these cut off 50 junctions or more, people still drive around in there; a route in or out ends on the nearest road outside, and says so. The hierarchy can't know when one gets where, so a route climbs it twice, both times around closed roads: with the speeds
of every day and with those of now. The last search has the blocks of both ways and knows at each road how late it is. So closed roads never make a route worse than a search over the whole graph. With
jams it can be, when the best way is good only because a jam is over by then. Where all other ways on are closed Valhalla turns back; ours finds another way, which can be longer. The hierarchy would need one more connection for each road for that, and none of 800 trips close to a day's closures in Belgium was better with it.
Like Valhalla, that search keeps one arrival per road. Keeping all that are up to 10 s dearer never found a better way: 62 short trips in Luxembourg with 40 % of the main roads jammed.

A file older than ten minutes isn't used. It is for cars only.

```bash
target/release/route-live --valhalla valhalla_tiles.tar 5.7,49.4,6.6,50.2 traffic.tar out known.txt   # what our traffic service knows, for a folder made from these tiles
target/release/route-live out known.txt out/live.car.pack                                            # --more 50: shortcuts that change by less than 5 % stay as they are
target/release/route-ask out --routes 60 --truth --live out/live.car.pack
```

It works out all weights again, so it takes as long as building the hierarchy without its order, and only for a hierarchy built in one part. For all of Europe every minute it has to look only at what changed.

## Bikes and walkers

Each vehicle has a hierarchy of its own over the same `graph.pack` (`vehicle.rs`): `car`, the four kinds of bikes the apps offer (`bike-city`, `bike-road`,
`bike-mountain`, `bike-electric`), `foot` and `foot-wheelchair`. A device loads only the one it needs. `bike.rs` has Valhalla's costs for cyclists in whole numbers: their speed by slope and surface, traffic, cycle lanes, hills.
A turn restriction that is only for other vehicles doesn't count.

`foot.rs` has those for walkers, with the options the apps use: footways and sidewalks are nicer than roads, stairs and crossings cost time, no-turn signs don't count. On foot it takes hiking paths up
to T1, as the apps do unless one asks for a hike. A wheelchair keeps to surfaces up to fine gravel, also where the way begins and ends: Valhalla snaps to a dirt track there, and often finds no way from it.
It never takes stairs, escalators or ladders. Valhalla does if the way round is long.

These wishes are part of the hierarchy, so they can't be changed for one question: a speed of one's own, avoiding ferries or harder hiking paths need other weights, which don't exist yet.

## Times to many places

For a list of search results only the times matter, not the ways (`owm-route/src/route/many.rs`). A question with several destinations (at most 100) searches from the start once, and
each destination adds only the few roads around it and its own climb. The hierarchy counts what the driver minds, which isn't the time, so the sections `times-up` and `times-down`
say for every shortcut how much of its cost is time: one byte. That is exact to a quarter of a percent, for walkers to a third. In Belgium 95 % of the times differ from those of the single routes by at most
0.1 %, the worst by 0.5 %. A way that breaks a rule (the last resort) has an hour more in its cost, so its time can be off by some ten seconds. Twenty places within 5 km take 4 round trips and 630 KB. The search around each destination is kept: for the same 100 places from another start a PC needs 18 ms in the browser.

A destination on one of the start's own roads is answered as a route of its own.

**With live traffic.** Closed roads are closed here too: such times are as exact as those without. How much of a jam is left when one gets there is an estimate, because the last search that knows
it isn't made: it takes the way with everyday speeds and the one with those of now, and answers something in between, the nearer to every day the later the jams come and the worse they are.
For that the live file says how long a changed way takes, where its cost doesn't tell (a way round through a street for residents only costs ten minutes more than it takes). In Belgium
with a day's traffic 383 times to places within 10 km were at most 4 % off those of single routes, 95 % within 1 %. Without live traffic it was up to 25 %. For 200 trips through the whole country it was 9 and 1 %, instead of 22 and 12 %.

## Files

`graph.pack` has the road graph as `graph-pack` writes it, by map cell, plus the section `places`. `hierarchy.<vehicle>.pack` has the hierarchy for one vehicle. The sections are
described in `owm-route/src/files.rs`. Those of the routing part have **version 0: they will change, so don't ship files with them.** `manifest.json` names all packs.
Files that don't belong together are refused: a hierarchy names the `graph.pack` it was made for, a live file its hierarchy, and `route-live` and `route-ask` check that the tiles or the server are those the graph was made from.
The builder writes each file beside the old one and swaps it in when it is complete, the manifest last.

```bash
cd engine
cargo build --release -p route-build
target/release/route-build valhalla_tiles.tar 5.7,49.4,6.6,50.2 out --name try     # west,south,east,north
target/release/route-build out/graph.pack 5.7,49.4,6.6,50.2 out --vehicle bike-city         # adds a vehicle to the folder
target/release/route-ask out 6.13,49.61 5.98,49.49                     # with --vehicle bike-city for the bike, also with all of the following
target/release/route-ask out --stdin < questions.jsonl                  # {"from":[6.13,49.61],"to":[5.98,49.49]} a line; answers as the apps get them. With "to":[lon,lat,lon,lat,…] the times, for a bike with "vehicle":"bike-city" too
target/release/route-ask out --routes 60 --truth                       # against a search over the whole graph
target/release/route-ask out --routes 1000 --near 200 --truth          # destinations close to the start, often behind it on its road
target/release/route-ask out --many 20 --around 5000 --here            # times to 20 places around each start, next to single routes (or with --live)
target/release/route-ask out --routes 100 --valhalla localhost:8002    # against a server with the same graph
```

Luxembourg takes 0.2 GB of memory and seconds, Belgium 1.2 GB and, for a new order, some minutes. From Paris to Berlin it is 15 GB. A larger graph needs both of these:

**A finished road graph.** Instead of Valhalla's file, of which it reads the whole box at once, it also takes a pack of `graph-pack` (`<file>.pack`) and adds what is missing: 0.7 GB from Paris to
Berlin instead of 14. It takes all of the pack's roads, the box is only noted in the manifest.

**Building in parts.** `--part 1000000` divides the junctions into parts of at most so many (without dead ends and those with two roads), with few roads between them (`split.rs`),
and works on one part after the other. Roads with their ends in two parts are at the top of the hierarchy. Each part is read twice:

1. Its order and its shortcuts. What is left of it are the ways between the roads at its borders. The top is a hierarchy of only those roads, over the ways of all parts.
2. Its files, now with the right costs of ways that leave the part and come back.

Before that, the parts say which states the roads between them have: a turn restriction can begin in one part and end in another. So a part is looked at again whenever another one
brings a new state to its border. The files have the same format as those built in one go, only another order. Of 1,500 routes in Belgium all but one were the same. Where two ways cost nearly the same the other one may be taken, as the
hierarchy counts tenths of seconds: on a long way up to about a second of cost apart.
What is finished waits in memory until the last part is done, about twice the size of the finished file. So that still grows with the graph.

`--truth` alone isn't enough: it uses our own rules, so a wrong rule passes. Compare with a server too, and look at every route that differs. `--valhalla` also counts the trips for which only one side
has a way, how far apart the ends are, and has the server price our way by its own rules (without `--live`: along a given way it takes measured speeds differently).

## In the web app

Lists of places nearby say how long the drive to each one is, and can have the shortest drive first (`apps/web/src/place/drivingTimes.ts`). The times are from the place that the list's distances are from, 100
places at a time. A worker works them out (`src/engine/driving.worker.ts`); it, the module and the files are loaded when a list is there, and the list doesn't wait for them. Without an answer it looks as before.

**It is off for everyone.** It is on in a browser that knows where the files are, for example with a development server that has them (below):

```js
localStorage["owm:routeFiles"] = '"/data/current.json"';
```

`current.json` names the release in service and that one its files ([hosting](hosting.md#the-engines-packs)). The app brings the module itself (`route.wasm`, from `engine/build.sh`), so it fits
to the code around it. After an error the next list starts again with the release that is in service then: the files of an older one are kept for a day. With
`"live": "<file>"` in `current.json` it takes closed roads and jams into account and looks for a new file every two minutes. Nothing writes that on a server yet.

For a development server: publish the files of `route-build` into the folder's `.engine` (it takes them away from where they are).

```bash
python3 -I scripts/data/publish-packs.py out/.engine publish europe graph=out/graph.pack hierarchy.car=out/hierarchy.car.pack
OWM_TILES=$PWD/out pnpm dev:web
```

## Lab

`apps/web/engine-lab.html` is a page of the dev server only: a route computed in the browser next to the server's.

```bash
engine/build.sh wasm out
OWM_TILES=$PWD/out pnpm dev:web
```

Open `/engine-lab.html` and tap the start and the destination, or add `?route=6.13,49.61;5.98,49.49`. With `?times=6.13,49.61` it shows the driving times to
100 places around a pin that can be dragged, with `&vehicle=bike-city` both are a bike's.
`?live` takes `live.car.pack` too, as if it had just been made.
