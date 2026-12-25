# Recorded visits

What the web app asked of openwebmap.org during single visits in a browser on 2026-12-24, for the
limits per client (`src/limits.rs`, the `journeys` test; ADR 0030). One line per request: ms since the
start, what the gateway says it is, and what its price depends on (the range, the bytes of a line to
follow, or the question to Valhalla, places rounded to 0.01°, with the options of bike rides).

| File | What was done |
|---|---|
| `visit.tsv` | 150 s of planning without a pause: searches, categories, place cards, routes for every way to travel |
| `bike.tsv` | 40 s: bike and walking routes, with their alternatives |
| `drive.tsv` | 80 s of navigation (simulated drive) that leaves the route again and again |
