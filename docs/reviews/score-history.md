# Review score history (November 2026)

How independent reviews scored OpenWebMap while the performance work, the planned features
and the review fixes went in. Every review was done by a fresh agent that had not seen
earlier reviews or scores: it read the docs, tested the running stack in a browser (desktop
and phone, light and dark, English, German and Dutch) and read the code. After each review
the valid findings were fixed and committed before the next one.

Scores are 1–10. Columns: overall, UI, UX, features, performance, code quality,
architecture. "Commit" is the state that was reviewed.

| # | Stage | Reviewer | Commit | Overall | UI | UX | Features | Perf. | Code | Arch. | Main findings |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Performance check (lite mode) | Opus 5.5 | 908c28e | – | – | – | – | 7 | – | – | Zen (Flatpak) fell back to software GL; up to 1 s freezes on tilted maps |
| 2 | Performance re-test | Opus 5.5 | 4bc08ce | – | – | – | – | 6 | – | – | Pitch 60 loaded 3× the tiles; switching detail back didn't restore land use; 3D too slow on a CPU renderer |
| 3 | Feature review | Opus 5.5 | 32f0397 | 6 | 7 | 5.5 | 7 | 5 | 7.5 | 7.5 | Stale radar frames, double start of live sharing, offline cold start, missing charger data |
| 4 | Deep review 1 | Opus 5.5 | 3ee15a2 | 7 | 7.5 | 6.5 | 8 | 6.5 | 7.5 | 7.5 | Rerouting to passed stops, saved places lost across tabs, no request timeouts, traffic data volume, rate limits behind a CDN |
| 5 | Deep review 2 | Opus 5.5 | 349b28b | 7 | 7 | 6 | 8 | 7 | 8 | 8 | A failed reroute froze navigation; thin place cards from links; saved places unreachable on phones |
| 6 | Deep review 3 | Opus 5.5 | 3109872 | 7.5 | 8 | 7 | 8.5 | 7 | 8 | 8.5 | Traffic layer re-downloaded 0.2–1.3 MB a minute; search box cleared itself; far landmarks missing; "Fastest" on a slower route |
| 7 | Deep review 4 | Opus 5.5 | 736b9e8 | 7.5 | 7.5 | 7 | 8.5 | 7 | 8 | 8 | Spoofed X-Forwarded-For bypassed rate limits; far stations above local ones; opening hours always with German holidays; report age was our poll time |
| 8 | Deep review 5 | Opus 5.5 | 3b16315 | 7.5 | 7.5 | 7 | 8.5 | 7.5 | 8 | 8.5 | Far namesakes above local places ("Zoo", "Albert Heijn"); phone place card photo hid name and actions; poor photo choice; slow radar; attribution behind the sheet |
| 9 | Second opinion 1 | GPT-6.2 Sol | d7c93ff | 7 | 8 | 6 | 8 | 7 | 7 | 7 | Live viewer revealed the sharer's area through traffic requests; stopping a share could fail silently; arrival announced 300 m off; transit pages mixed trips; stale autocomplete on Enter |
| 10 | Second opinion 2 | GPT-6.2 Sol | 8bbad1d | 7 | 8 | 7 | 8 | 7 | 8 | 7 | The aerial-photo credit request revealed a watched share's area; navigation rerouted with the planned departure time; offline areas mixed archive versions; silent basemap and location failures |
| 11 | Deep review 6 | Opus 5.5 | cd15b23 | 7.5 | 8 | 7 | 8.5 | 7 | 8 | 8.5 | "No traffic delays" on German city streets without data; translated landmark names ranked low; radar failed silently; traffic overlay doubled the map data |
| 12 | Final review 1 | Fable 5.2 | 93cb9d3 | 8 | 8.5 | 7.5 | 8.5 | 7 | 9 | 9 | Wheelchair routes over escalators; landmarks buried when the UI language differs; a missing bundle file answered with the page; "add stop" made via points; no body size limits |
| 13 | Final review 2 | Fable 5.2 | f390c8a | 8 | 8.5 | 7.5 | 8.5 | 7 | 8.5 | 8.5 | Cross-site POSTs to notes and live sharing; the service worker kept any opened URL as the app; a POI click made two history entries; "Munich airport" didn't find the airport; LEZ file uncompressed |

