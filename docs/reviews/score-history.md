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

## Still open after the last round

- One large JavaScript chunk; lazy-loading navigation, transit, trip tools, live sharing and
  the street viewer is the next performance step.
- Routing, search and transit have no rate limit of their own without a CDN in front.
- On phones the directions sheet stays small while a field is focused, so suggestions can
  end up under the keyboard.
- German long-distance trains are drawn as straight lines (no shapes in DELFI's feed).
