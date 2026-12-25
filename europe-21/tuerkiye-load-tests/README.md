# Load tests with Türkiye (49 countries), 25 December 2026

One GitHub runner per test, first the graph of the 48 (`data-europe48-20261224`), then the 49 (run 51753090603,
`data-europe49-20261225`), the same requests. Valhalla 9g, MOTIS 2560m, geocoder 1280m with `--keep-mb 300`, main 93554f3b8.

| Folder | Run | What |
|---|---|---|
| `tr-routes` | 51816349577 | usual mix 20 min, then 30 times the trips; `mix-tr`: every fifth route in Türkiye or across its border |
| `tr-search` | 51816349626 | requests from all of Europe, a deploy in the middle; `wide-tr`: also Turkish routes and searches |
| `search1` | 51767389556 | the search before its fix (#984), 48 countries |

Results: no route, trip or search is clearly slower with the 49, no OOM kill, MOTIS never at 2560m. Disk waits (page faults that read) per
typing round: 206 before the fix and 343 after a deploy, 32 and 34 with it (48), 32 and 35 (49).

To repeat: branch `t3/europe-serve-timetables`, copy `.github/trial/serve.env.example` to `serve.run` (routes and trips) or
`search.env.example` to `search.run` (search, `[next]` in the commit message), change what is needed, push. `[smoke]` in the
message tries the steps for a minute with a small graph. The runs' inputs expire: the MOTIS image on 1 January, the parts
of run 51753090603 on 28 December (then use the release's).

## Lanes and speed limits (`lines`, run 51835353486)

In both tests their 95 % was 5 to 8 times as long with the 49. Reason: the saved requests carry lines of routes from an older map
(OSM of 22 December). 44 of 500 no longer fit the graph of the 49 (OSM of 24 December), and Valhalla matches those the slow way
(54 ms in the middle, 8.5 ms with a fresh line). So build the request sets anew when the graphs are of different dates.
