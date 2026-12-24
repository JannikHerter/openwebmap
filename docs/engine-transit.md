# Public transport from static files

The public transport part of the engine ([ADR 0026](decisions/0026-engine-on-the-device.md)): the user's own device works out the connections. It loads a few
blocks of one file with the timetable, plus one small file with the delays that is the same for everybody. Not in the apps yet. The judge is our MOTIS on the
same timetables: every connection it finds has to be found, or a better one.

| | |
|---|---|
| `engine/crates/owm-transit` | the search, the departure board and all about a trip, without any input or output of its own |
| `engine/tools/transit-build` | builds the file from GTFS timetables, as the import for MOTIS prepares them (`prepare.sh`) |
| `engine/tools/transit-live` | turns the operators' GTFS-Realtime into the file with the delays |
| `engine/tools/transit-ask` | answers questions from a file, one JSON line each; `against.py` compares it with MOTIS, question by question |

`transit-diff`, a second program of `transit-build`, says what a device that has yesterday's file must load again. The test
`transit-build/tests/brute_force.rs` makes small random countries and compares the answers with trying every trip.

## How a connection is found

The search itself is RAPTOR: round 1 finds all stops one can be at with one ride, round 2 with two rides, and so on up to 15, as MOTIS is set. It goes through all
departures of a time span, the latest first, and keeps what is best by departure, arrival and number of rides. On a whole country that is exact, but it needs the whole
timetable and up to 2 billion instructions for a question in Germany. Two ideas make it small:

**1. Lines instead of trips.** All trips with the same stops are a *line*. A trip is only its start, a time profile it shares with others, and a set of days. So
60 days of Germany take 5 MB instead of gigabytes, and the size hardly depends on the number of days.

**2. Most of a country's stops only matter to people who start or end there.** The map is cut into a tree of cells: halves, quarters, and so on. Before the
question, the builder works out for each cell: where do people get on and off who only *pass through* it? For a bus in a village that is nowhere, for an intercity in Utrecht it is
nearly everywhere. This gives each stop of each line a level, the size of the largest cell whose passers-by need it.

A question then needs one block in full (the smallest cell around its start), and one for each larger step: the cell next door, with only what passing through needs. The
same at the destination. All of them are known once the two stops are, so they are loaded at the same time.

```
┌───────────────┬───────┬───────┐
│               │       │ start │  the start's cell: everything
│  only what    │  less ├───┬───┤
│  passing      │       │   │   │  next door: what people need who
│  through      ├───────┴───┴───┤  pass through
│  needs        │     less      │
└───────────────┴───────────────┘
```

The rules that keep it right:

- A walk between two stops never crosses a border of cells.
- The work beforehand is done for sample days. What one line needs on the way from one stop to the next, every line there gets: another day may have another line in its
  place. Lines that run on none of the sample days get what others at the same station have.
- Most questions are about today or tomorrow. Those read other blocks (`soon`), with only the trips of the next days and with what is needed on exactly these days, about half
  as large. A question about somebody who may leave later than on these days reads `cells`, which has the needs of the next days too.
- Where nobody needs to get off the trip that was caught, but could from a later one of the same line, the later one counts. That is why delays do so little harm: every trip
  of a line that is needed at all is in the file.

## Delays

`transit-live` compares the operators' news with the timetable and writes only the differences: trips that run late, are cancelled, skip a stop or leave from another platform, and extra
trains. It needs the file and the lists beside it, not the timetables, so it can run anywhere. The device lays the news over the lines it has loaded and then searches as usual, so
a connection that no longer works isn't found, and a new one is.

- The file names the release of the timetable it was made for. With another one it isn't used: the numbers would be other trips.
- News older than 5 minutes aren't used (`transit-live` leaves out an operator whose news are, the device a whole file), and an answer says whether there were any.
- An operator that says a bus is 15 seconds early means that it leaves in the minute before. We count it like that, MOTIS rounds to "on time".

## The file

A pack (`engine/crates/owm-store`) with the sections

