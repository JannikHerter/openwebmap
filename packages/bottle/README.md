# OpenWebMap in a bottle

A small artificial country with roads, towns, closures, jams, failing feeds and people who drive
through it. Our **unmodified** traffic service and the **real web app** run in it, in one Node
process, on one simulated clock, network and source of randomness. A day takes seconds, and the
same start number gives the same day to the last event, on any machine.

```bash
pnpm --filter @openwebmap/bottle bottle 7                 # day 7
pnpm --filter @openwebmap/bottle bottle 1-20              # twenty days
pnpm --filter @openwebmap/bottle bottle 7 --plan --log    # what happens, what the services say
pnpm --filter @openwebmap/bottle bottle 7 --shrink        # a bad day, made as small as possible
pnpm --filter @openwebmap/bottle bottle --day=<file> --times=100   # that day again and again
node packages/bottle/src/osm.ts 5 country.osm.pbf   # the country of day 5 as OSM data, for Valhalla and other engines
pnpm --filter @openwebmap/bottle bottle 1-20 --patch=<diff>        # does it find this bug?
```

A line like `✗ 2027-03-28T03:10:00Z open-road-is-open: A 1 is closed in the router 10 minutes
after it should be open` is a rule that didn't hold. Three possible reasons, in the order to check
them: a bug of ours, a rule that is too strict, a stand-in that isn't like the real thing.

## How it works

- `src/sim/kernel.ts` is the clock and the list of what happens next. It takes the earliest
  event, sets the clock to it, waits until everything the event started in memory is over, and
  takes the next. Everything that happened goes into a hash, the **fingerprint**.
- `src/sim/process.ts` is a computer for one service. The service's own entry file is bundled and
  runs in a JavaScript world of its own, where `Date`, timers, `Math.random`, `fetch`, files,
  worker threads and SQLite belong to the kernel. `kill -9` is an event like any other.
- `src/sim/phone.ts` is a phone with the web app: a light DOM (happy-dom), a map that draws nothing,
  GPS, speech. People tap by the names of buttons.
- `src/world/country.ts` makes the roads, `plan.ts` what happens on a day (plain data: a day can be
  written by hand or cut down), `feeds.ts` the publishers with their bad habits, `router.ts` a
  stand-in for Valhalla that reads the real `traffic.tar`, `people.ts` the people.
- `src/world/truth.ts` knows what is really the case at any second. No publisher tells it exactly.
- `src/world/rules.ts` and `people.ts` hold the rules. They compare what our services say with the
  truth and give them the time they need: a feed that is read every five minutes can't know sooner.

## Routing questions

Questions to a routing engine whose answers are known by definition, on a country as OSM data:

```bash
node packages/bottle/src/routing-questions.ts 1 <folder>   # country.osm.pbf and questions.jsonl
BOTTLE_VALHALLA=<folder> node packages/bottle/src/fidelity/routing-questions.ts 1 <folder> <work folder>
```

The second command adds the real Valhalla's `valhalla_tiles.tar` and its answers with the reason for
each difference (`valhalla.jsonl`). The country is the seed's own plus a few roads and turn
restrictions (`src/routing/country.ts`), the questions' format is in `src/routing/format.ts`. A
direction is `forward` in the order of a way's nodes. Shares of a way always count in that order.

The truth (`src/routing/truth.ts`) is the fastest way by car under these rules:

- **Speed**: every way is driven at its `maxspeed`, a ferry takes its `duration`. Turns, junctions,
  tolls and boarding cost nothing.
- **Turn restrictions** also hold when the trip starts on the `from` way or ends on the `to` way, not
  when it starts on a via way. Who comes over `from` and all via ways of an `only_*` must take `to`.
  Whether it may leave the via ways earlier isn't clear in OSM: the answers are the same either way.
- **Turning round**: only where the road ends. No true way does it.
- **`access=private` and `destination`**: only at the start and the end of a trip, never through.
- **Closures**: what counts is the moment the car gets to the closed part. It can't drive onto it from
  `since` (included) to `until` (not included). If a closure begins while the car is on the part, it
  drives on and off it. If it ends before the car gets there, the road is open. A car that starts
  inside a closed part can't move in that direction, one whose destination is inside can't get there
  in that direction. Nobody waits for a closure to end: questions in which that would help are left out.
- **Jams**: at every moment the speed that is in force then, on the part it is given for.
- **`exclude`** means never, not "rather not".

A second way within 5 % or 10 seconds of the best makes a question one of taste. Such questions are left
out, or marked `close: true` where a kind hardly has others. `forbidden` lists what the question is
about and doesn't depend on speeds, except for closures with a time: those depend on when the car
is there. `otherwise` is the answer of a router that misses the point.

With "no route" `truth.reason` names the end that is cut off and the closures that do it. Valhalla
nearly always answers these with 200 and a route that begins or ends elsewhere: such questions have a
`note`.

Ends lie on one road, 40 m from any other. On a motorway the other carriageway is at least 10 m away.

Not in here: restrictions with times or for some vehicles, `only_u_turn` (Valhalla's import doesn't
know it, so its tiles lack it), trucks, waiting at a barrier.

## Drives

`node packages/bottle/src/drives.ts 1-21 <folder>` writes recorded drives for comparing navigation
code: the route as the web app reads it, a phone's position every second with where the car really
is, and the router's answers had the app asked for a new route. From 3 m/s on they are asked with the
phone's `heading`, as the Android app does and the web app from #839 on: with the web app of before,
the answers would be others. One JSON-lines file per seed. The
kinds take turns (`src/drives/kinds.ts`): missed turns, a tunnel, a road beside the motorway, two
stops in one street. `truth` is about the first route: `onRoute` on its road in either direction,
`alongM` on the pass the car is really on, falling while it drives back. The country has additions
of its own (`src/drives/country.ts`), the days' country stays as it is.

## What it can't see

Pixels, layout and real taps (no browser), the speed of anything, memory, and whatever the stand-in
for Valhalla does differently from Valhalla. A green bottle isn't a proof.

## Is a rule able to fail?

`src/faults.ts` has faults made up for that: `bottle 1-30 --until-found "--fault=a dead detector
counts"`. Add one with each new rule.

## When a run differs from the one before

Something real got in: a clock, a thread, the order of files. Run the day twice with `trace: true`
(`day(seed, { trace: true })`) and compare the two lists: the first line that differs is close to
the cause.
