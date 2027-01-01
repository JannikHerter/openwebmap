# Development guide

## Prerequisites

- Node 24 (the version in `.nvmrc`; `nvm install && nvm use`) and pnpm 12 (`npm i -g pnpm`).
  Node 25.0.0 crashes the Vite dev server under load ("Lazy deopt after a fast API call…" in
  `Buffer.byteLength`), which e2e runs then see as `ERR_CONNECTION_REFUSED`.
- Docker with the Compose plugin (`docker compose version`)
- On Linux, `pasta` (package `passt`, often installed with Podman): the web e2e tests run in
  a network namespace of their own ([E2e and Docker](#e2e-and-docker))
- Disk and memory depend on the countries: [one small one](#one-country) needs 5 GB and 4 GB,
  the first seven (`de nl be lu at ch li`) ~75 GB of free disk (~100 GB with public transport) and 16 GB
  RAM (32 GB recommended while building the routing graph)

## Only the web app

`OWM_GATEWAY` is the server the dev server sends all backend requests to (map, search, routes, traffic,
places). With openwebmap.org you need neither Docker nor map data:

```bash
pnpm install
OWM_GATEWAY=https://openwebmap.org pnpm dev:web
```

- The default is the gateway of a stack on this machine, `http://127.0.0.1:8080`.
- With a server elsewhere, the dev server refuses what would be public: OSM notes, reviews and fuel
  price complaints (`PUBLIC_WRITES` in [vite.config.ts](../apps/web/vite.config.ts)).
- It is production, one small server. CI's e2e tests use it too. No load tests, benchmarks or
  bulk downloads against it.
- `OWM_PLACES`, `OWM_TRAFFIC`, `OWM_TRANSIT` and `OWM_GEOCODER` send one service's requests to
  another address, for example to one you run from your branch.

## One country

```bash
scripts/quickstart.sh lu              # Luxembourg: http://localhost:8080
scripts/quickstart.sh si --dry-run    # only the checks and the sizes
```

[quickstart.sh](../scripts/quickstart.sh) checks the machine, says what it will download, asks, downloads and
builds the country's data, starts the stack and checks it with real requests (a route, a search …). It
takes the service images CI built when the services' code is unchanged, so nothing has to be compiled. Measured on a
GitHub runner (4 cores, 16 GB, 2026-12-25):

| | Luxembourg | Belgium |
| --- | --- | --- |
| to download | ~2 GB | ~4.5 GB |
| disk while it builds / afterwards | 3.5 / 3.5 GB | 7.6 / 6.8 GB |
| memory on top of the system's, at most | 1.9 GB | 2.1 GB |
| time | 3 min | 10 min |

The script asks for more than that: 5 GB of disk and 4 GB of free memory for Luxembourg, 13 and 5.5 GB
for Belgium. With images built here (`--build`, or after a change to a service) Luxembourg took 9 min and 7 GB.

- **The smallest countries aren't the smallest downloads.** Gibraltar's roads come in Spain's file, San
  Marino's and Vatican City's in Italy's, and Monaco's addresses in France's. Gibraltar took 30 min and
  18 GB of disk, Monaco 14 min, Malta 1 min. `--dry-run` shows the sizes.
- **After an error or a reboot** run the same command again. Finished steps are skipped, the
  stack is started and checked. One step's output is in `data/logs/quickstart-<step>.log`.
- **Newer data:** `rm -r data/quickstart`, then run it again.
- **Before you run another data script**, `export OWM_COUNTRIES=lu`. Without it the scripts take all 51 countries.
- **It is one stack per machine** (compose project `openwebmap`). The script refuses to
  start next to another checkout's, or in a data folder with other countries. Agents: never run it on a
  shared machine. `gh workflow run quickstart.yml -f country=si --ref <branch>` runs it on GitHub.
- **Work on a service:** change it, then `docker compose -f infra/docker-compose.yml up -d --build places`. For
  `pnpm dev:traffic` or `pnpm dev:places` stop the container first and take `TRAFFIC_UPSTREAM` or
  `PLACES_UPSTREAM` out of `infra/.env` (the script wrote them), then `… up -d gateway`.
- **What is missing:** timetables (4c below, if [the country has some](data-sources/transit.md)), hiking and cycling
  routes (`build-overlays.sh`), Overture's places (`build-overture.sh`), official house numbers
  (`download-addresses.sh`), offline regions for the Android app (`build-offline.sh`). The app works without
  them and shows nothing there.

The workflow [quickstart.yml](../.github/workflows/quickstart.yml) runs it for Luxembourg every week from a clean checkout.

## First-time setup

For several countries, or to run the steps one by one. For a single country the script above does 1 to 3b, 4 and 4b.

```bash
pnpm install

# 1. Download data for the region in scripts/data/regions.sh: 51 countries, more than 100 GB of
#    downloads, too much for most PCs. For some of them (de nl be lu at ch li: ~25 GB), in every script of this setup:
#    export OWM_COUNTRIES="de nl be lu at ch li"
#    The OSM extracts are merged with osmium (in a container).
#    What no app reads is left out of the basemap while it downloads (convert-tiles.sh,
#    map-style.md#slim-tiles; ~25 CPU minutes, the tool is built in Docker the first time).
#    SLIM_BASEMAP=0 keeps all of it. The road shields' own tiles are built from the basemap right
#    after it (build-shields.sh, ~14 CPU minutes); a data/tiles from before 2026-12-10 gets them
#    with scripts/data/build-shields.sh.
scripts/data/download.sh

# 2. Build the search index (our geocoder, apps/geocoder) from the Photon dumps, plus the
#    house numbers of the official address registers if downloaded first (optional, ~1.1 GB,
#    docs/data-sources/addresses.md: scripts/data/download-addresses.sh; without a live
#    index the import then builds an OSM-only index first to compare them with, +10 min;
#    Austria's register only once its record date is in the source notes, so after BEV's next
#    date a first run fails until they are updated, or skips it with ADDRESSES_ALLOW_MISSING=1;
#    likewise ten German states' once Overture has deleted the pinned release, ~60 days
#    after it: docs/data-sources/addresses.md#a-new-release):
#    ~10 min on 4 cores, own memory ~2 GB (GEOCODER_MEM_MB=2500), index ~3.5 GB;
#    checks the new index, swaps it in and keeps the previous one as data/geocoder/index.old.
#    (The Photon fallback: PHOTON_HEAP=8g scripts/data/import-photon.sh, ~55 min.)
scripts/data/import-geocoder.sh

# 3. Build the routing graph with all cores (~25 min) and start Valhalla with our limits.
#    Includes elevation: the first build downloads 94 SRTM tiles (~1 GB download, 2.3 GB
#    on disk in data/valhalla-elevation, ~9 min), later builds reuse them.
#    (Steps 2 and 3 can run at the same time — or use scripts/data/update-region.sh,
#    which does download + 2 + 3 + tiles in parallel; see below.)
scripts/data/build-routing.sh

# 3b. Start the geocoder, the gateway, MOTIS and the transit service (and Valhalla, if it
#     isn't running; MOTIS needs the transit data from 4c)
pnpm infra:up

# 4. Traffic service on the host (writes into data/valhalla/traffic.tar)
pnpm dev:traffic

# 4b. Places service (photos/descriptions for place cards, aerial imagery tiles). Its
#     "Report a problem" notes go to OSM's dev API (master.apis.dev.openstreetmap.org), here
#     and in the Docker stack: never the live one unless PLACES_OSM_API says so (ADR 0006)
pnpm dev:places

# 4c. Public transport (optional): GTFS feeds (~1.1–1.3 GB) + MOTIS import (~1 min, see
#     docs/data-sources/transit.md), then start MOTIS and the transit service (walks and
#     shared vehicles for the plans, via Valhalla)
scripts/data/download-transit.sh
scripts/data/import-transit.sh
docker compose -p openwebmap -f infra/docker-compose.yml up -d motis transit

# 5. Web app
pnpm dev:web           # http://localhost:5173
```

## Worktrees

A new git worktree (T3 Code makes one per thread) has no `node_modules` and no `data/`.
Set it up with

```bash
scripts/dev/setup-worktree.sh
```

It copies `.env` and `infra/.env` from the main checkout, links the large folders of
`data/` to the main checkout's `data/` (the main checkout is the first entry of
`git worktree list`), then runs `pnpm install --frozen-lockfile` (with the Node of `.nvmrc`
when nvm is installed) and installs Playwright's Chromium if missing. It takes a few seconds
and can be run again any time: it never replaces a file or a non-empty folder in the
worktree and never changes the main checkout.

| `data/` folder | In a worktree |
| --- | --- |
| `osm`, `photon`, `tiles`, `geocoder`, `valhalla`, `valhalla-elevation`, `transit`, `bin` | link to the main checkout's |
| `assets` | T3 Code makes its own git worktree of it; linked when missing |
| `traffic` (match cache), `places-cache`, `archive` | the worktree's own, empty: a branch may change what its service writes there |
| everything else (`geocoder-eval`, `offline-search`, logs, screenshots, …) | not set up: their tools write reports, indexes and control files there. Read an input of the main checkout's by its absolute path (e.g. `--queries`, `index=` of the offline eval server) |

The links share the data, so a lock taken in one checkout (`traffic.tar.lock`,
`data/transit/.lock`) holds for all of them. They also mean a data script run in a worktree
(`download.sh`, `import-*.sh`, `build-*.sh`, `update-region.sh`) changes the data of the
Docker stack, which runs from the main checkout: run those there. (`pnpm infra:up` in a
worktree recreates that same stack, compose project `openwebmap`, from the worktree's code.)
Your shell keeps its own Node: `nvm use` in the worktree when `node -v` isn't the version in
`.nvmrc`.

## The Docker stack

Every checkout on a machine shares one Docker stack, which runs from the main checkout. Nothing
updated it on its own: on 2026-12-18 the desktop's ran images built a week earlier, from a
main checkout 1,164 commits behind, and every agent tested against week-old search, places and
traffic. Now it runs the images CI built and tested for a commit of main
(`infra/compose.images.yml`, as on openwebmap.org, [hosting.md](hosting.md#deploying)):

```bash
scripts/dev/update-stack.sh     # from any checkout: the stack to origin/main (a no-op when current)
scripts/dev/stack-version.sh    # which commit each service runs, and how far that is behind
```

`update-stack.sh` fast-forwards the main checkout (it refuses one with changes or off `main`,
or while a data script of it runs), pulls CI's images for its commit (or builds them through
`heavy-lock.sh` when CI hasn't pushed them yet, ~10 min after a merge), writes `OWM_IMAGES`,
`OWM_VERSION` and, if missing, the dev `PLACES_OSM_API` into `infra/.env`, and recreates the
services that run with the memory limits the stack had (else by RAM: 32 GB → `compose.16gb.yml`,
16 GB → `compose.12gb.yml`). The switch takes every slot of the heavy-lock queue, so running
e2e tests and builds finish first; it takes ~1 min. When the new version needs data the
machine lacks (a search index the new geocoder can't read, no routing graph …) the stack keeps
the old version and the script prints the data script to run in the main checkout (exit 3);
data only a feature needs (road shields, Overture places, a basemap or terrain that covers the
whole region of `regions.sh`) is printed as `data:` lines after the
update. When the new version doesn't answer `wait-stack.sh`, the services get their previous
images and settings back (exit 2). A service that doesn't run (stopped for `pnpm
dev:traffic`) is left alone. Its log: `data/logs/update-stack.log` in the main checkout.

**The MOTIS image isn't updated by `update-stack.sh`.** It is our own build
(`scripts/data/build-transit-motis.sh`, about an hour), and no CI job publishes it. `stack-version.sh` says when it is
older than the newest patch on main: on 2026-12-25 it was a month old, and measurements with it
showed three times the memory the server needs. To replace it, ask who measures with it, keep the old
image (`docker tag localhost/openwebmap-motis:2.11.4-mmap localhost/openwebmap-motis:before-<date>`),
build or `docker load` the new one, then `docker compose … up -d motis` as below.

Run it after merging a pull request that changes `apps/geocoder`, `apps/places`,
`apps/traffic`, `apps/transit`, `engine/crates/owm-search`, `infra` or `packages`; a T3 scheduled task runs it every
evening on the desktop. `wait-stack.sh` and the e2e tests print a notice when the stack is
behind origin/main there (as of the last fetch), or runs images of unknown version: ones that
`pnpm infra:up` or a data script built (`import-geocoder.sh` recreates the geocoder from the
checkout with `docker-compose.yml` alone); the next `update-stack.sh` replaces them. A service
needs new data, or data in a new format? Add its check to `update-stack.sh`'s data list in
the same pull request.

To recreate a service with a setting of your own in `infra/.env`, use the files the stack runs
with: `docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml -f
infra/compose.images.yml up -d places` in the main checkout.

## Shared machine

Several agent threads often work on one machine at once, each in its own worktree, next to
the Docker stack. Software rendering can saturate the CPU. We measured CPU use while
panning the map on a 12-core desktop with an RTX 3060.

| | software rendering | GPU |
| --- | --- | --- |
| an emulator (Pixel 9, the app's map) | 9.2 cores (lavapipe) | 1.9 cores (`-gpu host`) |
| a headless Chromium (the web app) | 7.7 cores (SwiftShader) | 0.5 cores (ANGLE on the GPU) |

An emulator can take ~5 GB and a Gradle build 3.5–4 GB. On a 16 GiB machine two such
sessions exhausted RAM and 8 GiB of zram. Gradle and Kotlin daemons can still be using
memory after a job releases its slot.

- **Checks across worktrees.** On Linux, `pnpm check` always runs lint. It reuses a
  successful typecheck or Vitest run (one per workspace, one per test file of `scripts/`)
  as long as nothing that run looked at has changed, in any worktree. Nobody keeps a list:
  [record-reads.c](../scripts/dev/lib/record-reads.c) has the kernel report every path the
  run and its children ask for, and [recorded.ts](../scripts/dev/recorded.ts) keeps what was
  there: a file's content, a folder's names, where a link leads, "nothing". So a new test, a
  config that would take precedence or another version of a library count too. The run sees
  only the settings named in `recorded.ts` (`OWM_*`, `NODE_*`, `TZ` …), which count as well.
  `pnpm check` says what changed: `Running apps/places/test (apps/places/src/png.ts changed)`.
  A recording is valid for a week.
  - Some runs can't be recorded: they read `.git`, list `/tmp`, or talk to a server that isn't
    theirs, or there is no `cc` or seccomp. `pnpm check` says so. Then the key of all files in
    the folders listed in [check.ts](../scripts/dev/check.ts) counts, as for the tests that
    are never recorded (`unrecorded` there). Only those lists need care: add what such a test
    reads from another workspace.
  - A file changed during a run: the pass isn't kept, or the run fails and needs a repeat on
    stable files. Installing or deleting another worktree doesn't count, although the packages'
    files are shared (hard links): they are compared with pnpm's store. Two processes asking for
    the same share one run.
  - Keep generated files outside the folders Vitest walks. Local Playwright results go in
    `data/test-results/` so a browser test can run alongside the web unit tests. Give script
    tests their own temporary files and servers. A connection to an unrelated port, even a
    refused one, makes the whole test file depend on the broad list in `check.ts`. Put checks
    of a frequently edited list in a separate file from tests with fixtures, as in
    `transit-catalogue.test.ts` and `transit-feeds.test.ts`.
  - Run `OWM_CACHE=0 pnpm check` for fresh checks. CI and `pnpm test` always run everything.
  - The cache lives under the clone's common Git directory in `owm-cache/recorded`, with at most
    30 files per check (about 50 checks) of up to 0.1 MB. TypeScript's incremental state stays
    local.
- **Web servers.** Run `pnpm --filter @openwebmap/web test:e2e` directly. After it gets
  a slot, Playwright starts a server and stops it on exit. On Linux it serves a cached
  Vite bundle with the map hooks and API proxies, without Brotli or a service worker.
  The tests themselves run every time. `OWM_E2E_DEV=1` or `OWM_TILES` uses the ordinary
  development server. An existing dev server for this checkout is reused and stays up.
  For interactive agent work use `pnpm dev:web:agent`. It closes after ten minutes
  without requests or connected live-reload clients. `pnpm dev:web` stays up as usual.

- **Emulators on the GPU.** Start them with `-gpu host` where the machine has a GPU. Headless
  (`-no-window`) works with the NVIDIA driver. `-gpu auto` picks software rendering when
  headless. T3 Code's device hub takes extra emulator arguments from
  `EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS="-gpu host -feature VulkanAllocateHostMemory"` in T3 Code's
  environment; a later `-gpu` wins over its `-gpu auto`. Without the feature, the app's 3D buildings
  can get [spikes](android.md#spikes-from-the-3d-buildings-on-an-emulator). Close the emulators you
  started when you're done.
- **The web e2e tests** run 3 browsers at a time locally (`OWM_E2E_WORKERS`; CI: Playwright's
  default). Most don't draw the map ([below](#the-map-in-the-e2e-tests)). Those that do use the
  GPU by themselves where there is one (`/dev/dri/renderD128`, not on CI; `OWM_E2E_GPU=1|0`
  forces it).
- **Heavy jobs share a queue across worktrees.** Run web tests directly. On Linux
  with 12–16 GiB and a systemd user manager enforcing cgroup v2 limits, two bounded
  jobs can overlap. Each reserves up to 4 GiB and four CPUs. Android, Docker and
  arbitrary commands take both locks here. Two simultaneous Android sessions
  exhausted RAM and swap. A snapshot of free RAM can't predict their peak. A
  focused e2e run (`OWM_E2E_WORKERS=1`) can still start beside that one job, in a
  side slot: on a 15.3 GiB laptop focused runs peaked below 1 GB, Android jobs at
  4–7.3 GB and batches at 7.9 GB (`heavy.tsv`, 2026-12-17/18). A full e2e run waits.

  | Command or profile | Memory ceiling | CPU ceiling | Queue order |
  | --- | --- | --- | --- |
  | `OWM_E2E_WORKERS=1 pnpm --filter @openwebmap/web test:e2e e2e/keyboard.e2e.ts` | 3 GiB | 3 | 60 s earlier |
  | `pnpm --filter @openwebmap/web test:e2e` | 4 GiB | 4 | arrival |
  | `scripts/dev/heavy-lock.sh --profile background -- <command>` | 4 GiB | 3 | 60 s later |
  | `scripts/dev/heavy-lock.sh -- <batch>`, Android | unrestricted | unrestricted | arrival |
  | `scripts/dev/heavy-lock.sh --profile research -- <command>` | unrestricted | unrestricted | 60 s later |

  Research data builds (a country's routing or transit graph, osmium runs over a
  region) and long benchmarks (`light-avd.sh … bench` and `connected-test.sh … bench`
  choose this profile themselves) don't start on hosts with 16 GiB or less: exit 69,
  even inside another job's slot. On the laptop such jobs held the only slot for 3–7 h,
  and a country build beside a benchmark and an Android job ran out of RAM and zram.
  Use the dev-routing workflow or a build host (below), or a larger machine.
  `OWM_HEAVY_RESEARCH=1` overrides it when nobody else uses the host. Elsewhere one
  research job runs at a time, and other jobs pass a research job that waits for it.

  Use `background` only for self-contained processes. Docker containers, existing daemons
  and already running devices live outside the scope. Run those jobs with the default
  batch profile. A job that exceeds its cap can be killed. Inspect the measurements and
  retry with `--profile batch` around the command if necessary. Queue priority only
  affects waiting jobs. After two minutes even a background job precedes new focused tests.

  Below 12 GiB or without enforced limits the small-machine default remains one job.
  Above 16 GiB the default remains two. Older one-job checkouts hold both locks.
  Checkouts from before the side slot don't count a job in it: until they are rebased,
  three capped jobs can run for a while.
  Explicit `--slots N` or `OWM_HEAVY_SLOTS` overrides the slot count across profiles.
  Keep the same setting across worktrees.

  Each finished job or timeout appends a row to
  `${XDG_STATE_HOME:-$HOME/.local/state}/openwebmap/heavy.tsv` (under
  `OWM_HEAVY_DIR` for isolated tests). Columns are finish time (Unix seconds), profile,
  queue seconds for this attempt, run seconds, peak bytes including page cache, CPU
  microseconds, exit code or `timeout`, whether the watchdog stopped the job (0 no, 1 idle,
  2 at its hold limit) and its hold limit in minutes. The two cgroup measurements are `-`
  without a scope. They cover the wrapper and its descendants up to job exit. Check recent runs with
  `tail "${XDG_STATE_HOME:-$HOME/.local/state}/openwebmap/heavy.tsv"`.

  A slot lock is a `flock` in `$XDG_RUNTIME_DIR/openwebmap-heavy`, free again when the job ends or
  is killed, gone after a reboot. Waiting jobs queue with a ticket per lock in `queue/`.
  A job must leave enough slots for earlier waiters. If two slots open at once, the first
  two jobs can start in either order when each needs just one. While waiting the script
  says which jobs hold the slots and how many wait ahead. Exit status is the job's,
  75 when no slot was free within `--timeout` (3600 s). A job
  that left the queue without a slot, by that timeout or killed while it waited (a coding
  agent's harness stops a background command at its own time limit, Claude Code's default is
  30 min), keeps its place for 15 min (`OWM_HEAVY_KEEP`): started again from the same checkout
  in that time, it queues where the first one stood instead of at the back. Stop
  a job with Ctrl-C or SIGTERM: it goes to everything the job started (Ctrl-Z is ignored).
  Never take a lock of your own with `flock` (an old brief said
  `flock ~/.cache/openwebmap/heavy.lock`): a second lock doesn't limit anything. Where that
  file is a link to `slot-1.lock`, such a job holds slot 1 outside the queue: a waiting job
  names it as "a plain flock", and a `heavy-lock.sh` inside it runs at once.
- **A job holds its slot for a limited time.** A watchdog in `heavy-lock.sh` frees the slot
  of a job that no longer uses it. One whose owner had stopped (an emulator that ignored its
  shutdown, its thread at a usage limit) once blocked every heavy job for 2–3 hours. Single
  jobs of 4–6 hours made others wait more than 7 hours for a 10-minute test.
  - **Hold limit:** 30 min for `focused`, 60 for `web`, 90 for the others, counted from
    taking the slot. Then the job gets SIGTERM, SIGKILL after 30 s (`OWM_HEAVY_GRACE`).
    A longer job asks for its time: `heavy-lock.sh --max-hold 300 -- <command>`, or
    `OWM_HEAVY_MAX_HOLD=300` through a script that calls `heavy-lock.sh` itself
    (`light-avd.sh`). Waiters see each holder's limit: `slot 1: pid … since 18:02:11, at
    most until 19:32, in …`. A `docker run` without `--init` can leave its container
    running when its job is stopped: run it with `--init`.
  - **Idle:** a web test (`web`, `focused`) is stopped after 20 idle minutes (`--idle MIN`,
    `OWM_HEAVY_IDLE`, 0 = never): minutes in which it used less than 1% of one core, read
    and wrote less than 64 KiB (files and pipes) and started no process. It looks at the
    job's cgroup (the scope), or without one its process group. A download (the bytes it
    writes), a browser (CPU) and a script polling a server (each poll starts a process)
    count as working. Other profiles have no idle limit by default: a reused Gradle daemon
    or a Docker container does their work outside the job's processes, and a busy build
    would look idle.
  - **Not used:** whether the job's owner is still there. The caller's process may end
    while its job runs on (`nohup … &`), and a harness whose agent has stopped keeps its
    processes alive: neither says whether the job is still needed. A harness that kills the
    wrapper stops the job already (see above). Holders started by a checkout from before the
    watchdog don't have it.
- **Batch a change's checks into one slot.** Queueing each check separately waits once per
  check (about 30 queued jobs and 20–60 min waits were seen with ~27 threads). Write one
  script that runs them in sequence and take the slot once (after `pnpm check`, which needs
  none):

  ```bash
  cat > data/verify.sh <<'EOF'
  #!/usr/bin/env bash
  set -e
  pnpm --filter @openwebmap/web test:e2e e2e/features.e2e.ts -g "search"
  apps/android/scripts/light-avd.sh emulator-5580
  EOF
  chmod +x data/verify.sh
  scripts/dev/heavy-lock.sh -- data/verify.sh > data/verify.log 2>&1
  ```

  For scripted emulator tests take the slot before booting and shut down your emulator
  before releasing it. `light-avd.sh` above does both (choose a free even port).
  `emulator-test.sh phone|phone-13|tablet` takes its slot itself and creates the emulator CI uses.
  `connected-test.sh` targets an already running device. Inside a slot, `test:e2e`,
  `connected-test.sh`, `emulator-test.sh` and other `heavy-lock.sh` calls run at once (`OWM_HEAVY_LOCKED=1`).
  Light checks need no slot, run them while you work (measured
  2026-12-09, CPU time): `pnpm lint` 2 s, Biome on a few files, one Vitest file
  (`pnpm exec vitest run <file>`) 1 s, `pnpm typecheck` 7 s, even the whole `pnpm check`
  (~45 s, about one core: most of `pnpm test` is tests that wait).
- Run [Android core tests](android.md#core-tests-without-gradle) directly with
  `apps/android/scripts/core-test.sh`. After an edit it compiles only what changed and needs
  no slot (up to 0.5 GB). It takes an Android slot by itself for a full compile, for
  example after a Kotlin update.
- **Leave to CI what CI runs.** `./gradlew :app:lintDebug :app:testDebugUnitTest
  :app:assembleDebug` is CI's `android` job, on every PR that changes the app: push (a draft PR when the change
  isn't ready) and read its result instead of queueing it here. With ~20 threads, 3 of 21
  waiting jobs were that build. Run Gradle here only to debug a failure CI reported, and
  then only that task or test class (`--tests`).
- **CI runs the whole web e2e suite** (`web-e2e.yml`, desktop + mobile) when the web app
  changes, before a merge on the [merge train](#merge-train) or once the
  pull request is labelled `ready-to-merge` ([CI runners](#ci-runners)), with this commit's app and openwebmap.org as its
  backend. The stack's data don't fit a hosted runner. Three runners split the test bundle's
  tests. A fourth builds and serves this checkout's production app for `@production` tests
  (loading chunks and saving maps with the service worker). It fails if any of them skip.
  Here run only the specs your change touches (`test:e2e e2e/<file>.e2e.ts -g <name>`,
  seconds to 2 min) and read CI's result;
  its `web-e2e-report` artifact is the HTML report with a trace of every failure
  (`playwright show-report <unzipped folder>`). A test that needs a backend change of the
  same PR fails there until the change is deployed (on main too): run that one here against
  the local stack. The job isn't required; only the required jobs decide whether main is red.
  Most of its tests don't draw the map ([below](#the-map-in-the-e2e-tests)).
- **Run data experiments remotely.** For a development graph, push your branch and run
  `gh workflow run dev-routing.yml --ref "$(git branch --show-current)" -f country=luxembourg`.
  The workflow offers five single-country extracts with a fallback mirror. It builds without elevation, checks
  both archives and publishes the graph as `routing-<country>` for one day. It has no
  deployment credentials. Download into an empty scratch directory, away from shared data.
  For a full region use a dedicated build host with the prerequisites in
  [remote-build.sh](../scripts/data/remote-build.sh). The following only pushes code and
  builds on that host. Give each experiment its own directory and container name.
  Review the checkout first, as the push includes non-ignored untracked files.

  ```bash
  BUILD_DIR=owm-dev-routing BUILD_ENV=VALHALLA_BUILD_CONTAINER=owm-dev-routing \
    STEPS="download routing" scripts/data/remote-build.sh build-box unused.invalid push build
  ```

  Replace `build-box` with the SSH alias of a dedicated builder. Prefix with `DRY_RUN=1`
  to inspect the plan. Omit `push` to follow an existing detached build after reconnecting.
  Keep the serving host and other worktrees' running jobs untouched.
- **Gradle daemons belong to every worktree**: `./gradlew --stop` stops the builds of all of
  them ("Gradle build daemon disappeared unexpectedly" elsewhere), so does `pkill java`. Stop
  only a daemon you started, by its PID, or leave it: an idle one exits after 5 min
  ([why](android.md#cheap-builds)).
- **`/tmp` is in RAM** on many Linux desktops (tmpfs, up to half the memory). Big copies and
  build outputs belong on disk, e.g. in the worktree.

### Waiting

Don't poll with hand-written `until …; do sleep …; done` loops (a coding agent's harness may
block a foreground `sleep`). A command that should just finish (a build, a test suite, an
import): run it in the background and continue when it ends. A condition: one of these, in
the background (Claude Code: `run_in_background`, or Monitor):

```bash
scripts/dev/wait-stack.sh [service …]          # containers run (healthy) and answer through the gateway
scripts/dev/wait-device.sh <serial>            # booted: sys.boot_completed, package manager ready
scripts/dev/wait-log.sh <file> <regex> [--fail <regex>] [--pid N] [--new]   # a line in a running job's log
scripts/dev/wait-http.sh <url> [--match <regex>]                          # a dev server answers
```

Each takes `--timeout S` (defaults 600, 300, 600, 120) and exits 0 ready, 1 timed out, 2
failed for sure (a container stays exited or is unhealthy, the device is unauthorized or not
connected, a `--fail` line, the `--pid` ended): waiting longer can't help, so they don't. The
output is one line at the end (plus the container's or log's last lines on a failure) and at
most one progress line a minute. `wait-stack.sh` starts nothing and works from any worktree:
it finds the stack's containers by their compose project.

## Merging

### Merge train

Finished pull requests with the label `merge-train` are tested together and merged together
(`scripts/ci/merge-train.ts`, started by `merge-train.yml`), so that the long tests run once for
several of them, and main can't go red because two that are fine alone don't fit together:

1. Up to six are merged on top of main into a branch `train/<number>`. One that conflicts with main,
   or whose own required checks failed, loses the label (at the train's next step: GitHub starts nothing for a pull
   request with a conflict). One that conflicts with another in the train takes the next.
2. `ci.yml` runs on it, and the web e2e suite and the Android UI tests (two phones and a tablet) if one of the
   pull requests touches their paths. What nothing in the train changes ends within seconds, as on a pull request.
3. If all pass, main moves to exactly the tested commit, and GitHub shows the pull requests as merged. Main then
   gets its own `ci.yml` run for the images, the caches and the budgets' numbers. If somebody merged by hand
   meanwhile, GitHub merges the pull requests one by one instead, and what the train tested is tested again on main.
   Main moves by one push per pull request: for main's rules GitHub
   [doesn't count checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)
   of a run that `workflow_dispatch` started, as the train's are, but it accepts a merge of a pull request that has
   passed its own. One push with several merges was refused: "5 of 5 required status checks are expected".
4. If one fails, the train is split in two, and each half goes alone. A pull request that fails twice alone loses
   the label and gets a comment with the run. So a test that fails by chance costs a second train, and nobody has to look.

The commit status `merge train` on a pull request says where it is. While main is red no train departs.

- **Not on a train**: a pull request that changes a workflow (GitHub doesn't let a workflow's token push one) loses
  the label. Drafts and forks are ignored without a comment.
- **Stacks**: a pull request whose base is another one's branch, or that contains the commits of another open one, would
  merge that along. So it keeps the label and waits, and the status names the other one: set the label there too, or
  close it if it is superseded. When that has landed and the base is main, it goes.
- **Trial builds**: one that touches the `paths:` of `region-data.yml`, `transit-import.yml` or `dev-routing.yml` first
  needs that trial build to pass (`ready-to-merge` starts it).
- **A UI test that needs a backend change** of the same pull request fails on the train too, until the change is
  deployed: merge that one by hand and deploy it right after, because until then every train that runs the web e2e
  suite fails.
- **The label stays on after a push.** The push ends the train, and the new commit takes a later one once its CI is
  green. So take the label off before you change something.

If a train seems stuck: `gh workflow run merge-train.yml` looks again and does the next step. To stop one, take the label
off one of its pull requests and start that workflow. A cancelled `next-step` on a pull request is no failure: a newer
one looks at everything.

### Main's rules

Main's ruleset ("Protect main") requires the `check`, `geocoder`, `android`, `images` and
`budgets` jobs of `ci.yml` to pass on a pull request before it merges. A pull request's CI runs on the
branch merged with main as it was at the push: a push while main is red goes red too, but a
pull request that passed earlier stays mergeable.

A newer push to a pull request cancels the older push's runs, waiting or running. That doesn't
block the merge: the required jobs count on the newest commit, which gets runs of its own. Don't
re-run an older commit's run: it cancels the newest one's if that is still going. If that
happened, `gh run rerun <id>` the newest commit's run. On main every push gets a CI run that
finishes.

The branch doesn't have to be up to date with main. With ~40 merges a day that would mean an
update and another CI run for most pull requests, often several. So two pull requests that
each pass against an older main can still break it together (#40 and #55 broke `pnpm check`,
#84 fixed it), or go over a size budget together. The [merge train](#merge-train) tests them together first.
For a merge by hand, main's own CI shows it a few minutes later:

- Merging a pull request whose CI is older than main's last change to the same code (a type,
  a helper, a test fixture both use): `gh pr update-branch <n>` first, then wait for CI.
- If main is red, don't merge anything but its fix, and check the fix against the current
  main. If your merge turned it red, the fix is yours.

Never `--admin`. Renaming or removing one of the five jobs needs the ruleset changed with
it (and a new job is only required once the ruleset lists it): a required check that never
reports blocks every pull request. The Android UI tests (`android-ui.yml`) aren't required
for that reason: they run only when `apps/android` or their workflow changes, and like the web
e2e suite only on a merge train or with the `ready-to-merge` label. A train waits for those it needs; before a
merge by hand you do. GitHub's own merge queue would do what the merge train does, but
GitHub offers it only to repositories owned by an organisation.

### CI runners

GitHub runs at most 20 of the account's jobs at once (its Free plan;
[40 with Pro](https://docs.github.com/en/actions/reference/limits)). The minutes are free, the
places are not: jobs start in the order they came, so an advisory job makes other pull
requests' required ones wait. On 2026-12-20 a push to a pull request for the web app and
`core/` took ~113 runner minutes in 19 jobs, and the required jobs were done after 5.6 hours
(median; four days before 18 minutes). Hence:

- **The speed jobs** (`web-perf`, `android-perf`) run when a pull request gets the `perf` label, and
  once more when it gets `ready-to-merge`, not on pushes. Set it when the change could make something
  slower or is meant to make it faster: `gh pr edit <n> --add-label perf`. One that goes straight to the
  merge train doesn't get `ready-to-merge`: take `perf` off and set it again on the final commit.
- **The data builds** (`region-data.yml`, `transit-import.yml`, `dev-routing.yml`) try a change of their
  scripts with the `ready-to-merge` label only, like the UI tests below. On 2026-12-24, when every push
  started them, they and the speed jobs took as many runner minutes as all required checks together.
  Before that start one by hand when you need its result:

  ```bash
  gh workflow run transit-import.yml --ref <branch>
  gh workflow run dev-routing.yml --ref <branch> -f country=luxembourg
  gh workflow run region-data.yml --ref <branch> -f countries=lu -f bbox=5.7,49.4,6.6,50.2 \
    -f health='Luxembourg|lat=49.611&lon=6.13' -F publish=false
  ```
- **The UI tests** (`web-e2e`, `android-ui`) run on the merge train, once for all its pull requests, if one of
  them touches their paths. On a pull request they run with the `ready-to-merge` label only: when it is
  set, and on every push after that. Set it when the change is finished and reviewed, but can't take the
  train or waits for the user's decision (`gh pr edit <n> --add-label ready-to-merge`). When they have
  finished, the first is merged by hand. The second gets `merge-train` when the user agrees. One that only needs a trial build gets it after that.
  A push without the label leaves an older run alone. So if you take the label off to go on
  working, cancel the run yourself (`gh run cancel <id>`).
  These tests were three quarters of the runner minutes, mostly for commits that were replaced before
  the merge: from 2026-12-18 to 12-22 the merged pull requests had 134 complete web runs where
  84 were enough, and 209 Android runs instead of 80.
- **The Android UI tests on an emulator** (what needs a real map, keyboard or device; the rest
  runs on the JVM in the `android` job, in a pull request at a phone's width:
  [android.md](android.md#where-a-ui-test-runs)) run on the phone with Android 11 in a pull request, also
  on one with Android 13 and on the tablet on the merge train and on main. When your change is about the map on a wide
  screen, or about alarms, notifications, services or permissions, run all before you merge by hand:
  `gh workflow run android-ui.yml --ref <branch>`. If one of main's jobs fails after your
  merge, the fix is yours.
- **`check`** on a pull request into main leaves out the web unit tests and the web build
  (including the gateway smoke test and bundle sizes) for changes confined to known independent
  paths such as traffic service code. [web-checks.ts](../scripts/ci/web-checks.ts) keeps web tests
  for Places and Android assets they read. Update it if the app gains another input.
  Lint, typechecking, the other tests and map style budgets still run. The merge train, main
  and pull requests into another branch run everything in `check`.
  It runs on an arm64 runner, free for public repositories like the x64 ones. Its 4
  cores are real ones, the x64 runners' are two cores with two threads each (`lscpu`): the same
  steps took 61, 64 and 66 s there, on x64 81, 90 and 96 s (2026-12-22). A tool it downloads
  has to exist for arm64 (`scripts/ci/install-test-tools.sh`). `images` and `android` stay on
  x64: the server is x64, and Android's build tools have no arm64 version for Linux.
- **`images`** waits for no other job on a pull request, and builds only the images whose
  inputs it changes (what their Dockerfile copies, read from it). On main `publish-images`
  builds, checks and pushes all of them after `check` and `geocoder` passed. Both reuse the
  layers main's last run left in the registry (`<service>:buildcache`,
  `scripts/ci/build-images.sh`), so unchanged steps, compiling the geocoder's dependencies
  above all, don't run again. The packages an image installs with `apt-get` are therefore as
  old as its base image or Dockerfile: a new one of either installs them anew. To build
  everything from nothing, delete the `buildcache` tags.
- **`geocoder`, `android` and `images`** end within seconds on a pull request into main that
  changes nothing they check: they are required, so they always start. `geocoder` and `android`
  list their paths in `ci.yml` (`scripts/ci/skip-unchanged.sh`). When a job starts reading a
  file outside them, add it there. On main all of them do their work, so a path missing from a list shows up there.
  `geocoder` and `android` also end early when exactly the same files passed them in the last 7 days, on an
  earlier push or in another pull request: a job that passes uploads an artifact named after the hash of its
  files. On 2026-12-23 and 12-24 that was so for 23 % of the pull requests' `android` minutes (mostly pushes that
  changed something else) and 58 % of `geocoder`'s. Forks' results don't count, and main
  always does the full work. Delete the artifact `passed-<job>-<hash>` to run a job anyway.
- **`android`** continues main's newest build on a pull request (`app/build` from the cache,
  ~95 MB) and redoes only what the change needs. The unit tests always all run, but for one class: the
  journeys at a tablet's width (`AppFlowTabletTest`) and lint of the tests' own code are left to the merge
  train and main (`-Powm.quick`). They were a third of the job (353 → 221 s of Gradle on 2026-12-24), and
  none of the 23 failed `android` jobs of 2026-12-21, 23 and 24 failed only there. Run
  `./gradlew :app:testDebugUnitTest --tests '*AppFlowTabletTest'` yourself when you change the layout. Main doesn't
  continue an older build and saves its own (only the newest is kept), so a mistake in Gradle's
  reuse shows up there.
  In a pull request the UI tests on an emulator continue the same build, while the emulator boots
  next to it (`apps/android/scripts/emulator-test.sh`). On main their build continues none either.
- **On main, `ci.yml`, the web e2e suite and the Android UI tests** run one at a time each, and
  the next run is for the newest merge. The ones in between show as cancelled, which is no
  failure. After a merge train only `ci.yml` runs: the UI tests ran on the
  train (they run again if somebody merged by hand meanwhile). If a run fails and the last green one is several merges back, look at all of them.
  A commit whose `ci.yml` run was cancelled has no images: `update-stack.sh` goes on with the
  newer main, a deploy takes the newest commit that has them
  ([hosting.md](hosting.md#deploying)). (On 2026-12-22 every merge still had a run of its own:
  42 of the day's 44 were unfinished at 11:00.)

Before adding a job, look at what it takes per push and how often it finds something the
others don't.

## Updating the data (new region, fresh OSM)

```bash
scripts/data/update-region.sh     # downloads, then tiles + search index + routing graph in parallel
```

Each step builds next to the live data and swaps its result in when done (routing is down
for about a minute during its swap). Measured on 12 cores / 32 GB for DE + NL + BE + LU,
all steps in parallel (2026-11-20):

| Step | Time | Notes |
| --- | --- | --- |
| downloads | 0 min | skipped, younger than 7 days (fresh: ~10 min, ~4 GB) |
| basemap tiles | 20 min | 9.4 GB PMTiles extract, network-bound |
| road shields | 13 min | Original builder, 2026-12-10, 8 threads, ~190 MB output and ~2.4 GB RAM. The [streaming builder](map-style.md#road-shields) later used 532 MiB peak process memory on a 28.32 GB test map with 3 workers. |
| terrain | 19 min | 1.5 GB Mapterhorn extract z0–12, network-bound; kept for 90 days |
| routing graph | 21 min | 8 threads, incl. rebuilding `admins.sqlite` for the new countries |
| routing graph + elevation | 24 min | 6 threads, alone; first elevation download (94 tiles, 2.3 GB) took 9 of them |
| Photon | ~55 min | 44.8M documents at ~13.7k/s (before the own geocoder) |
| geocoder | ~10 min | 51.7M dump lines → 8.6M documents + 40.5M house numbers, on a GitHub runner with 4 vCPU (2026-12-23) |

With Photon the whole update took as long as its import (~55 min, one after the other it
was ~80 min). The script keeps the machine from suspending while it runs
(`systemd-inhibit`): a suspend pauses every step — the run above lost 65 minutes that way
before this was added. Speed-ups built in:

- downloads younger than 7 days and an unchanged OSM merge are skipped (`FORCE=1` redoes them),
- `timezones.sqlite` is always reused, `admins.sqlite` when the extracts and country relations
  match and all country codes are present (local outlines force a rebuild),
  elevation tiles (`data/valhalla-elevation`) are downloaded once and kept across graph swaps,
  `default_speeds.json` is downloaded for each build (fallback: the copy in `scripts/data/default-speeds`),
- no copy-on-write (`chattr +C`) by default for the build directories on Btrfs,
- a watchdog aborts and retries a Photon import that stops making progress for 3 minutes.

The geocoder import (≤ 6 GB, container limit `GEOCODER_BUILD_MEMORY`) and the Valhalla build
(~10–12 GB) at the same time peak at ~18 GB RAM; with Photon's import instead it was ~25 GB.
On a 32 GB machine that fits; on a smaller one add swap/zram as a safety net (e.g.
`zram-generator` with `zram-size = ram / 2`, plus a swapfile), or run the steps one after the
other: `STEPS="tiles search" …` then `STEPS=routing …`. On a serving box, run the whole update
on another machine with `scripts/data/remote-build.sh` (docs/hosting.md#updating-data).
Single steps: `scripts/data/import-geocoder.sh` (`import-photon.sh` for the Photon fallback),
`scripts/data/build-routing.sh [build|swap|rollback|bounds]`. The build ends with the router's lower
bounds for long routes ([ADR 0023](decisions/0023-lower-bounds-for-long-routes.md)), computed by our
Valhalla image, which is compiled first if anything in it changed (about ten minutes).
`bounds` computes them for a graph that has none.

By default the gateway on `:8080` forwards `/api/traffic` to a traffic service on the host
(`pnpm dev:traffic`). To run it in Docker instead (as in production):
`TRAFFIC_UPSTREAM=traffic:8090 docker compose -f infra/docker-compose.yml --profile traffic up -d`.

### Search (geocoder)

The geocoder (`apps/geocoder`, Rust) is built and run in Docker only; no local Rust needed.

```bash
scripts/data/import-geocoder.sh                       # index → data/geocoder/index, restarts the container
docker compose -f infra/docker-compose.yml up -d --build geocoder   # :2322 on the host
curl 'localhost:2322/api?q=Köln Hbf&lang=de&debug=1'  # debug=1: score parts per result
pnpm --filter @openwebmap/geocoder test:rust          # unit tests (cargo test in rust:1-slim; the
                                                      # build is kept in Docker volumes: 38 s
                                                      # the first time, 12 s after a change)
```

The test build lives in a volume per checkout (`owm-geocoder-target-<number from the path>`,
~0.4 GB; Cargo decides by file times what to rebuild, so two checkouts must not share one),
the downloaded crates in `owm-cargo-registry`. After deleting a worktree, remove its volume
(the number is the checksum of the path of its `apps/geocoder`):

```bash
docker volume rm "owm-geocoder-target-$(printf %s /path/to/worktree/apps/geocoder | cksum | cut -d' ' -f1)"
```

Changing the ranking: rerun the evaluation and compare with Photon per category (start
Photon with `docker compose -f infra/docker-compose.yml --profile photon up -d photon`, it
listens on :2323). The main checkout keeps only the Photon dumps, not Photon's index
(`data/photon/photon_data`): build it first, in the main checkout, with
`scripts/dev/heavy-lock.sh --profile research -- env PHOTON_HEAP=8g scripts/data/import-photon.sh`:

```bash
node apps/geocoder/eval/gen.ts --dumps data/photon       # query set (~7 min), data/geocoder-eval/
node apps/geocoder/eval/run.ts --queries data/geocoder-eval/queries.jsonl \
  --engine photon=http://localhost:2323 --engine new=http://localhost:2322
node apps/geocoder/eval/run.ts --report data/geocoder-eval/report.json --show-misses address
node apps/geocoder/eval/bench.ts --engine new=http://localhost:2322 --clients 1,8,16
```

The generated set picks its places by importance from the dumps. Well-known places whose
importance is missing there, searched from far away, by their English name, by their abbreviation
("KaDeWe") or with a typo, are a hand-picked set of its own (`apps/geocoder/eval/landmarks.json`,
category `landmark`). The generated set's category `abbreviation` searches places by OSM's
`short_name` and `official_name`:

```bash
node apps/geocoder/eval/landmarks.ts --out data/geocoder-eval/landmarks.jsonl
node apps/geocoder/eval/run.ts --queries data/geocoder-eval/landmarks.jsonl --engine new=http://localhost:2322
```

With an index of many countries, their well-known places must be found from far away, though the
places around the map come before unknown ones abroad: `gen-far.ts` asks a running geocoder for the
best-known towns and sights of some countries and writes queries for them from cities at least 200 km
away ("Lissabon" on a map of Cologne), whole and while typing. The names must stay found with and
without the index of the other countries' places:

```bash
node apps/geocoder/eval/gen-far.ts --url http://localhost:2322 --countries pt,es,it,pl,gr \
  --out data/geocoder-eval/far.jsonl
```

Many districts are called like their biggest town. When the town's street lacks the house number
typed, a village's house with it mustn't come first ("Gartenstraße 17 Tübingen" is no house in
Ammerbuch, Landkreis Tübingen; `town.rs`). The municipality of a village is no such district:
the village's house may come before the town's street ("Rue de Boncelles 84 Seraing", in Ougrée). `gen-other-town.ts`
finds such addresses with a running geocoder (category `missing_number`), and those where the
village's house is meant, by its postcode, the district's whole name or because the town has no such
street (`district_house`). `--bbox` keeps to a region, for comparing the phone's search with the
server's (docs/android.md#offline):

```bash
node apps/geocoder/eval/gen-other-town.ts --url http://localhost:2322 --countries de,it,pl,se \
  --out data/geocoder-eval/other-town.jsonl
node apps/geocoder/eval/run.ts --queries data/geocoder-eval/other-town.jsonl \
  --engine old=http://localhost:2322 --engine new=http://localhost:2325 --by-variant
```

Before expanding the region, sample the local Photon dumps with `zstd` installed.
The sampler reads each configured file once and samples Switzerland and
Liechtenstein separately from their shared dump. Compare both indexes on the
same query file for the existing countries, then sample the expanded region
to check the new countries.

```bash
node apps/geocoder/eval/region.ts --dumps data/photon --per-kind 96 --seed 42
node apps/geocoder/eval/run.ts --queries data/geocoder-eval/region.jsonl \
  --engine live=http://localhost:2322 --engine new=http://localhost:2325 \
  --by-country --out data/geocoder-eval/region-report.json
```

Each country gets up to 96 names, their five-character prefixes where possible,
and up to 96 street addresses inside `TILES_BOXES`. The output shows the actual
sample counts and fails if a country has no usable samples. Alternate queries
in each group use a map location 2 km away. Check recall at 1 and 5 for each
country and category and inspect any losses. Keep the four-country suite above
for its other categories, including reverse lookup. Keep queries and reports
local because they include addresses and coordinates.

A new country's addresses are a row in `engine/crates/owm-search/src/countries.json` (each field is explained
in `countries.rs`): postcode patterns, the languages spoken there beside German, Dutch, English
and French, the order of an address, abbreviations and street words. The order also goes into
`packages/shared/src/addresses.ts` and Android's `core/text/AddressOrder.kt` when it isn't
"street number, postcode city" (a test compares the web's with the table). Rewrite the vectors the
Android port is checked with (`GEOCODER_WRITE_VECTORS=1 cargo test`), then ask for real
addresses of the country's dump, typed the ways people there write them:

```bash
node apps/geocoder/eval/gen-europe.ts --dumps data/photon --files czech-republic,portugal \
  --out data/geocoder-eval/europe.jsonl
node apps/geocoder/eval/run.ts --queries data/geocoder-eval/europe.jsonl \
  --engine old=http://localhost:2322 --engine new=http://localhost:2325 --by-country --by-variant
```

Weights can be tried without rebuilding: `GEOCODER_WEIGHTS="text_idf=0.6,fuzzy=0.5"` in the
container's environment (names in `engine/crates/owm-search/src/weights.rs`).

A geocoder of your own (a test index served next to the stack, on its own port) can answer
the dev web app instead of the gateway's: `OWM_GEOCODER=http://127.0.0.1:2325 pnpm dev:web`
(the Vite proxy sends `/api/search/*` there, without the prefix).

### Shared logic (`engine/`)

What both apps work out the same way is moving into Rust, area by area
([ADR 0025](decisions/0025-shared-logic-in-rust.md)). The web app loads a WebAssembly module per area when it
first needs it (`apps/web/src/engine/core.ts`), the Android app has one native library (`core/engine/Core.kt`). So far:

- **Opening hours** (`engine/crates/owm-core/src/hours`).
- **Alternatives to a route** (`engine/crates/owm-core/src/alternatives.rs`): which spots of the best route to
  exclude when asking the router again, and which answers are a real choice. The apps send the requests (web:
  `directions/alternatives.ts` and `valhalla.ts`; Android: `core/api/Alternatives.kt` and `Router.kt`).
- **What a connection by public transport costs** (`engine/crates/owm-core/src/fares.rs`): the rules and price
  tables of [Fares](data-sources/transit.md#fares-and-every-n-min). The apps hand in the rides, with the country
  each stop stands in and the length of each ride (web: `transit/fares.ts`; Android: `core/api/TransitFares.kt`).

**Navigation is on its way** (`engine/crates/owm-core/src/nav`): where the car is on its route, which turn, stop or traffic
report is due, when to ask for a new route and whether another way is worth taking. The core remembers
the drive between two positions (`owm_keep`, `owm_ask`, `owm_drop`): sending a route of 11,000 points with each
position would take hundreds of times as long as the answer. The apps keep what the platform has: timers, requests, texts, the voice, the
screen. Both have the old rules and the shared ones, for comparing them on the road, until the old ones go:

- Web: open the app with `?rules=shared` and start navigation once (it is remembered; `?rules=old` goes back). `useGuide` (`nav/guide.ts`) asks the shared
  rules, `useOldGuide` (`nav/oldGuide.ts`) has the old ones. `OWM_SHARED_RULES=1` runs the app tests with them.
- Android: Settings → "Shared navigation rules" in a debug build, from the next trip on. `CoreDrive` and `OldDrive` are the two `DriveRules`;
  `SharedNavigationSessionTest` runs every test of `NavigationSessionTest` with the shared ones.

A drive never waits for the shared rules. The web app fetches them when directions open; one that begins before they are
there, or in a browser that can't run them, has the old ones. Should they fail on the way (a panic), the old rules take the drive over
with the stops that are behind; at most a prompt is said twice.

You don't have to install Rust or build anything by hand: Vite, Vitest, Gradle and `core-test.sh` call
`engine/build.sh`, which compiles only after a change of the Rust code and keeps the result in
`~/.cache/openwebmap/engine` for all checkouts. Without `rustup` it runs in Docker (about a minute the first time).
While `pnpm dev:web` runs, saving a Rust file reloads the page.

```bash
engine/build.sh wasm|host|android <folder>   # what the builds call
(cd engine && cargo test)                    # its tests, a few seconds; needs rustup
(cd engine && cargo clippy -p owm-core -p owm-ffi --all-targets -- -D warnings && cargo fmt -p owm-core -p owm-ffi)   # CI's geocoder job checks both
node scripts/data/holidays.ts                # the holiday calendars, after an update of the opening_hours package
```

The rules for code in there: no clock, time zone, language, file, network or random number (the app passes
what is needed and formats the answer), no panic whatever the input, and no Unicode or date library:
each of them is larger than all of the logic. Sine and cosine come from `geo.rs`, not from Rust's library (5 kB of
the download). Watch the size: `web.core`, `web.plan` and `web.nav` in the [budgets](#performance-budgets).

### The kinds of place the search knows

"Spielplatz", "apteka" or "dentist" find places of that kind in both apps through one table: a
kind's OSM tags and its names in 13 languages. `node scripts/data/place-kinds.ts <package folder>` writes it to
`packages/shared/src/place-kinds.json` (web, and any service: `@openwebmap/shared/place-kinds`), to the
Android app's `KindData.kt`, and the words with their tags to the ranking's `kinds.txt` (engine/crates/owm-search); a
test fails when they differ.

- The names are the presets' names and aliases of iD's tagging schema (ISC). The script's head
  says how to get its package.
- Which kinds, our own words for them, and words that must not name one are in
  `scripts/data/place-kinds-list.ts`. That is the file to change.
- `ALSO_TAGGED` there has further tags of a kind that only the ranking counts as one (a stadium mapped as its pitch).
- `RANKING_WORDS` there are words only the ranking knows as a kind ("kirche"): the apps offer nothing for them.
  They may be short, a town's name too ("Burg") or only a part of a kind ("Kapelle"), what the apps' words may not be.
  Leave out a word that mostly means something else there ("Porto", "bar", "Dom").
- `--towns <file>` lists the words that are also a town's name in GeoNames. Put such a word into
  `ALSO_NAMES` (it then counts only in the app's own language: "Strand" in German, not in English) or
  `NEVER_KINDS` (never: "Massa").
- After a change run `intent.test.ts` and Android's `QueryIntentTest`: `intent-cases.json` has the names
  that must stay names.

A kind only finds places that the index has, and that has only places with a name
([gaps](research/2026-12-natural-language-search.md#gaps-and-next-steps)).

### Public transport

`scripts/data/download-transit.sh` fetches the timetables listed in
`scripts/data/transit-feeds.jsonl` for the region's countries, `scripts/data/import-transit.sh` builds MOTIS' data in
`data/transit/build` and swaps it into `data/transit/live` (the `motis` container reads it,
API on `127.0.0.1:8095`, via the gateway at `/api/transit/v6/*`). Re-run both daily
(`scripts/data/refresh-transit.sh` does both, and imports only when a feed changed;
`scripts/data/install-transit-timer.sh` schedules it as a systemd user timer): Dutch delays
need that day's timetable. The import only redoes steps whose inputs changed. MOTIS fetches
the realtime feeds from the transit service (`/internal/gtfs-rt/*`, its container): while
you run `pnpm dev:transit` instead, MOTIS has no realtime (and `pnpm dev:transit` asks the
publishers only with `TRANSIT_RT_FEEDS_FILE=data/transit/live/gtfsrt-feeds.json`). Download,
import and refresh take one lock (`data/transit/.lock`): a manual download or import waits
for the timer's refresh, a refresh skips while another job holds it. A swap restarts only
the containers that run: with `transit` stopped for `pnpm dev:transit` it stays stopped
(and the swap checks MOTIS alone). Restart `pnpm dev:transit` after an import: it reads
the realtime and sharing feed lists only at start. Plans go through the transit service
(`apps/transit`, container `transit` on `127.0.0.1:8096`, or `pnpm dev:transit` after
`docker compose -p openwebmap stop transit`, same port): MOTIS has
no street graph, the transit service computes the walks and shared-vehicle rides with
Valhalla. The Vite dev server sends `/api/transit` through the gateway; `OWM_TRANSIT`
(MOTIS, e.g. `http://127.0.0.1:8095`) and `OWM_TRANSIT_PLAN` (the transit service, e.g.
`http://127.0.0.1:8096`) bypass it.

### Routing graph extras

- **Large builds** — [cache and disk options, measurements and trade-offs](research/2026-12-routing-build-capacity.md).
  `build-routing.sh` builds with [our patched `valhalla_build_tiles`](../scripts/data/valhalla-build/README.md),
  compiled on the first run (~6 min on a runner): it reads its temporary files in map order, so a
  graph much larger than the memory doesn't thrash, and long routes count the wait at customs posts.
  `VALHALLA_BUILD_IMAGE=upstream` builds without it, `VALHALLA_BUILD_RELEASE_OSM=1` frees the OSM
  extract once it is parsed (for disposable machines, not with `update-region.sh`).
  The normal build keeps its 200 MB soft tile cache. `VALHALLA_BUILD_HARD_CACHE=1` evicts
  older tiles on insertion. `VALHALLA_BUILD_STORAGE=btrfs-zstd` compresses temporary files
  and removes loose tiles after validation. Both options apply only to the build.
- **Roads** — `download.sh osm` checks the replication times before merging and tries
  older cached downloads once more. If they still differ, wait for the publisher to
  finish updating the extracts. `download.sh merge` checks without downloading.
  Run `scripts/data/download.sh osm` if `region.inputs` is missing or out of date.
- **Countries (`admins.sqlite`)** — driving side, country access defaults, border crossings.
  Built from `data/osm/admin-boundaries.osm.pbf` (`scripts/data/download.sh boundaries`):
  the boundaries of the merged extract plus complete copies of the country relations in
  `COUNTRY_RELATIONS` (`regions.sh`), fetched from the OSM API (cached 30 days, ~55 MB).
  Geofabrik extracts cut boundary relations at their edge, and Valhalla drops a country
  whose outline doesn't close: the Netherlands' relation (2323309) includes the Caribbean
  islands, so NL roads had no country until 2026-11-20. The builder now requires each
  configured ISO code at level 2. To use the road extract's own borders, set
  [`OSM_BOUNDARY_OVERPASS`](research/2026-12-routing-build-capacity.md#matching-borders-to-roads)
  for both the download and the build.
- **Elevation** — `use_hills` for bike/foot and `elevation_interval` on routes (the
  profiles): the build samples Skadi tiles from the public AWS bucket `elevation-tiles-prod`
  (kept in `data/valhalla-elevation`) and stores the heights in the graph, so the running
  Valhalla needs no elevation tiles (ADR 0017; its `/height` answers `null`). The weather
  card's ground height and the hiking Stages' climb come from the terrain archive
  (`packages/shared/src/terrain`).
  `BUILD_ELEVATION=0 scripts/data/build-routing.sh` builds without.

## Useful things

- `http://localhost:8090/v1/sources` — status of every traffic source. The places service
  (`http://localhost:8091/v1/sources`) and the transit service
  (`http://localhost:8096/api/v1/sources`) have the same for their feeds.
- `http://localhost:8096/api/v6/plan?fromPlace=50.943,6.958&toPlace=51.22,6.794` — a plan
  from the transit service (MOTIS + walks); `http://localhost:8096/health` shows the sharing
  feeds. MOTIS directly: `http://localhost:8095/api/v1/health`, departures
  `/api/v6/stoptimes?center=…`.
- `http://localhost:8096/api/v1/tour-starts?lat=51.7991&lon=10.6156&sac=3` — where a Tour to
  the Brocken can start and end, with hiking times.
- `?simulate=1` in the web app URL — navigation mode drives along the route by itself;
  `?simulate=offroute` leaves the route once to test rerouting.
- Right-click (long-press on touch) on the map — directions from/to here, what's here.
- `TRAFFIC_SOURCES=autobahn pnpm dev:traffic` — only run some sources.
- `TRAFFIC_COUNTRIES=ES,FR pnpm dev:traffic` — the sources of other countries, for a trial graph
  ([which sources run](data-sources/traffic.md#which-sources-run)).
- `TRAFFIC_PORT=18090 TRAFFIC_TAR=off pnpm dev:traffic`, then
  `OWM_TRAFFIC=http://127.0.0.1:18090 pnpm dev:web` — try a traffic service change in the web
  app next to the stack's own service (in a worktree: no lock, nothing written to the router).

## Measuring speed

| question | command |
| --- | --- |
| Is my build faster or slower than main, and where? | `speed` (below), on a busy machine too |
| How smooth is it, how long does the GPU take, what does a real clock say? | [`bench`](#in-real-time-bench), on a quiet machine |
| Frame times in a Firefox engine | `perf` |
| Did a bundle or the map style grow? | [`pnpm budgets`](#performance-budgets) |
| Do people wait longer for search, routes, trips, weather or tiles than before? | [`waits.ts`](#what-do-users-wait-for) |

### Is my build slower?

```bash
pnpm --filter @openwebmap/web speed                      # where this branch left main, against this checkout
pnpm --filter @openwebmap/web speed --only=load          # some of load, jump, zoom, pan, search, click
pnpm --filter @openwebmap/web speed --desktop            # instead of a mid-range phone on a mobile network
pnpm --filter @openwebmap/web speed 2940e2561^1 2940e2561   # two commits, or folders with a build
pnpm --filter @openwebmap/web speed --scenario=.bench/mine.ts   # a flow of your own
```

It builds what isn't built yet, uncommitted changes included, and answers with a verdict per
metric and what is behind it: the time on the main thread, in the workers, on the network and on
timers, the requests that differ, layouts, draw calls, bytes given to the GPU. The printed
verdict counts, not the exit code: `pnpm --filter` turns 1 (B is slower) and 2 (can't tell, or
something failed) both into 1. The backend is the running stack
(`--upstream=https://openwebmap.org` without one). It needs Linux and `python3`, no heavy-lock
slot and no quiet machine.

**How it works** (`apps/web/scripts/speed/`). The app runs in a real Chromium, but nothing is
timed. The page's clock, its network and its processor are simulated: an answer arrives, a timer
is due, a frame is drawn, a key is pressed. After each of these the tool waits until every
thread of the browser sleeps, counts the instructions they ran in the meantime, and moves the
clock by the ms a phone or a desktop needs for that many. The main thread and each worker have a
clock of their own, as they run side by side on a real device. Waiting for a CPU doesn't count
towards that clock. The answers of the backend are recorded for a day, as compressed as the gateway
sends them, and shared by all worktrees, so both builds get the same ones. WebGL calls are counted and not drawn, which saves most of the
CPU time.

**When the app is there** (`load`). "search box" is the first one that can be seen. On a phone that may be
the one the page itself brings along ([ADR 0024](decisions/0024-start-map-in-the-page.md)), which says
nothing about the app. "app started" is the app's own box. Where the start page isn't shown the two
are the same moment.

**Rounds.** One round (Cologne) is enough when nothing is near its limit. Otherwise it goes on in
Amsterdam and Munich, only with the scenarios that are still open: a metric is slower only when
two rounds say so and none says the opposite. It also goes on when the builds load different
things, because what that is worth depends on the place.

**What it keeps.** Builds (6 hours after their last use) and results (2 days) are kept in
`.git/owm-cache`. A result is used again only for the same build, recorded answers, scenario,
device, tool, browser, fonts, kernel and CPU. So after a change only your build is measured
again. `--fresh` measures everything, `--record` asks the backend again.

**Checking repeatability.** Give the same build twice with `--fresh`, for example
`pnpm --filter @openwebmap/web speed apps/web/dist apps/web/dist --fresh --only=load --rounds=3`.
Without `--fresh` identical files skip the run. With it, both sides run as usual. A change that
would count as slower or faster between builds fails this A/A check. The script exits with 2
for a failed or inconclusive check, 0 when the deciding metrics agree. Neither side replaces a
kept result. Use `--json=<file>` to keep the raw rounds.

On a heavily loaded machine the browser can do different work in the two runs. For example,
the HTTP cache ages in real time, so a response can expire before a reload just a few simulated
seconds later. If the check fails, verify an apparent change between builds again when the
machine is quieter.

**A flow of your own** exports a function that gets the session (`simulate.ts`) and names what to
measure. `map` is the map in every expression:

```ts
import { SHARP } from "../apps/web/scripts/speed/scenarios.ts";
import type { Session } from "../apps/web/scripts/speed/simulate.ts";

export default async (s: Session) => {
  await s.open("/#map=13/52.37/4.89");
  await s.until("", SHARP);
  await s.scenario("zoom in", async () => {
    await s.evaluate("void map.zoomTo(15, { duration: 400 })");
    await s.until("map drawn", SHARP);
  });
};
```

**How far it can be trusted** (December 2026, 12 threads, other agents' work running next to it).
The same build in 30 sessions, five for each of three cities on a phone and a desktop. The
largest difference between two of them, and the limit (`speed/verdict.ts`, about 1.6 times
that, over several such series):

| metric | phone: A/A, limit | desktop: A/A, limit |
| --- | ---: | ---: |
| load: search box, app started | 0.3 %, 1 % | 2.8 %, 4.5 % |
| load: map drawn | 1.1 %, 3.5 % | 6.2 %, 8 % |
| load: main thread / workers | 2.2 / 1.0 %, 6 / 3 % | 5.1 / 3.6 %, 7 / 5 % |
| reload: search box, app started | 4.9 %, 8 % | 5.0 %, 8 % |
| reload: map drawn | 1.9 %, 4 % | 3.9 %, 6 % |
| jump: map drawn | 2.6 %, 8 % | 8.9 %, 12 % |
| zoom, pan: map drawn | 10.8, 11.5 %, 16 % | 4.3, 3.2 %, 8, 13 % |
| typing: suggestion | 0.0 %, 1 % | 0.1 %, 1 % |
| result: map there | 7.3 %, 10 % | 6.3 %, 9 % |

Decided as the tool does, none of 16,000 comparisons drawn from these sessions came out as slower,
faster or unclear. (They share the 30 sessions, and the limits were set with such series in view.)
The rows of the search box are from a second series on 2026-12-25, after the start page came. In 8,000
comparisons drawn from that one nothing came out as slower or faster, and 33 as unclear: the workers'
work on a phone's first load now differs by up to 3.5 %, more than its limit. Within their limits,
but closer to them than in the table: that load's map drawn (3.2 %) and main thread (4.4 %), and a
desktop's map drawn (7.7 %).

Slowdowns built into a copy of the app on purpose, compared 1,000 times each
(phone, load and reload):

| what was added | effect | found in |
| --- | --- | ---: |
| 20 kB in the start's bundle | search box +12 ms (1.4 %) | 100 % |
| a script that blocks the start | search box +65 ms | 100 % |
| a request the start waits for | search box +161 ms | 100 % |
| a timer the start waits for | reload: search box +82 ms | 100 % |
| layout again and again while typing | main thread +20 % while typing | 100 % |
| a slower map worker | workers +4.9 % / +4.2 % | 100 % / 88 % |
| ten small requests more | search box +8 ms | "can't tell" |

**What it doesn't see.** Use `bench` for these:

- drawing: shaders, overdraw, the GPU. It only counts draw calls, vertices and uploads.
- frame times and smoothness. CSS animations and transitions are off.
- the service worker (it is blocked) and the browser's own cache behaviour beyond a reload.
- work in the kernel and on threads that are neither the main thread nor a web worker: image
  decoding, the garbage collector's helpers, style and script parsing in the background.
- how fast a real processor gets through the instructions: here each one costs the same. A tight
  loop over arrays looks up to four times slower than it is, code that waits for memory faster.
- when exactly a request left. One of the page's `fetch` counts from the instruction that sent
  it. One from a worker counts from when that worker got its work, one of the HTML parser or an
  `import()` from the start of the task.
- a worker's own timers: they run in real time. The tool knows the one that matters, the first
  tiles' worker telling the page that it is alive, and lets the page's clock do that (`page.ts`).
- a short script that blocks the start of `<head>` (tried: about 50 ms), in `load`. The browser
  asks for the app's files before it runs, so it falls into the wait for the network. It shows in
  `reload`.
- which request goes first. The simulated network shares the bandwidth equally between the
  answers under way, without priorities, so a change to what is loaded first can come out bigger
  or smaller than on a real line. Example: the app starts MapLibre's download itself, behind its
  own files, instead of the page (`parallelDownloads` in `apps/web/vite.config.ts`). `speed` says
  the search box is there 181 ms earlier. On a line really limited to 10 Mbit/s with 150 ms
  round trip (`tc netem`, production's Caddy over HTTP/2, no packet loss) it was about 190 ms, at
  1.6 Mbit/s and in German about 0.9 s.
- the download of a language: `speed` and `bench` open the app in English, the only one that
  needs no file of its own.

The ms are those of the simulated device. They are for comparing builds, not for quoting as what
users see.

### In real time: bench

`pnpm --filter @openwebmap/web bench <url> [<url> …]` measures what a user waits for, in
Chromium on the GPU: the first load (cold and warm: map drawn, long tasks, bytes), panning
and zooming (frame times, time until the view is sharp), a jump to another city,
typing a search (first suggestion, wait after the last key, card, map there) and a click on
a POI (card, photo). It answers in medians per URL and writes the runs to `--out=<file>.json`.

With `--mobile`, pan uses a 200 px touch drag that fits the phone screen. The desktop drag
covers 700 px. The click scenario waits for labels to finish appearing before picking a place.

To compare a single tap on Zoom in with a gesture, use `--only=button,zoom`. Both start
at zoom 13. The button goes up one level. The desktop gesture sends ten wheel notches.
On a phone, two fingers spread from 60 to 300 px apart and hold for 175 ms to stop at
the same zoom on every run. `toSharpMs` includes the gesture and camera animation.
Compare the same gesture across builds.

For a long drive, add `route` to `--only` or run `--only=route`. It chooses “Your location”
in Hamburg for a trip to Munich. `summaryMs` measures from that click to the route summary,
`toSharpMs` through the map drawing the trip, and `routeCalls` counts requests issued for routing and
reports along the route, including cancellations. Keep measuring frame times and requests through
the response from the comparison route and any report lookup it starts. Check `httpErrors` for
rate limits or service failures before comparing results.
Matching reports along a long route can block the page after the summary appears. The trip
uses live traffic, so compare both builds on the same local stack in one run.

Compare builds, not dev servers (a dev build is several times slower), and give two or more
URLs: the runs alternate between them, so a busy machine slows each one alike. Load times
vary by a second from run to run here; trust only a difference that shows in the medians of
6 or more runs.

```bash
# the old build: a second worktree at the commit to compare with, `pnpm build` there
scripts/dev/bench-gateway.sh start --dist ../old/apps/web/dist --port 17790
# this checkout's build, on its own port (its dev port + 2000)
pnpm --filter @openwebmap/web build && scripts/dev/bench-gateway.sh start
pnpm --filter @openwebmap/web bench https://localhost:17790 https://localhost:<port> \
  --runs=6 --rtt=30 --only=load,zoom,jump,search,click --out=.bench/results/mine.json
# a mid-range phone on a mobile network:  --mobile --cpu=4 --rtt=150
scripts/dev/bench-gateway.sh stop --port 17790; scripts/dev/bench-gateway.sh stop
```

`bench-gateway.sh` runs the production Caddyfile (HTTP/2, compression, cache headers) in a
container next to the stack's gateway, with the services of the running stack behind it and
a build of your choice in front: the stack's gateway on :8080 serves the main checkout's
build. The bench trusts its local certificate (Chrome caches nothing and runs no service
worker for an untrusted one). `--rtt` adds latency to every request; the service worker is
off then, as Chrome can't slow down its requests. The URL can be the live site
(`https://openwebmap.org`), its numbers are the ones users see. Results go to
`apps/web/.bench/` (git-ignored).

### On CI: the web-perf job

`.github/workflows/web-perf.yml` (“Web speed”) times a PR's web app against main's and
fails when it is clearly slower. It is advisory, not a required check. It runs when a PR gets
the `perf` label and once more when it gets `ready-to-merge`, if it changes the app (`apps/web`, `packages/shared`, the lockfile;
[why not on all](#ci-runners)), and by hand (Actions → Web speed → Run workflow: a branch
against its merge base with main). A run takes about 15 minutes on one runner. A push
doesn't start it: to time a later commit, take `perf` off and set it again.

How it measures (`scripts/ci/bench-ab.sh`):

- **One runner, both builds.** CI's runners differ by up to 70 % in absolute times (load
  until the map is drawn: 1.7–3.0 s on six runners), so there are no absolute limits. The
  job builds main (the merge commit's first parent) and the PR, and `bench` times them in
  turns, 10 rounds each with the same city and query for both, so a slow moment of the
  runner slows both alike.
- **Recorded backend.** `apps/web/scripts/bench-server.ts` serves both builds the way the
  gateway does (HTTP/2 over TLS, the Brotli copies, the same cache headers, the service
  worker) with 40 ms before every answer as the network's round trip. It answers every
  `/api`, `/tiles` and `/map-assets` request from one cache. A warm-up pass of the same
  bench fills that cache from openwebmap.org. The measured pass then compares the builds
  and not production's load or the internet. 2–3 % of its requests are new and go to
  openwebmap.org. Most of them are tile ranges and search prefixes that depend on when a
  frame or a key came. Whichever build asks first in a round waits for openwebmap.org, and
  the order alternates by round. The job's summary counts them, and
  `server.log` in the artifact lists them. A PR that needs a backend change that isn't
  deployed yet is timed against the deployed backend, as in `web-e2e`.
- **Software rendering.** The runners have no GPU, so the map is drawn by SwiftShader on the
  CPU. The job uses the full map (`bench --full-map`, as the e2e tests do), not the lite map
  the app would pick there. Frame times say little without a GPU: 4–8 frames a second, in
  steps of 16.7 ms, dominated by SwiftShader. So pan and zoom aren't run. The job times
  load (cold and warm: first paint, search box, map drawn, long tasks), a jump to another
  city, search (first suggestion, place card, map there) and a click on a place (its card).
- **Verdict** (`apps/web/scripts/bench-verdict.ts`). Per metric, the rounds are compared in
  pairs. A gated metric is *slower* only when the median of the paired differences is above
  both its limit in percent and its limit in ms, and the PR was slower in enough rounds
  (one-sided sign test, p < 0.05: 9 of 10). The other metrics are shown but never fail
  the job.

The limits come from 12 A/A jobs: main against a second build of main, 10 rounds each,
2026-12-18. The first six also ran pan and zoom. The table shows the largest paired change of
any of the 12 jobs:

| metric | A/A max | limit |
| --- | ---: | ---: |
| load-cold fcp | 6.2 %, 8 ms | 10 % and 25 ms |
| load-cold searchBox | 3.3 %, 7 ms | 10 % and 25 ms |
| load-cold mapDrawn | 5.2 %, 98 ms | 10 % and 150 ms |
| load-cold longTaskMs | 8.0 %, 155 ms | 15 % and 200 ms |
| load-warm fcp | 11.1 %, 12 ms | 10 % and 25 ms |
| load-warm searchBox | 2.8 %, 4 ms | 10 % and 25 ms |
| load-warm mapDrawn | 2.1 %, 33 ms | 10 % and 150 ms |
| load-warm longTaskMs | 3.6 %, 64 ms | 10 % and 200 ms |
| jump toSharpMs | 14.1 %, 263 ms | 20 % and 300 ms |
| search firstSuggestMs | 7.7 %, 13 ms | 15 % and 30 ms |
| search cardMs | 1.7 %, 0 ms | 25 % and 30 ms |
| search mapThereMs | 2.8 %, 56 ms | 10 % and 150 ms |
| click placeCardMs | 34.3 %, 7 ms | 25 % and 30 ms |

None of the A/A jobs called a metric slower. Most paired changes stay within a few percent.
The large relative ones are short times (the place card) or noisy ones (the jump), and those
were never slower in most rounds.

In the proof run (PR #414), a 250 ms block at the app's start failed all three jobs. In
every job the search box (cold and warm) was about 250 ms slower in 10 of 10 rounds. Long
tasks and the drawn map were slower in most jobs too. A change well below the limits passes
unnoticed, for example 50 ms more on a 2 s load.

The job's summary shows the table for main and the PR. The artifact `web-perf-<n>` holds the
raw rounds of both passes (`warmup.json`, `measured.json`), the logs, the backend cache's
counts and the requests that went to openwebmap.org (`server.log`).

To measure the noise again, for example after a change to `bench`, run the workflow by hand
with `aa` checked and `repeats` set to `[1,2,3,4,5,6]`. Download the `web-perf-*` artifacts
and run `node apps/web/scripts/bench-compare.ts web-perf-*/measured.json`. It prints the
table above for those runs.

Locally the same script compares two builds on a quiet machine:
`scripts/ci/bench-ab.sh <dist A> <dist B> <out folder>`. Its timings on a busy machine say
nothing.

### Experiments on GitHub's runners

A trial workflow on a branch of its own (a data build, a load test, a benchmark) runs on the same 20
places as the pull requests' checks, and GitHub starts jobs in the order they came. On 2026-12-23 and
12-24 such trials took two thirds of all runner minutes, and in the afternoon the checks waited up to 35 minutes
for them. So all experiments share a few slots: 5 by day, 12 from 23:00 to 7:00 (Berlin). A job without a
free slot waits, without a runner and without being cancelled. Each trial workflow asks for its slots first:

```yaml
permissions: { contents: read, actions: read }
jobs:
  slots:
    uses: JannikHerter/openwebmap/.github/workflows/experiment-slots.yml@main
    with: { jobs: 3, minutes: 40 }   # how many jobs take a slot, and what the longest takes, roughly
  build:                             # one job
    needs: slots
    concurrency: { group: "${{ fromJSON(needs.slots.outputs.slots)[0] }}", queue: max }
    runs-on: ubuntu-latest
    timeout-minutes: 60
  measure:                           # two at once: the matrix' jobs take the slots after it
    needs: [slots, build]
    strategy: { matrix: { index: [1, 2] } }
    concurrency: { group: "${{ fromJSON(needs.slots.outputs.slots)[matrix.index] }}", queue: max }
```

- **Every job takes a slot**, except ones that take less than a minute. Jobs that wait for each other can
  share one: use the same index.
- **`minutes`** decides which slot is free first, and who may start at night. Jobs of up to 20 minutes
  have a slot that longer ones don't get. Always set `timeout-minutes` too: a hung job holds its slot.
- **Let a run fail early**: check inputs, disk space and downloads before the hours of work. On each of
  those two days ~1,450 minutes went into runs that failed or were cancelled.
- **Long ones at night**: a run of several hours started after 23:00 holds up nobody. One that was
  started before and still waits keeps its day slot: cancel it and start it again.
- A new workflow that isn't an experiment goes into the list in `scripts/ci/experiment-slots.test.ts`.

### Serving load test

Can one machine serve this data? The "Serving load test" workflow (`serving-load-test.yml`, by hand
only) starts the whole stack on a runner with the limits of `infra/compose.16gb.yml`, on data that
other workflow runs left as artifacts, and sends routes, public transport plans, departures,
searches, map tiles and the traffic service's road matching at the same time. Run it before the
region grows, before a memory limit changes, or with a changed MOTIS image:

```bash
gh workflow run serving-load-test.yml -f countries="de nl be lu at ch li" \
  -f routing=<run id>/<artifact> -f timetable=<run id>/<artifact> -f search=<run id>/<artifact>
```

- **Which artifacts:** a folder with the graph (its lower bounds too, if it has them), the search index or
  MOTIS' data, or the "Region data" workflow's `part-routing` and `part-search`.
- **Timetables stay in an artifact for a day at most** (`retention-days: 1`), and the feeds they are
  built from never go into one: anybody with a GitHub account can download a public repository's artifacts, and
  not every publisher allows passing the data on. So build the timetable shortly before the test, with a trial
  workflow that runs `scripts/data/download-transit.sh` and `import-transit.sh build`. Graphs and search
  indexes come from OpenStreetMap and may stay longer.
- **What it sends** (`scripts/bench/stack/requests.ts`): first every request once with nothing in the
  page cache (cold) and again (warm), then arrivals at 1, 5 and 10 times production's busiest
  minute, whether or not the earlier ones are answered. The requests are drawn from a seed.
- **Comparing with today's data:** `before="<graph> <timetable> <index>"` (artifacts as above) measures
  those first, on the same machine and with the same requests, and the summary puts both next to each
  other. Don't compare two runs: GitHub's runners have different CPUs. With the same data
  and requests at 10×, some p95 were five times as high on an older one. To try other limits or another MOTIS on the requests
  of an earlier run, pass `requests=<run id>/load-test` and the same `countries`.
- **What it reports** (the run's summary and its artifact `load-test`): p50, p95 and p99 per kind,
  failed requests, and per container its memory, major faults, disk reads, how often it was held at
  its limit and whether it was killed. A service that doesn't start is reported, and the others are
  measured without it.
- **What it leaves out:** no public feed is asked, so there are no live speeds, realtime or shared
  vehicles. The memory those take in the Node services is held by a process that does nothing. The
  map file holds random bytes.
- **A runner isn't the serve host:** the same 16 GB, but 4 vCPU instead of 8, shared with the load
  generator, and another disk (the report has its speed). What the services hold in memory
  carries over; latencies say something only next to `before`'s.

First results, and why the rates are what they are:
[research/2026-12-europe-one-box.md](research/2026-12-europe-one-box.md).

### What do users wait for

`scripts/bench/waits.ts` asks what the apps ask, one question at a time, and says how long each answer takes:
letters typed, addresses with and without a mistake, places, categories, routes of all lengths, trips
and "Later" pages, departure boards, weather, air, charging, fuel, traffic and map tiles. The questions are
always the same (`waits-questions.ts`: about 700 for all of Europe, 570 for the seven countries of a small
setup), so two runs can be compared. Run it before and after the region grows, the server moves or a
service gets new code.

```bash
# the live site, about 25 min: before and after a change, then side by side
node scripts/bench/waits.ts --to live=https://openwebmap.org --out data/bench/before.json
node scripts/bench/waits.ts --to live=https://openwebmap.org --out data/bench/after.json
node scripts/bench/waits.ts --compare data/bench/before.json --compare data/bench/after.json

# old and new code on the same data: containers of your own from CI's images, asked in turns
node scripts/bench/waits.ts --region seven --rounds 8 --fastest --only search,route \
  --to old=search=http://localhost:23601,route=http://localhost:23701 \
  --to new=search=http://localhost:23604,route=http://localhost:23704
```

- **The live site has real users.** The script asks one thing at a time with pauses, and doesn't start or
  go on while the timetables arrive (05:30 to 08:30). Don't run two at once. A deploy during a run spoils it:
  agree on a time first.
- **Reading the table:** a question's time is the middle of its rounds without the first, a row has the middle and the
  slowest 5 % of its questions (the slowest one if there are fewer than 20), and the middle of the first rounds in brackets.
  `scatter` says how far two rounds of the same question lie apart: a smaller difference says nothing.
- **Failed answers are only counted, not timed.** With failures, don't trust a faster time: the slowest questions may be missing.
  "Refused" are 429 answers of the [limits per client](hosting.md#limits-per-client). The whole set with its pauses stays below a
  tenth of what one address may ask for routes, and far below it for searches and tiles. Two runs from one address share the limits.
- **On a busy machine** use `--fastest` and 8 rounds or more: other work makes an answer slower, never faster. It
  hides what a cache does, so look at the middle too when a service remembers its last answers.
- **Neither round is surely "from memory" on the server:** the search index and the routing graph are much bigger than its
  memory, so what was asked in between decides. Look at the first round and the slowest 5 % too, and compare runs that
  started the same way (not one right after a deploy).
- **A search row is one request.** For each letter the web app asks up to five at once and waits up to 1.2 s for the
  others, so people wait at least as long as the row says.
- `--only` takes services (`search,route,transit,places,traffic,tiles`) or one row's name
  (`--only "car, over 900 km"`), several times if needed.
- **Copy the server's settings** to a container you compare: `thor.lower_bounds` in `valhalla.json` makes routes without
  an alternative 2 to 3 times faster, and without it the files are ignored silently.

Results and what they were compared with: [research/2026-12-europe-speed.md](research/2026-12-europe-speed.md).

### Performance budgets

CI's `budgets` job guards what can be counted instead of timed: the same commit gives the
same numbers on every machine, so it doesn't flake on a busy runner. Each metric has a budget
in `scripts/ci/perf-budgets.json`, and the job fails when one is more than its budget plus the
tolerance (2 % of the budget unless the metric sets its own; 0 for counts that should only
change on purpose). Its log and the run's summary list every metric with its value, its
budget and the change against main's commit the PR builds on (or the nearest one before it
that has numbers).

The hashes in file names (`main-fZe_qIwK.js`) change with nearly every build, and a file that names
others then compresses to another size (the page: up to 300 bytes). So the job gives each file a
hash made from its name before it compresses (`fixedHashes` in `apps/web/scripts/size-metrics.ts`):
its sizes are a few hundred bytes off what the gateway sends, but change only with the content.

| metric | what |
|---|---|
| `web.initial.page` | the page itself, with the start map in it: its data, its code and both themes' style. Every byte here comes before the first picture |
| `web.initial.js`, `web.initial.css` | what the app's page loads before anything else (its scripts, preloads and stylesheets, MapLibre and its worker included), in Brotli as the gateway sends it |
| `web.initial.files` | the number of those files: requests before the map can start |
| `web.app.total` | all the app's files: every view, the languages every text needs, the sprite (the service worker keeps them all once an area is saved for offline use). The languages that may miss texts aren't in it: a device keeps only those it uses (docs/i18n.md#languages-that-may-miss-texts) |
| `web.embed.initial` | the embedded map's page (`embed.html`), which should load none of the app's UI |
| `map.style.bytes`, `map.style.android.bytes` | the style MapLibre parses and compiles in every worker, the web map's and the Android app's (docs/map-style.md) |
| `map.style.layers`, `map.style.layers.all` | the style's layers, by default and with every map layer switched on |
| `android.apk.debug` | the debug APK of the `android` job (not minified: a new library or asset shows, R8's savings don't). Left out on a pull request that doesn't change the app |

The first load is an English visitor's: in another language the app also waits for that
language's dictionary (about 11 kB more), which grows in step with the English texts.

The job builds nothing itself: it measures the web build of the `check` job and the APK size
of the `android` job, so it ends shortly after `android`. Main's numbers come from the cache,
saved by each CI run on main; without them the column shows –.

To see the web metrics here (seconds, no browser):

```bash
pnpm --filter @openwebmap/web build && pnpm budgets
```

When a metric is over its budget, first look for what grew (`vite build` prints every
chunk): a library imported eagerly that a view could load on first use, a layer that could
share another's.

For `web.initial.js`, look for whole files before you make a view lazy. The build moves files
between chunks, not functions: a file that `App.tsx` reaches through its static imports is in the
first download completely, also the parts only a lazy view calls. One small helper imported from a
view's file brings the view along. Give the helper a file of its own (`directions/trace.ts`,
`charging/sources.ts`): that costs no request, and nothing loads later than before.

If the growth is worth it, raise the budget in `perf-budgets.json` in a commit
of its own and give the reason in the PR, so the review sees the trade. A budget far above its
value guards little: the job says when a value is 10 % or more below, lower the budget then.
A new metric needs a budget too, or the job fails.

Left out, because they can't be counted the same on every run: requests per action in the
browser (a search, a route; debouncing, cancellations and camera animations decide them, and
the e2e job's backend is production's, whose data change), the tiles for a fixed view
(MapLibre picks them from the viewport and the sources; a new source shows in the style's
size), and work per query of the services (where it fits, a unit test counts it already, as
`apps/transit/test/gbfs-store.test.ts` does for the candidates a query looks at). Times are
the bench's, above.

## Dependencies and security

### Pinned actions

Every action in `.github/workflows` is named by commit, with its version behind it:
`uses: actions/checkout@3d3c42e… # v7.0.1`. A tag like `v7` can be moved: whoever takes over an action's
repository could run their code in ours, and some of our workflows may push to main or publish images. For a
new action: `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`. Dependabot moves commit and comment together.
`scripts/ci/pinned-actions.test.ts` fails (CI's `check` job) when one isn't.

### Dependency updates

Dependabot opens **one pull request a week** (Mondays, `.github/dependabot.yml`) with all updates for npm,
Cargo, Gradle, Docker images and actions that are at least a week old (images on ghcr.io, which gives no dates, at
once). One, because each costs a full CI run.

- It mostly changes workflows too, and then can't take the [merge train](#merge-train). Set `ready-to-merge`, which starts
  the UI tests and the trial builds, and merge it by hand when those have passed as well: the required checks alone
  don't show whether a new MapLibre or React works.
- If one update breaks it, comment `@dependabot ignore <name> major version` (or fix the code on its branch). The
  others stay.
- **Left out on purpose** are those that need more than a new number, each with its reason in that file: Valhalla,
  MOTIS, tantivy, our MapLibre and its OkHttp, `valhalla-mobile`, setup-gradle v6, and new major versions of base images.
- The images' bases (`node:24-slim`, `caddy:2.11`) aren't pinned: each build on main takes the newest, patched one.

### Security scan

`security-scan.yml` runs on Mondays, not on pull requests, because new holes turn up without a change of ours and
[runners are scarce](#ci-runners). A finding makes the run fail, and GitHub sends a mail. The same here (needs Docker, `jq` and `gh`):

```bash
scripts/ci/security-scan/scan.sh workflows   # zizmor: floating tags, unsafe triggers, script injection
scripts/ci/security-scan/scan.sh scripts     # ShellCheck, from its level "warning" up
scripts/ci/security-scan/scan.sh images      # Trivy: known holes in the newest images of main, and in MOTIS
```

- **Images** fail only for a *critical* hole that a newer version of the package closes. The run's summary lists the
  high ones too: nearly all wait for the next build of a base image, so rebuild (any merge does) and deploy.
  The server runs what was [deployed](hosting.md#deploying) last: a fix on main doesn't help it until then.
- **A false alarm** gets a comment with the reason at its place: `# zizmor: ignore[<rule>] …`,
  `# shellcheck disable=SC… # …`.
- `pipe | grep -q` is a real mistake with `pipefail`: grep stops reading at the first match, the program before it dies
  of the closed pipe, and the match counts as a failure. Write `| grep … >/dev/null`, or `grep -q … <<<"$text"`.

## Tests

```bash
pnpm test                  # unit tests (Vitest)
pnpm check                 # lint + typecheck + tests (what CI runs)
pnpm --filter @openwebmap/web test:e2e        # e2e against the dev server (desktop + mobile)
pnpm --filter @openwebmap/web build && pnpm --filter @openwebmap/web test:e2e:prod   # built app via :8080
```

In a git worktree the dev server runs on a port of its own (15200–15999, from the checkout's
path; `pnpm --filter @openwebmap/web dev-url` prints it, `OWM_WEB_PORT` sets it), so dev
servers and e2e runs of several worktrees don't mix (`vite preview`: 4173, in a worktree the
path's dev port + 1000, even with `OWM_WEB_PORT`; `vite preview --port` sets it). `test:e2e` refuses a dev server that
serves another checkout. `test:e2e:prod` goes through the gateway, which serves the
web app built into its image ([The Docker stack](#the-docker-stack): main's), or the
`apps/web/dist` of the checkout that ran `pnpm infra:up`: from a worktree it tests that
build, not the worktree's.

To run the production-only tests on this checkout, as in CI, use the following commands.
Playwright starts and stops Vite preview on the checkout's own port. Only the backend
requests go to the gateway. Omit `OWM_GATEWAY` to use the local stack.

```bash
pnpm --filter @openwebmap/web build
OWM_GATEWAY=https://openwebmap.org OWM_E2E_PREVIEW=1 OWM_E2E_WORKERS=1 pnpm --filter @openwebmap/web test:e2e --grep @production
```

Parser tests use trimmed real feed samples in `apps/traffic/test/fixtures/`. When a feed
changes format, refresh the fixture and fix the parser.

### Replaying a closure, missed train, import or drive

From a prepared worktree, including after a reboot, run:

```bash
CONTAINER_ENGINE=podman scripts/dev/replay.sh
```

With Docker, omit the variable and check that its daemon is running. On a new machine run
`scripts/dev/setup-worktree.sh` in the worktree, set up [the Android SDK and JDK
21](android.md#building-and-running) and cache the image from the first `ARG BASE` of
`infra/valhalla/Dockerfile` (e.g. `podman pull ghcr.io/valhalla/valhalla-scripted:3.9.3`).
The [core runner](android.md#core-tests-without-gradle) uses Gradle's cached dependencies.
Run the Android group first to populate those if needed. No shared stack, running app, phone
or downloaded map is used. Use only synthetic inputs or permitted fixtures, never someone's
tracks or export. The four groups can also run separately, for example
`scripts/dev/replay.sh web`.

| Group | What to look for |
|---|---|
| `traffic` | On a six-node graph built for this run, Valhalla takes Bridge east, then Bypass, then Bridge again. Westbound and without current speeds the route never changes. |
| `web` | Vitest runs the transit service's change tests and the web app. Follow the open trip through three refreshes, use the actual import controls, drive off course, and return from nearby results with card Back and browser Back. The nearby tests also keep or clear filters and search a new map area. |
| `core` | Kotlin replays the same train updates and a drive past a stop, checks speech and new waypoints, and runs the importer cases. |
| `android` | Robolectric runs the picker and navigation flows, parking reminders and offline store. A delayed alarm fires while stopped. After a partial download, metered Wi-Fi blocks the retry and unmetered Wi-Fi resumes at byte three. |

**What changes during each replay**

- The traffic unit tests already check parsing, matching, expiry and archive slots. The
  separate [route check](../apps/traffic/scripts/replay-closure.ts) gives the Autobahn poller
  a scheduled closure, advances its clock through the start and end, and lets the real
  matcher and writer change one directed edge. A single router reads that private archive
  throughout. The only mount is a fresh directory, removed with the container at the end.
  No feed is contacted. A live check still needs [a current event and the deployed
  graph](data-sources/traffic.md#verifying).
- The existing Köln plan and individual delay cases supply the timetable and trip ids.
  [The updates](../apps/android/app/src/test/resources/fixtures/transit/updates.json) are
  synthetic, Germany, 20 November 2026. At 17:40 UTC the change has two minutes to spare.
  At 17:41 RB 48 is six minutes late, at 17:42 it is cancelled, at 17:43 it is on time
  again. The service computes the change and recommendation. The clients refresh that same
  connection and its timestamp. The gateway sends `/v6/trip` directly to MOTIS, whose replies
  are simulated here. Checking publisher freshness, GTFS-RT matching and the region's
  current timetable still needs the feeds and MOTIS.
- Both apps already read GPX and ZIP files in parser tests. The UI tests choose North from
  Settings and South from Trip tools, with no waypoints to save. A Takeout ZIP is cancelled,
  reopened and imported once despite duplicate rows. Web also runs out of storage before a
  successful retry. The tests supply a File to the web input and a document result to the
  Android activity. Neither client registers a GPX file-open or file-share target here.
  The native picker, Android providers and Safari's stream and file handling need separate
  checks on those systems.
- Existing GPS and overview tests cover lost signal, background time and re-centring.
  Both clients now take the same three off-route fixes and recorded route change in overview.
  In a second drive a GPS gap after a stop must leave the stop out of the reroute and the
  spoken arrival must occur only once. The Android activity also stops and resumes while
  guidance continues. The harnesses check camera state and speech requests. Real satellite
  reception, rendered frames, audible speech, alarm delivery under vendor power management
  and a radio handoff still need hardware.

### Web tests

Three kinds, the cheapest that can show the bug:

| Kind | Runs | For |
|---|---|---|
| Unit test, `src/**/*.test.ts` | ms | one function |
| App test, `src/**/*.app.test.ts` | ~0.1 s, in `pnpm check` | what the app asks its services, what it makes of the answers, what it says, the URL, history, saved data, focus, GPS, speech, the data and layers it gives the map |
| E2e test, `e2e/*.e2e.ts` | 2–10 s per layout, on CI's runners | layout (sizes, what covers what), what the map draws and a real tap hits, touch gestures, workers, the service worker, the production build, and one journey per service that it still answers as the app expects |

**App tests** render the real `<App>` in [happy-dom](https://github.com/capricorn86/happy-dom), with
MapLibre, the services and the GPS replaced (`src/test/app.tsx`):

```ts
// @vitest-environment page
const { $, asked, device } = await openApp("/?place=…", { mobile: true, routes: { "/api/places/v1/fuel": answer } });
await click(button("Directions"));
await waitFor(() => expect($(".route-summary")).not.toBeNull());
```

A request without an answer in `routes` gets a 503, except the few with an empty answer in `NOTHING`
(`src/test/app.tsx`): search, the served region and the map's live traffic. Hold an answer back with
`later()`, move time with `openApp(…, { now })` and `tick(ms)`, the device with `device.move()`.
`src/test/drive.ts` has a recorded drive, `app.map` is the stub map: `map.data(source)`, `map.features`
for what a tap finds, `map.pointer("click", …)`. CSS isn't loaded and nothing has a real size. To check
that something does *not* happen, first wait for proof that the app got that far. `OWM_TEST_WAIT=1500`
makes a wait that can't succeed fail sooner while you write one.

**Test files share processes** (`isolate: false`): a full run costs half of one process per file.
`apps/web/scripts/vitest-setup.ts` has each file start from scratch all the same: fresh modules, a
page and a React of its own, and globals, prototypes, `process.env`, listeners and timers as they
were before the first file, also after a file whose test hung or timed out. A change that can't be
undone fails the file that made it. Only what other libraries in `node_modules` remember is shared.
If a test fails in a full run but not alone, try `--isolate`, which gives each file a process: when
that helps, a library keeps something (add it to `server.deps.inline` in `vite.config.ts`). The
environment is `page`, not `happy-dom`: with that one Vitest makes a single page per worker.

**When an e2e test is justified.** Say in the pull request what only a browser can show. First look
for a journey that opens the same view and add the check there: most of a test's time is loading the
app. Until 2026-12-22 the suite had 314 tests, 521 with the phone's copies and ~50 minutes of runners
for each run. Most checked requests and texts, and nearly all of the failures in 58 runs were
slow answers of real services or a changed button name. Those tests are app tests now, and the
suite has 52. A branch that adds to a spec that is gone: port the test to an app test when you merge main.

The e2e tests run in both layouts, desktop and phone, except those tagged `@desktop` or `@phone`
(`test("…", { tag: "@desktop" }, async …)`). Leave a test untagged only when it is about where
something is in both layouts. Tag one about the phone alone, don't `test.skip(!isMobile, …)` it:
that starts a browser for the desktop layout only to skip there.

The e2e tests import `test` and `expect` from `apps/web/e2e/fixtures.ts`, not from
`@playwright/test`. After each `page.goto()`/`reload()` it waits until the dev build has
loaded all of its lazily loaded code, so an assertion's 5 s only wait for the app, however
busy the machine is. In the test bundle (the default on Linux), where a view is a file or two, it
waits for MapLibre, and once per test process for all views, so that one that can't be loaded
fails. Wait for a condition, never for time: `mapIdle(page)` before reading or clicking the map, `waitForResponse`, a count of events. A failure the environment caused is
tagged `environment` in the report: Chrome aborted requests with `ERR_NETWORK_CHANGED` (only
outside a network of its own, below), or a service's rate limit answered 429.

All tests of all worktrees are one client to the services: the Docker host's address,
through the gateway. A test got a 429 when the tests before it, or a full run in the other
slot, had used up a per-client limit. So on a development machine, put
`RATE_LIMIT_PRIVATE_CLIENTS=0` in `infra/.env` (and in `.env` for `pnpm dev:traffic` and the
other services run on the host): then the traffic, places and transit services and the `limits` container don't
rate-limit clients on the local or private network. Never on a server, where that can be
every visitor (docs/hosting.md). Still limited: live shares, notes and reviews, which no e2e
test sends. Compose reads these settings only from `infra/.env`, not from the repo `.env`;
recreate the containers afterwards with the `-f` files the stack runs with
([The Docker stack](#the-docker-stack)).

### The map in the e2e tests

**A test sees an empty map unless it is tagged `@draws`.** CI's runners have no GPU, so Chrome
draws on the CPU, and that was over half of the suite's cost: 36 desktop tests took 105 s and
418 CPU seconds with it, 44 s and 159 without (2 workers on 4 cores, 2026-12-22). No test CI runs
looked at the picture. They ask MapLibre (`queryRenderedFeatures`, `project`, `mapIdle`), and it knows
what it placed where without WebGL, from which it never reads anything back. So
`e2e/fixtures.ts` (`undrawn`) turns MapLibre's WebGL calls into empty functions. Tiles, labels
and their collisions, clicks, events and thrown errors are real.

- **What the map looks like** is checked in `e2e/drawing.e2e.ts`: one check for each kind of layer
  (water, roads, buildings, labels, aerial photos, dots, relief, 3D buildings, globe, route and
  traffic, the embed) counts the pixels that change when it is hidden, and one compares the
  water's colour on the screen with the palette's. Add a check there when a feature brings a new kind of layer or
  a new way to draw one, not for every layer.
- **Tag a test `@draws`** when it takes a screenshot or reads the canvas (`toDataURL`, the
  printed route), and let it check the pixels: without the tag it would get an empty
  picture and could still pass. Such a test costs CI several times as much as another.
- **Screenshots and traces** of the other tests show an empty map. `OWM_E2E_DRAW=1` draws it in
  every test, for a look at a failure here.
- The 360° street photos (WebGL 1) are always drawn.
- **The map has one worker** in a test without `@draws` or `@workers`: the page sees a machine with
  two cores (`oneMapWorker`), where the app itself takes one instead of up to four. Each worker
  compiles MapLibre and the style again, a fifth of a test's CPU work. What a worker does is the
  same code. A bug that needs several (one of them doesn't get a message) only shows in the
  tests with those tags: tag a test about what is spread over the workers `@workers`.
- Main draws no more than a pull request: with the map's canvas hidden or its layers transparent,
  the other tests passed with drawing too (2026-12-22). They would only notice a shader that
  doesn't compile, which `drawing.e2e.ts` does for each kind of layer.

### What makes an e2e test expensive

Loading the app once more: most of a test's CPU work is V8 compiling and MapLibre's worker
preparing tiles. Beyond that, two mistakes that no failure shows:

- **`page.evaluate(() => map.stop())` returns the map**, as most of MapLibre's methods do, and
  Playwright serializes all of it. Two such lines cost a third of `layers.e2e.ts`. Use braces
  (`() => { map.stop(); }`) or `jumpTo` from the fixtures.
- **`page.route(url => …, …)` with a function** sends every request of the page through the test
  process, each script and map tile. A string or an expression is matched before that.

What this section and the one above saved, in billions (G) of user instructions of the whole
process tree (2026-12-23, `OWM_E2E_WORKERS=1`, openwebmap.org as the gateway). They depend far
less on the machine's load and heat than seconds do, but a page on a quiet machine draws more
frames: compare two versions in turns.

| Job | Before | After | |
| --- | --- | --- | --- |
| `smoke` | 240 G | 144 G | 1.7 × |
| `routing -g "a route from a shared place"` | 72 G | 53 G | 1.4 × |
| `features -g "short landscape screens"` | 64 G | 44 G | 1.4 × |
| `layers` | 362 G | 178 G | 2.0 × |
| `transit` | 73 G | 42 G | 1.8 × |

Medians of five runs each. Left out: V8 without its optimizing compiler (0 to 6 % less) and
Node's compile cache (1 G). Not tried: keeping the page from one test to the next, since tests
could then affect each other.

### E2e and Docker

Chrome aborts every request still waiting for a connection, with `net::ERR_NETWORK_CHANGED`,
when any interface of the machine gains or loses an address. Chrome has no switch for it. On
a machine where other worktrees use Docker, that happens all the time:

- a container that runs for more than a moment, at its start and at its end: its veth gets an
  IPv6 link-local address (`fe80::…`) and loses it again (one that exits at once doesn't);
- `docker network create` and `docker network rm` (a bridge's address).

Only the requests queued behind Chrome's six connections per host fail, so the dev server,
which serves the app as hundreds of modules, was hit hardest: a dropped module that
`src/main.tsx` imports left the page on its boot screen, a dropped view never appeared.
`e2e/fixtures.ts` used to load the page again when that happened.

So `test:e2e` and `test:e2e:prod` run Playwright, its test server and Chrome in a network
namespace of their own (`scripts/dev/own-network.sh`: `unshare`, connected by `pasta`).
Inside, the network is a copy taken at the start, which nothing on the host changes. The
host's TCP ports listening on 127.0.0.1 are forwarded in (the gateway on :8080, a dev server
that runs already: Vite listens there), and the internet works through pasta. Ports that open
inside aren't forwarded out. Without pasta or
unprivileged user namespaces the script says so and runs the tests on the machine's network.
On Fedora it needs util-linux 2.42 (`getino`): the SELinux policy denies pasta watching for the
end of the tests, so the script does that and stops pasta itself.
CI needs none: nothing there starts containers during a run. `OWM_OWN_NETWORK=0` turns it off.
A plain `playwright test` doesn't go through it; the tests warn then.

Measured on 2026-12-18 (`smoke` and `keyboard`, desktop, one worker, while a loop started and
stopped a container every ~5 s):

| Run | Requests aborted | Tests failed |
|---|---|---|
| dev server, the fixture reloading pages (before) | 60, in 5 tests | 0 (5 tests needed a reload) |
| dev server, no reload, machine's network | 48, in 2 tests | 2 |
| dev server, own network | 0 | 0 |
| test bundle, own network | 0 | 0 |

The test bundle (the default on Linux) makes far fewer requests at once: on the machine's
network it lost none in that run, but a lazy chunk or a tile could still be dropped. A page
that kept 40 requests in flight lost 34 of them at each container start or stop on the
machine's network, and none of 1195 in a minute in its own. The whole suite (desktop and
mobile, 221 containers during the run) had no request dropped in its own network.

The namespace's interface has no IPv6: its link-local address would appear a moment after
the tests started, and Chrome would drop their first requests for it.

## Troubleshooting

- **No routes / 502 on `/api/route`**: Valhalla is still building. `pnpm infra:logs`.
- **Live traffic not applied**: `/v1/sources` shows `liveTrafficError`; usually
  `traffic.tar` is missing (Valhalla built without `traffic_name`) or not writable.
- **Matches look wrong after a data update**: the cache is cleared automatically when the
  graph build changes; if in doubt, delete `data/traffic/match-cache.sqlite`.
- **Docker Compose missing**: install the `docker-compose` package or the Compose plugin.
- **The dev server seems to serve old code**: check what it serves, e.g.
  `curl -s localhost:<port>/src/search/PlaceInput.tsx | grep <something you added>`. A
  running Vite (8.3) picks up edits, files replaced by a rename, new files and folders and new
  imports, also of a file created after the import (tried 2026-12-09, after a report that
  turned out to have other causes); the inotify limits weren't near full with ~25 worktrees
  open (`max_user_watches` 524288, ~7000 in use). What looked like stale code there:
  - the tests ran against another server: `OWM_BASE_URL` skips the check that the server
    serves this checkout (a port you picked may now belong to another worktree's Vite). The
    dev-build tests ask the server itself whether it serves the dev build (`devBuild` in
    `e2e/fixtures.ts`). For a second dev server of your own (e.g. other backends), set the
    same `OWM_WEB_PORT` for `pnpm dev:web` and `test:e2e` instead.
  - two Playwright runs at once in one checkout: both write `data/test-results/` locally
    (`apps/web/test-results/` on CI), which
    each run empties when it starts, so the error context you read may be the other run's.
  - the servers differed in more than age (one sent `/api/search` to a geocoder of its own),
    or the code changed between the failing and the passing run.

  After installing or upgrading a dependency, restart Vite (`pnpm dev:web --force` rebuilds its
  pre-bundled dependencies in `apps/web/node_modules/.vite`, which is per checkout).
- **The Bash tool of a coding agent dies with exit 144 after `pkill -f <pattern>`**: the
  pattern also matches the agent's own shell command. Kill by PID from `pgrep` in a separate
  call, or write the pattern so it can't match itself (`shoot-af[t]er`).
