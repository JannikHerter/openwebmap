# 0032 — Our services run in a simulated country, on one simulated clock

Status: proposed (2026-12-28)

## Context
Many of our bugs lie between two services, or need a moment: a graph swapped while a feed is read, a
closure that ends in the night the clocks change, a server that dies and comes back. Unit tests look at one
service with a clock that stands still. The e2e tests use the real server, where nothing happens on request and
nothing happens twice.

Looked at:

1. **The Docker stack with faked feeds.** Real time: a day takes a day. Threads and network decide the order, so a
   failure can't be repeated.
2. **Stubs in each service's tests** (what we have): the mistake between two services isn't in either.
3. **A machine that makes every process repeatable** (a deterministic hypervisor): nothing free runs our
   stack, and a day still costs hours of CPU.
4. **The services' own code in one process, on a simulated clock and network** (chosen).

## Decision
- **`packages/bottle`** bundles the traffic service's and the web app's own entry files, unchanged, and runs each in
  a JavaScript world of its own. Clock, timers, random numbers, network, files and threads there belong to
  the simulator. A day takes about 20 s of one core, without Docker and without a browser.
- **A start number is a day**: roads, closures, jams, failing feeds, restarts, drivers. The same number
  gives the same day to the last event (compared by a hash), also on another processor. A bad day can be cut
  down automatically to the few things that cause it, and saved as a file.
- **The world knows the truth, the rules compare.** Publishers tell it late, twice, wrongly or not at all,
  in their real formats. A rule says what must hold on any day ("a closed road is closed in the router within 9
  minutes"), not what happens on one.
- **Valhalla is a stand-in** (`src/world/router.ts`), compared with the real one question by question
  (`src/fidelity`). The real one is C++ with threads and a download of its own.
- **In the tests there is one hour, not random days**: that the bottle still runs, is repeatable, and finds a planted
  fault. Random days are for whoever changes traffic, closures or navigation, by hand.

## Consequences
- On 24 December it found six bugs nobody had reported, on days 1 to 100. The fixes: #795, #797, #807, #818, #827, and a
  sentence of the voice.
- **It is no safety net.** Of 20 past bugs put back blindly it found 4, all four the same in 100 of 100 runs. A second round with
  messier days and people (branch `t3/bottle-round-two`) and 20 other bugs found 1. In both rounds more than half of the missed
  bugs changed nothing on any day: the days didn't have the situation. The limit set beforehand was 10, so no further services
  join and random days get no job in CI. It stays for what it does well: a failure that can be replayed and cut down, and tests with a known answer.
- `Math.sin`, `log` and others differ in the last digit between ARM and x86. What a stand-in writes has to be rounded, or a day differs.
- What our services newly use of Node, or a feed in a new format, has to be added to the bottle: its test then fails with
  the file to change. This happened once in the first four days.
- What the stand-in does differently from Valhalla, the bottle gets wrong. Pixels, layout, memory and speed it doesn't see.