## How the scores moved

```
overall
 8   ·                                               ●───●   Fable
7.5  ·                   ●───●───●           ●               Opus
 7   ·           ●───●               ●───●                   Sol
 6   ●
     3   4   5   6   7   8   9  10  11  12  13   (review #)
```

- **Overall** went from 6 (first feature review) to 7–7.5 during the Opus rounds and to 8
  in both Fable rounds. Every round still found new problems: each reviewer looked at other
  parts, so scores rose slowly even though every round's valid findings were fixed.
- **Performance** was the weakest area at the start (5–6: Zen falling back to software
  rendering, tilted maps, traffic downloads) and settled at 7–7.5. What still keeps it there
  is the single ~480 kB (gzip) script, mostly MapLibre and React.
- **Code quality and architecture** rose from 7.5 to 8.5–9: request timeouts, rate limits
  keyed on the right client, body limits, tests for the matcher, limiter, parsers and
  reducers, logging of upstream failures, lint clean.
- **UX** was the area every reviewer scored lowest (5.5 → 7.5). Most findings were edge
  cases in real journeys: stale results, silent failures, search ranking in three
  languages, phones with the keyboard open.
- The two GPT-6.2 Sol rounds scored 7 both times. Sol looked hardest at privacy and
  correctness under races (what a watched live share reveals, late answers merged into the
  wrong trip), which the Opus rounds hadn't found; the next Opus round went back to 7.5.

## Second phase: open-data features and parallel reviews

After the "doable now with open data" features (parking, EV stops, GIPOD, KNMI, Belgian air
quality, writing reviews, the world overview, historic photos, lazy-loaded views), one Opus
review, then rounds with three fresh reviewers at a time (GPT-6.2 Sol and Fable 5.2 up to
three rounds each, Opus 5.5 up to six). Same rules: no reviewer saw earlier reviews or scores.