| section | block | content |
|---|---|---|
| `info` | one | first day, time zones, the sets of days, the release |
| `stops` | 256 stops | names, platforms, coordinates, cell, station |
| `around` | a map cell of level 6 (`owm_store::cell`) | for each `stops` block and leaf cell where the stops with service are: which blocks to read for a place, before its stops are known |
| `cells` | a cell on a level | what a question needs of it: stops with walks, lines, times |
| `soon` | the same | … with only the trips of the next days |
| `lines` | 16 lines | all stops and times of a line; names, colours, operators, destinations |

Beside it are lists with the ids of the timetables (`.stops.tsv`, `.trips.tsv`, `.routes.tsv`) for the server that translates the news, and `.basis`: what the next day's build needs
to give every stop and line the same number again.

## Try it

```bash
cd engine && cargo build --release
tools/transit-build/prepare.sh feeds 2027-01-04 30 lu                       # downloads Luxembourg's timetable
target/release/transit-build lu.pack 20270104 30 6 0,1/1,5,6 feeds/lu       # 30 days, 64 cells, the next days 0 and 1, sample days 1, 5 and 6
echo '{"near": [49.6, 6.1342], "metres": 200}' | target/release/transit-ask lu.pack   # stops at Luxembourg's main station
echo '{"from": "000200405060", "to": "000140701022", "time": 29985540, "details": true}' | target/release/transit-ask lu.pack   # to Ettelbruck, Tuesday 8:00
```

`time` is in minutes since 1970 (UTC). Stops are platforms: for a station the asker lists them (`[["<stop id>", minutes on foot], …]`).

`.github/workflows/transit-lab.yml` does it for several countries on a runner, asks MOTIS 2,000 questions on the same timetables and compares.

**How good is it?** _(24 December 2026, days other than the sampled ones, planned times, stop to stop, two hours of departures; only questions with a journey count)_

| | questions with a journey | the same | MOTIS' journeys | lost | one cold question, middle / 95 % |
|---|---|---|---|---|---|
| Netherlands, a sampled day, one sampled day in all | 180 | 180 | 759 | 0 | 243 / 313 kB, 3 round trips |
| Netherlands, other days than the three sampled ones, somebody else's questions | 458 | 456 | 2,044 | 2 | 447 / 577 kB, 4 round trips |
| Denmark, asked by somebody else | 269 | 267 | 1,349 | 2 | 128 / 225 kB, 3 round trips |
| Germany, Netherlands, Luxembourg, Switzerland, three Czech cities in one file: the next two days | 67 | 67 | 173 | 0 | 1.0 / 2.0 MB, 5 round trips |
| the same file, later days | 627 | 610 | 1,881 | 26 | 1.5 to 2.0 / 2.4 MB, 5 round trips |

The lost ones run in the middle of the night, wait for a day or more, or need a line that ran on none of the sampled days, or ran there on another kind of day: what people need of it was guessed. Three days left 6.7 % of the trips
to a guess, `+1` in the list of days leaves 1.2 %, `+2` 0.5 %. Bikes aren't shown to be right yet: only two journeys of 250 questions had any.

### In the web app

In development the web app can ask the engine instead of the server. It takes the same question as `/api/transit/v6/plan` and gives the same JSON (`owm-transit/src/ask.rs`), so nothing else in the app changes.

```bash
cd engine && cargo build --profile wasm --target wasm32-unknown-unknown -p owm-ffi --no-default-features --features transit
mkdir -p ../data/transit-lab && cp target/wasm32-unknown-unknown/wasm/owm_ffi.wasm ../data/transit-lab/transit.wasm && cp lu.pack ../data/transit-lab/
echo "{\"transit\":{\"url\":\"lu.pack\",\"len\":$(stat -c %s lu.pack),\"root\":$(cat lu.pack.root)}}" > ../data/transit-lab/manifest.json
cd .. && OWM_TILES=$PWD/data/transit-lab pnpm dev:web:agent       # then open the address with ?engine=transit
```

The console says what each question cost. What the engine can't do yet (shared bikes, park and ride) goes to the server as before. Walks to and from the stops are estimated from the distance.
From address to address a question takes 6 round trips: the pack's root; `info` and `around`; directory pages; `stops` and the timetable; directory pages of `lines`; `lines` with the names and all stops.
