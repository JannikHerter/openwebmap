# Rolling out the Europe changes (December 2026)

The [48-country map](#which-countries) went live on openwebmap.org on 2026-12-24.
The default build also includes [Türkiye](#türkiye). Check the server's
[current region](https://openwebmap.org/tiles/region.json) and the
[coverage by country](data-sources/coverage.md) for individual services.

For routine updates use [region data from GitHub Actions](hosting.md#region-data-from-github-actions).
Section 1 records the original seven-country rollout plan. Its sizes, commands and checks
refer to that smaller region. For an expansion see [adding a country](#2-adding-the-next-country)
and the [server capacity estimates](#3-what-fits-on-the-server).

```bash
# your PC, main checkout, no other thread using its data/   |   server
box=owm@62.83.174.116                                         # ~/openwebmap, as owm
```

## 1. The original seven-country rollout

From wave 1's code on (France, Monaco, Denmark, Czechia, Slovenia), `monthly-update.sh` builds all twelve: then take the command of
[section 2, step 5](#2-adding-the-next-country) for step 3, and the tables' "seven countries" and sizes no longer hold.
From wave 2's code on ([48 countries](#which-countries)) `monthly-update.sh` has no room on the server ([disk](#disk)): only `region-update.sh` does it.
The step `offline` takes the regions' search files, texts included, from GitHub ([hosting.md](hosting.md#offline-search-files)); the rest of this
paragraph is about cutting them on the server (`OFFLINE_SEARCH=`). There the first offline regions of so many countries take days: `build-offline.sh` asks Wikipedia for each region's texts, one request at a time
(~2 h for Baden-Württemberg; Wikimedia allows a client without a contact in `WIKI_USER_AGENT` only
[10 requests a minute](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits), one with it 200), and lists each new region when it is built. The previous basemap stays on the disk until the last one. `OFFLINE_WIKI=cached` in front of `region-update.sh` (or of `build-offline.sh`) fetches nothing: regions
whose texts are in `data/offline-wiki/cache.sqlite` have them, that is every region built before, and the new ones come without
(a few hours _(estimate)_). It stops if a region would have clearly fewer texts than the one the app offers now. The cache can be filled
meanwhile: `offline-wiki-texts.py` on search files cut for it alone (`geocoder offline`, outside `data/tiles/offline`). The new regions
get these texts with the next update, because a published region's files never change.
`OFFLINE_WIKI=0` leaves out all texts, also those of the regions people have today.
To renew only some countries, name them: `REGION_UPDATE_COUNTRIES="de nl …" scripts/data/region-update.sh`. The others are gone from the map then.

| Step | Where | Takes | Brings into service |
|---|---|---|---|
| [0 Keep a way back](#step-0-keep-a-way-back) | server | 1 min | |
| [1 Deploy](#step-1-deploy) | server | 5 min | every PR's code |
| [2 Allow packed files](#step-2-allow-packed-files) | server, as root | 1 min | #717 |
| [3 Data update](#step-3-data-update) | your PC | an evening | #717, #722, #724, #728, #729, #730, #733, #752, #754, and #712's `region.json` |
| [4 The next timetable](#step-4-the-next-timetable) | by itself, 05:05 UTC | | #717, #721 |
| [5 Clean up](#step-5-clean-up) | server | after a few good days | |

**Why this order.** Images before data, always: the data update uses the images that run on the
server (it slims the basemap with the `tiles` image, builds the index with the geocoder's), and the
new graph comes with limits that only the new Valhalla can handle. The new places service has to be
there before the scripts that write the new offline regions. The other way round is harmless: every
new image works with today's data. Step 2 comes before step 3 because files are packed
during a swap.

Between step 1 and step 3 road shields keep their old look, and the router still refuses rides over 300 km and drives over
1,500 km. Apps from before wave 1 (France, Monaco, Denmark, Czechia, Slovenia) name the new limits, 450 and 5,000 km, when it does.

### Step 0: keep a way back

The updates delete the previous version once the new one passed its check. These hard links keep it.
They take no room until step 3, then about 30 GB (measured).

First look whether another update is under way or waits to be swapped in. This prints nothing if not. It can't see an update that
is still building on somebody's PC, so ask about that too.

```bash
ssh $box
cd openwebmap
ls -d data/tiles/.{next,upload}/*.pmtiles* data/geocoder/index.next* data/valhalla-next* 2>/dev/null
for l in data/.region-{stage,fetch,search,update}.lock data/tiles/offline/.build.lock data/transit/.lock; do
  [ ! -e "$l" ] || flock -n "$l" true || echo "running: $l"
done
```

- `running:` wait until it ends, then look again. A swap in the middle of the copy or of step 1 would mix two versions.
- Only files: left over, or from an update whose PC is still building and then swaps by itself. Ask whose it is before you go on.
  If it is left over, steps 1, 2 and 4 leave it alone and step 3 replaces it.

Is there a `data/keep` from an earlier update? Delete it first (`rm -rf data/keep`), or, while it is the only copy from before
2026-12-23, move it: `mv data/keep data/keep-before`.

Then make the copy:

```bash
sed -n 's/^OWM_VERSION=//p' infra/.env           # note it: the version to go back to
mkdir -p data/keep/tiles
cp -alx data/valhalla data/geocoder/index data/keep/   # -x: not into a packed graph's mount
cp -al data/tiles/*.pmtiles data/tiles/*.json data/tiles/lez.geojson* data/tiles/junctions data/keep/tiles/
```

Not in it: the timetables (a new one comes every day) and the offline regions (built again in 1–3 h). To go back with the whole
map, our own layers included, for example after a change of countries:

```bash
rm -rf data/tiles/junctions data/tiles/region.json data/tiles/lez.geojson.br   # the copy may not have the last two
cp -alf data/keep/tiles/. data/tiles/
ls data/tiles/region.json
```

No `region.json` (the copy is from before the first update with #712)? Then the apps take the countries that the running version was built with.
If those are more than the old map has, write one: the command is at the end of [section 2](#2-adding-the-next-country).

### Step 1: deploy

Merge, then wait until the `publish-images` job of main's newest commit is green (the `tiles` image is
new, all seven must be there).

```bash
git pull
sed -i "s/^OWM_VERSION=.*/OWM_VERSION=$(git rev-parse HEAD)/" infra/.env
files="-f infra/docker-compose.yml -f infra/compose.16gb.yml -f infra/compose.images.yml -f infra/compose.tls.yml"
docker compose $files --profile traffic --profile apps pull
docker compose $files --profile traffic --profile apps up -d --no-build
docker pull "$(sed -n 's/^OWM_IMAGES=//p' infra/.env)/tiles:$(git rev-parse HEAD)"   # step 3 needs it
```

- **It worked when** `docker ps` shows the new commit behind every image but MOTIS, `scripts/monitor/check.sh dry`
  reports no problem, and the site answers a search, a car route and a public transport plan.
  `https://openwebmap.org/api/transit/v1/credits` shows the publishers. The last `docker pull` must succeed:
  `tiles` is a new package, and a new package on ghcr.io can start out private.
  Without it step 3 stops before it downloads the map.
- **At the first start** the traffic service packs its cache of matched places once (#742, seconds). An older version can't read
  the packed ones: after going back it matches all places again, NDW's travel times take about 35 min (estimated).
- **Go back:** put the old commit into `OWM_VERSION`, `git checkout <old commit>`, then the same `pull` and `up`. After
  step 3 or 4, first do ["Go back" of step 3](#go-back-after-step-3).
- **Saxony's aerial photos** (#726): old tiles with a white line at the border would stay for 30 days. On
  2026-12-23 there were none in the cache. If there are by then:
  `rm -rf data/places-cache/imagery/de-sn; rm -f data/places-cache/imagery/stacked/*de-sn*`.

### Step 2: allow packed files

```bash
ssh root@62.83.174.116 'cd /home/owm/openwebmap && scripts/setup-packed-files.sh'
```

- **It worked when** the last line is `==> ready: the next swap of a routing graph or timetable packs it`. Nothing is packed yet.
- **Done on 2026-12-24,** with `PACK_TIMETABLES=0`: only graphs are packed there for now.
- **Go back:** the commands are at the top of `scripts/setup-packed-files.sh`. To pack only one of the two: `PACK_GRAPH=0` or
  `PACK_TIMETABLES=0` in `infra/.env`.

### Step 3: data update

On your PC, in the main checkout, after `git pull && pnpm install`. This one command does everything
the pull requests ask for: new index, new basemap with shields, new graph with lower bounds, offline
regions.

```bash
# (OFFLINE_SEARCH= : the server cuts the offline regions' search files itself)
OFFLINE_SEARCH= DRY_RUN=1 scripts/data/monthly-update.sh $box     # look first
OFFLINE_SEARCH= scripts/data/monthly-update.sh $box
```

It takes longer than last month: the PC compiles Valhalla twice (once for the graph build of #723,
once for the lower bounds of #730, ~10 min each and only the first time), the lower bounds take about an hour, and 5.8 GB
more have to be uploaded (uncompressed: 19 min at 40 Mbit/s).

| What changed | It worked when (on the server) |
|---|---|
| Search index (#722, #728) | the site finds "Ginevra" in Italian |
| House numbers of ten more German states (#754) | the site finds "Toftweg 1 Lürschau" (nothing on 2026-12-23); `ls -l data/addresses/jsonl/ov-de.jsonl.zst` |
| Basemap (#724), slimmed while it downloads (#752) | `ls -l data/tiles/basemap.pmtiles`: about 10.5 GB instead of 12.6. While it runs, `data/tiles/.next` has a `basemap.slim.pmtiles.part` and never the whole one |
| Shields (#729) | the Autobahn number is a hexagon, Swiss motorways are red |
| Region (#712) | `curl -s https://openwebmap.org/tiles/region.json` names seven countries |
| Matching in less memory (#744) | `grep -A3 '"grid"' data/valhalla/valhalla.json` has `"cache_size": 200` |
| Lower bounds (#730) | `docker logs openwebmap-valhalla-1 2>&1 \| grep -i "lower bounds"` after a long route says `Lower bounds …: … vertices`, not `No lower bounds` (but for `truck.bounds`, which graphs from 2026 lack); a bike ride Köln–Hamburg (356 km in a straight line, more than the 300 without bounds) works |
| Packed graph (#717) | `findmnt -t erofs` lists `data/valhalla/packed`; `ls -l data/valhalla/valhalla_tiles.tar` is a link |
| Offline regions | `tail data/logs/build-offline.log` ends without an error (1–3 h later) |

- **Terrain** (#725) stays as it is: the server keeps a terrain file for 90 days, so the smaller one comes with the
  first update after 2027-03-11. `FORCE=1` does it now, but downloads everything else again too. It saves 0.5 GB.
- **Do it before mid-February 2027:** Overture deletes the release #754 reads about 60 days after it came out. Once the server has
  converted it, it keeps the result. Later, [take a newer release](data-sources/addresses.md#a-new-release) first.
- **Lower Saxony** (#754): the operator handles the [LGLN notice for address search](data-sources/licence-requests.md#lgln-address-notice) under AGNB 7.2.
- **If it stops:** each part is checked with a real query and swapped back by itself. Fix the cause, then go on where it
  stopped (more cases: hosting.md, just above [The tiles phase](hosting.md#the-tiles-phase)):
  - *The build on your PC failed:* run `OFFLINE_SEARCH= scripts/data/monthly-update.sh $box` again. Don't go on at the upload, it would send
    what the PC still has from last time.
  - *Only the search import on the server failed:*

    ```bash
    STEPS=search scripts/data/remote-build.sh local $box search swap
    OFFLINE_SEARCH= scripts/data/monthly-update.sh $box offline
    ```

  - *The build was finished, the upload or the swap stopped.* `STEPS` leaves out the timetables: without it, your PC's old
    ones would replace the server's.

    ```bash
    STEPS="download tiles terrain overture worship facilities search routing overlays" \
      scripts/data/remote-build.sh local $box fetch swap
    OFFLINE_SEARCH= scripts/data/monthly-update.sh $box offline
    ```

- **Single parts**, for example only the map: `STEPS="tiles" scripts/data/remote-build.sh local $box`.

#### Go back after step 3

From the copies of step 0, on the server in `~/openwebmap`, only the part that is bad:

```bash
# routing (also needed before an older Valhalla image: that one would take 450 km bike rides
# without the bounds and be busy with one for a minute or so)
scripts/data/packed-files.sh drop data/valhalla-old
cp -al data/keep/valhalla data/valhalla-old
if [ -e data/valhalla-old/packed.erofs ]; then   # the kept graph was packed already
  sudo /usr/local/sbin/owm-packed-files mount "$PWD/data/valhalla-old"
fi
# (only with a graph in it)
ls -lL data/valhalla-old/valhalla_tiles.tar && scripts/data/build-routing.sh rollback

# search (also needed before an older geocoder image: nobody tried it with the new index)
cp -al data/keep/index data/geocoder/index.next
SEARCH_DATA=geocoder/index SEARCH_SERVICE=geocoder REQUIRE_SEARCH=1 \
  bash scripts/data/swap-staged.sh "$PWD" search

# map: basemap and shields belong together
for f in basemap shields; do
  ln -f data/keep/tiles/$f.pmtiles data/tiles/.$f.back
  mv -fT data/tiles/.$f.back data/tiles/$f.pmtiles
done
```

**Before going back to the version from before 2026-12-23** (step 1), its scripts and its places service need two things more:

1. After the routing part above, still with the new scripts, because the old ones can't handle packed files:

   ```bash
   scripts/data/packed-files.sh drop data/valhalla-next        # the new graph, moved there by the rollback
   scripts/data/packed-files.sh unpack data/valhalla data/transit/live
   docker compose $files restart valhalla motis traffic        # $files as in step 1
   ```

2. Once the old version runs, build the offline regions again, with the old scripts (1–3 h). The old places service can't read
   the new ones: until then, downloads for a route fail, and those of whole regions for apps up to 0.3. On your PC:

   ```bash
   git worktree add ../openwebmap-old <old commit>
   ../openwebmap-old/scripts/data/monthly-update.sh $box offline
   ```

### Step 4: the next timetable

Nothing to do. The import runs on GitHub at 05:05 UTC with main's scripts (#716, #721), and the
server packs what it gets (#717). To see it earlier: Actions → "Transit import" → Run workflow.

- **It worked when** `journalctl --user -u owm-transit-refresh -n 50` ends without an error, `findmnt -t erofs` also lists
  `data/transit/live/packed`, and `data/transit/upload/data` is gone. The run's page on GitHub has a report on each feed.
- **New:** a single failed download no longer alerts on the same day, only a file that is too old (3 days, NL 1 day).
- **Don't publish** the draft release `transit-feeds`: the import keeps the publishers' files there.
- **Go back:** a failed check keeps yesterday's timetable by itself. `PACK_TIMETABLES=0` in `infra/.env` keeps the next one plain.

### Step 5: clean up

After a few good days, on the server. The first line ends the way back of step 0.

```bash
rm -rf data/keep data/keep-before             # ~30 GB each
rm -rf data/geocoder/index.v2                 # 6.2 GB, the index format before December
rm -rf data/transit/build data/transit/feeds  # 3.4 GB, from imports on the server until 2026-12-10
```

`transit/build` and `transit/feeds` are only written by imports on the server itself. With `TRANSIT_REFRESH=import` they
would be needed again. `docker image prune -a` frees up to 8 GB more (old versions can be pulled again).

### Later: updates without your PC

`scripts/data/region-update.sh` (#732) lets GitHub build the data and the server fetch it
([setup](hosting.md#region-data-from-github-actions)). The European region needs it
([disk](#disk)). The owner decided on 2026-12-23 that the data may be built on GitHub; the terms and what they leave open are quoted there.

## 2. Adding the next country

Example: France and Monaco (`fr`, `mc`; one extract has both). The complete checklist with the optional parts
(registers, holidays, imagery) is in the
[expansion audit](research/2026-12-expansion-audit.md#how-to-add-a-country).

1. **See what it costs**, without changing anything. Then compare with [the budget](#3-what-fits-on-the-server).

   ```bash
   OWM_COUNTRIES="de nl be lu at ch li fr mc" bash -c \
     '. scripts/data/regions.sh; echo "$TILES_BBOX"; echo "${GEOFABRIK_EXTRACTS[@]}"'
   ```

   Eleven countries (FR, IT, ES, PT, HR, SI, EE, IS, FI, PL, SK) also bring their official house numbers by themselves (#735).
   Overture deletes the release they come from after about 60 days: after mid-February 2027 the update stops and says so.
   Then [take a newer one](data-sources/addresses.md#a-new-release) first.

2. **Decide what starts** with the country:
   - *Timetables:* none, until the country is also in `TIMETABLES` in `scripts/data/regions.sh`
     ([in which order](#timetables)).
   - *Traffic:* its feeds start with the next deploy.
   - *Fuel prices:* those of France, Italy, Portugal and Spain start with the country, without a deploy (#747).
   - *Search:* a name alone can now find a namesake there. #748 keeps the own country's places in front: with all 53 countries of
     Europe the first result was right for 75.2 % of 13,978 queries, today 74.8 %. Short beginnings of a name got slightly worse.
     For one more country this wasn't measured.
3. **Change the code**, on a branch:
   - `scripts/data/regions.sh`: add `fr` and `mc` to `SERVED`, one per line.
   - `node scripts/data/region-clients.ts` and `node scripts/data/transit-credits.ts`.
   - Run `node scripts/data/coverage.ts` to update the [coverage table](data-sources/coverage.md).
     Check the country counts and exclusions in this guide, `AGENTS.md` and `docs/development.md`.
   - `pnpm check`, then a pull request.
4. **Deploy** as in step 1. The traffic service has its countries built in, so it needs the new image.
5. **Update the data.** For the European region use
   [`region-update.sh`](hosting.md#region-data-from-github-actions) and check the
   [space for each swap](hosting.md#disk-during-an-update). Follow [Türkiye, step 3](#türkiye)
   for the backup. Clear the old `data/keep` once it is safe to retire, then keep only the
   map files. **Skip step 0 for this method.** The updater keeps the previous graph itself.
   An extra hard link to it would prevent the basemap step from freeing that space.

   For a smaller region built on your PC with `monthly-update.sh`, follow
   [step 0](#step-0-keep-a-way-back) first. Then run the steps in order so the search index
   includes the new country's shops and church names.

   ```bash
   UPDATE_SERIAL=1 STEPS="download tiles terrain overture worship facilities search routing overlays venues" \
     OFFLINE_SEARCH= scripts/data/monthly-update.sh owm@maps.example.org
   ```

   If it stops: [how to go on](hosting.md#using-less-disk-during-the-update). `region.json` goes live with the tiles: from then on
   the installed apps know the country, without an app release.
6. **Look by hand**, the health checks only ask for Berlin: a town, an address and a postcode in the new
   country, a route across the border, a long route, its road shields, a departure board the next morning.
7. **Watch the memory for a day:** `docker stats --no-stream`, and
   `grep workingset_refault_file` in the `memory.stat` of MOTIS and Valhalla. If it keeps growing, the limit is too small.

**To roll back a European update**, use [the release and graph rollback procedure](hosting.md#region-data-from-github-actions).
Before the basemap step, `region-update.sh graph-back` restores the previous graph. After that
step, fetch the previous release as described in [Türkiye](#türkiye).

For the smaller `monthly-update.sh` build, restore the data from step 0. Only if that has
no `region.json`, write it with the old countries on the server as in this seven-country example.
`(OWM_COUNTRIES="de nl be lu at ch li"; . scripts/data/regions.sh; region_json 20261211 >data/tiles/region.json.tmp && mv data/tiles/region.json.tmp data/tiles/region.json)`.
(Not straight into the file: step 0's copy may share it.)

### Which countries

`SERVED` in `scripts/data/regions.sh` has 51 of the 53 in `EUROPE_TABLE`. The two others and Russia:

| Left out | Why | What it would add |
|---|---|---|
| Ukraine | War: roads that are closed, mined or occupied aren't reliably in OSM, so a route could lead someone into danger. The owner decided on 2026-12-23 to leave it out for now | extract 0.9 GB, basemap +3, terrain +3 |
| Belarus | Many of its border crossings are closed, but OSM has the roads: routes between its neighbours could lead through it | extract 0.35 GB |
| Russia | Not in the table: search data only for the whole country (1.5 GB), and its border relation reaches to the Pacific. So Kaliningrad is missing too | |

The basemap's and terrain's sizes are Protomaps' and Mapterhorn's for the box, before slimming (`pmtiles extract --dry-run`, 2026-12-23).
Each row is for that row alone. All of them together: +5 and +7 too, because Ukraine lies inside the larger box.

For the 48 without Türkiye, box −24.6,34.5,34.7,71.2:

| | Twelve countries | 48 countries |
|---|---|---|
| OSM extracts | 15.4 GB | 30.8 GB |
| Basemap, before → after slimming | 24 → ~20 GB e | 45 → ~38 GB e |
| Terrain, before → after | 5.5 → ~4.3 GB e | 20 → ~16 GB e |

- **Disk and memory:** the column "All of Europe" in [section 3](#3-what-fits-on-the-server), +3 GB for the wider box: ~180 GB in use,
  ~240 GB at an update's peak, of 323.
- **The processor** is probably fast enough, but could be full at five times today's requests e ([below](#processor)). Most of that is public transport,
  and with today's `TIMETABLES` that part stays as it is.
- **Traffic** includes feeds from Finland, Lithuania and Iceland. Spain's national DGT feed
  stays off pending licence confirmation. [Catalonia](data-sources/traffic.md#servei-català-de-trànsit-es--sct)
  and [Barcelona](data-sources/traffic.md#traffic-state-of-barcelona-es--barcelona-flow)
  have separate feeds.
- **Fuel prices** for Italy and Portugal are enabled through `region.json`.
- **Built** on GitHub's runners on 2026-12-24, release `data-europe48-20261224`: the search index in 3 h 6 min (16.6 GB), the graph in 2 h 43 min
  (31.5 GB, `traffic.tar` 2.8) and its lower bounds in 1 h 43 min (21.2 GB), our layers (3.4 GB). To download: 39.9 GB.
  Packed, graph and bounds take 26.6 GB. Packing them while they download took 33 min on a runner, longer on the server's slower cores.
- **Tests on runners** confirmed that `region-update.sh` takes the release, packs the graph and starts the geocoder and router.
  Search quality held steady in the original seven countries
  (right answer first 77.9 %, 78.0 with twelve countries), every capital comes first, no OSM object appears in two countries. Routes: 121 long ones up to
  5,389 km, none failed. Of 1,330 inside the twelve countries none got lost, 19 got faster (Marseille–Ljubljana by car, now through Italy: 14.9 → 10.5 h) and
  one ride slower (Salzburg–Ljubljana, 19.6 → 20.8 h).
- **In service** since 2026-12-24. See [London to Rome after a restart](hosting.md#after-a-start-of-valhalla)
  for a measurement on openwebmap.org. This tested one route. [Sustained load](#not-proven) is a separate question.
- **Public holidays** are unknown for the United Kingdom, Iceland and some small countries: opening hours there are read as on a normal day.

### Türkiye

Served from its data update on. The owner decided on 2026-12-25 to add it.

**Before the data goes live**, all of these:

- The checks of the release on GitHub's runners are green: routes, search, sizes, the update with its ways back.
- The load test with the new graph stays within the limits.
- The geocoder's fix for page eviction is live, and a new speed baseline is taken. Without it search takes seconds when routes, trips and tiles from all over
  Europe are asked at the same time: the kernel throws out the index' pages first.

**The update from 48 to 49 countries, on the server.** GB = 10⁹ bytes, `df -B1 data`.

1. Deploy first: the update asks the web app whether it [knows left-out tiles](map-style.md#tiles-left-out), and it needs this version's `tiles` image.
   Until the data is in, the apps offer today's 48 countries. Only the page's text for search engines names Türkiye already.
2. Stop the job that loads Wikipedia's texts (`data/jobs/offline-texts*.sh`), and see that no timetable import runs. The monthly timer isn't installed there
   (2026-12-25). If it is by now: `systemctl --user disable --now owm-region-update.timer` as `owm`, and on again at the end. The monitor can report `disk` meanwhile: above 85 % in
   use, ~50 GB free.
3. Delete the old `data/keep`, then keep the map's files. Links take no room, and the offline regions hold the basemap anyway until step 8. **Not the graph:**
   the update keeps that itself, and a copy here would hold its 60 GB when the basemap needs them.

   ```bash
   mkdir -p data/keep/tiles
   cp -al data/tiles/{basemap,shields,world-low}.pmtiles data/tiles/region.json data/keep/tiles/
   ```

4. Name the steps, and never `start`: that is another build on GitHub. After 07:00, with somebody watching the site check, and as a service of `owm` with a memory limit.
   What the script reads and writes then stays within 2 GB, page cache included (0.31 GB at most m, on a GitHub runner with the 48's search, layers and graph). Without it 27 GB of raw terrain and 55 GB of graph push out what search and routes need.
   `basemap` comes closest, and the whole step hasn't run at 2 GB yet: if it is killed there, use 3 GB. Two places were killed at 2 GB on 2026-12-26.
   Each fits now when it runs alone (`lean_pmtiles` in `regions.sh`):
   - `pmtiles extract` working out the size of the 49's box, before the download: 1.7 GB m, because the scripts tell Go to clean up earlier.
   - `pmtiles convert` packing the 5.06 million shield tiles, after 33 minutes of building them: 1.0 GB m
     (with as many made-up tiles of ~200 bytes). It wrote another 1 GB to /tmp, which is memory
     on the server (tmpfs) and counts against the limit. Now that file goes to the disk. Killed there again, the next start packs the finished tiles and doesn't build them again.

   `quiet` is a function of this shell: in a new one, hours or days later, define it again before the next step.

   ```bash
   quiet() {   # a service doesn't get the shell's variables: name the release here
     systemctl --user reset-failed owm-update 2>/dev/null
     systemd-run --user --unit=owm-update --same-dir --remain-after-exit -p MemoryMax=2G -p MemorySwapMax=0 \
       --setenv=GENERATION=data-europe49-… scripts/data/region-update.sh "$@"
   }
   quiet wait search layers terrain
   journalctl --user -u owm-update -f     # Ctrl-C only stops watching
   systemctl --user show owm-update -p SubState -p ExecMainStatus   # exited, 0: done. running. failed
   systemctl --user stop owm-update       # stops it, and frees the name for the next step
   GENERATION=data-europe49-… scripts/data/region-update.sh disk
   quiet graph      # needs ~75 GB free e: the server keeps the graph unpacked (PACK_GRAPH=0)
   ```

   Now look at routes and load for some hours: the new graph is live, with the old map. Then:

   ```bash
   systemctl --user stop owm-update
   quiet basemap    # deletes the previous graph first, once the new one answers
   ```

   - `terrain` takes over 2 hours, 2 h 10 min on a GitHub runner m. Most of it is rewriting the tiles, in a container with 1 GB of memory at ~6 MB/s.
   - The disk's speed can't be limited this way: users' services have the controllers `cpu`, `memory` and `pids` there, not `io`. If searches get slow, stop the service.
     Nothing is swapped before its files are complete, so that is safe during a download, but the step under way then starts it again. Only not in the minute after
     `swapping the new graph in`: Valhalla could stay stopped until the step runs again.

   Every step looks at the disk before its download and stops there if it is too full: what was live stays live. Cut in the middle, the same command goes on.
   `basemap` asks for more than it leaves: the whole 50 GB before slimming, 5 % and the reserve, ~63 GB e, with the previous graph counted as free.
5. Look at it by hand (step 6 [above](#2-adding-the-next-country)). The texts job stays off: `offline-search.yml` collects the texts on GitHub.
6. Once all is well, delete `data/keep`.
7. A newer search index, if there is a release of it alone (built with `parts: search`, for the same countries). It touches neither the graph nor the map:

   ```bash
   GENERATION=<the search release> scripts/data/region-update.sh wait search
   ```

   The way back is the same command with the big release's name. From here on name every step: a run without one would go on with the search release, and
   stop at `basemap`.
8. Later: the offline regions. Their search files, texts included, are cut on GitHub from the index that is live, so start this for the release step 7 took (or
   for the big one, if there was no step 7):

   ```bash
   gh workflow run offline-search.yml -f generation=<that release>   # publishes offline-<that release>, hours later
   systemctl --user stop owm-update
   quiet wait offline # on the server, once that is published (a new shell doesn't know `quiet`: step 4 has it)
   ```

   This needs the server's scripts to know the setting `OFFLINE_SEARCH`: deploy them first. The step finds the release by the live index, whichever release is
   under way, and stops before any change if it is missing or was cut from another index. [More on it](hosting.md#offline-search-files). It needs ~27 GB free
   right before it e, the 10 GB reserve included. With the 51 countries (2026-12-27, on
   openwebmap.org) it took 27 minutes for all 122 regions m, and `MemoryMax=2G` was enough. The peak was that whole limit, 2.15 GB m, but it counts the page
   cache, which the kernel gives back when it needs the room. The same step on a GitHub runner, with the real graph and a small stand-in for the map, peaked at
   0.71 GB m. If it is ever killed for memory, set `MemoryMax=3G` in `quiet` and run it again.

   To cut the files on the server instead, without `quiet` (its containers aren't in the service anyway): 3 h 40 min for 48 countries, and searches are slow
   meanwhile.

   ```bash
   OFFLINE_SEARCH= OFFLINE_WIKI=cached scripts/data/region-update.sh offline
   ```

   The app offers each new region as soon as it is built, and the region's old files go then. The regions still to come stay complete: their recipes read the
   previous basemap through hard links in `data/tiles/offline/.sources`. That one (38 GB) and the old packed routing tiles go at the very end. Cut, or stopped
   by "not enough disk for …" (before less than 10 GB stay free), it leaves some regions new and the others as they were. Both can be downloaded, and the same
   command builds all of them again.
9. `rm data/jobs/region-update/current`: the next update starts anew.

**The way back** once a step's own health check has passed:

- **The graph before the step `basemap`** (16 s on a GitHub runner m, no download, no more disk): `scripts/data/region-update.sh graph-back`. First of all of them:
  after it, the graph of the 49 waits in `data/valhalla-next`, and the step `graph` of another release deletes it.
- **The graph after it**, from the release: a download of 26 GB, 70 GB free disk with the 10 GB reserve. 4 minutes on a GitHub runner m, longer where the
  network is slower:

  ```bash
  GENERATION=data-europe48-20261224 scripts/data/region-update.sh wait graph
  ```

  Right after `basemap` that is the tightest moment: ~76 GB e are free then, because the offline regions hold the old basemap until step 8. Look with `df` first, and don't
  start it near a timetable import (05:05 UTC).
  The graph that was live stays next to it (~60 GB): `scripts/data/packed-files.sh drop data/valhalla-previous` once the old one is good.
- **Search and layers** (9 + 4 min m), from the release of the 48:

  ```bash
  GENERATION=data-europe48-20261224 ALLOW_SHRINK=1 scripts/data/region-update.sh wait search layers
  ```

- **Terrain:** not needed, the new one has the old area as it was. But a web app from before 2026-12-25 shows its left-out tiles as errors, so while it is
  there, don't deploy an older one.
- **The map while `data/keep` is there** (seconds): `cp -alf data/keep/tiles/. data/tiles/`. Later there is no copy, so the map of the 48 is cut again, after its graph:
  `GENERATION=data-europe48-20261224 ALLOW_SHRINK=1 scripts/data/region-update.sh wait layers graph basemap`.
- **The offline regions** need nothing: each reads the archives it was cut from. To take Türkiye's off the app's list, delete its files and build a small region
  anew, which writes the whole list. If step 8 is done and the graph changed after it, this packs the whole graph's tiles first (~14 GB, so drop
  `data/valhalla-previous` before it):

  ```bash
  rm data/tiles/offline/turkey.*
  OFFLINE_SEARCH= DISK_MARGIN_GB=10 OFFLINE_WIKI=cached scripts/data/build-offline.sh luxembourg
  ```

- **Forward again:** `GENERATION=data-europe49-…` with `wait` and the steps, as in step 4. What isn't in service any more is downloaded again.
- **To stay with the 48:** `rm data/jobs/region-update/current`, or a run without a step goes on with that release. And `REGION_UPDATE_COUNTRIES` with the 48 in
  `~/.config/openwebmap/region-update.env`, or the next monthly update has Türkiye again.

GitHub keeps the newest three releases, one with only the search included. If a build of the 49 is rejected, delete its release before the next one: with three newer ones the 48's is gone.

**What it costs**, measured on 2026-12-24 (m) unless marked e _(estimate)_, before the tiles left out below:

| | Added | How |
|---|---|---|
| Basemap | +5 GB before slimming, +4.2 e after | `pmtiles extract --dry-run`, box −24.6,34.5,44.9,71.2 instead of 34.7 in the east: 45 → 50 |
| Terrain | +6 GB before, +4.8 e after | the same: 20 → 26 |
| Routing graph | +1.20 GB, `traffic.tar` +0.10 | a graph of Türkiye alone on GitHub, 4 min |
| Its lower bounds | +0.85 GB | the same, 9 min. Packed on the server, graph and bounds take ~1.0 e together: that is in the sum |
| Search index | +0.30 GB | an index of Türkiye alone, with 441,000 shops from Overture (on a laptop) |
| Our layers | +0.07 GB | boundaries, routes, transit lines, POIs and floor plans, built on GitHub |
| Offline region | +0.65 GB e on the server, ~2 GB e on a phone | its search file is 150 MB m, the rest by the other regions' ratios |
| Kept downloads | +0.35 GB | Photon's dump and the shops |
| **In use** | **~11.5 GB e** | and ~5.5 GB e more at the update's tightest moment |

- **Most of it is the rectangle, not Türkiye.** It reaches north to 71° N, so it also gets western Russia with Moscow, eastern Ukraine, Georgia, Armenia, Syria and
  parts of Iraq and Iran: a map without search and routes. Everything east of 34.7° E is 4.7 GB of basemap and 5.6 of terrain m (before slimming), Türkiye
  with 0.5° around it only 0.8 and 1.1 m.
- **Smaller with [tiles left out](map-style.md#tiles-left-out):** beyond Türkiye and a margin only the zooms up to 10, and the apps enlarge the
  coarser tile there. That is 0.18 GB of basemap and 0.51 of terrain for the whole new area m, so it saves
  ~3.2 + ~3.2 GB e after slimming, and Türkiye costs ~5 GB instead of ~11.5.
- **As built** on 2026-12-25 with the tiles left out, beside what was live (all m): basemap 38.95 GB (+0.93), terrain 17.19 (+1.30), shields 1.07 (+0.02),
  routing graph 32.72 (+1.20, before its lower bounds), search index 16.97 (+0.38). The graph took 157 minutes on a GitHub runner, and 17 GB of its disk were left.
- **Borders**, with a graph of Bulgaria, Greece, Cyprus and Türkiye: Thessaloniki–Istanbul 594 km, 7.0 h; Plovdiv–Istanbul 418 km, 4.9 h; Burgas–Kırklareli 121 km, 2.0 h.
  Car ferries Çeşme–Chios, Marmaris–Rhodes and Ayvalık–Lesbos; on foot also Kuşadası–Samos and Kaş–Kastellorizo. Bodrum–Kos isn't found: in OSM the
  line (way 344083305) meets no road in Bodrum's harbour, only other ferries, and the road on Kos' pier is closed to cars.
- **Nothing leads through a neighbour we don't serve.** Of 1,032 drives between places near the borders with Syria, Iraq, Iran, Armenia and Georgia none leaves
  Türkiye by more than 268 m, and our borders are only exact to 330 m. The extract has the first kilometres of some roads in Syria and Iraq. A route *to* a place there
  ends at the last road it has, like one to Ukraine today. Batumi is reached by the ferry from Burgas, which is live already.
- **Ferries from Türkiye to Cyprus are left out** (`CLOSED_FERRIES="cy-tr"` in `regions.sh`). All five in OSM go to ports in the north (Kyrenia, Famagusta), and
  Cyprus' government counts entering there as illegal. With them the router also sent Athens – Limassol that way, 23 h instead of the 32 h with the ferry
  from Piraeus. The checkpoints on the Green Line stay open to routes, as today. The rule is by country pair, for any pair of served countries. To
  open the ferries: an empty list, then a new graph. The owner decided on 2026-12-25 that they stay out. In a graph without them (2026-12-25, same four
  countries) Athens – Limassol takes the ferry from Piraeus again (32.6 h). From Türkiye's south coast to Cyprus there is only that way round:
  Taşucu – Kyrenia is 2,416 km and 54 h.
- **Search:** [numbered streets](research/2026-12-european-addresses.md#türkiyes-numbered-streets) ("1974. Sokak No:22") are found.
- **Missing:** timetables (no feed with a usable licence), an address register (only OSM's 263,000 house numbers), public holidays (hours are read as on a normal day),
  weather warnings (not in MeteoAlarm), rain radar (no data in OPERA's image, most of the country is outside it), and Turkish in the Android app.

### Georgia and Armenia

Served from their data update on, both in one.

**The update from 49 to 51 countries** goes like [the one to 49](#türkiye), with the release `data-europe51-…`. In this order:

1. Look at the [closed areas and borders](hosting.md#closed-areas-and-borders) again and write down the date, above all the bridge at Margara. Then build the data on GitHub.
2. Deploy the version that serves the two.
3. `quiet wait search layers terrain`, then right before the graph `region-update.sh disk`, then `quiet graph`. Not between 05:40 and 07:05 German time: the timetables arrive then and need room too.
4. Look at routes and load for some hours, then `quiet basemap`, with 3 GB of memory ("Memory" below).
5. The offline regions, once for all 51. Which command depends on the scripts on the server (`grep -c OFFLINE_SEARCH scripts/data/region-update.sh`):
   - 1 or more: `quiet wait offline` (`MemoryMax=2G` is enough, the 3G of step 4 do no harm). It takes the search files, Wikipedia's texts included, from the release `offline-data-europe51-…` that
     [`offline-search.yml`](hosting.md#offline-search-files) made from the live index. It stops before any change if that is missing or was cut from another index.
   - 0: `OFFLINE_WIKI=cached scripts/data/region-update.sh offline`, without `quiet`. It cuts them on the server, which takes hours and slows the search down.

   The 49 never got theirs: the regions people download until then are still the 48's. They keep working through all steps, because they read
   the archives they were made from.
6. Delete `data/keep`.

What is different from the update to 49:

- **`quiet` names this release:** define it with `GENERATION=data-europe51-…`, not with the 49's as above.
- **No new `data/keep`** (its step 3): the folder still has the 48's map. A copy of the 49's would hold 41 GB from the step `basemap` on. So the way back to the 49's map is to cut it again.
- **Only through `region-update.sh`,** which takes the countries from the release. Between this version's deploy and the new data, scripts run by hand take 51 countries:
  `build-offline.sh` would look for Georgia in a map without it, and `build-routing.sh swap` refuses the 49's graph.
  `update-stack.sh` suggests a new basemap and terrain then: don't, the update brings them.
- **Until the data is in,** the apps offer the 49 from the server's `region.json`. Only the page's text for search engines names the two already, and a new installation or browser
  that can't load that file starts with the 51 it was built with.
- **Terrain comes again** although it is new, because the box now ends at 46.8° E instead of 44.9°. That is the step that needs the most room next to the graph.
- **Memory:** working out the basemap's size takes 1.81 GB for the 51's box, 1.77 for the 49's (m, 2026-12-26, page cache included, three runs within 0.1 %). `MemoryMax=2G` is 2.15 GB,
  so it fits. A box that is much larger wouldn't.
  The whole step `basemap` ran on a PC on 2026-12-27 with a limit of 3 GB and reached it, page cache included. At 2 GB it hasn't run, so give it 3: `MemoryMax=3G` in `quiet`. The terrain's takes 0.06 GB, and the converter has 0.23 GB of its own when it starts on the tiles, of the 1 GB it may use.
- **Disk,** GB = 10⁹ bytes, what each step asks for with the 10 GB it keeps free, the first, second and fourth also with two chunks of the download (3.8):

  | Step | Free before it | How |
  |---|---|---|
  | `search` | 31 e | the 49's index is 17.0 m |
  | `layers` | 20 e | the 49's are 6.2 m |
  | `terrain` | 63 e | 27 GB whole m (`--dry-run`), 85 % more while it is rewritten, 5 % reserve |
  | `graph`, plain | 72 e | the 49's is 58.0 m, the two add 0.34 m |
  | `basemap` | 63 e, the previous graph (55 m) counted as free | 50 GB before slimming m, 5 % reserve |
  | `offline` | 27 e | as for the 49; it took 27 min m |

  On 2026-12-26 87 GB were free on openwebmap.org. That leaves 10 to 14 GB e to spare before `graph`, the tightest place, ~28 e after it, and ~82 e after `basemap`, which deletes the
  previous graph and replaces the 49's map. `offline` then writes a new packed graph (~14 e) and frees the 48's (13.6 m).
  The 48's map (38 GB m) only goes with `data/keep`, which links the same file.
  `disk` prints the sizes without the 10 GB that stay free: add them.
- **After the graph,** ask for these by car. Ararat – Yeghegnadzor: 75 km over the M2 (91 km: the M2 is closed by mistake). Kars – Gyumri: 247 km through Georgia,
  never over the closed border. Tbilisi – Sokhumi and Tbilisi – Tskhinvali: refused.
- **The Wikipedia texts** are complete with the search files from GitHub. Cut on the server with `OFFLINE_WIKI=cached`, the two new offline regions only get the texts that happen to be in the server's cache already.
  Filling the cache later changes nothing in a region that is built: its texts come with the next build of the offline regions.
- **The way back** is the 49's: `GENERATION=data-europe49-20261225` for the graph, the layers and the map, `data-europe49-search-20261225` for the search, with `ALLOW_SHRINK=1`.
  Going back needs no change of `regions.sh`: the closed lines of a country that isn't in the release don't count.
  After `graph-back` the 51's graph waits in `data/valhalla-next` and takes 58 GB e, so the 49's search (31 GB) doesn't fit next to it. Once the old graph answers routes, delete it first:
  `scripts/data/packed-files.sh drop data/valhalla-next`. To go forward again it is downloaded again.
- **No other release until you are sure of the 51.** GitHub keeps three: the 49's, its search and the 51's. One more, a search alone too (step 7 of the update to 49), deletes the 49's,
  and after the step `basemap` that is the only way back to its graph. If the 51's build is rejected, delete its release before the next one.

**What they add**, with Türkiye there and coarse tiles outside (`COARSE_AROUND`), m measured on 2026-12-25, e _(estimate)_ by the size of the extract or dump:

| MB | Georgia | Armenia, after Georgia |
|---|---|---|
| Basemap, before slimming (`pmtiles extract --dry-run`) | 310 m | 53 m |
| Terrain, before slimming (the same) | 480 m | 106 m |
| Routing graph, lower bounds, `traffic.tar`, each alone | 230 m | 110 m |
| Search index | 60 e | 30 e |
| Layers, offline region, kept downloads | 140 e | 70 e |
| **In use** | **~1,200 e** | **~400 e** |

- **Cut alone** on a GitHub runner on 2026-12-26, box 39.9,38.8,46.8,43.6 (m): basemap 435 MB after slimming, shields 14, terrain 533. That has the coarse zooms and the
  land between the two, so it is more than they add.
- **Closed areas:** no route goes into Abkhazia and South Ossetia, over Armenia's borders to Azerbaijan and Türkiye, or through Azerbaijan's three enclaves in
  Armenia. Only Armenia's main road south (M2) stays open through one of them: the owner's decision of 2026-12-25.
- **Time zones:** both keep UTC+4 all year. Abkhazia gets Moscow's clock (UTC+3): the source has both there. The zone table reached only to 45° E: 403 places in the east of Georgia and 357 in Armenia had Berlin's clock.

What there is per country (read on 2026-12-25):

| | Georgia | Armenia |
|---|---|---|
| Roads | right-hand traffic, no tolls for cars ([Roads Department, June 2026](https://georgiatoday.ge/roads-department-rules-out-plans-to-introduce-toll-roads-on-national-highways/)) | right-hand traffic, no road in OSM has a toll |
| Speed limits | in OSM on 96 % of the motorway ways, 78 % of trunk, 60 % of primary; else Valhalla's defaults, which have the country | trunk 87 %, primary 83 %; else the same |
| House numbers in OSM's dump | 163,000 | 126,000 |
| Public holidays in opening hours | known | unknown, read as a normal day |
| Terrain | Copernicus, 30 m: no finer source in Mapterhorn | the same |
| Weather warnings | none: not in MeteoAlarm, no feed in the WMO's list of sources | the same |
| Rain radar | none: all of it is east of OPERA's image (measured on 2026-12-26) | the same |
| Aerial photos | none: the [national geoportal](https://nsdi.gov.ge) refuses automated reading, so its terms are unread. OSM's community uses the photos on its own reading of the law, not on a licence | none: the [national geoportal](https://geoportal.am) says "all rights reserved" |
| Live traffic, closures | no feed found, only news | no feed found, only news |
| Timetables | none with a licence for the data, [below](#timetables-for-georgia-and-armenia) | the same |

#### Timetables for Georgia and Armenia

None can be used (looked at on 2026-12-25): we import a feed only if its publisher, or whoever made the data, states a licence that lets us
pass it on. A licence of the converter, or one that only Transitous' list names, isn't enough.

| Feed | What it has | Licence |
|---|---|---|
| [georailway.com](https://georailway.com/gtfs/georgian-railway.zip) | all trains in Georgia until 2027-06-25, by volunteers, not by the [railway](https://www.railway.ge) | none stated |
| [jbb.ghsq.de](https://jbb.ghsq.de/gtfs/), `ge-georgian-railway` | the same trains, older, by volunteers | none for the data |
| [jbb.ghsq.de](https://jbb.ghsq.de/gtfs/), `ge-tbilisi` | Tbilisi's buses and metro: about 280 routes, 68,000 trips | MIT, for the converter only |
| `am-railway` in [Transitous' list](https://github.com/public-transport/transitous/blob/main/feeds/am.json) | Armenia's trains, 9 routes | ODbL according to Transitous; neither its maker nor the railway says so |
| Yerevan's buses and metro | no feed found | |

What would change it: a stated licence or a written permission from Georgian Railway, the city of Tbilisi or Armenia's railway. Nobody has asked them yet.

### Remote islands

The Canary Islands, the Azores, Madeira (with the Selvagens) and Svalbard (with Bjørnøya) belong to countries we serve, but lie far outside
the map's box. One box around everything would add half an ocean, the Sahara and Arctic Russia. So a row of `EUROPE_TABLE` can have more
boxes after a semicolon, and more than one Geofabrik extract. `regions.sh` gives them as `TILES_ISLANDS`, and all boxes together as
`TILES_BOXES`. Jan Mayen already lies in the large box.

What Protomaps and Mapterhorn have for them, before slimming (`pmtiles extract --dry-run`, 2026-12-28, boxes about 0.1° larger):

| | Basemap | Terrain, z0–12 |
|---|---|---|
| Canary Islands | 64 MB | 21 MB |
| Azores | 24 MB | 6 MB |
| Madeira | 13 MB | 3 MB |
| Svalbard | 67 MB | 831 MB |
| **all of them** | **167 MB** | **860 MB** |
| one box around everything instead | 1.6 GB | 8.3 GB |

- **Roads and places:** Geofabrik's extracts of Portugal and Norway have their islands. The Canaries are an extract of their own
  (`africa/canary-islands`, 61 MB). The search dumps have all of them.
- **`region.json`** has the boxes in a field of its own, `islands`. `bounds` stays the large box, so apps from before it work as they did. An old
  Android app also shows the islands' detailed tiles, only with the world overview's coarse outlines drawn with them.
- **Another `REGION_BBOX`** than the countries' own is taken alone, without islands. `REGION_ISLANDS` names others, or none when it is empty.
- **Offline regions** for the islands are rows made by hand in `offline-regions.tsv`; a test fails for an island without one.
- **Not there:** aerial photos (the overview mosaic is of the mainland, `imagery-coverage-land.ts`), weather warnings' outlines for Madeira and
  the western Azores ([weather.md](data-sources/weather.md)), and timetables except Madeira's buses.

**To put them live**, deploy first, then update the data: `region-update.sh` as every month. Until the data is there, the server's
`region.json` has no `islands` and nothing changes for anybody. The terrain is downloaded again although it is new, because its box is a wider
one: that step needs the most room.

**To go back** to a release from before, as always: `GENERATION=data-europe51-… scripts/data/region-update.sh wait …`. A release's
`generation.json` has the boxes it was made with, as `islands`. An older one has none, so its graph, map and offline regions are taken without
them, whatever `regions.sh` lists by then. Go back with all parts: a map with the islands on a graph without them would offer routes that aren't there.

### Timetables

A country gets its map, search and routing without its timetables: `TIMETABLES` in `scripts/data/regions.sh` lists the countries
whose feeds are imported. A plan costs the server more CPU with every feed in the timetable, also for trips far away from it, so
they follow one group after the other, small national feeds first. After each group, watch the plans' times and the CPU for a few
days. See the [feed list](data-sources/transit.md#in-use) for current coverage. The planning table
below records earlier `stop_times.txt` sizes before the import's 60-day window.

| Group | Country: feeds, MB of stop times | Sum |
|---|---|---|
| Initial groups | DE 1, 4,732 · CH and LI 1, 1,768 · NL 1, 1,075 · LU 1, 33 · CZ 3, 199 (Prague, Brno, Plzeň) · FR 376, at most 3,900 _(estimate)_ (without Paris) · coaches 2, 29 · SK 1, 46 · SI 1, 13 · HR 1, 128 · RS 3, 109 · AL 1, 28 · LV 1, 0.2 · IS 1, 29 · FI 1, 2,206 · NO 1, 907 · SE 1, 424 · IE 2, 573 · AT 1, 17 (ÖBB) · ES 10, 641 · PT 2, 1,637 · IT 7, 799 · PL 5, 351 · DK 1, 204 · LT 1, 87 · BG 1, 62 (Sofia) · CY 7, 44 · RO 2, 1.1 (through [our server](data-sources/transit.md#romania-ro)) | 436 feeds, at most 20.1 GB |
| 1, what is left | LV 1 (buses: refuses GitHub's runners), 6 | 1 feed |
| 2 | GB 11 (buses, coaches, trams, ferries; [what is in them](data-sources/transit.md#great-britain)) | 11 feeds |

- **France:** SNCF's file and those of 375 networks and operators, together less than Germany's one. Each is one more
  download that can fail in the morning. The size is by the 49.4 million rows of 409 files, at 79 bytes each as in the 285 files measured before. 33 of the 409 (Toulouse is the
  biggest) [have times to change of their own](data-sources/transit-timetable.md#files-with-times-to-change-of-their-own) and came later.
  See the [trial import with the original four feeds](data-sources/transit.md#feeds).
- **Missing networks** include Austrian local transport outside Vienna, which
  [requires registration](data-sources/transit.md#not-included-owner-must-register--sign).
- **Coaches across borders** (`eu`: FlixBus, BlaBlaCar Bus, 29 MB) are on: the entry `eu` in `TIMETABLES`. Not in the apps'
  coverage lists, `eu` isn't a country. DELFI's FlixBus and FlixTrain trips are left out while FlixBus' file is there. Check that the first
  import's report doesn't name `eu-flixbus`: a file that breaks during that import, with no older copy, leaves both out until the next one. What it brings: [transit-timetable.md](data-sources/transit-timetable.md#coaches-across-borders).
- **MOTIS' memory** (600 searches of all kinds on a runner, 2026-12-25)**:** give it 3 GB, `MOTIS_MEMORY=3g VALHALLA_MEMORY=8.5g` ([hosting.md](hosting.md)).
  With all countries in that trial it read next to nothing twice from disk. At 2.5 GB it answered as fast but read 7 GB again.
  With only the seven small countries 2.5 GB are enough, at 2 GB it read 3.7 GB again. With Great Britain (2026-12-28, 1,630 searches on a runner, with live data)
  3 GB still do: MOTIS' own memory grew from 0.8 to 1.0 GB and 0.3 GB were read again. But the searches elsewhere took 1.1 to 1.2 times the CPU, coaches 1.3 to 1.5 times.
  With lower bounds that end 60 minutes beyond the closest start (2026-12-29, 330 searches with live data on three runners) searches that don't end in Great
  Britain take 1.02 times the CPU of today's: the median is a little faster, the slowest 5 % are up to 17 % slower (up to 9 % when each pair of places counts once). The whole stack passes the load test at 5 times the busiest minute.
- **To add a group:** its codes in `TIMETABLES`, `node scripts/data/transit-credits.ts` (the publishers the apps name), and the countries
  in the apps' coverage lists (`apps/web/src/transit/coverage.ts`, Android's `TransitCoverage.kt`), also in the list of gaps there if big parts are missing.
  Run `node scripts/data/coverage.ts` and deploy the changes before the next daily import. Until then the server refuses the whole upload if a new
  feed has realtime data, and keeps yesterday's timetable.
- **Go back:** take the codes out again and run the import.

## 3. What fits on the server

The December 2026 trials used the original seven countries as the baseline. In the measurements below,
“today” refers to that baseline. The server has 337 GB of disk (323 GB usable) and 16 GB of memory without swap.
All sizes are in GB (10⁹ bytes).
**m** = measured, **e** = estimated, by the note below the table. "About 20" is the set of the
[trial of 2026-12-20](https://github.com/JannikHerter/openwebmap/blob/t3/expand-coverage-twenty-countries/docs/research/2026-12-twenty-country-trial.md)
(the original seven, FR, MC, PL, CZ, SK, HU, DK, SI, HR, BA, RS, ME, AD).

### Disk

| | Seven, before | Seven, after | About 20 | All of Europe | Source |
|---|---|---|---|---|---|
| Basemap | 12.6 m | 10.5 e | 23.8 e | 36.7 m | #724: Europe 43.5 → 36.7. Others: −16 to −17 % |
| World overview, shields, our layers | 1.9 m | 1.9 e | 3.5 e | 6 e | the layers alone: Europe 3.8 m (#732) |
| Terrain | 2.4 m | 1.9 m | 5.7 e | 14.2 m | #725: Europe 18.0 → 14.2. About 20: −21 % of 7.2 (trial) |
| Search index | 4.1 m | 4.3 e | 8 e | 17 e | without registers and new languages: 3.4 m, 7.4 m, 15.1 m (#745); Overture's registers of all eleven countries: +1.2 m (#735) |
| Routing graph, packed, with `traffic.tar` | 9.2 m (plain) | 3.8 m | 9 e | 16 e | #717: 43 % of 19 (trial) and 36.25 m (#723) |
| Lower bounds for long routes, packed | – | 3.4 m | 7 e | 12 e | #730: plain 5.8 m, 12 and 20 e; packed 59 % m |
| Timetables, packed | 2.3 m (plain) | 0.5 m | 3 e | 5 e | Europe plain: 21 m; packed 24 % as today's |
| Offline regions | 7.0 m | 7 e | 11.5 e | 22 e | [scale limits](research/2026-12-scale-limits.md) |
| Kept downloads (dumps, registers, places) | 9.6 m | 9.6 e | 13.5 e | 21.5 e | dumps: 7.5 m, 13.5 m |
| Caches (at most) | 0.7 m | 4.3 | 4.3 | 4.3 | imagery is capped at 4 GB |
| System and images | 16 m | 20 e | 20 e | 20 e | |
| Left over ([step 5](#step-5-clean-up)) | 9.6 m, and the kept upload 2.3 | – | – | – | |
| **In use** | **78 m** | **~70 e** | **~110 e** | **~175 e** | |
| **Room for the swaps** (`region-update.sh`) | | ~18 e | ~39 e | ~59 e | see below |
| **Peak during an update** | | **~88 e** | **~149 e** | **~235 e** | of 323 |

- **Measured for the 48** (2026-12-24, the column "All of Europe" is for 53): search index 16.6, our layers 3.4, graph and bounds packed 26.6 and `traffic.tar`
  2.8. `region-update.sh disk` asks for 20.4 GB of room for the index, 9.7 for the layers and 38.3 for the graph.
- **Offline regions:** they also link the graph they were made from. Today that is the one in service, so it takes no room of
  its own. After the next swap it would have been 8.4 GB more; the new offline regions (#717) don't need it.
- **Room for the swaps:** what lies next to everything in service, step by step (the other steps need less). For Europe _(estimates)_:

  | Moment | Next to the live data | Sum |
  |---|---|---|
  | `search` | the index | 17 |
  | `terrain`, every 90 days | whole and smaller for a while (18.0 + 14.2 m) | 32 |
  | `graph` | the packed graph 15 and its bounds 12, `traffic.tar` 3, two chunks of the download 4 | 34 |
  | `basemap`, after the previous graph is deleted | slim from the start (36.7 m), overview and shields 2 | 39 |
  | `offline` | the packed routing tiles 13.6 m, a region's search file and its copy 1.4, and until it is done the previous basemap | 53 |

- **Nothing lies there twice but terrain.** The graph is packed while it downloads (`setup-packed-files.sh` of 2026-12-24 or later). Before that,
  35 + 20 GB of plain files lay next to its image: the peak was ~295 GB. The basemap is slimmed while it downloads: before that, the whole one
  (43.5 GB) lay next to the slim one, and the peak was ~260 GB. Whether a server can: `scripts/data/packed-files.sh can data/valhalla-next`
  prints nothing.
- **A plain graph fits too** (`PACK_GRAPH=0` in `infra/.env`, faster where memory is short). The 48's graph, bounds and `traffic.tar` then take 55.8 GB
  instead of 29.4, and the step `graph` 60 GB instead of 34. With the 10 GB that every step keeps free, it needs **70 GB free**. `offline` needs 65 before the whole update, that is 25 right before the step: the previous basemap is already counted as used then _(estimates)_. Until 25 December 2026 the graph
  waited next to the new basemap and needed 110 GB: the numbers that follow are from then. On 2026-12-24 the server had 166 before the first update, copies of the older data included (`data/keep`):
  43 stay free at the tightest moment, 57 once the 48 are in service. That is too little for the next monthly update: delete
  `data/keep` (69 GB by then) before it, and it has 127, 27 of them left at the tightest moment.
- **All of Europe fits only with `region-update.sh`,** which takes one part after the other. `monthly-update.sh` stages index, terrain
  and layers as well, and copies the plain graph over: ~330 GB, too much.
- **The daily timetable** needs ~47 GB more for a few minutes, for Europe: the upload and its checked copy (21 m each) and the image. By itself that is
  ~220 GB. In the same minutes as the update's peak it would be ~280 of 323: it fits, but the steps `graph` and `offline` shouldn't run around 05:05 UTC.
- **More room, if it gets tight:** delete the offline regions before the update (−24 GB while it runs, for Europe), don't keep the
  search downloads (`SEARCH_KEEP_DUMPS=0`, −13.5), leave out the lower bounds (−12, and long routes are refused again).

### Memory

The limits of `infra/compose.16gb.yml` add up to 15.45 GiB (limits are in units of 2³⁰ bytes). No pull request changes them. "Process" is
without the file cache.

| Service, limit | Today: process, peak | About 20 | All of Europe | Source |
|---|---|---|---|---|
| Valhalla, 9.5 GB | 2.6 m, 4.5 m with cache | not measured | 1.2 m, and 6.3 of the graph in the file cache m: a limit of 7.5 is full | #756, on a runner, with #744. Process memory follows the requests, not the graph |
| MOTIS, 2 GB | 0.4 m, at its limit m | not measured | **2 GB is too little** m: killed with 4 clients. With #751's patches 0.9, and 3.1 of the timetable in the file cache m: a limit of 4 is full | #751 isn't in this rollout, #756 |
| Traffic, 1.09 GB | 0.49 m, 0.77 m; after: 0.44 m, 0.52 m in a container | not measured | not measured | #742: with three times today's feeds 0.34 instead of 0.64 on the main thread m |
| Places, 768 MB | 0.49 m, 0.81 m | below Europe's | 0.44 m | #720, three times today's charging data; without the rain radar |
| Transit, 768 MB | 0.24 m, 0.28 m | below Europe's | 0.53, peak 0.68 m | #727: 1,044 sharing systems, 40 realtime feeds |
| Geocoder, 1.25 GB | 0.05 m, 0.10 m | below Europe's | 0.26 m, and 0.74 of the index in the file cache m | #745, on a runner: a key press takes 11 ms (median), the first typo after a start over a second |
| Gateway, 128 MB | 0.05 m with full queues | same | same | #746: at most 400 requests wait for Valhalla, more get a 503 at once |
| *Data update on the server* | search import 4.3 m before, 1.7 m now (on a runner, without registers) | not measured | 2.3 m, 4.0 m with `GEOCODER_MEM_MB=6000` (on a runner) | #745, [the search phase](hosting.md#the-search-phase) |

So **the timetables are the first thing that doesn't fit**, before the disk: with many countries' feeds MOTIS needs a higher limit
(`MOTIS_MEMORY`), taken from Valhalla's (`VALHALLA_MEMORY`), and packed timetables need it more than plain ones.
Without new timetables ([`TIMETABLES`](#timetables)) this doesn't come up.

**All of Europe fits into 16 GB** m: graph, timetables and index ran together on one GitHub runner (4 vCPU) on 2026-12-23, with these services'
images, #751's patches, plain files, and without lower bounds. Nothing was killed, and at five times today's requests none of 9,883 failed (with requests from
42 countries: 2). The limits proposed for it, in GiB: Valhalla 7.5, MOTIS 4, geocoder 1.25, traffic 0.88, places 0.75, transit 0.75,
gateway 0.13 = 15.25. The server has 15.62.

### Processor

**Probably fast enough, but possibly full at five times today's requests e.** Median and 95th percentile on that runner, one request at a time (#756):

| | Today's data | All of Europe |
|---|---|---|
| Public transport plan in a city | 161 / 349 ms m | 208 / 650 ms m |
| The same over 30–300 km | 456 / 1,170 ms m | 1,202 / 2,772 ms m |
| Search while typing | 9.5 / 25 ms m | 7.1 / 28 ms m |
| Car route of 150–600 km | 150 / 299 ms m | 160 / 336 ms m |

The server takes 2 to 4 times as long as the runner for the same request m: 2.1 times for plans, 2.4 for long bike rides, 3 to 4 for other
routes ([how it was measured](research/2026-12-europe-one-box.md#what-the-server-would-need)). So all of Europe would take 1 to 2.5 of its 8 cores
in today's busiest minute e, and 3 to 8 at five times that e (today's data: 2.6 to 6.4 e). The geocoder's factor wasn't measured.

The plans above are from before the faster search (#751, #770, #773). With it, and the feeds we may use, Europe's plans are faster than today's data
was before: 253 / 488 ms over 30–300 km on another runner m.

The server's disk answers a single read 2 to 4 times as slowly as the runner's m. With four at once it is as fast in blocks of 128 KiB m, and about
half as fast in single pages of 4 KiB m.

### Building

| | Seven | All of Europe | Source |
|---|---|---|---|
| Routing graph | 12 GB of memory at most e | 3 h 34 min on 4 cores in a 14 GB limit m, 98 GB of disk m, without lower bounds | #723 |
| Search index | before: 68 min on the server m; now 10 min on a runner m, not measured on the server | 35 to 50 min on a runner m, 24 GB of disk | #745 |
| Timetables | 4.5 GB, 1 min m | 15.6–17.1 GB with swap, 8.5–13 min m | #716 |
| Basemap, slimmed while it downloads | 10 min on 4 cores m, 11.3 GB of disk m | 23 min on 4 cores m, 39 GB of disk e | #724, #752 |

## Not proven

The following limits apply to the original rollout tests.

- The seven-country plan's rollback commands were untested in combination. Its step 3
  had no end-to-end timing on the developer's PC.
- The [48-country build](#which-countries) postdates the original [load test](#processor).
  The runner measurements for the larger test region do not establish how the server's
  slower disk performs over several days.