| # | Stage | Reviewer | Commit | Overall | UI | UX | Features | Perf. | Code | Arch. | Main findings |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 14 | After the open-data batch | Opus 5.5 | e88085c | 8 | 8.5 | 7.5 | 9 | 7.5 | 8.5 | 8.5 | Panoramax photos from unlisted hosts broken; traffic layer failed silently; opening hours 111 kB on first use; the globe a grey sphere; stale "free" charger badges |
| 15 | Parallel round 1 | GPT-6.2 Sol | 9ef46dc | 8 | 8 | 7 | 8 | 7 | 8 | 8 | A late answer cleared the next live share; "avoided by routing" on unplaced closures; EV planner ignored plugs and occupancy; offline release mixed page and chunks; opening hours in the visitor's time zone |
| 16 | Parallel round 1 | Fable 5.2 | 9ef46dc | 8 | 8 | 7.5 | 8 | 7.5 | 8.5 | 8.5 | A failed lazy chunk blanked the app; register chargers at town centres with personal names; KNMI 429s; flow lines across water; EV arrival without charging time |
| 17 | Parallel round 1 | Opus 5.5 | 9ef46dc | 7.5 | 7.5 | 7 | 8.5 | 8 | 8 | 8.5 | Phone pin under the sheet; far exact matches above local ones; LEZ warnings on motorways; Belgian air credited to UBA; turn prompt without distance |
| 18 | Parallel round 2 | GPT-6.2 Sol | 3bd6cd7 | 7 | 7 | 6 | 8 | 6 | 7 | 8 | A match during a graph rebuild cached old edge ids; an Autobahn outage dropped closures; navigation silent without GPS; globe still clamped; layer picker clipped at 320 px |
| 19 | Parallel round 2 | Opus 5.5 | 3bd6cd7 | 8 | 8.5 | 7.5 | 8.5 | 7.5 | 8.5 | 8.5 | "Köln Hbf" / "Utrecht CS" didn't find the station; city label click dropped a pin; wheelchair alternatives with steps; ParkAPI sources without a licence |
| 20 | Parallel round 2 | Fable 5.2 | 3bd6cd7 | 8 | 8.5 | 7.5 | 8.5 | 7 | 8.5 | 8.5 | Routes into time-restricted pedestrian zones failed; Belgian transit without notice; empty directions form blocked itself; Autobahn licence vs. the open-only claim (ADR 0010) |
| 21 | Parallel round 3 | GPT-6.2 Sol | 14b90b9 | 7 | 8 | 7 | 8 | 7 | 8 | 8 | Long planned trips skipped closure checks; EV stop suggested again after a detour; parking "live" through an outage; licence filter accepted NC/ND |
| 22 | Parallel round 3 | Fable 5.2 | 14b90b9 | 7.5 | 8.5 | 7 | 8.5 | 6.5 | 8.5 | 8 | Traffic limiter keyed on a header the gateway didn't set; 480 px Commons thumbnails don't exist; car parks matched to a neighbour's count; traffic shapes 0.6 MB per view |
| 23 | Parallel round 3 | Opus 5.5 | 14b90b9 | 7.5 | 8 | 7.5 | 8.5 | 7 | 8 | 8 | The same thumbnail and limiter findings; current mode tab blank; street-photo layer silent with an unbounded queue |
| 24 | Opus round 4 | Opus 5.5 | 18b973e | 8 | 8 | 7.5 | 8.5 | 7.5 | 8.5 | 9 | Utrecht CS, Luxembourg and Hamburg Hbf opened the station building (no departures); transit "no route" beyond a 15 min walk; ~50 charger requests per EV route |
| 25 | Opus round 5 | Opus 5.5 | a7d2add | 8 | 8.5 | 7.5 | 9 | 6.5 | 8.5 | 8.5 | Traffic events 0.4–0.8 MB a minute at zoom 9–10; long routes didn't fit on phones; EV stop 8 km before arrival; route incident check ~1 MB; live viewer's URL followed the sharer |
| 26 | Opus round 6 | Opus 5.5 | 66fad3d | 8 | 8.5 | 7.5 | 8.5 | 7 | 8.5 | 8.5 | A neighbour's review on the card; the UI waited for MapLibre; "Schiphol" missed the airport; a hung tile server left a grey map |

- **Overall** stayed at 7–8 in every round; the goal of 9 was not reached. Each reviewer
  found other things (Sol: races and failure modes; Fable: wrong data on screen; Opus:
  ranking, matching and data volume), so fixing one round's findings didn't lift the next
  reviewer's score much.
- **Performance** moved most, both ways: down where a reviewer measured something new
  (traffic events at mid zoom, 6.5) and back up after it was fixed. Since then: traffic
  shapes as polylines (262 → 80 kB per view), brief events (794 → 115 kB, then 304s),
  along-the-route lookups for incidents and chargers, and MapLibre loaded beside the app
  instead of before it (with the library delayed 8 s, search usable after 0.1 s, not 8.4 s).
  That last change, and the other round-6 fixes, came after the final round and have not
  been reviewed.
- **Features** reached 8.5–9: nearly everything the README and the feature-gap notes claim
  works in the running stack.

## Still open after the last round

- Routing, search and transit have no rate limit of their own without a CDN in front.
- German long-distance trains are drawn as straight lines (no shapes in DELFI's feed).
- The opening-hours parser is a 109 kB (gzip) chunk on first use.
- Charging markers aren't coloured by availability; some prod-build e2e tests only run
  against the dev build (they need `window.__owmMap`).
- ~~Mangrove reviews written by summariser bots aren't labelled.~~ Left out since 2026-12
  (`is_generated`, docs/data-sources/places.md#reviews).
