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

## Drives

`node packages/bottle/src/drives.ts 1-21 <folder>` writes recorded drives for comparing navigation
code: the route as the web app reads it, a phone's position every second with where the car really
is, and the router's answers had the app asked for a new route. One JSON-lines file per seed. The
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
