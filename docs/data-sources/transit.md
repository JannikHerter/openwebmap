# Public transport data sources

Public transport directions and departures come from a self-hosted
[MOTIS 2](https://github.com/motis-project/motis) (MIT, see
[ADR 0007](../decisions/0007-motis-for-public-transport.md)) that imports **GTFS** timetables
and applies **GTFS-RT** realtime feeds (fetched for it by the transit service, see
[Realtime](#realtime)). Only feeds that need **no registration, API key or signed
licence agreement** are used; the list is `scripts/data/transit-feeds.jsonl` ([Feeds](#feeds)), based on
[Transitous' feed configs](https://github.com/public-transport/transitous/tree/main/feeds).

```bash
scripts/data/download-transit.sh      # GTFS zips → data/transit/feeds (If-Modified-Since)
scripts/data/import-transit.sh        # MOTIS import → data/transit/build, swap to live
docker compose -p openwebmap -f infra/docker-compose.yml up -d motis transit
scripts/data/install-transit-timer.sh # both daily (refresh-transit.sh), as a systemd user timer
```

Plans go through the **transit service** (`apps/transit`, see [Streets](#streets)): it
computes the walks and shared-vehicle rides to and from the stops with Valhalla and gives
them to MOTIS, which has no street graph of its own. The service also filters duplicate
trains on departure boards. Trips and stops come straight from MOTIS.

> **Keep the static timetables fresh.** OpenOV rebuilds the Dutch GTFS every day with new
> trip ids; with a static feed a few days old, MOTIS can't match most of the realtime trip
> updates (`trip_resolve_error` in its log) and delays go missing: with a 10-day-old copy
> 37 % of the Dutch trip updates matched, 89 % after a refresh (2026-12-04). Refresh daily:
> `scripts/data/refresh-transit.sh` downloads what changed and imports only then (~2 min,
> restarts `motis` and `transit`, checks a plan and puts the previous data back if that
> fails: `swap-staged.sh`); `scripts/data/install-transit-timer.sh` runs it every day
> after OpenOV's nightly upload (05:00 UTC) as a systemd user timer on the machine it is run
> on (each serving host needs its own, see `hosting.md#updating-data`).

## Feeds

`scripts/data/transit-feeds.jsonl` lists the feeds, one per line: country, address, licence and
the publisher's page where it was read, credit, realtime addresses and their licence, operators
to leave out (another feed has them), whether the import needs it (`required`) and how old its
file may get.
`transit-feeds.py`'s header explains each field. An import uses the feeds of the countries in
`TIMETABLES` (`regions.sh`) that have no `off` and don't wait for an answer (`waits_for`). Today
those are the ones below. `eu` is an entry of its own there, for the [coaches across
borders](transit-timetable.md#coaches-across-borders). The other
countries' feeds wait in the list: a country can be on the map without its timetables, because
every feed makes every trip search slower
([order for the next ones](../rollout-europe.md#timetables)).

`off` says why a feed isn't used. Only feeds whose licence was read at the publisher and allows
our use are on. ODbL feeds are on only from France's national access point, whose conditions narrow
the share-alike ([transit-timetable.md](transit-timetable.md#what-the-odbl-asks)), and CC BY-SA timetables
because the credits page then puts our own rights under it too. Paris' is on under the Licence Mobilités
([what it asks](transit-timetable.md#what-the-licence-mobilités-asks)). Off are ODbL feeds from elsewhere, feeds without a licence or with an
unclear one, conversions by third parties, feeds whose trips another feed has, and feeds whose file
is broken at the publisher.
Austria includes [ÖBB trains](#finland-norway-sweden-ireland-and-öbb) and [Vienna](#regional-and-city-timetables).

**France**: 413 feeds are on (Monaco's buses are `mc`'s feed), 32 of them [with times to change of their
own](transit-timetable.md#files-with-times-to-change-of-their-own). The original 409 were tried on a GitHub runner on
2026-12-23, together with the four feeds then in use (DE, NL, LU, CH). All 413 downloaded and imported:

| | Original four | With France |
|---|---|---|
| Import | 168 s | 254 s |
| Heap of the import | 4.4 GB | 4.4 GB |
| Result on disk | 2.2 GB | 4.0 GB |

All 42 searches in and between French cities found trips, and 12 in the networks that came last (Caen,
Alençon, Saint-Lô, Montluçon, Le Puy). So did 26 across the border and 12 for local transport only,
those without a TGV, Eurostar or Trenitalia train. Of 80 in the original region 73 gave the same answer
with France, the others got one more connection (which can push the last one off the list), a train
1 min earlier or another name for it. Our changes alone, without France: the same answer to all 172.
What an earlier trial that day and this one found, and what became of it:

- **Trains' classes.** SNCF, Eurostar, Trenitalia and Renfe call their long-distance trains plain rail,
  which MOTIS takes for regional. The list's `rail_class` says what they are: high-speed for all of
  Eurostar's, Trenitalia France's and Renfe's, and `sncf` for SNCF's file, whose stop ids name the
  product (`StopPoint:OCETGV INOUI-…`). TGV INOUI, Ouigo, Lyria and ICE are high-speed, Intercités and
  Ouigo's slower trains long-distance, the coaches buses. TER stay regional.
- **The TGV that was gone.** The Swiss file lets people board the 15:06 in Mulhouse for Basel on
  2027-01-16, SNCF's doesn't. MOTIS joined the two and kept the copy with more days, SNCF's. Our build
  keeps the copy that allows more (`nigiri-merge.patch`,
  [README](../../scripts/data/transit-motis/README.md#the-same-train-in-two-feeds)).
- **Names.** Where two files have a train, MOTIS shows the name of one, and "Eurostar" became "NLAMA ->
  FRPNO". `rail_name` gives Eurostar's and Trenitalia's trains a name. SBB's trains at Geneva became
  "R53" of "CFF": SNCF's file has them and TMR's too, and both operators are left out there, because
  the Swiss file has all of their trains (compared stop by stop; a few differ by minutes on days with
  works, and one request stop of TMR's, Les Fumeaux, isn't in it). SNCF's trains went "to 23376",
  their number, and now go to their last stop. These changes came after the trial and were tried in an
  import of the Swiss, SNCF's and Eurostar's files. SNCF's own names for its TGVs are line codes
  ("612B"), also in the Swiss file: [the apps show the train number](#france-fr).
- **Basel 5 min early** was not the timetable: SNCF's trains arrive at the same minute as in the
  Swiss file (65 train numbers compared, one of them differs by 2 min on some days). But SNCF has one
  point for the whole station, 370 m from the platforms the Swiss file gives these trains, so the walk
  at the end differs. Where MOTIS keeps SNCF's copy, the walk to or from the train in Basel is that
  much too short.
- **Files that time out on GitHub's runners**: Le Puy's three and Montluçon's answer elsewhere within a second.
  They come from the access point's own copies now (`saved:`, below). Moulins' connection was
  reset only once.

**Realtime has its own licence** (`rt_licence`, `rt_licence_at`): DELFI's timetable is CC BY 4.0, its
service alerts are CC BY-SA 4.0. Addresses without one aren't used. See the
[28 December review](../research/2026-12-licences-realtime.md) for the publisher terms and the
feeds still off, including Messina. DELFI's is on
[Mobilithek](https://mobilithek.info/offers/747118037921857536), OpenOV's
[licence file](https://gtfs.openov.nl/LICENSE.TXT) covers "both scheduled and real-time feed", and
the French addresses are the publisher's own in the dataset whose licence the timetable has. Third
parties' addresses there ("community resources": Rouen, Marseille, Chartres …) were taken out: neither
the data nor the credit would be the publisher's.

**After a change of the list** run `node scripts/data/transit-credits.ts`: it writes the
publishers the apps name under every result (a test compares them). A new licence goes into
`LICENCES` in `transit-feeds.py` once someone has read it.

**A new feed has to load on GitHub.** The daily import runs there, on machines in the USA, and some publishers let those in
badly or not at all: on 2026-12-26 Warsaw's server didn't answer them, and Sassari's sent them to google.com, while both
files came to Germany at once. A pull request's import fails when a feed that is new in it, or has a new address, didn't
load. It doesn't look into the file: one that has no trips in the imported days counts as loaded. It also fails when
any feed's file loaded but couldn't be read or unpacked, or broke the import: the import itself goes on with a warning (from the
zip as it is, or without the feed), and a change of our scripts can do that to feeds that worked before.
It loads only the new feeds, the others are the daily import's stored files ([hosting.md](../hosting.md#updating-data)).

**Addresses that change.** `{timetable_year}` in an address is the European timetable year that
runs today. `udata:https://PORTAL#DATASET` (Luxembourg's, Serbia's) and `ckan:https://PORTAL#DATASET` take a dataset's newest
zip, `index:https://…/{year}/{month}/#REGEX` the last matching name in a web directory.
`page:https://PAGE#REGEX#ADDRESS` finds the largest `(…)` of REGEX in a web page and puts it at the `{}` of ADDRESS (Tper's files have their version there).
`days:https://PAGE#REGEX#ADDRESS` is for files with their first and last day in the name (Poznań's): of those with today in them the one that starts last. Files
for the days after are joined with it (`transit-join-days.py`): each day has the trips of one file only, chosen the same way. Lines, stops and trips keep their ids, by which the live
data names them. If two files use a trip's id for different trips, the later one gets another id. If a later file can't be loaded, isn't whole, leaves a day with less than half the trips that today's has, or doesn't fit (a table that the script doesn't know, an id with blanks around it, or an id that means another
line or stop there), or if the joined file breaks the import, today's comes in alone. The log says so.
`since:https://PAGE#REGEX#ADDRESS` selects the most recent start up to today from DDMMYYYY filenames, then the largest file number for that date (Wrocław). Trips beyond this file’s last day are unavailable until the next file takes effect.
`saved:https://transport.data.gouv.fr/api/datasets/DATASET#RESOURCE` takes the last copy France's
access point saved of a file. It looks for a new one four times a day. `dcat:https://…/sparql#DATASET` (Slovakia's) asks a catalogue for a dataset's zip.

**Files our server fetches** (`"fetch": "server"` in the list). Some publishers' servers don't answer GitHub's runners, which
import the timetables, but they answer ours. Zagreb's stopped answering the runners on 2026-12-25 (HTTP 500, then no
connection). On 2026-12-26 our server got the file at once.

- **It is off until someone switches it on** with `scripts/data/install-transit-timer.sh fetch` on the server (`fetch-off` ends it and removes the files). Neither a
  deploy nor `install-transit-timer.sh` alone does that, and the import works without it.
- **Once a day at 04:40 UTC**, 25 min before the import, `owm-transit-fetch.timer` then runs `transit-feeds.py serve`.
  It asks only for a newer file, with the same name and checks as the import, and has 10 min. The import doesn't wait for it.
- **The transit service passes the files on**, at `/api/transit/v1/timetables/<id>.zip`, with the source, the licence, the day
  and what we changed in `<id>.json` beside it. It knows only the files on the list the script writes, and there is no list to browse.
- **The import** takes them from there (`TRANSIT_SERVED_FROM` in the workflow). Without that variable, on a server that
  imports itself or on your computer, they come from the publisher. If our server has no file, the import asks the publisher too, as
  for every other feed.
- **When the publisher doesn't answer our server either,** the last file is given out for three days, then no longer.
  There is no third way to ask it. The import uses its own last good file and reports the feed as failed. Before that its report
  already names the feed once the last answer is more than 24 hours old, with that time and the last day of the file in use. That alone is no reason to look.
- **Only where the licence allows passing the file on** (`PASSED_ON` in `transit-feeds.py`; anything else on the list is an error).
  Croatia's open licence allows "distribuiranje, stavljanje na raspolaganje trećima" (giving copies to third parties;
  [Narodne novine 67/2017](https://narodne-novine.nn.hr/clanci/sluzbeni/full/2017_07_67_1577.html), article 4).
  Romania's OGL-ROU-1.0 has "copiați, publicați, distribuiți informația" and "să adaptați informația" ([text](https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf), read on 2026-12-26), and CC BY 4.0
  "reproduce and Share" (section 2a1), both with the source named; what we changed is said beside the file. Where a licence allows giving others only
  *processed* data, as [Warsaw's](#warsaw) does, the file goes out only after `transit-prepare-feed.py`, and only if that changed something.
- **For another feed:** read its licence for this, add it to `PASSED_ON`, and mark the feed while it is still `off`. The server then loads
  it already, and the pull request that turns it on is tested with its file.

**Download** (`download-transit.sh`): 8 files at once, 2 per server, 3 retries (`transit-hosts.json` for a
server that allows less or more), at most 60 min in all. Once two files in a row
timed out on a server, and it took no connection right after either, it isn't asked for its other files
in this run; they count as failed. One that is only slow or refuses a file is. It asks with ETag and If-Modified-Since. A new file is unpacked once to check it and replaces the older one only if it
is complete, hasn't expired, has started by today and tomorrow where the older file has trips, and has
at least half the older file's trips on its busiest day of the next two weeks. `FORCE=1` takes a
file that really shrank.

A new file also waits when it has lost whole days: on three or more of the next 14 it has less than a tenth of the older
file's trips (of 20 or more), and later days have them again. On 1 January 2027 two of Kraków's files had no trips on any
working day, 76,455 fewer in two weeks for the one, and as many as before on Sundays, so its busiest day looked right.
Such a file can be meant (school holidays, a network that closes), so the older one is used for seven days at most, counted from
the first refused file, and never longer than it lasts itself. The report names the feed, the days and how many trips are missing, and
calls for a look whatever the feed's size. For a file that our own server hands on, the week is the one on our server. A file that only ends earlier doesn't wait, nor one that lost one or two days.
The limits come from the imports of 25 December to 1 January: of 2,418 pairs of an older and a newer file only Kraków's
were caught, also when each of the next 100 days was taken for the day of the import.

**A file that breaks the import** (`import-transit.sh`): MOTIS' log names the feed. Its file of
the last import comes back, or the feed is left out, and the import runs again, up to 10 times.
The same file is tried again after a week. A `required` feed without an older file stops the
import. So does a container that didn't start or was killed (out of memory, Docker): that isn't a
feed's fault.

**The report** (`transit-feeds.py report`): every feed that failed, with the file used instead, and those of
our server whose publisher hasn't confirmed the file for more than 24 hours. It also names the files that end within
seven days, and those that go on but have no trips for seven days or more, beginning within the next seven (Bastia's from 2 January 2027).
It ends up on the workflow run's page and in the box's log. It calls for a look (exit 1, the
monitor alerts) only when a watched feed is missing, has ended or loses most of its trips within three days (with the end
of its file or before), or was last confirmed longer ago than its `max_age_days` (the Dutch and Pabianice 1; Germany's, Luxembourg's,
Switzerland's, Finland's and Norway's 3; Sweden's 4; Zagreb's 30, as its server rarely answers GitHub; the others 7), or when more than
5 % of the feeds and more than three failed at once, or when a feed suddenly has many calls at [stops in a wrong place](transit-timetable.md)
or night trips in two service days (over 100, and more than twice as many as in the import before), or when a new file has lost whole days. Watched are the `required` ones, those with `max_age_days` (small ones that
matter: a metro counts few trips), every one with 3,000 trips or more on its busiest day, and the only one of a country. Without a look nobody
notices that a city has no departures any more, and the apps go on saying that they are there. An end is no reason to look when the
next file is known: Switzerland's and Austria's addresses change with the timetable year, and other publishers have a file
that starts on the day after, which doesn't count as a failure while it waits (unless there are few trips for more than three days in between). For the short schedules at `days:` and `since:` addresses the monitor alerts once the file has ended. A file that names a far last day (Belgrade's 2029) is never seen ending: only that it can't be loaded is.
In a trial import (a pull request's, a branch's) only the `required` feeds are watched.
It also calls for a look when realtime names trips of a feed marked `rt_trips: false`, or couldn't be read for three days ([Same trips](#import-memory)). Until December 2026 any failed download alerted.

**Measured on a GitHub runner** (2026-12-23, 4 vCPU, 16 GB, the unchanged MOTIS with a 13 GB
limit): all 363 feeds that were on, 23 countries, 5.9 GB zipped. Downloaded in 6:45 min (353 of
them), a second time right after in 4:39 min, stored in 2:16 min and restored in 24 s. 352 were
imported in 6 min with 6.3 GB of heap, after one that MOTIS can't read had been left out. Some
publishers don't answer GitHub's machines though they answer elsewhere: Latvia's (HTTP 403),
Piedmont's and Le Puy's (timeouts). Such a feed must not be `required`: without a first file the
import would never run.

**Between the runs** the workflow keeps the last good files in a draft release
(`transit-store.py`, [hosting.md](../hosting.md#transit-imports-from-github-actions)).

## In use

| Feed id | Publisher | Coverage | Licence | Static refresh | Realtime |
|---|---|---|---|---|---|
| `de` | [DELFI e.V.](https://www.opendata-oepnv.de) — "Deutschlandweite Sollfahrplandaten (GTFS)" | All of Germany: DB long-distance + regional, all transport associations, buses, trams, ferries | CC BY 4.0 | weekly | delays, cancellations and alerts via the [public mirror](#delfi-de), CC BY-SA 4.0 |
| `nl` | [OpenOV](https://gtfs.openov.nl) (formerly OVapi) | All Dutch public transport incl. NS, Arriva, Keolis, GVB, RET, HTM, ferries; international trains | CC0 1.0 | daily | GTFS-RT `tripUpdates`, `trainUpdates`, `alerts` (CC0), every 60 s |
| `lu` | [Administration des transports publics](https://data.public.lu/fr/datasets/horaires-et-arrets-des-transport-publics-gtfs/) (ATP, via data.public.lu) | All of Luxembourg: RGTR, AVL, TICE buses, CFL trains, Luxtram | CC BY 4.0 | weekly | AVL line alerts (CC0) |
| `be-delijn`, `be-sncb`, `be-stib`, `be-tec` | [De Lijn, NMBS-SNCB, STIB-MIVB and LETEC (TEC)](https://data.belgianmobility.io/en/data.html), through the Belgian Mobility Company's portal | [Belgium](#belgium-be): trains, buses, trams and metros everywhere | CC BY 4.0 | daily | exists, not used: polling it needs an account |
| `ch` | [opentransportdata.swiss](https://opentransportdata.swiss/en/cookbook/timetable-cookbook/gtfs/) (SBB for the Federal Office of Transport) — "Timetable {year} (GTFS2020)" | All of Switzerland and Liechtenstein: SBB and every other operator, buses, trams, boats, cable cars | [opentransportdata.swiss terms](https://opentransportdata.swiss/en/terms-of-use/): "Commercial Allowed / Reference Not Required" (credited anyway) | weekly | GTFS-RT needs a free API key (see "Not included") |
| `cz-pid` | [PID](https://pid.cz/o-systemu/opendata/) (Pražská integrovaná doprava, ROPID) | Prague and Central Bohemia: metro, trams, buses, ferries, and the trains of its tariff area | CC BY | daily | PID line alerts, trip updates need a key |
| `cz-brno` | [KORDIS JMK, Data Brno](https://data.brno.cz/datasets/379d2e9a7907460c8ca7fda1f3e84328/about) | Brno and South Moravia (IDS JMK): trams, trolleybuses, buses, boats, trains | CC BY | weekly | vehicle positions only, no delays |
| `fr-…` (413 feeds) | SNCF and 412 networks and operators, from [transport.data.gouv.fr](https://transport.data.gouv.fr) | France in part: [below](#france-fr) | Licence Ouverte 2.0 (268), ODbL 1.0 (144), Licence Mobilités (1) | by the publisher, some daily | GTFS-RT of 137 feeds, 244 addresses |
| `cz-pmdp` | [PMDP](https://opendata.plzen.eu/public/opendata/detail/187) | Plzeň's trams, trolleybuses and buses | CC BY 4.0 | when it changes | none found |
| `sk-zsr` | [Železnice Slovenskej republiky](https://data.slovensko.sk/datasety/ebeeedf1-aca2-451a-bdc0-35d536714888) (ŽSR) | [Slovakia's trains](#slovakias-trains): ZSSK, RegioJet, Leo Express | CC BY 1.0 | when it changes | none found |
| `sk-bratislava` | [City of Bratislava](https://data.bratislava.sk/datasets/aba12fd2cbac4843bc7406151bc66106/about) | [Bratislava's city transport](#seven-small-countries) | CC BY 4.0 | when it changes | not used |
| `sk-dpmp` | [Dopravný podnik mesta Prešov, akciová spoločnosť](https://www.arcgis.com/home/item.html?id=f1033ca6c2f4461d9aba285e1c7cb079) | [Prešov’s buses and trolleybuses](../research/2026-12-licences-east.md#slovakia) | CC BY 4.0 | when it changes | not used |
| `si-nap` | [DUJPP](https://nap.si/en/datasets_details?id=6fc3966a-5e3f-cf10-1df3-70d3af14d03d), file corrected by derp-si | [Slovenia](#seven-small-countries): trains, buses between places | CC BY-SA 4.0 | daily | not used |
| `hr-gradski-parking` | [Gradski parking](https://www.gradski-parking.hr/stranice/datoteke-u-gtfs-formatu/105.html) | Šibenik buses | Croatian Open Licence | checked daily | not used |
| `hr-zagreb` | [ZET](https://www.zet.hr/odredbe/datoteke-u-gtfs-formatu/669) | [Zagreb's trams and buses](#seven-small-countries) | Croatian Open Licence | when it changes | not used |
| `hr-hz` | [HŽ Passenger Transport Ltd.](https://www.hzpp.hr/api/v1/repository/download/a3696d1c-bca3-4116-afc1-9ffd3d2974ad) | [Croatia’s passenger trains](#regional-and-city-timetables) | Croatian Open Licence | checked daily | not used |
| `rs-beograd`, `rs-beograd-suburban`, `rs-nis`, `rs-kragujevac` | [Belgrade](https://data.gov.rs/sr/datasets/gradski-javni-prevoz-u-beogradu-gtfs/), [Niš](https://data.gov.rs/sr/datasets/javni-prevoz-i-gtfs/), [Kragujevac](https://data.gov.rs/sr/datasets/gtfs-kragujevats/) | [Belgrade with its suburbs, Niš](#seven-small-countries), [Kragujevac](#portugals-cities-kragujevac-and-monaco) | Serbian Open Data Licence | when it changes | not used |
| `al-tirana` | [Municipality of Tirana](https://urbani.tirana.al) | [Tirana's buses](#seven-small-countries) | CC BY-SA 4.0 | when it changes | not used |
| `lv-vivi` | [Autotransporta direkcija](https://data.gov.lv/dati/lv/dataset?q=gtfs) | [Latvia's trains](#seven-small-countries) | CC0 1.0 | when it changes | not used |
| `lv-riga` | [Rīgas satiksme](https://data.gov.lv/dati/lv/dataset/marsrutu-saraksti-rigas-satiksme-sabiedriskajam-transportam) | [Rīga’s buses, trams and trolleybuses](#regional-and-city-timetables) | CC0 1.0 | checked daily | not used |
| `is` | [Strætó](https://www.straeto.is/en/open-data) | [Iceland](#seven-small-countries): Strætó's buses in Reykjavik and the country | its own terms: free, "Based on data from ASHB" | when it changes | not used |
| `fi` | [Fintraffic](https://www.digitraffic.fi/en/terms-of-service/) | [Finland](#finland-norway-sweden-ireland-and-öbb): everything, 192 operators | CC BY 4.0 | daily | Föli buses in the Turku region |
| `no` | [Entur](https://developer.entur.org/stops-and-timetable-data) | [Norway](#finland-norway-sweden-ireland-and-öbb): everything | NLOD 2.0 | daily | delays and alerts (partial) |
| `se` | [Trafiklab](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sverige-2/) (GTFS Sverige 2, the archive that needs no key) | [Sweden](#finland-norway-sweden-ireland-and-öbb): everything, on to Copenhagen and Oslo | CC0 1.0 | daily | needs a key |
| `ie`, `ie-ferries` | [National Transport Authority](https://www.transportforireland.ie/transitData/PT_Data.html) | [Ireland](#finland-norway-sweden-ireland-and-öbb): everything, trains to Belfast | CC BY 4.0 | when it changes | needs a key |
| `at-oebb` | [ÖBB-Personenverkehr](https://data.oebb.at/de/datensaetze~soll-fahrplan-gtfs~) | [ÖBB's trains](#finland-norway-sweden-ireland-and-öbb) | CC BY 4.0 | a file a year | not used |
| `at-wiener-linien` | [Stadt Wien – Wiener Linien](https://www.data.gv.at/datasets/ab4a73b6-1c2d-42e1-b4d9-049e04889cf0) | [Vienna’s U-Bahn, trams and buses, Wiener Lokalbahnen](#regional-and-city-timetables) | CC BY 4.0 | checked daily | route and stop alerts |
| `es-renfe`, `es-renfe-cercanias` | [Renfe](https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia) | [Spain](#spain-portugal-italy-and-poland): Renfe's trains, long-distance to suburban | CC BY 4.0 | daily | long-distance, regional and [suburban](../research/2026-12-transit-followup.md#spain) delays and cancellations, suburban alerts |
| `es-generalitat-valenciana` | [Generalitat Valenciana](https://dadesobertes.gva.es/va/dataset/tra-hyr-atmv-horaris-i-rutes) | [Regional and local buses in the Valencian Community](#regional-and-city-timetables) | CC BY 4.0 | checked daily | not used |
| `es-amb`, `es-catalonia-intercity-bus` | [AMB Informació](https://www.amb.cat/ca/web/area-metropolitana/dades-obertes/cataleg/detall/-/dataset/informacio-de-companyies--linies-i-recorreguts/1033377/11692), [Generalitat de Catalunya](https://analisi.transparenciacatalunya.cat/d/bca2-b4i3) | Barcelona metropolitan buses and Catalan intercity buses | [AMB and Catalan open licences](../research/2026-12-licences-west.md#catalonia-and-barcelona) | daily, monthly | not used |
| `es-fgc` | [Ferrocarrils de la Generalitat de Catalunya](https://dadesobertes.fgc.cat/explore/assets/gtfs_zip/) | Barcelona's FGC: metro and suburban lines, mountain railways | CC BY 4.0 | when it changes | delays |
| `es-madrid-bus`, `es-madrid-interurban`, `es-madrid-rail` | [CRTM](https://www.crtm.es/licencia-de-uso) | Buses within and between towns in the Madrid region and light rail. [EMT city buses](../research/2026-12-transit-followup.md#what-to-try-next) and metro missing | [its own terms](https://www.crtm.es/licencia-de-uso) | when it changes | none open |
| `es-valencia`, `es-malaga`, `es-mallorca`, `es-metro-bilbao` | [València](https://opendata.vlci.valencia.es/dataset/google-transit-lines-stops-bus-schedules), [Málaga](https://datosabiertos.malaga.eu/dataset/lineas-y-horarios-bus-google-transit), [Mallorca](https://www.tib.org/en/sobre-ctm/portal-de-transparencia/dades-obertes), [Bizkaia](https://data.ctb.eus/en/pages/legal-notice) | city buses; Mallorca's buses, metro and trains; Bilbao's metro | CC BY 4.0 | some days to weeks | Bilbao metro delays and alerts |
| `pt-metro-lisboa`, `pt-metro-transportes-do-sul`, `pt-coimbra` | [Metropolitano de Lisboa](https://dados.gov.pt/datasets/gtfs-do-metropolitano-de-lisboa), [MTS](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/200), [Busway Coimbra](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10224) | Lisbon metro, trams south of the Tagus and Coimbra regional buses | CC BY 4.0 | checked daily | not used |
| `pt-carris-metropolitana`, `pt-cascais` | [Carris Metropolitana](https://github.com/carrismetropolitana/gtfs), [Cascais Próxima](https://dados.gov.pt/en/datasets/gtfs-rede-mobi-cascais/) | [Lisbon's region](#spain-portugal-italy-and-poland): buses | CC BY 4.0 | some days | Carris Metropolitana alerts |
| `pt-carris`, `pt-fertagus`, `pt-tamega-e-sousa`, `pt-madeira-siga` | [Carris](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10217), [Fertagus](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/185), [CIM do Tâmega e Sousa](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/195), [Rede SIGA](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/10228) | [Lisbon's city buses and trams, the trains to Setúbal, buses east of Porto, Madeira](#portugals-cities-kragujevac-and-monaco) | CC BY 4.0 | daily to yearly | not used |
| `mc-horaires-reseau-urbain` | [Compagnie des Autobus de Monaco](https://transport.data.gouv.fr/datasets/gtfs-3), from transport.data.gouv.fr | [Monaco's buses](#portugals-cities-kragujevac-and-monaco) | Licence Ouverte 2.0 | daily | none |
| `it-roma`, `it-milano`, `it-genova`, `it-calabria`, `it-lecce`, `it-trento`, `it-toscana-tft` | [Rome](https://dati.comune.roma.it/catalog/dataset/c_h501-d-9000), [Milan](https://www.dati.gov.it/view-dataset/dataset?id=bf77325c-49e3-460f-84c8-03c237f45e79), [Genoa](https://www.dati.gov.it/view-dataset/dataset?id=9529fa6c-3534-431f-9cb0-41749286f2ee), [Calabria](https://www.dati.gov.it/view-dataset/dataset?id=026ab3aa-8646-45f6-afcd-8948e12ed536), [Lecce](https://www.dati.gov.it/view-dataset/dataset?id=a7ef6f3a-1005-4fff-ac8f-28654b32f37b), [Trento](https://www.dati.gov.it/view-dataset/dataset?id=eb27bdd2-06cd-49d6-ab54-cdfd79550572), [Tuscany](https://www.dati.gov.it/view-dataset/dataset?id=b0a4c5e4-5515-4e57-b7ad-b21db843a2bb) | [Italy](#spain-portugal-italy-and-poland): city transport, Calabria's buses, two bus lines at Arezzo; no trains | CC BY 4.0, Rome CC BY-SA 4.0 | daily to twice a year | Rome's delays |
| `it-toscana-autolinee` | [Regione Toscana, Autolinee Toscane S.p.A.](https://dati.toscana.it/dataset/rt-oraritb/resource/325a671a-e8f6-4581-a0bc-1ec2c5efb371) | [Buses in Tuscany](#regional-and-city-timetables) | CC BY 4.0 | checked daily | delays and alerts |
| `it-sta` | [STA – altoadigemobilità via Open Data Hub](https://gtfs.api.opendatahub.com/v1/dataset/sta-time-tables) | [South Tyrol](#south-tyrol) regional rail, buses and lifts | CC0 | checked daily | not used |
| `it-trento-extraurbano` | [Trentino trasporti S.p.A.](https://www.trentinotrasporti.it/it/opendata-it) | [Trentino’s regional buses and R35](#regional-and-city-timetables) | CC BY 4.0 | checked daily | not used |
| `pl-krakow-a`, `pl-krakow-m`, `pl-krakow-t`, `pl-gdansk`, `pl-szczecin` | [Kraków](https://gtfs.ztp.krakow.pl/), [Gdańsk](https://ckan.multimediagdansk.pl/dataset/tristar), [Szczecin](https://www.zditm.szczecin.pl/pl/zditm/dla-programistow/gtfs) | [Poland](#spain-portugal-italy-and-poland): city buses and trams; no trains | CC BY 4.0, Szczecin CC0 1.0 | daily to weekly | all three cities, alerts in Kraków and Szczecin |
| `pl-lodz`, `pl-gdynia` | [Łódź](https://otwarte.miasto.lodz.pl/transport_komunikacja/), [Gdynia](https://otwartedane.gdynia.pl/pl/dataset/informacje-o-rozkladach-jazdy-i-lokalizacji-przystankow) | [City transport](#łódź-gdynia-budapest-and-estonia) | [Łódź's own terms](https://otwarte.miasto.lodz.pl/), Gdynia CC BY 4.0 | daily to weekly | Łódź: delays, alerts; Gdynia: delays |
| `pl-poznan` | [ZTM Poznań](https://www.ztm.poznan.pl/otwarte-dane/gtfsfiles/) | [Poznań](#poznań): trams and buses | [its own terms](https://www.ztm.poznan.pl/otwarte-dane/dla-deweloperow/) | every few days | delays |
| `pl-koleje-malopolskie-ald`, `pl-koleje-malopolskie-rail` | [Koleje Małopolskie](https://gtfs.kolejemalopolskie.com.pl/) | [Regional trains and feeder buses](../research/2026-12-licences-pl.md#direct-sources) | Operator open data | checked daily | not used |
| `pl-legnica`, `pl-mpk-wroclaw`, `pl-torun` | [Legnica](https://api.dane.gov.pl/1.4/datasets/35442), [Wrocław](https://open-data.cui.wroclaw.pl/hdb/metadane/13/), [Toruń](https://gtfs.um.torun.pl/docs) | [Local buses and trams](../research/2026-12-licences-pl.md#direct-sources) | Legnica CC BY 4.0 with source and timestamps, others CC0 | checked daily | not used |
| `pl-pabianice`, `pl-slupsk`, `pl-zielona-gora` | [Pabianice](https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/), [Słupsk](https://zimslupsk.pl/otwarte-dane.html), [Zielona Góra](https://www.mzk.zgora.pl/dla-deweloperow) | [Local buses](../research/2026-12-licences-pl.md#direct-sources) | Operators’ open data terms | checked daily | not used |
| `pl-polregio` | [POLREGIO S.A.](https://polregio.pl/pl/bip/rozklad-jazdy/) | [Part of POLREGIO’s trains and replacement buses](#regional-and-city-timetables) | POLREGIO open data | checked daily | not used |
| `pl-transportgzm` | [GZM ZTM](https://otwartedane.metropoliagzm.pl/dataset/rozklady-jazdy-gtfs-wersja-tymczasowa) | [Buses, trams and trolleybuses in Upper Silesia](#regional-and-city-timetables) | CC BY 4.0 | checked daily | not used |
| `hu-bkk` | [BKK](https://opendata.bkk.hu/data-sources) | [Budapest](#łódź-gdynia-budapest-and-estonia): all city transport with the metro and HÉV | CC BY 4.0 | daily | needs a key |
| `hu-mor` | [M-BUSSAL](https://helyi.morikozlekedes.hu/fejlesztoknek.html) | The town of [Mór](#łódź-gdynia-budapest-and-estonia): buses | CC BY 4.0 | every two months | alerts |
| `ee` | [Ministry of Regional Affairs and Agriculture](https://www.agri.ee/regionaalareng-uhistransport/uhistransport-ja-reisimine/uhistranspordiregistri-avaandmed) | [Estonia](#łódź-gdynia-budapest-and-estonia): everything | [CC BY-SA 3.0](https://andmed.eesti.ee/datasets/uhistranspordiregistri-avaandmed) | daily | none |
| `es-euskadi-…` (25) | [Basque Government](https://opendata.euskadi.eus/catalogo/-/moveuskadi-datos-de-la-red-de-transporte-publico-de-euskadi-operadores-horarios-paradas-calendario-tarifas-etc/) (Moveuskadi) | [Basque Country](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki): Euskotren, city and regional buses, Vitoria's and Bilbao's included | CC BY 4.0 | weekly to monthly | [Euskotren rail and Tuvisa trip updates](#realtime) |
| `it-lombardia-trenord` | [Trenord](https://www.dati.lombardia.it/d/3z4k-mxz9) | [Lombardy's regional trains](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki) with Malpensa Express | CC BY 4.0 | when it changes | none open |
| `it-campania-eav` | [Ente Autonomo Volturno](https://www.eavsrl.it/open-data/) | Campania regional rail and buses | IODL 2.0 | monthly | not used |
| `it-venezia-actv-aut`, `it-venezia-actv-nav` | [ACTV](https://dati.venezia.it/?q=content/actv-general-transit-feed-specification-gtfs) | Venice buses, trams and waterbuses | CC BY 3.0 IT | checked daily | not used |
| `it-sardegna-…` (6) | [Region of Sardinia](https://www.sardegnamobilita.it/open-data), [CTM](https://www.ctmcagliari.it/opendata/) | [Sardinia](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki): ARST's buses, trams and trains, the cities' buses, the ferries to the small islands and [Trenitalia](https://www.sardegnamobilita.it/open-data/quadri-orari-trenitalia) | CC BY 4.0, CTM CC BY 3.0 IT | weekly to when it changes | not used |
| `it-bologna`, `it-ferrara` | [Tper](https://solweb.tper.it/web/tools/open-data/open-data.aspx) | [Buses of both provinces](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki) | CC BY 3.0 IT | about monthly | not used |
| `dk` | [Rejseplanen](https://labs.rejseplan.dk/hc/en-us/articles/21553298043165-Retningslinjer-for-Labs) | [Denmark](#denmark-lithuania-sofia-and-cyprus): everything | CC BY 4.0 | about every two weeks | not open |
| `ro-rail`, `ro-ferotrafic` | [S.C. Informatică Feroviară](https://data.gov.ro/organization/sc-informatica-feroviara-sa) | [Romania's trains](#romania-ro), all seven companies | [OGL-ROU-1.0](https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf), Ferotrafic's CC BY 4.0 | about once a year | none |
| `lt` | [Lithuanian Transport Safety Administration](https://data.gov.lt/datasets/1929/) | [Lithuania](#denmark-lithuania-sofia-and-cyprus): everything | CC BY 4.0 | daily | none |
| `bg-sofia` | [Sofia Municipality](https://www.sofia.bg/bg/transport-data) | [Sofia](#denmark-lithuania-sofia-and-cyprus): city transport with the metro | CC BY 4.0 | daily | delays, alerts |
| `bg-aytos` | [Айтос Автотранспорт ЕООД](https://transport.aytos.bg/20260301-20281231/opendata.html) | [Aytos, including buses to Burgas](#regional-and-city-timetables) | CC BY 4.0 | checked daily | not used |
| `cy-…` (7) | [CYNAP](https://www.traffic4cyprus.org.cy/dataset/publictransportstatic), Cyprus' access point | [Cyprus](#denmark-lithuania-sofia-and-cyprus): every bus company | CC BY 4.0, and its logo | when it changes | delays except Pame Express |
| `eu-flixbus` | [FlixBus](https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1), from transport.data.gouv.fr | FlixBus in all of Europe, FlixTrain: [coaches across borders](transit-timetable.md#coaches-across-borders) | ODbL 1.0 | when it changes | published, not used yet |
| `eu-blablacar-bus` | [BlaBlaCar Bus](https://transport.data.gouv.fr/datasets/blablacar-bus-horaires-theoriques-et-temps-reel-du-reseau-europeen), from transport.data.gouv.fr | Its coaches in all of Europe | ODbL 1.0 | daily, with the rides on sale | published, not used yet |

Attribution: under every transit result and every departures list the app shows "Timetables:
all publishers and licences · MOTIS (MIT)", with the publishers' names before it while there are at most
six ("DELFI e.V. (CC BY 4.0) · OpenOV (CC0) · …"), and below it "Delays and alerts: DELFI e.V.
(CC BY-SA 4.0) · OpenOV (CC0)": the apps quote the alerts' texts, and their licence isn't the
timetable's. The names come from the server: the
transit service sends `credits` with every plan and departure board
(`packages/shared/src/transit-attribution.ts`), so an installed app also names the publishers of a
country added after it was built. They are generated from the feed list
(`scripts/data/transit-credits.ts`). The
Android app's own copy (`TRANSIT_CREDITS` in `core/api/Transit.kt`) is only for a server that
doesn't send any yet. "All publishers and licences" (`credits.page`) links to
`/api/transit/v1/credits` (`apps/transit/src/credits.ts`), which names every feed of the running
import with its licence and its file's date (the French Licence Ouverte asks for the date), and
links [transit-timetable.md](transit-timetable.md): how the timetable is made (the ODbL asks for
it). The legal notices link to the page too.

### DELFI (DE)

- **Departure boards.** DELFI sometimes lists the same regional train twice, with separate
  trip ids and destination names. At Berlin Hbf on 2026-12-15 the 10:25 RE 8 to Wismar
  (train 062013) had two listings with the same 42 stops and times. On `/v6/stoptimes`
  the transit service matches train number, line, end stations, boarding station (within 500 m), scheduled
  platform and scheduled arrival and departure. Often only one listing has the platform: at Berlin Hbf on
  2026-12-26 the operator's RE 1, RE 8 and RB 10 have the station only, VBB's sometimes the platform. Then the train's number needs
  three digits, and the listing with the platform stays. With two platforms in the listings, a report without one stays beside them. It drops only timetable copies within
  that response, keeping any live reports, cancellations and alerts. Both trips stay in
  MOTIS for routing and realtime matching.
- **Trains that two countries' files have.** A train across a border is in both, in one of them often only
  to the border: at Basel SBB the Swiss "ICE 76 to Basel Bad Bf" and DELFI's to Hamburg. MOTIS can't tell
  that they are one, so the service lists two files' trains once (`apps/transit/src/departures.ts`) if they
  have the same number and class (long-distance or regional) and leave the same station (within 500 m), or arrive there, within
  a minute. A regional train's number needs three digits: shorter ones are often a line's. It keeps the
  listing with a delay or cancellation, else the one that goes further, else the one of the file with most of
  the board's trains. That one gets the others' further origin and destination, alerts, and platform if it has none.
  When it has only a line number, it also gets the train's name if the other listings agree. At Salzburg, DELFI's line 62 goes
  further than ÖBB's EC 114. Both boards then show EC 114, with the number separate so both apps list it under EC.
  Both files may end a train at the border where people stay seated: at Wien, ÖBB's RJ 250 "to Praha" and DELFI's "to Berlin" both end at Břeclav, and no row says which is
  further. Then the other country's file names the destination, not the one of the country where the train starts (the IFOPT id of its first station says which, in the listing that starts furthest away): it has the train there only because it goes on into its country. If two other files disagree ("Frankfurt (Main)" and "Frankfurt (Oder)" do), nothing changes, nor if no id says the country and both name a place beyond the border.
  Checked on 8,962 whole-day boards (three days, about 1,500 stations): 678 rows get another destination, nearly all of them the train's real end instead of the border. NJ 468's becomes Aachen, though ÖBB says Bruxelles: no row tells
  that this is further. A train can still have two destinations on its way, where a station has it from one file only, or two files disagree. With
  two live reports all listings stay. With the number twice in one file (two portions, or DELFI's copies below if one has a report) both of its
  rows stay and the other file's goes, if theirs go as far and it has no report of its own.
  **DELFI has many long-distance trains twice in its own file**: by name with the whole way ("RJ" 174 Štúrovo – Děčín, where people stay
  seated in the next trip to Kiel) and by the line's number with a part of it ("27" 174 Kúty – Děčín). The copy goes if it has the same number and
  the same minutes here, no report, its headsign is its own last stop, and both its ends are on the other's way, no further from here than the other's (as the crow flies, at most 10 %
  longer: a portion that branches off at a sharper angle stays, one along nearly the same line couldn't be told apart, like Wien beside Budapest at Berlin. The trial had none). Listings with names stay both: they can be portions
  (Renfe's Intercity 622 to Ourense and to Vigo). The listing that had a copy then also stays instead of the other country's, which often ends at the border;
  on a board of arrivals only if none comes from further away. On whole-day boards of 2027-01-12, 2027-01-16 and 2027-02-17 at 137 places
  (826,526 rows, timetable only) 1,391 rows went: no train was lost and no other row changed. Where the files differ, the board now shows one version:
  on 2027-02-17 DELFI sends rj 175 through Berlin another way than Slovakia's file, whose row stays on arrivals.
  **A long-distance train may be there up to 40 minutes apart**, when only one file knows of work on the track: it is listed
  once, at the time in the file with most of the board's trains (usually the country's own), or the earliest time if none has twice as many as the other. (At a station in neither file's country that is a guess.) On 2026-12-29, 2027-01-12 and
  2027-01-23 we compared all numbers at the 459 stations that such trains reach: 64 were in two countries' files at one station, 2 to 34 minutes apart
  (ICE 121 Amsterdam – Frankfurt at Köln, ICE 71 at Basel Bad Bf, the TGV 9563, Eurostar 9414), and by their routes each was one train, never two.
  Both listings stay if both files are of one country (two operators there may use a number for two trains), if they go in opposite directions, if a file has the
  number twice, or if one has a live report: it may be about the other time. Also if they are on two pages of a board. Not caught: a train that the file with the new time
  has shortened. The board then shows the old destination of the other file, as it does for two files with the same time; the trip's own page ends where the train does.
  "Further" is as the crow flies. When the two ends are at least 50 km from each other but about as far from here, that says nothing (from Berlin the border at Padborg
  is further than København): then the longer way from first to last stop decides.
  On whole-day boards of these three days at the 116 places with trains of two files, 190 second listings went, no train was lost and no other row changed.
  On timetable-only boards of 2026-12-29 at 22 stations (Luxembourg, Basel, Geneva, Saarbrücken, Czechia and
  France; NL, BE, AT, SI and Denmark came with the later comparison above) 230 of 6,531 train departures were such second listings (44 of 515
  at Basel SBB, 83 of 470 in Luxembourg), and every dropped train was still on the board. Not caught: a train
  that is regional in one file and long-distance in the other (railjets at Praha-Holešovice). Searches need no such rule: in 36 in France and across its borders MOTIS
  offered no connection twice. On boards of arrivals (12 stations, 2026-12-28 17:00, 150 trains each) most second listings were of trains that end there: 23 in
  Luxembourg, 10 in Strasbourg, 8 in Saarbrücken. The rules are the same there, by the time of arrival: at Basel SBB the ICE from Hamburg
  arrives at 16:19 in DELFI's file and at 16:21 in the Swiss one.
- **Buses and trams that two countries' files have** are listed once too. All of this has to be the same: the
  mode, the line ("T3" and "3"), this stop (150 m), the time at the first stop and here (a minute), and either the
  trip's own number (four digits or more, few files have one) or the first and last stop (within 500 m). The number helps with SNCF's
  coaches: the Swiss file has them with the same number, but often another position for the last stop (P72 at Lozanne). The listing with a delay or cancellation stays, else the one of the
  file with most of the board's buses and trams, else one with the line's colour. In a trial with France's files 16
  places near its borders had 7,464 such departures on 2026-12-29, 439 of them second listings: 289 of 602 at
  Annemasse's station, whose buses are in the Swiss file too. Left alone: lines that end where they start (their two
  directions look the same), and copies whose times differ by more. At Basel tram 3 was in two files
  with times some minutes apart: such a line has to leave one of the files.

- Download URL is a "sharing" link on opendata-oepnv.de that redirects to the newest file
  (`…/datasets/delfi/<date>_fahrplaene_gesamtdeutschland_gtfs.zip`, ~590 MB zipped). No login.
- Unzipped ~4.9 GB (`stop_times.txt` alone 4 GB, 539k stops, 30k routes); includes
  `shapes.txt`, `pathways.txt` and `transfers.txt`.
- **Station exits (web and Android).** At import, `transit-exits.py` follows directed pathways
  from each platform through junctions in the same station to street exits, with
  [the time that takes](#ways-inside-stations). It keeps
  DELFI's `stop_desc` without the leading “Zugang ” in `station-exits.json` beside the
  timetable. On the final walk the service returns `nearbyExit` for the first unambiguous
  match within 5 m of a routed segment, excluding straight links at the ends. For example,
  the walk from Berlin Alexanderplatz platform 3 to the square passes close to the lift
  for U5 and U8. The line has no floor data. This identifies a nearby exit only and says
  nothing about lift service or step-free access. Wheelchair plans omit the hint.
- `route_color` is set for only 773 of 30,269 routes (2026-11-16 feed); other lines get a
  colour per vehicle class (`DEFAULT_LINE_COLORS` in `apps/web/src/transit/motis.ts`).
- 113k stops have a `platform_code` → "Pl. 4" in the UI. About 2,000 of them have the word in it
  ("Gl. 3", "Bstg. 9", "Pos. 4"): the apps leave it out (`platformOf`), the label adds its own.
- **Time to change:** three quarters of the rows from a stop to itself in `transfers.txt` say
  180 s, a filler whatever the stop. MOTIS takes it as the least time a change needs, so a
  change of 2 minutes between two village buses was never offered, only the trip an hour
  earlier or with two more changes. The import (`filler_transfer` in `transit-feeds.jsonl`)
  makes it 120 s between poles only buses call at, at most 72 m apart; trains, trams, other
  times and times for certain lines stay. Compared with Baden-Württemberg's own planner
  (EFA-BW), door to door on a school day (2027-01-11, 88 random pairs of stops 8–50 km apart,
  timetable of 2026-12-19): of the 347 connections it offered, the app had none as good (2 min
  tolerance) for 51 before and 42 after. EFA changes buses within 1 min there too:
  that would have found a few more, but at the time we had no delays for German buses so
  the app couldn't say when such a change is missed.
  [Walks between stops](#walks-between-stops) have since brought the 42 down to 35.
- **Realtime.** DELFI publishes [trip updates](https://mobilithek.info/offers/858688352316981248)
  and [alerts](https://mobilithek.info/offers/747118037921857536) under CC BY-SA 4.0.
  We read the [public mirror](https://stc.traines.eu/mirror/german-delfi-gtfs-rt/LICENSE.txt).
  Its six-hour aggregate has no reliable age per prediction, so only the latest original
  batch counts. That misses trips between batches. Its timetable version must match ours.
  Keep dated cancellations and explicit delays by increasing stop sequence. Discard absolute
  predictions (some off by a day) and platform changes (some name a different station).
  A trial on 2026-12-27 resolved 21,289 of 21,290 retained updates in MOTIS, including
  a batch with 131 cancellations. These changes remain under CC BY-SA 4.0.
- **How much realtime there is** (one snapshot, Sat 2026-12-05 14:17, the free gtfs.de stream,
  which is built from the same DELFI data): 69 % of the 24,162 trips running had trip updates
  (buses 64 %, rail and trams 87 %). By state, buses: Brandenburg and Bremen 84 %, Saxony and
  Thuringia 78 %, Bavaria, Baden-Württemberg and Lower Saxony 70–72 %, NRW 60 %,
  Rhineland-Palatinate 55 %, Hesse 38 %, Mecklenburg-Western Pomerania 37 %. Operators with
  none: mostly on-demand services and Flixbus, but also Hallesche Verkehrs-AG. Some operators
  publish more elsewhere than in DB Navigator: Reutlingen's RSV advertises realtime only in
  Google Maps, yet 21 of its 25 running trips were in this feed with real delays.
- **Free alternative:** gtfs.de publishes `realtime.gtfs.de/realtime-free.pb` (trip updates +
  alerts, CC BY-SA 4.0, beta, ~5.5 MB gzipped, rebuilt every 10 s) without registration. Its
  trip ids match only gtfs.de's own free GTFS (CC BY 4.0, no `shapes.txt`, 30 days ahead),
  not DELFI's, so using it means switching the static feed (losing shapes) or translating
  ids. Ask before polling it from a public deployment
  ([licence-requests.md](licence-requests.md)).

### OpenOV (NL)

- `gtfs-openov-nl.zip` (~270 MB, shapes included, `route_color` for 1,305 of 2,827 routes)
  is rebuilt nightly; realtime feeds refresh every minute and
  are fetched by MOTIS itself (`timetable.datasets.nl.rt` in the generated config).
- Contains the cross-border trains also present in DELFI (e.g. ICE Amsterdam–Köln, RE 19
  Arnhem–Düsseldorf). MOTIS merges such duplicates (`merge_dupes_inter_src: true`).

### ATP (LU)

- data.public.lu lists one resource per weekly upload; the script takes the newest
  (`udata:` addresses, see [Feeds](#feeds)).
- mobiliteit.lu has realtime departure boards, but only through an API that needs a key
  (see "Not included").

### Belgium (BE)

All four operators come from one portal, [data.belgianmobility.io](https://data.belgianmobility.io/en/data.html). Read, counted and tried on 2026-12-25 (Tuesday, 12 January 2027), SNCB on 2026-12-26:

| | Trips a day | There | Valid until |
|---|---|---|---|
| `be-delijn` (Flanders) | 32,300 | buses, the trams of Antwerp and Ghent, the coast tram | 28 February 2027 |
| `be-sncb` | 3,800 | all of NMBS-SNCB's trains, with the buses that replace them, and the international ones it runs with others (EuroCity, Nightjet, Ouigo Paris–Brussels). Not Eurostar and ICE: they come from the neighbours' files | 30 September 2027 |
| `be-stib` (Brussels) | 18,400 | metro, trams, buses, night buses | 17 January 2027: always about four weeks ahead |
| `be-tec` (Wallonia) | 20,800 | buses, Charleroi's metro, Liège's tram | 22 March 2027 |

- **Licence:** the portal's [terms](https://data.belgianmobility.io/en/terms.html) ("Last updated: December 2025", "Effective date: January 1, 2026", read on 2026-12-25): "Unless otherwise stated, all datasets on this Platform are
  made available under … Creative Commons Attribution 4.0 International (CC BY 4.0)". No account is needed. "By accessing the data, the User acknowledges having read, understood, and accepted these Terms of Use": the owner did
  on 2026-12-25. The terms can change at any time, and the courts of Brussels are responsible. None of the four datasets states anything else.
- **SNCB's licence** (read in a browser on 2026-12-26): the terms name "STIB-MIVB, De Lijn, LETEC and NMBS-SNCB" as the operators whose datasets they cover, and each "remains the sole Licensor of the datasets it publishes on the
  Platform". SNCB's own [page](https://www.belgiantrain.be/en/3rd-party-services/mobility-service-providers/public-data) names no licence and sends people there: "Are you working on a project for which you would like to use our
  timetable? Both the scheduled timetable and the real-time data are available to you for free on data.belgianmobility.io". One entry says something else: Belgium's
  [national access point](https://www.transportdata.be/en/dataset/sncb-gfts-scheduled-timetable-and-real-time-data) lists the same address with "Conditions for usage: Contract" and no licence (entry of 2026-12-07). We follow the
  two pages of the publisher and its platform. iRail's copy (`be-sncb-irail`) names no licence and stays off.
- **Credit:** "Source: [PTO Name] – Open Data – [Date of dataset update]". So the names are "De Lijn – Open Data" and so on, and the credits page has the file's date and says that we change the data.
- **100 requests a day and 10 a minute**, for everybody without an account. A run asks once per file, and a file that hasn't changed costs one request without a download (ETag, tried). A failed one is tried once more, not three
  times (`retries` in `transit-hosts.json`). So the daily import makes 4 requests, up to 8 when the portal is down. A pull request's trial run takes the daily import's files. As long as Belgium's aren't among them it makes 4 to 8 requests too.
  On a day when every import fails there are up to six runs (three by the schedule, three by the server), so 48 requests at most.
  If the portal doesn't answer, the last good file stays.
- **Names:** STIB's file has its stops in capitals ("GARE DU MIDI") and their proper spelling in French and Dutch as translations. MOTIS shows the one in the app's language, French in the others. Its
  destinations have both languages too, but only in capitals ("GARE DU MIDI", "ZUIDSTATION"). De Lijn's are Dutch, TEC's French. SNCB's
  stations have translations into Dutch, French, German and English.
- **Checked** (the three local operators) on a trial import with the Netherlands, Luxembourg and the long-distance buses, against the publishers' own files: all departures of 23 places (stations, tram and metro stops of Brussels, Antwerp, Ghent, Liège,
  Charleroi and others) on 29 December and 12 January, 71,271, are on MOTIS' boards once, at their time and with the right vehicle.
- **On openwebmap.org since 27 December 2026.** Checked there that day: the boards of 14 places for an hour of 28 December and one of 12 January, against the publishers' files. All 2,288 departures are on them. A train with two numbers is there
  once, a trip that calls at two platforms of a stop in the same minute too, and the EuroCity to Rotterdam, the S43 to Aachen and the 14 in Eupen come from the neighbour's file.
- **Two lines are in a neighbour's file too:** the 14 Eupen–Aachen (Germany's) and the MWR Mouscron–Roubaix (Ilévia's, Lille). All stops within 200 m of each other were compared on 12 January, whatever the lines are called; the few other
  matches are different buses at the same minute. TEC's copies are left out (`replaces_lines` in the neighbours' lines), and come back if the neighbour's file is
  missing. Day by day until 22 January the MWR is the same in both, and Ilévia has a live feed. Neither file has all of the 14, which has 32 to 74 trips a day: Germany's has two short ones in Aachen on 18 of the 28 days that TEC's lacks,
  TEC's has up to four that Germany's lacks, on most days none or one. The 14 has no live delays, whichever is used: Germany's feed only has alerts.
- **SNCB's trains are in the neighbours' files too:** DELFI has the S41, the R trains to Aachen, the RE18 and the Nightjet, Luxembourg's file the IC and RB, OpenOV the EuroCity and the RE18, SNCF's the TER to Lille (P81, K80), ÖBB's the Nightjet.
  They have SNCB's train numbers, so no line is left out: the [boards](#delfi-de) show such a train once. Checked on 2026-12-26 on an import of SNCB's file with those five countries': departures and arrivals of
  Brussels-Midi, Antwerp, Liège, Ghent, Mouscron, Luxembourg, Roosendaal, Maastricht, Aachen and both stations of Lille on 29 December, 12 and 16 January. 1,545 pairs of rows (of any two files, SNCB's or not) had the same number within a
  minute, and none is left twice. Left on a weekday in Luxembourg are two or three arrivals (4602, 5310, 5869) and two departures (4629, 5926), whose times differ by 2 to 5 minutes between SNCB's file and Luxembourg's, and in Liège two
  to four arrivals from Aachen that DELFI and OpenOV time differently. 1,467 trips on twelve routes, eleven of them across a border: none is suggested twice.
- **Lille:** SNCB's file has the station Lille Flandres almost 500 m from where SNCF has it. So the board at SNCF's position has only SNCF's listing of the trains to Belgium.
- **70 trains a day have two numbers** in SNCB's own file (Tuesday, 12 January; 30 on Saturday the 16th), with the same stops, platforms and times all the way: 2056 and 3855 on the S10. The boards had them twice (42 departures at
  Brussels-Midi on that Tuesday). The import lets such a train run once a day (`same_trips`), only where line, headsign, every stop, platform and minute are the same: 619 trips are left out instead of 79, no day of the 60 loses a train, and 29 of
  3,226 doubles are left (rows in another order). 15 of the 70 have two line names as well (13 are IC and S35, Antwerp–Charleroi; the others L and P, P and IC). They aren't in those numbers and stay twice, as people look for either.
  On a day with only one of the two numbers that one stays, because the boards know a neighbour's copy of the train by it: the 22:09 from Lille to Antwerp is 19743, also at SNCF, and of the 60 days only the last two have it as 744 as well. On a day with both, the file doesn't
  tell which one the neighbour has. If it is the other one, the train is there twice, as it was before (927 here, 19906 at SNCF, in Baisieux).
  With all countries' files the boards of Brussels-Midi have 13 departures twice on that Tuesday instead of 42, and Antwerp's 13: all of them are the IC and S35.
  Line, platform, minute and both ends alone wouldn't be enough: in ÖBB's file two S1 leave Wien Hbf together, and only one of them stops at Matzleinsdorfer Platz; in Karlsruhe two portions of the S52 come from different places.
- **STIB's file is short:** the one of 21 December ends on 17 January, De Lijn's on 28 February, TEC's on 22 March. A new one comes in by itself with the next import. Without one, Brussels has no STIB departures from the day after,
  though the apps still count its trams, buses and metro as there. The monitor alerts in the last three days of any of the four (from 15 January for this one; they have over 3,000 trips a day), and when one wasn't confirmed for more than a week (`max_age_days`).
- **Trips that differ only in their days** are merged (`--same-trips`): De Lijn 296,796 → 244,914, STIB 91,147 → 68,094, TEC (without those two lines) 178,876 → 59,874 for 60 days
  (the import of 27 December).
- **Size** (trial imports of 26 December, all countries without and with Belgium's four files, 473 → 477 datasets): the timetable grows from 5.3 to 5.9 GB, `tt.bin` from 2.73 to 3.00 GB, and MOTIS' heap during the import from 3.7 to 4.0 GB.
- **Searches outside Belgium** cost 11 % more CPU with it. With the faster search that came right before it (#1040, #1110 and #1111) they still need 21 to 23 % less than main without both on the morning of 26 December: 600 trips on three runners, four at a time,
  live delays on, MOTIS with 2.5 GB. The slowest twentieth takes 1.3 to 1.6 s, before 1.7 to 2.0 s. Six of the 600 cost over 10 % and 50 ms more than before, the worst 1.28 instead of 1.02 s of CPU. Nearly all that Belgium adds is in searches whose first arrival
  is more than six hours away: while such a search waits, it spreads over Belgium's buses too.
- **Answers:** 592 of the 600 are the same with and without Belgium, and one differs only in a name or a stop. The other seven have better or later trips. Four of them are "arrive by": the later trips fill the list, and the earlier ones are a page further on.
- **No live delays yet:** the portal has them, but polling them needs an account.
- **None is `required`:** if one can't be loaded, the import goes on without it.

### opentransportdata.swiss (CH)

- One dataset per timetable year (`timetable-2026-gtfs2020`, `timetable-2027-gtfs2020`, …).
  The year changes on the day after the second Saturday of December (Sunday 13 December
  2026); a year's file runs a few days into the next (2026's until 17 December 2026, with
  the new year's trips for those days; 2027's from 13 December 2026 to 11 December 2027).
  The 2027 file was there on 10 December 2026, three days before the change (how early it
  comes in other years isn't known). `download-transit.sh` takes the year that runs today
  (`{timetable_year}` in the dataset's `permalink`, which
  redirects to the newest upload) and downloads a new address even when its file is older
  than the last one.
- **Known gap before the change:** while the old year's file is imported, days after its
  end (17 December 2026) have no Swiss trips: in the 60-day import window, that is from
  mid-October until the change. The first import on the day of the change (the refresh at
  05:00 UTC, `owm-transit-refresh.timer`; the CI import at 05:05) switches files; until
  then the old file still covers that day, so in 2026 the morning of the change has no gap
  (the old file runs four days past it). Importing
  both files would need them merged into one feed (both use the same stop ids: as two
  feeds MOTIS would show each stop twice); not done yet (roadmap).
- Size: the old year's last file (2026-12-10) 346 MB zipped, 3.05 M trips, 4.4 GB of
  `stop_times.txt`; the new year's first file (2026-12-10) 130 MB, 1.14 M trips, 18.3 M
  `stop_times` rows. The import unpacks it and keeps the trips of its 60 days
  ([Import memory](#import-memory)): 1.46 M and 0.92 M trips.
- **Stay-seated transfers** (type 4: one vehicle running on as another trip): 339,743 rows.
  MOTIS 2.11.4's nigiri joins linked trips into every possible chain. Where a trip is listed
  twice (overlapping calendars) and linked to both copies of the next one, the chains grow
  exponentially: the CI import ran 61 min with a 10 GB heap, and a CH-only import stayed in
  "Stay Seated" for over 10 min ([motis#1637](https://github.com/motis-project/motis/issues/1637)).
  nigiri stops after 10,000 steps since
  [nigiri#433](https://github.com/motis-project/nigiri/pull/433) (October 2026, not in 2.11.4).
  `transit-prepare-feed.py` does the same before the import: of the 2026 file's 230,474
  groups, 12 chain in more than 10,000 ways (1,401 rows, 1,001 trips); of the 2027 file's
  113,084 rows, 436 are left out (335 trips). Every one of those trips also carries a
  `block_id`, which MOTIS joins as well: 1,338 of the 2026 rows and all 436 of 2027 link
  trips of the same block, none of which keeps another stay-seated transfer (nigiri then
  leaves the block to those), so only 54 links of trips that run in the imported days are
  lost (2026, first day 11 December; the import log prints the count). A sampled ride across such a
  link (bus 301 Tengen → Singen) stays one leg without a change even in an import with no
  type 4 row at all. CH alone with the window: 2026's file 16 s, 2.16 GB heap, 384 MB
  `tt.bin` (without any type 4 row: 22 s, 2.06 GB, 374 MB); 2027's (first day 13 December)
  prepared in 61 s at 220 MiB (2026's: 178 s at 422 MiB; `transit-prepare-feed.py` at this
  PR's head), imported in 22 s, 1.5 GB heap, 301 MB `tt.bin`. Zürich HB →
  Bern, Genève → St. Gallen, Lausanne → Chur and Chur → Zermatt plan with both files. Once
  MOTIS ships a nigiri with the fix, the step can go; nigiri's own limit isn't free either
  (where it stops, it adds the group's trips singly and doesn't join their block), so compare
  the plans before dropping it.
- **When the Swiss file can't be prepared** (`transit-prepare-feed.py` fails on it), it isn't
  imported from the zip (an hour and 10 GB, see above): the file of the last import is used
  again, and the report names it ([Feeds](#feeds)). Without an older file the import stops, and
  the live timetable stays the last day's for every country, because the feed is `required`:
  leaving it out would drop a whole country until someone looks. To import the others
  meanwhile, give the `ch` line in `scripts/data/transit-feeds.jsonl` an `off`.
- **Cost of adding CH to DE + NL + LU** (2026-12-11): the CI import took 1 min at a peak of 5.9 GB (heap
  5.2 GB; without CH 4.7 GB) and wrote 2.4 GB (without CH 2.0 GB; `tt.bin` 1.7 instead of
  1.3 GB; the 2027 file is smaller, 301 instead of 384 MB of CH). Served by the patched image
  **with realtime** (NL's three GTFS-RT feeds and DE's, applied every minute), the page cache
  evicted before each run, 3 minutes of updates, then `bench-transit.py direct` (stop to stop,
  no street legs; 220 plans, 160 departures, 207 trips with CH, 150 / 120 / 139 without):

  | Limit | with CH: plan p50 / p95 | departures p95 | heap | without CH: plan p50 / p95 | departures p95 |
  |---|---|---|---|---|---|
  | 1.5 GB | 867 ms / 3.7 s | 12 ms | 0.22 → 0.38 GB | 979 ms / 3.2 s | 7.7 ms |
  | 2 GB | 1,010 ms / 2.9 s | 8.5 ms | 0.29 → 0.40 GB | 612 ms / 3.1 s¹ | 0.9 ms¹ |
  | 2.5 GB | 630 ms / 2.3 s¹ | 1.0 ms¹ | 0.29 → 0.48 GB | 1,025 ms / 3.4 s¹ | 5.9 ms¹ |

  (heap: after 3 minutes of realtime → after the benchmark. ¹ OpenOV's last update before the
  benchmark failed to parse (its rate limit: this test fetched it directly, not through the
  transit service's relay); whether the earlier minutes' updates applied isn't in the kept
  log, so these runs may have had little or no realtime.) No OOM kill at any limit; every
  run filled its limit with page cache. Plan times vary ±40 % from run to run on this shared
  host (see the baseline's non-monotonic column), so CH costs no measurable plan time; what
  the smaller limits show is departures and trips getting slower (p95 12 and 34 ms at 1.5 GB
  against 8.5 and 14 ms at 2 GB, both runs with realtime) as the timetable no longer stays
  cached. 2 GB (the 16 GB
  box) is fine; 1.5 GB (8 and 12 GB boxes) works, a little slower. More on the 16 GB box
  needs the memory from elsewhere (its limits add up to 15.2 of 16 GB): lower
  `VALHALLA_MEMORY` by as much as `MOTIS_MEMORY` goes up.
- Swiss stops get no fare: `fares.rs` has no rule for Switzerland (and its SLOID stop
  ids look like IFOPT ids, so their country stays unknown). The feed also has German stations
  (823 in the 2026 file, 525 in 2027's; UIC numbers 80…, "ch_8014586" is Konstanz) and German
  bus stops (3,754 in 2027's, 8,644 stop ids with their platforms: SLOIDs with the DiDok
  country 11, "ch:1:sloid:1100018" is Schönau, a platform without a SLOID of its own
  "ch:1:sloid:1102158_gen:missingSLOID_pf:10"; 18,953 trips of Südbadenbus, RAB and others run
  only on them), and MOTIS sometimes
  shows its copy of a German ride: the S62 Konstanz → Singen at 16:06 on 2026-12-15 came as
  `ch_8014586 → ch_8014558` (other trains there and at Lörrach as DELFI's). A bus stop is there
  twice, DELFI's and the Swiss feed's, a few metres apart: plans from DELFI's (Zell → Schönau,
  bus 7300) used DELFI's buses, the Swiss stop's departure board lists the Swiss copies.
  `country` in `fares.rs` reads both kinds as German (and UIC 84, 82 as NL, LU), so such a ride
  keeps its Deutschlandticket. Likewise 1,739 Austrian bus stops (DiDok 12, Vorarlberg mostly)
  with 9,594 trips, more than Austria's note promises.
  MOTIS takes a transfer row's time for the stop, whatever trips the row names (the smallest
  per stop): 67 stops of the 2027 file, nearly all German border bus stops, get 0–1 instead of
  1–5 min.
- **After a merge that adds or drops a feed's country notes or credit:** the timetable comes
  with the next import, the web app only with its deployment (`OWM_VERSION`,
  [hosting.md](../hosting.md)): until then the old build shows its notes and credits above the
  new results. Deploy the web app with the import; installed Android apps keep theirs until
  they update.
- The 2026-12-10 attempt (PR #131) imported the zip as it was: 87 min instead of 1, the 13 GB
  limit hit (swapping) and a 6.9 GB `tt.bin` instead of 2.1 GB. That was before the import
  unpacked feeds (PR #127).

### Prague, Brno and Plzeň (CZ)

**Czechia is covered in part**: Prague with Central Bohemia, South Moravia and the city of Plzeň. The
apps say so under every result there (`GAPS` in `apps/web/src/transit/coverage.ts` and Android's
`TransitCoverage.kt`). Trains are in it as far as the two regions' tariffs reach, and those across the
border that DELFI has, FlixBus' coaches among them (Prague to Brno or Olomouc too). The country's own
long-distance trains and coaches are missing.

**Prague's metro, trams, buses and ferries are there for 14 days only**, its trains to the end of the
timetable year (file of 2026-12-23: until 2027-01-05). A search for a later day finds trains and coaches, but
no metro. So the notice in the apps says "some only for the next two weeks", the file has to be
downloaded daily, and the import's report calls for a look when most of its trips end within days. Brno's reaches four months ahead, Plzeň's six.

- **Licences**, read at the publishers on 2026-12-23. Prague: "Data, která lze stáhnout přímo zde z webu,
  jsou … opatřena licencí CC-BY", naming the author and any changes. Brno: "CC BY". Plzeň: "Data jsou
  opatřena licencí CC_BY. Data lze šířit dále, je potřeba uvést autora dat a případné změny".
- **Outside those networks.** The ministry’s [national schedules](../research/2026-12-licences-east.md#czechia)
  have open catalogue records. We still need usable stop positions and a way to apply updates and avoid
  duplicate trips. The Oběhy conversions add OpenStreetMap data. We could not verify the rights to
  the separate Olomouc and Zlín feeds either.
- **Transfers between two trips** (`trip_transfers`). Prague's and Brno's files say for single pairs of
  trips that one waits for the other. MOTIS takes such a row for everybody at the stop: 0 min to change
  at 231 of Prague's stops and 365 of Brno's. So the import leaves out these rows. Those between
  two stops stay, after everybody's: they only keep a change possible that the publisher allows these trips
  ([why](../../scripts/data/transit-motis/README.md#a-publishers-time-to-change)).
  The apps don't promise the connection the publisher guarantees, but show it when the time is enough.
- **Some trains are there twice.** At Praha hl.n. it was 30 of 508 departures on 2026-12-28: 29 of DELFI's line "CD 070" (to
  Všetaty, Turnov and Mladá Boleslav), which Prague's file has as S3, R21 and R43, mostly further than DELFI's, and railjet 172.
  The two copies end at different stations, so MOTIS doesn't merge them. DELFI's line can't be left out: on 857 of its 6,294
  trip days until 2027-02-21 Prague's file has no single train with the same stops within 5 minutes (22 of its 370 trains, 16
  of them on no day; DELFI's file of 2026-12-19, Prague's of 2026-12-24). Whether those trains run or DELFI's file is out
  of date, we don't know.
- **Plzeň's file** has no headsigns (MOTIS shows the last stop), no line colours and no platforms.

### France (FR)

**France is covered in part**, and the apps say so under every result there (`GAPS`, as for Czechia).

- **There:** SNCF's trains in the whole country (TGV, Ouigo, Intercités, TER), Eurostar, Trenitalia and Renfe; the
  local transport of Paris and its region ([below](#paris-and-its-region)); the
  city networks of Marseille, Toulouse, Lille, Bordeaux, Nice, Nantes, Strasbourg, Rennes, Montpellier, Grenoble, Caen and about 300
  others; most regional coaches; some ferries.
- **Missing:** the local transport of **Lyon** (the open file is a changed copy from a third party, the
  operator's own asks for a login), and [three small networks](transit-timetable.md#files-with-times-to-change-of-their-own) whose
  files end on 31 December 2026. [Four records](../research/2026-12-licences-west.md#france-and-cross-border-services) still lack an unambiguous grant.
- **Hauts-de-France.** The region's catalogue specifies ODbL for the bus files. We use seven covering Nord,
  Aisne, Somme and Pas-de-Calais. Oise waits for republication of adjusted transfers. School services stay out.
- **Files that end soon.** Of 375 files downloaded on 2026-12-23 one ended within a week, 66 more within two (mostly
  on 31 December or in early January), 271 went on for over three months. Without a new file from its publisher such a network drops out.
- **Names.** SNCF's file has internal line codes for the TGVs and Intercités ("601A", "631B"). The transit service shows
  "TGV 6607" and "IC 5955" instead, like "ICE 104" ([`names.ts`](../../apps/transit/src/names.ts)): a long-distance
  train whose line has such a code gets its train number, and is "ICE" or "OUIGO" where SNCF's stop ids say so
  (their product "Train" is Ouigo's slower trains, such as Paris – Nantes). Line "INCONNU" (some night trains) likewise. "K200", "C7" and "P34" are the regions' own line names and stay. Where
  a file has a code for the direction ("5802"), MOTIS shows the last stop
  ([what we change](transit-timetable.md#what-we-change)).
- **Local lines across the border** are often in both countries' files. All local lines near the border were
  compared with Germany's, Switzerland's, Luxembourg's and the Dutch file on 2026-12-24 (two days, up to 1,971 French
  lines a day). Nearly all run at the same minutes in both: MOTIS joins some, and the boards list the others once. Two did not, and stood on the boards
  twice with different times: Strasbourg's tram D (DELFI's copy) and Basel's tram 3 to Saint-Louis (Distribus' copy, 5 min
  late). A third, the Saarbahn to Sarreguemines, is "T34" in SNCF's file with two stops only. The operator's own
  file counts: its line in the list leaves out the other copy (`replaces_lines`). Should the operator's file be missing
  or end within 14 days, the other copy is back with the next import. (The import has 60 days: if the operator's file ends
  between, the days after its end have neither copy until then.)
  That Strasbourg's file is the right one for tram D shows its own notice for 24 December 2026 ("trams 24.12", made on
  10 December): the last trams leave Poteries at 18:35 (Homme de Fer 18:53, Kehl Rathaus 19:19) and Kehl Rathaus at
  18:27 (Homme de Fer 18:54, Poteries 19:11). The file has both, to the minute at each of those stops.
- **The same trip in two files.** MOTIS keeps one copy, and with it that file's stops and the times to change there.
  Of two equally good copies the one from a country's main file stays (`required` in the list: Germany's,
  Switzerland's, Luxembourg's and the Dutch one). Otherwise most Swiss trains into France would move to SNCF's
  stops, and lose Switzerland's times to change and SBB's occupancy forecasts
  ([our MOTIS](../../scripts/data/transit-motis/README.md)).
  Trains across the border are also in two files, see [DELFI](#delfi-de).
- **Eurostars to and from the Netherlands** are taken from the Dutch file only (`replaces_lines` in its line). It says
  where NS sells no ride: within the Netherlands, and between the Netherlands and Belgium on the London trains.
  Eurostar's file has no such rules, so MOTIS took its copy as the one that allows more, offered those rides, and
  moved the trains to a stop 240 m away: boards at Rotterdam lost them. Of the 3,448 trains until March in
  Eurostar's file the Dutch one has all but 35, on ten days whose changes it doesn't know yet, as today.
  Eurostar's file still has the others: Paris, London, Brussels and Cologne. 127 times until March it has a train between Paris
  and Brussels under two numbers (9300 and 9400), and boards list both.
- **Known limit: check-in for London.** Eurostar's file has a column `checkin_duration` (45 minutes on all lines to and from
  London, 0 on the others). It isn't part of GTFS, and MOTIS doesn't read it: a search can offer a change to a London train
  that leaves too little time for the border control. The Dutch file's London trains have the same problem without France.
- **Delays of a train that is in two files.** The delays reach the copy that stayed by the stop's number in the trip. SNCF's
  and ZOU's feeds have no numbers, only stop ids, which that copy doesn't have: MOTIS had the train, but not its delay. Our build
  goes by the order of the stops, else takes the closest one ([README](../../scripts/data/transit-motis/README.md#the-same-train-in-two-feeds)). On one copy of all live feeds
  (2026-12-24, 9:17) that gave delays to 409 of 419 SNCF trains in the Swiss copy (none before), and to 278 instead of 35 of
  ZOU's 316 trips in SNCF's or the Swiss copy. Of the other 20,922 trips asked for only 38 changed, by a few minutes, and not because
  of this: envia and Kicéo send two different updates for some trips at two addresses, and MOTIS shows them in turns.
- **SNCF's notices.** They name a train without its day, so MOTIS showed none of them. Our build gives a notice to a train if exactly
  one run fits its period ([README](../../scripts/data/transit-motis/README.md#alerts-for-a-train-without-its-day), numbers in [#869](https://github.com/JannikHerter/openwebmap/pull/869)), otherwise to none. After a headline
  that says nothing ("Plus d'information :") the transit service adds the description ([Service notices](#service-notices)).
- **Cancelled trains with a notice** were offered as running until the build of 2026-12-24 (Eurostar 9338 that day): MOTIS made
  a live copy of a train for its notice, and that copy wasn't cancelled.
- **Not proven yet: Eurostar's delays.** MOTIS found the train for all 397 updates of the trains taken from its file, but only one train had
  new times at that moment, and it wasn't among those checked. The other updates cancelled trains or stops, or had no data.

**What France costs the searches of today's countries** (2026-12-24: 240 searches, 60 of them near the French border, on days
from 27 December to 5 January; two servers on one GitHub runner asked in turns, each with 2 GB and 3 processors; the file
cache emptied before the start, all realtime feeds applied every minute). Compare within a row only, each ran on another
runner. "Before" is the MOTIS until 23 December, "faster" the one with the changes for all of Europe. Czechia is in
none of the timetables; both together weren't measured.

| | Processor time, city / mid / long / near | One client, slowest 20th of long trips | Four clients, median / slowest 20th / slowest | Over 3 s, four clients | Read from disk |
|---|---|---|---|---|---|
| Faster MOTIS, without → with France | ×1.23 / 1.19 / 1.21 / 1.24 | 2.8 → 3.3 s | 0.5 / 3.3 / 8.3 → 0.6 / 4.2 / 9.8 s | 21 → 24 | 1.1 → 1.6 GB |
| **Before, without France → faster, with France** | ×0.67 / 0.52 / 0.81 / 0.62 | 2.6 → 2.9 s | 1.0 / 4.0 / 6.6 → 0.5 / 3.5 / 8.4 s | 35 → 19 | 1.8 → 1.5 GB |

So France makes searches about a fifth more expensive on average (91 of 240 by over 10 % and 50 ms), and with the faster
MOTIS most are still cheaper than before.
The slowest get slower: Purmerend to Laterns, from a Dutch to an Austrian village, takes 8.4 instead of 6.6 s with four
clients. 20 of the 240 searches cost over 10 % (and 50 ms) more than before, up to 2.1 times. The answers: 206 the same,
28 with a better or an additional trip, 5 with another name for a stop or line, and one where earlier trips push a later
one off the first list. Of 1,335 trips in the first lists 27 are pushed off in that way: paging on finds all of them.

**Searches within France, and memory.** The same with 180 searches within France between the others, from a station to a
place 2–8 km, 50–150 km and over 300 km away. The slowest took 3.2 s alone and 6.9 s with four clients (near Montpellier to
a village in Aisne); the long ones 0.85 s in the median and 2.1 s for the slowest 20th, alone. Right after the start one took 9.3 s.
Everything France's MOTIS touched was 1.6 GB of file and 0.3 GB of its own, up to 0.7 GB with four clients. So **2 GB just
do**: it read 44 MiB a second time in the whole run. The MOTIS before, without France, read 121 MiB again, but the faster
one without France nothing, and it stayed at 1.7 GB; with France it used the whole limit (138 MiB read again in the table's
first row). So France takes the reserve the faster MOTIS had brought. At 3 GB nothing was read
twice, and no search was measurably faster. Another large country will probably need more than 2 GB: measure it with the import that adds it.
No errors, never out of memory.

**What changes for today's countries at the border** (2026-12-24, today's timetable and the one with France side by side):

- **Trips.** All 570,413 trips that stop within 700 m of a stop of the French files, on six days until 16 February: 569,567 the
  same, 575 as another file's copy at all stops, 185 by two copies together, 86 only in part, none gone. The 86 are all of Strasbourg's tram D.
- **Connections.** 2,100 questions near the border: of 11,469 connections 18 (0.16 %) have no equally good one within two
  minutes any more, all 18 with tram D. 3,322 connections of the new lists beat today's.
- **Boards.** 1,500 places near the border, two whole days, 1.12 million departures: none missing but 119 of tram D, 460 a minute or two off. 271 more
  second listings than today's 287, and why the boards' rules leave them: one file has the bus to its end and the other a round trip or only a part
  of the way (169: Forbach's line 30, there and back in the French file, is 105 of them; coaches that a city's file has to its border), the stop is 150 to 225 m away
  in the other file (60: Évian, Annemasse), DELFI calls SNCF's coach only "Bus" (30), and coupled trains with two numbers and two
  destinations (12, not double at all).
  MOTIS itself has 7,690 trips of the six days twice that it had once before; the boards' rules hide the others.
- **Occupancy forecasts.** All 49,162 sections with one still have it.
- **Elsewhere.** 6,101 stops more than about 20 km from France's, and around Rotterdam, Amsterdam and Schiphol, two whole days: all 249,204 departures the same.

#### Paris and its region

`fr-idfm` is Île-de-France Mobilités' file of all networks: metro, RER, Transilien, trams, buses, the
funicular of Montmartre and the cable car C1.

- **No delays, no notices.** The live times are only at IDFM's own platform PRIM, with an account and a key. So the times shown are the planned ones.
- **TER** are in SNCF's file too, with delays: IDFM's copies are left out (`drop_agencies`). Of 330 on 29 December 2026 SNCF's file has 328 at the
  same times and the other two up to 4 minutes apart.
- **Doubles:** none between the two files at 15 stations checked.
- **Directions:** RER and Transilien have a mission code there ("UZAR"). MOTIS shows the last stop
  ([what we change](transit-timetable.md#what-we-change)).
- **Times to change** come from the file (193,577 pairs of stops), and none is made shorter
  ([our patch](../../scripts/data/transit-motis/README.md#a-publishers-time-to-change)).
- **Size** (GitHub's runner, 2026-12-26, all 474 files): the timetable's file grows from 2.95 to 3.11 GB (5 %), the import's peak heap from 3,820 to 3,990 MiB.
- **Speed** (720 questions, live data, MOTIS with 2,560 MB, three runs): searches with the same answer take 8 to 13 % longer. It depends
  on the distance, because the search really goes through Paris' network: 1.6 times the processor time within 200 km of Paris, 1.08 times up to 400 km,
  1.01 times beyond 1,300 km. Both were measured with MOTIS before it stored equal times once. With that change and Paris (2026-12-27) the same questions take
  24 % less processor time than before it without Paris, and the file has 2.73 GB.

### Seven small countries

Slovakia ([its trains](#slovakias-trains) came later), Slovenia, Croatia, Serbia, Albania, Latvia and Iceland. In most the open file is one city's or
only the trains', and the apps say so under a result (`GAPS` in the coverage lists), for all seven. Read and compared on 2026-12-24:

| | Has | Valid until | Compared with the publisher's site |
|---|---|---|---|
| SK | Bratislava's city transport | 31 Dec 2027, **starts on 1 January 2027** | not possible: it refuses automated visits |
| SI | trains and the buses between places, not the city lines (Ljubljana, Maribor and others) | 2 Jan 2028 | Ljubljana to Bled, 5 January: the first 17 of 35 buses the same |
| HR | Zagreb's trams and buses | 31 Mar 2027 | tram 6, holiday timetable: the first hours the same to the minute |
| RS | Belgrade, its suburbs, Niš ([Kragujevac](#portugals-cities-kragujevac-and-monaco) came later) | Belgrade 2029, Niš **31 Dec 2026** | tram 14 on a working day: the same |
| AL | Tirana | 31 Dec 2027 | not possible: the site has no timetable |
| LV | Vivi's trains | 13 Dec 2027 | not possible: it refuses automated visits |
| IS | Strætó | 14 Mar 2027 | route 1 on 24 December, a special timetable: the same |

- **Belgrade has no public holidays in its file for 2027:** on 1 January it shows the weekday timetable. We take it as published.
- **Niš** publishes one file a year, 2026's on 21 January (its version is of 26 December 2025). So the city can be
  empty from 1 January for some weeks: no departures, no trips, the apps' notice stays. The import goes on, names the ended file
  in its report and takes the new one by itself.
- **Zagreb** gives white as the colour of all its lines: white counts as no colour.
- **Slovenia** writes the train's number behind the class ("EC 114"): `transit-prepare-feed.py` reads the class from it,
  and `names.ts` the number of its long-distance trains and of regional ones with three digits or more, so that the boards of Ljubljana and Jesenice list those once that Germany's or Austria's file has too.
  If both files' trips end at the border, the board has Slovenia's destination: "Jesenice" for EC 114, which goes on to München.
- **None is `required`:** if one can't be loaded, the import goes on without it.
- **Off:** Latvia's intercity buses: the server answers GitHub's runners, where the import runs, with 403.

### Finland, Norway, Sweden, Ireland and ÖBB

National files with every operator, so for the first four countries the apps show no note. Read, counted and tried
on 2026-12-24 (Tuesday, 12 January 2027):

| | Trips a day | Trains | Not in it |
|---|---|---|---|
| FI | 58,200 | VR's 1,222 | |
| NO | 74,400 | 2,054, all operators | |
| SE | 130,400 | 4,199, all operators | |
| IE | 25,400 with the ferries | 880 | Northern Ireland but the trains to Belfast: its file is no longer on the publisher's page |
| AT | 6,800 | ÖBB's 6,296, Montafonerbahn's 58 | the cities, Postbus, Westbahn (partly in DELFI's file): `GAPS` |

- **Names and classes.** Norway's long-distance lines are F4 to F7, Ireland calls most of its lines "rail" (now "Irish Rail"):
  `rail_lines` in the list. ÖBB's lines are codes ("A3") that trains of several classes share, but every train's number has its
  class: `"rail_class": "numbers"`, and the apps show "RJX 662", "IR 585" and, for a regional train without a line ("202-T"), its number. Sweden has the number of a long-distance train as its line ("385"), which
  the apps would call "ICE 385": the transit service puts the operator before it, "SJ 385" (`apps/transit/src/names.ts`).
- **Trains that two files have.** Norway's file has 112 of Sweden's (SJ, Öresundståg, Snälltåget), without numbers and none
  longer: they are left out while Sweden's file is good, and Vy's four Göteborg trains from Sweden's file (`replaces`). With them go about four
  short trips a day that Sweden's file lacks (Boden to Luleå, Göteborg to Halmstad). DELFI has 717 of ÖBB's,
  607 with the same number: the boards show those once. Of the others most are night trains whose parts have numbers of their own.
- **Across the border** ÖBB's trains end at the first station: RJX 133 "to Venezia Santa Lucia" at Tarvisio. Some go on as a second trip
  (RJX 63 from Hegyeshalom to Budapest), or are whole in DELFI's file. Wien to Venice by day has no answer without a change.
- **Two trains, one departure:** ÖBB's coupled trains (RJX 162 and RJX 562 between Vienna and Innsbruck) are two trains with two destinations, and stay two.
- **Sweden's licence** names "Data from the GTFS Sverige 2 API". We take the file from the publisher's open archive of the same
  data, which is one version behind the one that a free key gets.
- **Finland's licence** is the one of all of Fintraffic's open data; the page with the file doesn't name one.
- **To book ahead:** Sweden's file has 4,261 trips of shared taxis (`route_type` 1501), most only on request. The apps don't say so yet, as for
  Germany's on-call buses.
- **None is `required`:** if one can't be loaded, the import goes on without it.

### Spain, Portugal, Italy and Poland

Only what is open, read on 2026-12-24:

| | There | Missing |
|---|---|---|
| ES | Renfe's trains, long-distance to suburban; Barcelona's FGC, AMB buses and Catalan intercity buses; buses in the Madrid region, the Valencian Community, Málaga, Mallorca (with metro and trains); Madrid's light rail; Bilbao's metro; [the Basque Country](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki) | Madrid's metro and EMT city buses, Barcelona's TMB metro and buses, most cities; Iryo and Ouigo |
| PT | Lisbon's region (Carris Metropolitana), Cascais, Lisbon metro, MTS trams, Coimbra regional buses; [later](#portugals-cities-kragujevac-and-monaco) Lisbon's city buses and trams, Fertagus' trains, Tâmega e Sousa, Madeira | **CP's trains**, Porto and other cities |
| IT | Rome, Milan, Genoa, Calabria, Lecce, [South Tyrol](#south-tyrol), Trentino including R35, Tuscany’s buses, Arezzo, Venice and EAV in Campania; [Lombardy's regional trains, Sardinia, Bologna, Ferrara](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki) | **all other trains** but those in the neighbours' files; every other city |
| PL | Kraków, Gdańsk, Szczecin; [Łódź and Gdynia](#łódź-gdynia-budapest-and-estonia), [Poznań](#poznań), GZM, some POLREGIO services, [Koleje Małopolskie and six more cities](../research/2026-12-licences-pl.md#direct-sources) | many other trains, [Warsaw](#warsaw) and other cities |

- **The apps say it.** A trip from Milan to Rome finds a coach and no train. So the note under a trip in Serbia, Bulgaria and Hungary says that most
  trains are missing and there may be one (`noTrains` in both coverage lists), in Portugal and Italy that some cities' metros are missing too (`noTrainsOrMetros`), and in Poland it names Warsaw's metro
  (`noTrainsOrWarsawMetro`). Austria, Croatia, Romania, Slovakia and Spain have trains but little local coverage (`noCities`).
- **Renfe's trains in two files.** Its regional trains are in the file of the suburban ones too, some of them only as far as that network goes.
  Trips that the regional file has whole, on all their days and for all their passengers, are left out of the suburban one (`not_in`).
  Many stay: in the regional file one often can't board or leave between the stations of a city's suburban network, so those rides are only in the other file.
  Such a train can be on a board twice.
  Where a train goes on as another trip of the suburban file (`block_id`), its part is left out only if the regional train also has every ride from and to the other parts. Compared ride by ride
  from 18 December 2026 to 1 March 2027, none is missing. The price: about ten more trains a day can be on a board twice, between Vinaròs and Castelló and around El Escorial.
- **Cercanías and Rodalies.** Renfe publishes [trip updates](https://data.renfe.com/dataset/horarios-viaje-cercanias) and
  [alerts](https://data.renfe.com/dataset/incidencias-avisos) every 20 s under CC BY 4.0. We ask for each once a minute.
  In the [26 December trial](../research/2026-12-transit-followup.md#spain), MOTIS matched 357 of 361 updates. The four misses were trips removed by the import at the time.
  The updates had no start date, so MOTIS finds [the day](#delays-that-cant-be-right) of each trip.
- **Padded ids.** The suburban file pads the line ids of `routes.txt` and many trip ids of `trips.txt` with blanks, but not where other files name them.
  MOTIS takes them for other ids: 78 of 130,290 trains were left, without a word. The import trims both now, in every file.
- **Classes:** AVE and Avlo are high-speed, Intercity long-distance, the others (Avant, Regional) regional: `rail_lines`.
- **How long a file lasts.** Gdańsk's covers two weeks and is made anew every day, Milan's about a month. Both come in anew by themselves. Milan's of
  1 December has only a third of its trips from 28 December on, and none from 1 January, and Rome's metro is only there for some days ahead: so the note says "partly only for the next days".
  Six files end with 2026 and had no successor on 24 December: Lisbon's metro, Messina, Florence's trams and three small operators near Bilbao. [Lisbon has a successor](../research/2026-12-licences-west.md#portugal)
  as of 28 December. The others wait for one. The import's report names files that end within seven days.
- **Licences:** CC BY 4.0, Szczecin and South Tyrol CC0, Rome CC BY-SA. The [Italian catalogue](https://www.dati.gov.it/)
  gives the wrong licence for Rome. It says CC BY 4.0, the [city's own page](https://dati.comune.roma.it/catalog/dataset/c_h501-d-9000) "Attribuzione - Condividi allo stesso modo",
  without a version. We take 4.0: the page it links puts that first, as the only one for data. The pages of Milan, Genoa, Lecce, Trento and
  Tuscany agree with dati.gov.it (2026-12-25), Calabria's is gone. Madrid has [terms of its own](https://www.crtm.es/licencia-de-uso):
  any use, with "Powered by CRTM" and a link, and data that is kept current. Bilbao's asks not to alter the content.
- **Off:** Palermo (its page names CC BY-SA and ODbL, and the file is of July 2024), Piedmont (its server doesn't answer GitHub's runners).
- **None is `required`:** if one can't be loaded, the import goes on without it.

### Slovakia's trains

All passenger trains in Slovakia, from the railway's own timetable (`sk-zsr`), read and compared on 2026-12-25: 2,069 trains on Wednesday, 20 January 2027, 907 stations,
valid until 11 December 2027. ZSSK's trains, RegioJet's and Leo Express', those across the border for their whole run (Budapest to Kiel, Košice to Vienna, Praha to Žilina).
We have city transport in Bratislava and Prešov. Most cities and the regional buses are missing (`noCities`).

- **Licence:** the [record](https://data.slovensko.sk/datasety/ebeeedf1-aca2-451a-bdc0-35d536714888) names CC BY 1.0 for the work and the database.
- **Address:** each upload has a new one. `dcat:` asks the catalogue's SPARQL service for the dataset's zip, and refuses if there are two.
- **Classes:** the file has its expresses ("Ex 44") as interregional and Leo Express without a class. Both are long-distance: `rail_lines` with "Ex #=102". ÖBB has the
  same trains as EC, and the boards join two copies of a train only within one class.
- **Trains that a neighbour's file has too**, compared call by call for every day from 2 January to 28 February:

  | | Of ŽSR's 2,304 trips | What happens |
  |---|---|---|
  | ÖBB | 108, most only up to the border | the same numbers: boards list them once |
  | Brno | 36, without numbers | 54 trips that ŽSR has whole are left out of Brno's file (`not_in` with `not_in_m`, stations at most 300 m apart) while ŽSR's is good. Checked with other code for 75 days: 1,378 rides left out, each is at ŽSR on that day at the same minutes |
  | DELFI | 15, Štúrovo to Děčín | the same numbers |
  | Prague | EC 120 and rj 270 | they were regional trains on "R18" and "R19" there. With `"rail_class": "numbers"` they are "EC 120" and "rj 270", long-distance, and the boards list them once |
  | Switzerland | 5, Zürich to Feldkirch | the same numbers |

  This comparison predates [POLREGIO](#regional-and-city-timetables).
- **Twice on a board:** the part between Veselí nad Moravou and Myjava of trains that go on in Brno's file (to Hodonín, Břeclav or Zaječí): one on a weekday, eight on a Saturday, nine on a Sunday.
  ŽSR has only that part, and without Brno's the ride on would need a change.
- **Trial import** (2026-12-25, whole-day boards of 13 and 16 January and 17 February at 20 stations): on the boards of Bratislava, Petržalka, Žilina, Košice, Kúty and Štúrovo every
  train stands once. No train is gone: Brno's "R50" without a number is now RegioJet's "RJ 1044" at the same minute.
  - **rj 174 and rj 175 stood three times** at Břeclav, Brno and Pardubice, one of them also at Děčín: Germany's file has each of them twice, split at Děčín, and ŽSR's goes further than both.
    That was before the boards joined a train that a file has in parts (#1098, [below](#stop-boards)). On 2026-12-26, still without ŽSR's file, rj 174 stood once at Brno.
  - **Size:** too small to measure against the timetable before (5.7 GB, `tt.bin` 3.22 GB, heap 4.4 GB). All of the 435 feeds together import in 8 min.
- **Not `required`,** but watched (`max_age_days`).

### Portugal's cities, Kragujevac and Monaco

Read, counted and prepared as the import does on 2026-12-25 (Tuesday, 12 January 2027):

| | Trips a day | There | Valid until |
|---|---|---|---|
| `pt-carris` | 11,383 | Lisbon's city buses and trams | 4 July 2027, new daily |
| `pt-madeira-siga` | 3,850 | the buses of all of Madeira | 31 August 2027 |
| `pt-tamega-e-sousa` | 1,408 | regional buses east of Porto | 31 December 2027 |
| `pt-fertagus` | 156 | Fertagus' trains, Lisbon to Setúbal over the bridge | 14 March 2027 |
| `rs-kragujevac` | 1,048 | the city's buses | 31 March 2027 |
| `mc` | 1,328 | the buses of Monaco | about two months, new daily |

- **What the apps say.** Portugal stays `noTrainsOrMetros` because CP's trains and Porto's metro are missing. Serbia stays `noTrains`. For Monaco they show no note: its buses are complete, and the French trains that call there are in SNCF's file.
- **CP's trains stay out.** The file of Tâmega e Sousa has a copy of them, and CP's own [record](https://nap-portugal.imt-ip.pt/nap/multimodalsupplydetail/176) says
  "Sem licença" (no licence). `only_agencies` names the region's four bus companies, not CP as the one to leave out: if CP is ever written otherwise there, its trains still don't come in.
  If a bus company is, its buses are missing.
- **Nothing twice**, compared stop by stop and minute by minute for Wednesday, 20 January: of Carris' trips 8 of 11,383 have times in common with one of Carris Metropolitana, all of other lines, so chance.
  Fertagus and Monaco have no trip in common with CP's file, SNCF's, the region's and the coaches'.
- **Lisbon's trams** are buses in Carris' file: `bus_lines` makes 12E to 28E trams, and Bica's and Graça's funiculars and the Santa Justa lift funiculars (GTFS has no lifts). 51E stays a bus: it runs
  a loop in place of the Glória funicular. A new tram line has to be added there.
- **Kragujevac** has no buses on 1 January in its file. We take it as published.
- **Size:** the six add 109 MB on disk (5,665 → 5,774 MB; `tt.bin` 3,220 → 3,261 MB) and 9 MB of heap to the import. In the trial import all six find trips, and 3,000 trip pages opened from boards at 30 places all answer.
- **Licences:** the Portuguese ones stand in the records of the [national access point](https://nap-portugal.imt-ip.pt/), whose pages need JavaScript.
- **None is `required`:** if one can't be loaded, the import goes on without it.

### Romania (RO)

All trains, no city's buses, trams or metro: the apps say so (`noCities`). GitHub's runners, where the import runs, can't download the files: on 2026-12-25 every connection to data.gov.ro
timed out (30 s), no refusal, no answer at all. On 2026-12-26 it answered our server at once (HTTP 200 in 0.4 s, no bot check). So [our server fetches them](#feeds) and makes the GTFS (0.9 s, 140 MB
of memory, 0.28 MB), and the import takes that. Neither feed is `required`: without them the import goes on.

- **What it asks for:** seven catalogue entries a day (CFR's has 50 KB), and the XML files (19 MB together) only when one has changed, usually once a year.
  All of it together, the conversion included, ends with the time of the daily fetch (5 min), so a slow portal doesn't hold up the other files.
- **What it passes on:** the GTFS we made, not the XML. `ro-rail.json` and `ro-ferotrafic.json` beside it say so, with the sources of the positions.
- **What needs somebody** (the converter's `LOOK:` lines) goes with the file, in the header `x-notes`, to the import's report.

The trains of all seven railway companies, from the official timetable: one XML file per company and year on
[data.gov.ro](https://data.gov.ro/organization/sc-informatica-feroviara-sa), by S.C. Informatică Feroviară S.A. under the
[OGL-ROU-1.0](https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf) (Ferotrafic's: CC BY 4.0, so it is a feed of its own).
`scripts/data/transit-ro-gtfs.py` makes GTFS of them. Read, counted and compared on 2026-12-25, timetable 2026-12-13 to 2027-12-11:

| | Trains and buses in place of trains | Stations | Zip |
|---|---|---|---|
| CFR Călători, Regio Călători, Transferoviar Călători, Interregional Călători, Softrans, Astra Trans Carpatic | 1,994, on a Tuesday in January 1,781 | 1,592 | 0.28 MB |
| Ferotrafic TFI | 24, a day 20 | 34 | 4 KB |

- **The files explain little.** Which stops are for passengers and what the bits of the days mean is worked out from them, see the script's
  header. Times: of 3,736 on the pages of Transferoviar and Astra (254 trains), 3,452 are the same to the minute. Nearly all others are at stations we leave
  out; five trains differ by 3 to 12 minutes (10300, 10321, 10323, 10341, 18623).
- **Days.** Bits 0 to 6 agree with those pages, and Astra's days around the holidays do. "Also on" (7) and "not on public holidays" (9) are concluded from the files: trains whose days are
  listed one by one with bit 7 run on weekends and exactly the holidays, and calendars with bit 9 are cut around them. No page confirms it.
  Transferoviar's page has 11 trains only on some weekdays (Ploiești to Măneciu and Slănic: 10237, 10241, 10246, 10247, 10248, 10251, 10253, 10254, 10258, 10259; Galați to Bârlad: 10341) that the official file
  lets run daily. We keep to the file.
- **Trains that don't run as the file says.** The converter prints each case:
  - *A bus runs instead.* Where "Auto N" and train N of a company have a stretch in common on a day, the train loses it on that day. In 2027 that is 9553 from Orșova to
    Caransebeș and 9192 from Caransebeș to Băile Herculane, from 16 February on. A bus that only goes on from the train's last station cuts nothing.
  - *One train under two numbers:* same company, same ends, the same minute at one end and at most 20 minutes apart at the other. The number with fewer days stays, it was made for
    them: 5057 on its 49 Fridays instead of 5055, 11292 instead of 14272, 11293 instead of 14273, 11508 instead of 11506 on one day. CFR's 1786 and 16028 leave Craiova at the same minute too, but
    arrive over an hour apart by different lines: both stay.
  - *Spare night trains to the airport:* 7961 to 7964 (CFR) and 10129 to 10132 (Transferoviar) run every night between 00:30 and 04:20 over Chitila, a second set beside the usual trains over
    Parc Mogoșoaia. We leave them out as the plan for nights when that line is closed. **That is our conclusion, no page says so.** The reasons: the usual trains never meet between two stations
    of the airport's line all day, which looks like single track, but these would meet some of them head-on (7962 and 7901, 7963 and 7908, 10129 and 10102, 10130 and 10103), and
    Transferoviar's page doesn't have its four. On nights when the spare plan does run, the app shows trains that don't run.
  - *One train under two companies:* CFR's 7966 is Transferoviar's 10106 to the minute, also over Parc Mogoșoaia. We keep 10106.
  - Both lists are in `SPARE`, by the timetable's last day. Such a train is left out only on days when a usual one between the same stations leaves within 30 minutes of it, so no night is without
    a train. A timetable that `SPARE` doesn't know gets a `LOOK:` line.
- **Left out** too: 27 trains that run on no day of the timetable.
- **Buses** ("Auto 3074", `route_type` 714) stop near the stations, sometimes in another street. The files name only the station.
- **Across the border** trains end at the first station (Lőkösháza, Biharkeresztes, Nyírábrány, Ruse, Vidin, Ungheni). Its times are Romanian too.
- **Bikes, sleeping cars, prices:** not in the files, or in bits that nothing explains.
- **A file that changed its form is refused:** an unknown kind of stop, bit or company, a wait that isn't the one between the times, an average speed outside 15 to 150 km/h, less than two
  thirds of a company's usual trains a day or stops per train (the numbers in `AGENCIES`; under 90 % is a `LOOK:` line), or over 7 % of all stops without a position (now 4.6 %). For CFR's file that ends the conversion. A smaller company's is
  left out. Lines that start with `LOOK:` need somebody.
- **Every December** the files of the next year come (in 2026 on 2 December). Check `AGENCIES` (names, usual trains and stops) and give `SPARE` an entry for the new last day, an empty one if there are no such trains. New stations are named in the output and need a row in the table.

**Positions.** The files have none. They are in `scripts/data/transit-ro-stations.csv`, one row per station with its source, and not fetched at
import: stations hardly move, a register that is down would cost the whole country, and several sources had to be weighed. `scripts/data/transit-ro-stations.py` makes the table; its header
says which downloads it needs.

| `source` | Stations | From |
|---|---|---|
| `aiga` | 288 | The names on the military's topographic maps ("Staţia …", "Halta …"), [Denumiri geografice](https://data.gov.ro/dataset/denumiri-geografice-pentru-teritoriul-romaniei) of the Agenția de Informații Geospațiale a Apărării: "Creative Commons Attribution 4.0" |
| `wikidata` | 517 | [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing), CC0, by a name that only one station has. For 501 stations its point is within 10 m of OpenStreetMap's and probably copied from there: not used |
| `rinf` | 322 | ERA's register of infrastructure, by the station's code. The agency publishes its [knowledge graph](https://doi.org/10.5281/zenodo.16413403) under "Creative Commons Attribution 4.0 International". The least exact ones: half are more than 440 m from OpenStreetMap's point |
| `rinf-shifted` | 461 | the same, moved: half of the register's Romanian points lie about 400 m too far south-east, whole lines alike. Where the next stations with a better position agree on the shift (within 150 m), it is taken off. Tried on 503 stations with a known position, the median error fell from 432 to 117 m. The original stays where it fits the tracks' lengths over 0.3 km better; a smaller difference says nothing (the original was right in a third of those cases) |
| `geonames` | 5 | [GeoNames](https://download.geonames.org/export/dump/readme.txt): "This work is licensed under a Creative Commons Attribution 4.0 License". Only where the others fail (Târgu Mureș, Neptun), for points that aren't rounded to a minute of arc (about 1 km) and that the tracks' lengths to the stations nearby bear out |
| none | 98 | the stop is left out, the train stays (1,345 of 29,505 stops) |

**OpenStreetMap is a filter for this table.** No position is taken from it (the ODbL), but it decides about the others': a point within 10 m of its is taken for a copy and not used, one more than 2 km
from its station of the same name is left out unless three sources agree, and one more than 1 km from it is left out when the tracks' lengths contradict too (by over 0.8 km). Of the stations with a position 1,351 are within 500 m of OpenStreetMap's,
167 within 2 km and 67 have no counterpart there. So this comparison shows less than one with an independent source would.

The 98 without a position have few trains, with some exceptions: Clujana (73), Suceag and Rădaia near Cluj (57 each), the town of Cărbunești (34) and the halt at Apahida (33). For Clujana, Cărbunești, Azomureș, Halta Aluniș and others Wikidata or
GeoNames has a point, but it is OpenStreetMap's. The seven stations abroad are from ERA's register, Ungheni from Wikidata.

ERA, the Agenția and GeoNames have to be named (CC BY 4.0), with a note that some positions were changed: the page of the timetables' publishers does, from the feed's `positions`.

### Denmark, Lithuania, Sofia and Cyprus

Read, counted and tried on 2026-12-24 and 25 (Tuesday, 12 January 2027):

| | Trips a day | There | Valid until |
|---|---|---|---|
| DK | 44,000 | everything: trains, S-tog, metro, light rail, buses, ferries | 24 March 2027, a new file about every two weeks |
| LT | 29,900 | everything: every municipality's buses, Vilnius' and Kaunas' trolleybuses, coaches, LTG Link's 201 trains, Klaipėda's ferries | open-ended, new daily |
| BG | 16,300 | Sofia's city transport with the metro, **no trains** and no other city | 23 December 2027 |
| CY | 5,700 | all bus companies, no stop in the north. The island has no railway | 23 March 2027 (Pame Express: 29 January) |

- **The apps show no note** for Denmark, Lithuania and Cyprus. For Bulgaria they say that most trains are missing (`noTrains`).
- **Swedish trains in Denmark's file:** Öresundståg with its replacement buses (under Skånetrafiken's name) and Snälltåget, 149 to 215 trains a day (with the buses up to 429 trips), also far inside Sweden.
  They are left out while Sweden's file, which has them from their operators, is good (`replaces`), else Denmark's come in. Compared for every day from 23 December to 24 March,
  about 17,100 trips: Sweden's file has all of them, as long or longer, except in the nights of 7 to 11 February and on 7 March. In those five nights 43 of its late trains are shorter:
  31 turn round in Malmö or at the airport (from København H 22:42, 23:44 and 00:26 run, 23:14 and 00:08 don't), 12 at København H instead of Østerport. It looks like
  work on the track that Denmark's file doesn't know: the operator's own word counts, better than a train that may not run. On 7 March six trains lack a stop or the end.
- **DSB's trains to Hamburg and Prague** are in Germany's file only in parts, split at Padborg, and Prague's at Děčín too. So Denmark's whole trains stay.
  Six of them (RJ 382, 384 and 385, ECE 390, 394 and 396) leave some German stations 2 to 10 minutes apart in the two files, about ten times a day (Hamburg Hbf, Altona,
  Berlin Hbf, Schleswig, Dresden-Neustadt, Bad Schandau): the board lists them once (see "Trains that two countries' files have" above), mostly at the time in Germany's file. The boards at
  83 places in Copenhagen and the countries around (5 and 9 January) lost no departure.
- **Size:** the four make the timetable 0.3 GB bigger (5.4 → 5.7 GB, `tt.bin` 3.1 → 3.2 GB). All of the 434 feeds together import in 13 min.
- **Classes:** `RJ` is high-speed, `ECE`, `IC` and `ICL` (InterCityLyn) are long-distance, the others regional: `rail_lines`.
- **Greenland:** Denmark's file has Nuuk's buses. The map ends before that, they are left out.
- **Licences**, read at the publishers: Denmark's [guidelines](https://labs.rejseplan.dk/hc/en-us/articles/21553298043165-Retningslinjer-for-Labs): "Adgang til Rejseplans data sker under
  Creative Commons BY 4.0 licens". They ask not to change the data so that it differs from the original or can be misread. [Lithuania](https://data.gov.lt/datasets/1929/): "Creative
  Commons Attribution 4.0". [Sofia](https://www.sofia.bg/bg/transport-data): CC BY 4.0 for the timetable and the live data, without a registration.
- **Cyprus' logo:** besides CC BY 4.0, the [terms](https://www.traffic4cyprus.org.cy/pages/terms-and-conditions) of its access point ask to show CYNAP's logo "in a clearly visible position"
  in every app that uses its data. It stands at the top of the credits page that both apps link to under every result (`LOGOS` in `apps/transit/src/credits.ts`), as
  long as one of its files is loaded. The owner said yes on 2026-12-25. The picture is the portal's, from our own server (`apps/web/public/cynap-logo.png`).
  Android 0.8.0 and older don't open that page: their list of publishers is part of the app, so it lacks the logo and the publishers of every country added since.
- **None is `required`:** if one can't be loaded, the import goes on without it.

### Łódź, Gdynia, Budapest and Estonia

Read, counted and tried on 2026-12-25 (Tuesday, 12 January 2027):

| | Trips a day | There | Valid until |
|---|---|---|---|
| Łódź | 9,900 | buses and trams | end of 2027 |
| Gdynia | 4,900 | buses and trolleybuses | 22 February 2027 |
| Budapest | 39,500 | metro, HÉV, trams, trolleybuses, buses, boats | 1 February 2027 |
| Mór (HU) | 37 | the town's buses | 28 February 2027 |
| EE | 16,100 | everything: buses, Tallinn's trams, Elron's 219 trains, ferries, the flights to the islands | 2032, new daily |

- **The note** for Hungary says that most trains are missing (`noTrains`): its only metro, Budapest's, is there. Poland's names Warsaw's metro (`noTrainsOrWarsawMetro`), the only one it has, also while [all of Warsaw](#warsaw) is missing. Estonia has none.
- **Hungary's trains and coaches** (MÁV, GYSEV, Volán) stay off: the [terms](https://www.mavcsoport.hu/sites/default/files/gtfs_zip_gtfs-rt_felhasznalasi_feltetelek_v1_0.pdf) of MÁV's access point
  (1.2, valid from 9 December 2026, page 13) forbid "az adatokat nyilvánosan újra közölni a Szolgáltató engedélye nélkül" and "az adatokat harmadik fél részére továbbadni" (publishing the data again
  without permission, passing it on to others). The copies in the feed list are the same data.
- **Live data** fits the timetables: on 2026-12-25 all 198 trips of Łódź's delays and all 107 of Gdynia's were in the files of the same hour.
- **Estonia's counties:** the ministry has one file for each county and city as well. They are `off`: the whole country's file has all of it.
- **Licences**, read at the publishers on 2026-12-25:
  - **Estonia: CC BY-SA 3.0.** The ministry's [record at the state's data portal](https://andmed.eesti.ee/datasets/uhistranspordiregistri-avaandmed) (read on 2026-12-25): "Kasutuslitsents: CC BY-SA 3.0 - Creative
    Commons Autorile viitamine–Jagamine samadel tingimustel 3.0 Jurisdiktsiooniga sidumata". The [ministry's own page](https://www.agri.ee/avaandmed) is wider ("vabalt ja avalikult kasutamiseks … millel
    puuduvad kasutamist ja levitamist takistavad piirangud"), we follow the stricter one. What it asks: [CC BY-SA](transit-timetable.md#what-cc-by-sa-asks). That the record means our file: the ministry's
    [page of the register's open data](https://www.agri.ee/regionaalareng-uhistransport/uhistransport-ja-reisimine/uhistranspordiregistri-avaandmed) links its
    [table of the files](https://peatus.ee/content/Veebilehest%20ja%20%C3%BChistranspordi%20avaandmetest), which has it in the last row.
  - **Łódź:** [the city's portal](https://otwarte.miasto.lodz.pl/) on commercial use: "Tak, dane udostępniane na portalu są objęte licencją otwartą, która pozwala na ich wykorzystanie, także do celów
    komercyjnych, pod warunkiem przestrzegania zasad licencji, takich jak podanie źródła danych." (Yes, the portal's data is under an open licence that allows its use, for commercial purposes too, if the
    licence's rules are kept, such as naming the source.) It names no standard licence. **Gdynia:** "Creative Commons Attribution".
  - **Mór:** "Creative Commons Nevezd meg! 4.0 Nemzetközi (CC BY 4.0)", credited as "Mór helyi járat – M-BUSSAL Kft."
  - **Budapest:** CC BY 4.0, with "Data source: BKK Zrt., CC BY 4.0". Its live data needs a key, so there are no delays.
- **None is `required`:** if one can't be loaded, the import goes on without it.

### Poznań

`pl-poznan` is ZTM Poznań's file: 21 tram lines and 185 bus lines of the city and the towns around it, among them the night buses. Read, counted and tried on 2026-12-26.

- **Short files:** each covers from one day (Christmas) to some weeks, half of them eight days or less. The next one comes on [ZTM's page](https://www.ztm.poznan.pl/otwarte-dane/gtfsfiles/) usually one to three days before it
  begins. ZTM's plain address gives the newest file, which often hasn't begun yet. So the import looks at the page, takes the file with today in it and joins the later ones that are there already (`days:` in [Feeds](#feeds)).
  By the page's list of all files, the plain address would have had no timetable for the day itself on 9 of the 360 days of 2026, this way it is none.
- **What that means for a search:** Poznań has departures only up to the last day of the newest file. By the dates on ZTM's page, an import at 6:05 would have had nothing for the next day on 4 of the 361 days from 2 January to 28 December 2026
  (29 with today's file alone), nothing for the day after that on 13 (57), and nothing for six days ahead on 113 (156). If ZTM's next file is late, Poznań has no departures from then on. The import goes on without it, and its report names the feed ("ended") and calls for a look. It doesn't before that day: files that end within days are the rule here.
- **Terms**, read at ZTM on [its page for developers](https://www.ztm.poznan.pl/otwarte-dane/dla-deweloperow/): the source, the day of the last update and that the data was processed must be named. All three are on the credits page
  that the apps link under every result: "ZTM Poznań", "File of …" and that we join and change the timetables. The server doesn't say how old a file is, so the day is that of the newest table in the zip.
  The logos of ZTM and the city mustn't be used, and we don't.
- **Joined** on 2026-12-28 as a test: the files of 23, 26 and 27 December. All six days had the same trips as in ZTM's own files, with the same times, stops and ways, and no trip needed another id.
- **Compared with ZTM's own site** on 2026-12-26: 14 of its stop boards for Monday, 28 December (lines 14, 18, 159, 213 and 603, 904 departures) are the file's to the minute.
- **Live data** (GTFS-RT, the same terms) gives delays. The credits page shows the time of the live file.
- **Not `required`:** if it can't be loaded, the import goes on without it.

### Warsaw

`pl-warszawa` is marked for [server retrieval](#feeds), still `off` for routing. On 2026-12-26 GitHub's runners couldn't connect to ZTM, though our server could.
[ZTM §6](https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/) permits passing on **processed** data. The server verifies that at least one table changed.
On 28 December preparation changed 242,066 records in `trips.txt`. Enable after a prepared file is available to the runners and verify the import.
[Polish timetable review](../research/2026-12-licences-pl.md) covers the terms and remaining gaps.

Read, counted and tried on 2026-12-25:

- **There:** 30,800 trips on Tuesday, 29 December: buses, trams, the S trains (SKM), no metro. The file covers ten days (until 31 December: the one of 22 December was still the newest on the 25th).
- **Warsaw's headsigns** have the line in front ("197 -> Cm. Wolski"). The import takes it off when it is the trip's own line: the apps show the line already.
- **Warsaw's metro** isn't in ZTM's file, its file server has only the same files by date, and Poland's portal dane.gov.pl doesn't answer from here (2026-12-25). Another project's conversion has it, but
  we use publishers' files. So a trip along the metro shows the bus or tram beside it, and the note under the trips says that Warsaw's metro is missing. If a file with the metro comes, Poland goes back to `noTrains`.
- **Warsaw's trips can't be merged** (`--same-trips`): its line ids have the day in front, so the same trip on two days is on two lines. All 227,586 trips of the ten days stay.
- **Licence:** ZTM's [terms](https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/) agree to "wykorzystanie danych", "przetwarzanie danych, w tym ich modyfikacji", "publiczne udostępnianie wyników przetwarzania
  danych … w zewnętrznych serwisach i/lub aplikacjach" and "udostępnianie przetworzonych danych innym podmiotom". They ask for no wording of the credit; the apps will name "ZTM Warszawa" and link the terms.
  They ask to keep it current ("powinien zapewnić aktualność prezentowanych informacji"). Once it is on, the import loads it anew every day. When that fails, the last good file stays, **for at most ten days**:
  a file covers ten days from the day it was made, and after its last day it has no trips to show.

### Basque Country, Lombardy's trains, Sardinia, Bologna, Ferrara and Thessaloniki

Read, counted and tried on 2026-12-25 (Tuesday, 12 January 2027; Cagliari: 29 December):

| | Trips a day | There | Valid until |
|---|---|---|---|
| Basque Country | 19,900 | Euskotren's trains, trams and buses (1,500), Bizkaibus (4,400), Bilbobus (3,900), Dbus (3,100), Tuvisa (2,000), Álava's and Gipuzkoa's buses, a funicular | 23 January to June 2027, Euskotren's trains 3 February |
| Lombardy | 3,000 | Trenord's trains and its replacement buses | 11 December 2027 |
| Sardinia | 8,500 | ARST's buses, its trams of Cagliari and Sassari and its trains, the buses of Cagliari (CTM) and Olbia, ferries to the small islands | CTM a week, the others until March or longer; the ferries and 550 of 680 trips a day of the small bus companies only until 31 December, when there was no newer file |
| Bologna, Ferrara | 10,200 | Tper's city and regional buses | June 2027 |
| Thessaloniki | 9,100 | OASTH's and the region's buses, **no metro**, no trains | 10 June 2027 |

- **Short files:** those of seven small Basque towns end on 31 December and had no successor yet on 25 December. They stay on: each comes in anew by itself when there is one.
- **Off:** Sopela's buses (its file ended in October), Bologna's airport monorail (ends with 2026), the Basque copies of files that come from their own publisher (Bilbao's metro, Renfe,
  and Bermibusa, Erandio Busa and KBus, whose own files are off too: they end with 2026), and three checked on 26 December. Etxebarribus and Lejoan Busa end with 2026. Puente Colgante ended on 30 October.
- **Sassari's and Nuoro's city buses** (ATP, 1,250 trips a day) are `off`: their servers send GitHub's runners, which import the timetables, to google.com instead of the file
  (2026-12-26, two test imports and three more runners). From Germany the files come. That looks deliberate, so we ask the operators first and fetch them from nowhere until then.
- **Tper's files** have their version in the address. The import reads the newest from its page (`page:` in [Feeds](#feeds)).
- **Thessaloniki** is `off` since 2026-12-27. Its portal answered GitHub's runners, which import the timetables, normally until 26 December, 15:24 UTC, and with 403 in every run from 17:18 UTC on.
  By then our test imports had loaded the file about 16 times that day. Its [terms](https://data.gov.gr/en/pages/terms-of-use) (May 2026) allow programs without an account, up to 2,000 calls a minute, and it
  may block an address for a while after heavy use. Whether that is the reason isn't known. We don't go around it and don't ask again before 3 January 2027.
- **Thessaloniki's portal** adds a zip of all the dataset's files to it, always newer than the timetable: `ckan:` leaves such a zip out.
- **Destinations:** La Unión writes "AM" or "PM" at every stop and a letter per trip, Bilbobus the kind of day in front ("PT-Semana / (ATXURI)"): `headsigns` shows the last stop for both.
- **Trenord's trains in the Swiss file:** about 180 a day around Lugano, Como, Varese and Milan. The board lists those with the same number and time once.
  About half of the S10 (Biasca – Como) are other trips in the Swiss file, coupled with the S50 as far as Mendrisio: numbered 25755 for Trenord's 25155 and going on from there as a second trip.
  So they stood there twice, and Trenord's copy of the line is left out (`replaces_lines`). On eight days from 28 December to 21 February a Swiss train left at each of its stops within a minute,
  except for four small stops on 21 February. On 12 and 23 January MOTIS found 2,432 of the line's 2,439 rides between its seven largest stations without a change, 409 of them by staying seated at Mendrisio.
  Not so the RE80: on some weekdays three of its trains between Como and Milan are only in Trenord's file.
- **Greece** has no timetables as long as Thessaloniki's is off, and the apps say so. With it, it gets the note about missing trains and metros (`noTrainsOrMetros`) again. [Athens’ licensed files](../research/2026-12-licences-south.md#greece-and-cyprus) ended in October and November 2026.
- **Licences**, read at the publishers on 2026-12-25: the Basque dataset's page links CC BY 4.0, and its legal notice asks to keep the content and its sense, and to name the source with the date of the last update, which the credits page shows ("File of …").
  Trenord: CC BY 4.0. Sardinia: "I dataset sono rilasciati secondo la licenza Creative Commons 'Attribuzione 4.0 Internazionale'". Tper and CTM: CC BY 3.0 Italy; Tper's logo may not be used.
  Thessaloniki: "Creative Commons Attribution 4.0 International".
- **None is `required`:** if one can't be loaded, the import goes on without it.

### Regional and city timetables

The [28 December licence review](../research/2026-12-licences-south.md) adds Šibenik, EAV,
Trenitalia in Sardinia and both ACTV networks. In that sample EAV’s buses end on 31 December 2026,
while the trains continue through 2027. With the December file the daily report flags
the drop from 29 December. If the first import is in January, check for buses by hand.
The trains alone fall below the 3,000-trip monitoring threshold.
Keep the existing warnings about limited local coverage in Croatia and missing trains and metros
in Italy. The service credits link the datasets and terms and show the file dates and alterations.

Checked on 27 December 2026. Trips for Monday 28 December count calendar exceptions and the
[exclusions at download](transit-timetable.md#what-we-change), before the import joins identical trips.
These are the ends of the files we checked, not promises of future service.

| Publisher | Monday trips | Last service | What to watch |
|---|---:|---|---|
| Wiener Linien | 31,919 | 11 Dec 2027 | Direct HTTPS download, including holiday exceptions. The other Austrian transport associations still need an account. |
| Aytos | 57 | 31 Dec 2028 | 15 bus routes. Bulgaria still lacks most trains. |
| Generalitat Valenciana | 3,363 | 9 Jan 2027 | 43 on-demand trips excluded. Keep the scheduled stops of 160 trips with optional detours. 270 stops within 250 m of EMT, 112 within 250 m of Renfe Cercanías. |
| HŽ Passenger Transport | 757 | 12 Dec 2027 | The [timetable](https://www.hzpp.hr/en/timetable) distinguishes express and local trains. GTFS gives only numbers, so the class is an estimate. Check again at the timetable change. |
| Autolinee Toscane | 24,212 | 16 Jan 2027 | The region’s resource above names this exact download and licence (`A21_CCBY40`). Rolling dates, 24,014 trips on 11 January. The separate Trenitalia file ended on 12 December. |
| Trentino trasporti | 1,505 | 25 Jun 2027 | 120 bus routes and R35 (48 trains on Monday, 16 Sunday). Check for the summer file in early June. |
| Rīgas satiksme | 7,122 | 1 Dec 2027 | The latest CKAN ZIP has a folder around the tables and 1,202 non-passenger trips. |
| POLREGIO | 2,185 | 11 Dec 2027 | 367 of Monday’s trips left out for bad positions, impossible timings or stations without known platforms. This also excludes the border trips found in DELFI (RB26, RB66, RE4). |
| GZM | 21,505 | 14 Jan 2027 | Use the combined CKAN resource while available. The publisher marks it temporary. The newest of its other files alone misses the first days. |

Aytos uses the [Mobility Database’s latest copy](https://files.mobilitydatabase.org/mdb-3155/latest.zip).
The [operator’s download](https://transport.aytos.bg/gtfs/AytosGTFS.zip) gave the GitHub runner
an unreadable file. On 27 December the copy matched the operator’s ZIP byte for byte in Germany.

Trentino’s urban and regional archives share four route IDs for different lines. Keep them separate.
In MOTIS the 12:30 R35 from Mezzana arrived in Trento at 14:34, with a three-minute walk to the
14:59 urban bus 5 for Povo. Zagreb to Split on train 521 came back as long-distance.
On 22 March the file already has 1,933 usable POLREGIO trips. 578 of them have at least one
platform still to be assigned at a station whose platforms are known.
The credits page linked by both apps gives HŽ’s independence and contact notice and POLREGIO’s
liability notice with the source links, licence, file date and description of changes. The import
includes both notices in English for older servers. Updated servers show the translated notices.

### South Tyrol

On 28 December 2026 the [Open Data Hub record](https://gtfs.api.opendatahub.com/v1/dataset/sta-time-tables)
named STA as the source and marked the [static GTFS](https://gtfs.api.opendatahub.com/v1/dataset/sta-time-tables/raw)
[CC0](https://creativecommons.org/publicdomain/zero/1.0/), allowing commercial use, changes and
redistribution. We use only that file. We still lack a national rail timetable for Italy.

STA lists one agency for the whole network. Across the 60 days from 28 December we found the
Milan trains in Trenord and the Innsbruck and Lienz services in ÖBB. Some Italian legs of through
trains differ in times or stops. For instance, ÖBB has train 1827 leaving Brennero at 06:30 and
STA at 06:32 with an extra stop at Vipiteno. MOTIS cannot merge these reliably. Keep the existing
through services and [exclude their STA copies](transit-timetable.md#what-we-change). On lines 124
and 400 we compared stops, times and service days. ÖBB’s 1883 also appears as 16225 or 16308
and 1888 as 16719. On 11 January we keep 54 of 61 STA trains on line 400.
We omit the disputed trips in full, so a longer Italian leg can be missing. We also leave out
the replacement buses on 400 where ÖBB still shows trains. Recheck the numbers before the
import reaches 10 July 2027, when ÖBB’s current file loses 1826, 1828 and 1829, and at timetable changes.

Keep Trentino’s B140 instead of STA’s 140 (the 06:57 from Cavalese is sometimes split), and
the Swiss file’s copies of 273 and 811. Six bus trips in the whole file put stops over 2 km apart
in the same minute and fail the speed check. After filtering and applying calendar exceptions,
28 December has 295 trains, 8,520 buses and 694 lift trips. There are 244 trains on New Year’s Day,
295 on 11 January and 273 on 15 February. The file runs through 11 December 2027.

Two weekday checks against the published schedules are [train 16287](https://www.suedtirolmobil.info/fileadmin/pdf/2027/200_20261213.pdf)
from Bolzano at 08:35 to Merano at 09:15 and [bus 110](https://www.suedtirolmobil.info/fileadmin/pdf/2027/110_20261213.pdf)
from Bolzano station at 08:00 to Bronzolo Paese at 08:43.

### Occupancy forecasts at departure

The daily timetable import with `ch` downloads SBB's [occupancy forecast](https://opentransportdata.swiss/en/cookbook/realtime-prediction-cookbook/belegungsprognose/)
from [opentransportdata.swiss](https://data.opentransportdata.swiss/en/dataset/occupancy-forecast-json-dataset)
under its [terms of use](https://opentransportdata.swiss/en/terms-of-use/). Both apps
credit opentransportdata.swiss with the connection. The archive covers three months
(137 MB zipped on 2026-12-20). `transit-occupancy.py` indexes today and tomorrow in
`occupancy.sqlite` alongside the timetables, for SBB, BLS, Thurbo, SOB and Zentralbahn.
Each import replaces the index. A self-hosted server that skips imports when its timetables
are unchanged runs out of forecasts after the second operating day. If the download or
conversion fails, the new timetable goes live without forecasts.

On `/v6/plan`, `secondClassDepartureForecast` is the operator's forecast for the section
leaving the boarding stop. Android and web show it there. It says nothing about later sections
or live passenger counts. The Swiss feed, operator, train number, scheduled departure
(Swiss local date and time including the operating day's offset), station name and next
stop name must match exactly. Duplicate, unknown and unmatched forecasts are omitted.
Lookups are local. No route queries go to a publisher.

**Berlin check, 2026-12-20.** The [public VBB GTFS-RT feed](https://production.gtfsrt.vbb.de/)
(CC BY 4.0, no key) had 6,917 trip updates and 138,412 stop updates. None carried
`departure_occupancy_status`, and there were no vehicle positions. The configured DELFI
mirror had 149 service alerts only. OpenOV's two trip update feeds and its separate
vehicle positions feed also had no standard occupancy fields. The Berlin S9 therefore
has no forecast here. VBB's separate Fahrinfo API documents forecasts, but requires access.

## Not included (owner must register / sign)

| Source | What | Why not | What to do |
|---|---|---|---|
| **SNCB, De Lijn, STIB, TEC** (Belgium's delays) | GTFS-RT | The portal wants an account and a key from everyone who polls it (100 requests a day without) | Register at the [developer portal](https://data.belgianmobility.io/en/terms.html), then the fetch needs a `bmc-partner-key` header. Its key may not be shared |
| **DELFI GTFS-RT (official)** | Delays/cancellations for all of DE | Mobilithek organisation + client certificate (organisation in review since 2026-12-05) | Subscribe, then fetch with the certificate; until then use the public mirror |
| **VBB Fahrinfo** (Berlin/Brandenburg) | [Occupancy forecasts](https://opendatavbb.github.io/hafas-api-doku/index.html) | Personal `accessId` | Confirm reuse terms and access before integrating |
| **mobiliteit.lu** (LU realtime) | HAFAS API | API key on request | Would need a converter to GTFS-RT |
| **Mobilitätsverbünde Österreich** (AT, all transport associations + ÖBB) | GTFS, one feed for rail and one per transport authority ([data.mobilitaetsverbuende.at](https://data.mobilitaetsverbuende.at)) | Requires registration, email confirmation and manual acceptance of the dataset licence | The [DBP v2 guide](https://mobilitaetsverbuende.atlassian.net/wiki/spaces/DBP/pages/231145473/Public%2BAPI%2BDownload%2Bfor%2BDBP%2BVersion%2B2) covers scripted downloads after these steps. Austria already has [ÖBB's trains](#finland-norway-sweden-ireland-and-öbb), those of the DE feed and [Vienna](#regional-and-city-timetables) |
| **opentransportdata.swiss GTFS-RT** (CH realtime) | Trip updates, service alerts | Free API key | Register, then the fetch needs an `Authorization` header |
| **Golemio GTFS-RT** (Prague realtime) | Delays, positions, alerts. All 1,408 trips of a snapshot matched the timetable (2026-12-23) | The [documentation](https://api.golemio.cz/docs/openapi/) asks for a personal key, though the server answers without one | Register for a free key, then the fetch needs a header; or ask Golemio whether the feed may be read without |

## Import

`scripts/data/import-transit.sh` runs `motis import` in the pinned Docker image:

1. **Feeds unpacked** (`scripts/data/transit-prepare-feed.py`) into
   `data/transit/build/feeds/<id>/`: MOTIS reads a folder with far less memory than a zip,
   only the trips that run in the imported days are kept, and long-distance trains coded as
   plain rail get their class ([Import memory](#import-memory),
   [Local and regional transport only](#local-and-regional-transport-only)). The folders
   are deleted after a successful import.
2. **MOTIS import** (timetable) into `data/transit/build/data`. MOTIS stores hashes of each
   step's inputs, so a re-run only redoes what changed. The unpacked files get their times from
   the download (`transit-prepare-feed.py`), so unpacking the same feed again on the same
   day doesn't count as a change. No street graph: `street_routing:
   false`, no `osm:` (see [Streets](#streets)).
3. **Sharing feeds:** `gbfs-feeds.json` and `gbfs-header-feeds.json` (from [`sharing-feeds.jsonl`](#bike-and-scooter-sharing-gbfs)) for the transit service.
4. **Stops whose timetable ends** (`transit-ended.py`), for the transit service ([Timetables that have ended](#timetables-that-have-ended)).
5. **Swap:** reflink-copy to `data/transit/live` and restart `motis` and `transit`.
6. **Walks between stops** this import lacked, from Valhalla, for the next one
   ([Walks between stops](#walks-between-stops)).

Where it runs: daily on GitHub Actions (`.github/workflows/transit-import.yml`), which uploads
the result to the box (`upload-transit.sh`) and then does step 6; the box checks it and does step 5
(`TRANSIT_REFRESH=upload`). Or on the box itself, the fallback
(`refresh-transit.sh`, [hosting.md#updating-data](../hosting.md#updating-data)).

**Ticketing.** Stock MOTIS 2.11.4 crashes in “Load Ticketing” when `trips.txt` or
`stop_times.txt` has `ticketing_type=1`, even without any ticket links. The daily import
uses our [patched image](#memory) with [nigiri#465](https://github.com/motis-project/nigiri/pull/465)
backported. It sizes the two bitmaps before recording unavailable trips and stops. A ride
still runs when its trip or either endpoint excludes ticketing, but MOTIS omits the purchase
link for that ride. Clearing the flags would incorrectly offer tickets.

This patch doesn't change the timetable's format. The two bitmaps take one bit per trip and one per
location, rounded up to whole 64-bit words. A server needs no new image for it.
For **local imports** of feeds with these flags, run `scripts/data/build-transit-motis.sh`
(also for an older `-mmap` build) and select it with
`MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap`. The workflow tests its image before
downloading feeds. Once the image is built, this check also runs offline.

```bash
MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap python3 -I scripts/ci/smoke-transit-ticketing.py
```

Settings (generated `config.yml`, see the script): 60 days of timetable from the import day
(`TRANSIT_DAYS`), no geocoding (we have our own), no map tiles, and **limits** for a public
API (`routing_max_timeout_seconds: 20`, max. 32 itineraries, 12 h search window, 200 stop
times per request).

`TRANSIT_STREET_GRAPH=1` builds the setup from before the transit service: MOTIS' own street
graph (osr) from a filtered copy of `data/valhalla/region.osm.pbf` (`osmium time-filter`
against duplicate border objects, `tags-filter` to highways, platforms, entrances, elevators,
turn restrictions: 7.2 → 1.7 GB, ~4 min, then osr ~2 min), with GBFS in MOTIS. Then route
plans to MOTIS (`TRANSIT_PLAN_UPSTREAM=motis:8080`) and give it 7 GB.

### Import memory

MOTIS (nigiri) reads a zipped feed by unpacking each file into its heap, the whole
`stop_times.txt` at once (DELFI: 4.5 GB), while it builds the trips from it. From a folder
it maps the files instead, so they are page cache the kernel can drop and read again. So
`import-transit.sh` unpacks each feed first (`transit-prepare-feed.py`). The script also
leaves out the trips that run on none of the imported days (from the first day − 7 to
the last + 7). MOTIS would read them into memory and keep their ids in `tt.bin`, but never
use them: a quarter of DELFI's trips on 2026-12-10, 12 % of OpenOV's
(`TRANSIT_FEED_WINDOW=0` keeps them). Calendars, stops, routes and `transfers.txt`
stay complete (but for the stay-seated groups nigiri can't unroll, see
[CH](#opentransportdataswiss-ch), DELFI's filler times to change, see [DE](#delfi-de), and the
stops of a collection's other networks, `only_agencies`),
and the rows that are kept are copied byte for byte, but for the class and name of trains
([what we change](transit-timetable.md#what-we-change)). Two exceptions, each
with a line in the import's log: trips that a stay-seated transfer (type 4) names are kept
whenever they run (MOTIS joins a vehicle's trips differently without them), and a feed
none of whose trips runs in those days (next year's timetable as a feed of its own) is
unpacked whole.

Empty lines are left out too: MOTIS stops reading a file at the first one, without a word, and
the rows after it are missing (that way Troyes had its weekday timetable on Christmas Day 2026).
One that ends in CRLF it takes for a row without values. The import's log says how many rows
MOTIS would not have read.

**Same trips.** Many files have a trip of its own for Mondays to Thursdays, for Fridays and for
Boxing Day, all with the same calls. In a feed whose trips no realtime data names the script makes one of them
(`--same-trips merge`). With the 424 feeds of 2026-12-25, this and the shapes below made the
timetable 1.1 GB smaller (6.4 → 5.4 GB, `tt.bin` 3.7 → 3.1 GB), and the import takes 2 to 6 minutes
longer. All rides of 278 feeds were compared day by day, with their calls: none lost, none new.

- One stays, with its trip id, and runs on the days of all. So a trip id in the app is still one of
  the publisher's, and a trip's page works as before. It is the one whose own days end last, or a page
  opened before the daily import would more often miss its trip after it (of the ids of the next
  three days Norway loses 0.3 % from one day to the next, 0.5 % if the first in the file stayed).
- Only trips that are the same in everything MOTIS reads of them are merged: line, headsign,
  number, direction, way on the map, wheelchair, bikes, booking and tickets, and all columns of
  their stop times (platform, pick-up, notes of the stop). A trip that another row names
  (`transfers.txt`, `frequencies.txt`, `translations.txt` …) stays.
- The number of a bus, tram or metro trip may differ, if its line has a name: the apps show a trip's number
  only for trains or where there is no line. DELFI's file gives nearly every bus trip a number, another
  one for each set of days. Departure boards also use it, as one of two ways to know a ride that two
  countries' files have (`departures.ts`). The other way, its first and last stop, stays.
  In Germany's file of 2026-12-25 it makes 31 % fewer trips and 33 % fewer stop times (2,308,599 → 1,584,617 and 50.1 → 33.3 million), with
  the numbers compared less than 1 %. All its 47.3 million rides from 19 December to 2 March are there with the same calls, and no other. Preparing the file takes
  4 instead of 2½ minutes on a GitHub runner and no more memory (3.4 GB).
  The rule is for every merged feed: Ireland's loses 202,000 of 285,000 trips (9,000 before), Switzerland's 443,000 of 1.0 million (357,000 before); Denmark's, Rome's and València's shrink too.
  All rides of Ireland's, Switzerland's, Denmark's and València's files were compared as well: none lost, none new. (A ride that a file has twice on a day may be there once now: 41,534 in Germany's, in ten weeks.)
  In the whole import (the same 434 feeds, a day later) `tt.bin` is about 0.4 GB smaller (3.22 → 2.81 GB; a small part of it is the day) and the import's heap 0.6 GiB (4.3 → 3.7). On 144 boards with 233,000 departures none is
  missing, and none stands there twice that didn't before. With 2.5 GB of memory MOTIS read 2.1 instead of 3.3 GB from disk for 1,200 questions and answered a little faster; all trips it found before it finds now.
- Of a bus that two files have, MOTIS can keep the other copy than before: at Emmerich 18 departures in three days are Germany's "SB58" now, not the Dutch "58" with its delays.
- Trips that one vehicle runs one after the other (`block_id`: passengers may stay seated) are
  merged as a whole chain, or not at all.
- Realtime data names a trip by its id. So a feed with an `rt` entry in `transit-feeds.jsonl` isn't
  merged: `transit-feeds.py` decides that at every import, nobody has to remember it.
- DELFI now keeps every trip ID for delays and cancellations. The memory savings for
  Germany above describe the earlier alerts-only import. Notices that the relay limits to
  lines or stops (`pid`, `avl`, `alerts`) still allow merging. So do Föli’s alerts and predictions,
  since the relay looks up the trip IDs in the merged timetable. For a publisher's own feed
  marked `rt_trips: false`, the download checks for trip references and stops merging
  if one appears. Its report also warns after three days without a readable feed.

**Shapes.** Of `shapes.txt` only the shapes of imported trips stay, and of equal ones the first.
If a file can't be read for one of these two steps, the feed is imported without them, and the
import's log says so.

Measured 2026-12-10 with the feeds of that day (DE 636 MB zip, NL 274 MB, LU 20 MB; 60 days)
and the upstream image, 4 cores like the GitHub runner. Each import ran in a container with
a memory limit and no swap. The heap is the cgroup's anonymous memory, sampled every
0.5 s:

| Feeds | zip (before) | folder | folder, window |
|---|---|---|---|
| LU | 0.13 GB | 0.08 GB | |
| NL | 2.68 GB | 1.94 GB | 1.77 GB |
| LU + NL | 2.69 GB | 2.02 GB | 1.84 GB |
| DE + NL + LU | **7.79 GB** | **5.17 GB** | **4.56 GB** |

- **Proof at a limit:** DE + NL + LU at a 5.67 GB limit: from folders it finished in 72 s
  (98 s at 11 GB on this busy machine), from zips the kernel killed it after 20 s. With the
  window it finished at 5.06 GB in 66 s (63 s at 11 GB; zips: 109 s at 11 GB). NL at
  2.24 GB: folder finished in 13 s, zip killed after 6 s.
- **Same answers:** zip vs folder, each import served by the patched image: 403 identical
  answers for DE + NL + LU, 248 for LU + NL, 120 for LU, 117 for NL (`bench-transit.py
  direct`: 40 stop-to-stop plans and 40 departures per feed, the plans' trips, plans across
  feeds; `compare --ignore-source`). Folder vs folder with the window: 117 for NL, and
  1,367 for DE + NL + LU (150 plans and 150 departures per feed: 480 plans, 450 departures,
  437 trips), at the same speed (plan p50 347 vs 326 ms, then 410 vs 476 ms: noise on this
  machine). Only the legs' `source` differs, the GTFS file and line numbers that the
  trip was read from (a debug field no client reads). `tt.bin` from the folders is the same
  size. With the window it is smaller (DE + NL + LU 1.43 → 1.33 GB, NL 305 → 287 MB),
  because trips that never run are no longer in it (DE: 2.77 of 3.41 M trips kept).
- `memory.peak`, which `import-transit.sh` printed so far, includes page cache. From folders
  it is *higher* (8.9 GB at 11 GB for DE + NL + LU) though the import needs less. The
  script now also prints the heap.
- Where the peak is: from zips during `Read Stop Times` of the largest feed (DELFI's
  4.5 GB text next to its trips). From folders at the end of that feed (`Write Trips`): the
  trips read from `trips.txt` take ~2.3 GB of heap for DELFI's 3.4 M trips, its stop times
  ~1 GB more. The finished timetable is ~1.5 GB of heap after DE and ~3.3 GB in
  `Finalizing`.
- No effect: 2, 4 or 8 cores (NL: 1.94 / 1.94 / 1.97 GB). Hardly any: mimalloc returning
  freed memory at once (`MIMALLOC_PURGE_DELAY=0`, the release image links mimalloc):
  1.86–1.92 GB vs 1.94–1.97 GB in three pairs, −4 %, not worth a setting. Without shapes
  (`with_shapes: false`) NL needs 0.4 GB less, but plans then have no line geometry.
- **All of Europe on the free runner (2026-12-23):** Transitous' 1,225 European feeds
  (21.8 M trips, 4.0 M stops, 60 days, unpacked with the window; measured only, not all of
  their licences allow using them) import in 13 min. The heap reaches 9.9 GB while the feeds
  are read and at most 17.1 GB in `Finalizing`, `tt.bin` is 10.6 GB, the shapes 8.7 GB. The runner's
  16 GB don't hold that, so the workflow sets up swap first: a file, with zswap in front of
  it (`scripts/ci/runner-swap.sh`; its disk writes only ~150 MB/s). At most 10.2 GB were
  swapped out.
  `TRANSIT_IMPORT_MEM=none` belongs to it: with a 14 GB limit on the container and the
  default swappiness the kernel killed the same import twice, at 6.3 and 7.6 GB of heap,
  with 8 GB of page cache and almost no swap in use. Without a limit and with swappiness 150
  it finished. Which of the two mattered wasn't tested.
  **The disk isn't solved yet:** these feeds are 58 GB of text and the result 21 GB, but
  ~52 GB are free next to the swap file. The measurement deleted the runner's preinstalled
  SDKs and kept the feeds on a compressed btrfs (zstd: 7.8 GB). The workflow does neither.
- Unpacking takes time and disk: 68 s for DE (381 MB peak RSS), 55–70 s for NL on this
  busy machine, the import itself got faster by about as much. ~7 GB of disk until the
  import is done (the runner has ~84 GB free, ~52 GB with the swap file).

**When the feeds don't fit on the runner's disk** (all of Europe: 58 GB of text and 21 GB of
results, about 50 GB free next to a 32 GB swap file), the workflow's `scripts/ci/runner-disk.sh` makes
room: it adds up the unpacked size of the downloaded zips, and only when text and result (0.4 times the
text) don't fit, it deletes the runner's preinstalled SDKs and mounts a compressed btrfs (zstd) on
`data/transit/build/feeds`. It is only for that throw-away machine and refuses to run elsewhere.
On a runner on 2026-12-23, 352 of the 357 usable feeds (5.5 GB of zips, 38 GB of text, 49 GB free with
the swap file): making room took 55 s and freed 26 GB, the feeds took 4.7 GB on the compressed disk,
unpacking and importing them 11 min (MOTIS 5 min of it), and at least 61 GB stayed free. Today's four
feeds fit as they are.
A disk that fills up all the same stops the import with "the disk is full": no feed counts as broken
for it.

How this grows with more countries: [2026-12-transit-import-scaling.md](../research/2026-12-transit-import-scaling.md).

### Measurements (12 cores, 32 GB RAM, Valhalla + Photon running; 2026-11-20)

Without the street graph (2026-11-27): the whole import takes **~1 min**, peak 8.3 GB, and
`data/transit/build/data` is **2.1 GB**. The table below is the import with it.

| Step | Time | Peak RAM | Output |
|---|---|---|---|
| Downloads (DE 561 MB, NL 271 MB, LU 16 MB) | ~25 min at ~400 KB/s (opendata-oepnv.de is slow) | – | `data/transit/feeds`, 850 MB |
| OSM preparation (time-filter, tags-filter, cleanup) | ~4 min | < 1 GB | `data/transit/osm/transit.osm.pbf`, 1.7 GB |
| `osr` (street graph) | 1 min 56 s | | |
| `tt` (timetable: DE 3.17M trips / 501k stops, NL 1.10M / 57k, LU 25k / 2.8k; 60 days) | 2 min 2 s | **8.1 GB** (whole import) | |
| `matches` (stops ↔ streets) | 42 s | | `data/transit/build/data`, 8.4 GB |
| Re-import with new feeds, same OSM | ~3 min (osr reused) | | |

The import fits next to the running services with the default container limit
(`TRANSIT_IMPORT_MEM=11g`, +12 GB swap allowed; `none` is for the import workflow's runner). Disk: feeds + OSM copy + build + live ≈
19 GB with the street graph, ≈ 5 GB without (the swap is a reflink copy on btrfs/xfs, a
full copy elsewhere). A `data/transit/osm/` left from imports with the street graph (1.7 GB)
can be deleted.

**Server, with the street graph (2026-11-20)** (`motis` container): 4.7 GB resident after
warm-up, 3.2 GB of it heap (see [Memory](#memory)), starts in ~5 s. Response times, warm, 5 itineraries within a 1 h window:

| Query | Time |
|---|---|
| Köln Hbf → Düsseldorf Hbf | 0.18 s (first request after start: 1.6 s) |
| Amsterdam Centraal → Utrecht Centraal | 0.31 s |
| Essen → Dortmund, Hamburg → Bremen, Aachen → Amsterdam | 0.26–0.27 s |
| Luxembourg → Köln | 0.32 s |
| Amsterdam → Köln, Berlin → München | 0.42 s |
| Departures (stoptimes, 12, 150 m radius) | 7–30 ms |

## Realtime

MOTIS applies each GTFS-RT feed every 60 s (`update_interval`), but doesn't fetch them from
the publishers itself: it fetches them from the **transit service**
(`http://transit:8096/internal/gtfs-rt/<feed>-<n>`, `apps/transit/src/realtime.ts`; the feed
list `gtfsrt-feeds.json` and MOTIS' URLs are written by `import-transit.sh`).

Each distinct address has one polling schedule and one conditional request, even if several
timetables use it. Each gets its own copy. A feed with `rt_adapter` (one name or a list in
URL order, `null` for standard GTFS-RT) needs the relay and is skipped in direct mode.
Adapted copies are rebuilt after a restart. Forecasts normally expire five minutes after the feed
timestamp, even on HTTP 304. A worker does the matching so it doesn't block journey requests.

- At import, `scripts/data/transit-realtime.py` reads the prepared files into
  `gtfsrt.sqlite` next to the feed list. For city feeds and Renfe this holds three days
  of scheduled calls including calendar exceptions, counted from local noon minus 12 hours.
  After that a missed daily import costs predictions until the next successful import.
  For DELFI only the version is needed. A missing index costs these updates, not the timetable.
- **Turku region, Finland.** [Föli](https://data.foli.fi/doc/index) licenses its routes,
  notices and predictions under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  We filter them and convert to GTFS-RT. One gzip-capable relay polls
  [alerts](https://data.foli.fi/doc/alerts/v0/index) and [SIRI VM](https://data.foli.fi/doc/siri/v0/vm)
  once a minute and caches the [local routes](https://data.foli.fi/gtfs/v0/routes) for 30 minutes.
  Match Föli buses (local agency 1) by both line names to a unique route of the operator
  in each Fintraffic import. Its national agency ID can change. Keep active GTFS-RT route
  notices with their actual validity period, leaving out stop notices and cancellations.
  A stop code alone can belong to another operator.
  - For a monitored vehicle, require a unique departure by line, origin code and absolute
    scheduled departure. Include the previous service day for trips after midnight.
    Check route, direction, destination, every remaining visit and both scheduled times to
    the second. Use Fintraffic's trip, service date, stop IDs and sequence numbers.
  - Reject times going backwards, predictions over five minutes early or an hour late,
    and next arrivals over five minutes in the past. The relay stops serving a snapshot
    after 90 seconds, or sooner if a vehicle record expires or reaches that age.
- [Cyprus](https://www.traffic4cyprus.org.cy/dataset/publictransportrealtime_gtfs_rt)
  publishes one HTTP file. The relay refuses redirects, ignores vehicles and checks
  predictions separately against six timetables. Pame Express had no sample. [Renfe](https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia)
  supplies both the Spanish and the French AVE files. Its absolute times disagree with
  the timetable, so only matching trip and stop delays and active cancellations count.
- For both, and for Bilbao metro, Kraków (including Mobilis), Gdańsk, Poznań, Montpellier,
  Angers and Rennes, check the trip, route when supplied, service date and ordered calls.
  If a stop ID alone could mean two visits, skip the update. Angers numbers calls differently,
  so use unique stop IDs there. Undated trips and cancellations are left out from 22:00
  to 04:00 UTC. Discard inconsistent times and trips that ended more than ten minutes ago,
  counting the last delay through to the terminus even if the feed reports only one call.
- [Moveuskadi](https://opendata.euskadi.eus/transport/moveuskadi/data-index-gtfs-rt.json)
  publishes trip updates under the same [CC BY 4.0 dataset](https://opendata.euskadi.eus/catalogo/-/moveuskadi-datos-de-la-red-de-transporte-publico-de-euskadi-operadores-horarios-paradas-calendario-tarifas-etc/)
  as the timetables. Use only timestamped predictions for Euskotren rail and Tuvisa
  with a service date, matching route, trip, stop IDs and sequences, and explicit departure
  delays. Euskotren also sends hours of unchanged schedules as absolute times alone.
  On 28 December 2026 at 14:56 UTC this kept 14 of 313 Euskotren trips and all 179 Tuvisa
  trips. Some Tuvisa lines use just one direction code in the timetable and two in the
  updates. The trip IDs, start times and all 2,157 calls agreed. Dbus stays on the timetable.
  Its one reported stop per trip did not reliably predict later stops. In 29 of 32 comparisons
  the next report was closer to the schedule than to the previous nonzero delay carried forward.
- **Trip ids of another export** (`renumbered`: Chamonix, Léo in Auxerre, Semo, Zest in Menton). The live feed has the
  timetable's stops, but not its trip ids ("VNO3567195" is "3567195-CHAMX_…"), so MOTIS finds no trip. If only
  one trip of the day has the same number of five or more digits in its id, and it calls at all the reported stops in their
  order, take it. Else take the only trip with these stops that is planned at the reported times less their delay. The checks above
  then apply, but for the route. Cancellations (no times to check them by) and all trips from 22:00 to 4:00 UTC are left out. On
  28 December 2026 at 10:48 this found all 42 trips of Semo and half of Léo's 32 (the other half has other
  stop ids). Of Chamonix' 30 trips reported in the last five minutes it found 29, of Zest's 22 it found 19.
- **Live feeds not used, as nothing in them fits the timetable** (28 December 2026): RTCA in Carcassonne and Transvilles in
  Valenciennes (other ids for trips, routes and stops), and Artis in Arras (its urban feed has other trip ids and no
  delays, its other address doesn't answer). We looked for a newer timetable file with these ids and found none.
- [Rome](https://romamobilita.it/it/tecnologie/open-data)'s delays (buses and trams, no metro) are matched the same way, but some trips have a wrong date at night: for buses on the road that
  belong to the service day before it names the new day, and may move their next predictions by a day too. The check of the times refuses that only while the
  update still has an old call. So Rome has an adapter of its own, `running`, for feeds that only report trips on their way or about to leave: it also
  leaves out what would start more than three hours after the feed's timestamp, cancellations too. In nine samples of 25 to 27 December 2026 this kept
  4,161 of 4,287 trips, none on another night than its own, also with the first one to five calls cut off (11 wrong matches without the rule).
  Alerts and positions aren't used: no page gives the alerts a licence. The [dataset](https://dati.comune.roma.it/catalog/dataset/c_h501-d-9000) with
  CC BY-SA has "dati in tempo reale", but its own copy of the delays stood still since 11 November, so we ask at the address that the same publisher names on its site.
  The price: 119,659 trips are no longer merged, `tt.bin` is 30 MB larger (of 3.46 GB) and the relay's index 36 MB.
  A round with 1,130 trips takes MOTIS 25 ms more and 16 MB of memory (28 December 2026; it knew all of them).
- [Atoumod](https://transport.data.gouv.fr/resources/82297) publishes Normandy trip updates
  under Licence Ouverte 2.0. Only the seven networks in the regional timetable can match.
  The relay orders calls by the publisher's sequence, then checks unique stop IDs in
  timetable order because those numbers can differ. Keep timestamped predictions only.
  [Two replays](../research/2026-12-licences-realtime.md#normandy) found matches in
  Alençon and Saint-Lô.
- [Autolinee Toscane](https://dati.toscana.it/dataset/rt-oraritr) publishes trip updates
  and alerts separately under CC BY 4.0. Match the bus trips as above. In the 27 December
  2026 sample MOTIS matched all 610 retained trips and all 1,192 route references.
- [Zuugle Services](https://wiener-linien-gtfs-rt.zuugle-services.com/) converts Stadt Wien –
  Wiener Linien data to GTFS-RT under CC BY 4.0. Keep route and stop alerts only. Of
  1,158 trip updates with active IDs, 747 had times more than five hours from the timetable.
  All 60 route and stop references in the 12 alerts matched.
- [Entur](https://developer.entur.no/open-data/realtime) supplies national updates including
  Agder, and separate alerts, under NLOD 2.0. Use dated delays in seconds and cancellations.
  Send `ET-Client-Name` (`TRANSIT_ENTUR_CLIENT_NAME`, default `openwebmap-transit`) only to
  api.entur.io. The GBFS feeds still need explicit configuration.
- For [Prague](https://pid.cz/o-systemu/opendata/) and [Luxembourg](https://data.public.lu/fr/datasets/mobilite-avl-autobus/)
  convert notices to GTFS-RT only for unique line numbers and a valid start time.
  Prague can leave the end date empty for notices that apply until further notice.
  Luxembourg's local times are converted in Europe/Luxembourg, its lines scoped to AVL
  (agency 6). For Lisbon use Carris Metropolitana's [GO Hub alerts](https://go.tmlmobilidade.pt/hub/docs/api/v1/alerts)
  with route or stop selectors. No cancellations inferred from text.

Why: MOTIS fetches all its realtime URLs at the same moment, without conditional requests.
OpenOV answers part of that with **`429 Too Many Requests`** (an HTML page), which MOTIS
logs as `parser_error=1` and then shows no delays of that feed until the next minute. On
2026-12-04, 13 of 30 polls per Dutch feed failed that way, and the bus delays at Amsterdam
Centraal came and went from one minute to the next. OpenOV publishes no limit; probing it
(MOTIS stopped) gave no clean rule: one request at a time every 20 s or every 30 s got about
two of three answered.

The transit service instead
- asks each publisher **one feed at a time**, the one asked least recently first, each feed at
  most once a minute. The gap between two requests is the publisher's own where one is known
  (`rt_gap_s` in `scripts/data/transit-hosts.json`: OpenOV 30 s). Elsewhere it is a minute
  divided by the number of the publisher's feeds, at most 30 s (`TRANSIT_RT_HOST_GAP_S` in the
  shell or `infra/.env`). With one gap of 30 s for all, 40 feeds behind one address would each
  be 20 min old;
- waits longer after errors, doubling up to 5 min: for the one feed that failed, and for the
  whole publisher after a 429 or when half its feeds (at least three) fail in a row;
- sends conditional requests (ETag / Last-Modified) and caps a response at 64 MiB;
- asks at most 8 publishers at the same moment, those that have waited longest first: the
  bodies being downloaded are what it holds in memory, at most 128 MiB together;
- keeps its copies as compressed files (about a fifth of the size: 6 MB for 237 feeds) and
  streams them to MOTIS, which asks for all of them at once;
- replaces its copy only with a well-formed GTFS-RT message (header with
  `gtfs_realtime_version`; each entity with an id and well-formed trip update, vehicle,
  alert … messages that have the fields the schema marks `required`, over which MOTIS would
  reject the whole feed), so an error page or a cut-off download never reaches MOTIS;
- leaves out trips whose delay can't be right ([below](#delays-that-cant-be-right));
- gives MOTIS the **last good copy**, or 503 once the publisher hasn't answered (200 or 304)
  for 10 min: then no delays rather than old ones. The DE alerts mirror rewrites its file only
  every ~10 min; that is fine, a 304 counts as an answer.

The price is freshness: OpenOV's three feeds share one request every 30 s, so each is
fetched about every 90 s, and MOTIS (polling every 60 s) shows Dutch delays up to ~2.5 min
old, instead of up to 1 min when a fetch got through. Each publisher is polled on its own:
a slow DELFI download doesn't hold up OpenOV.

### Delays that can't be right

The transit service leaves trips that are more than an hour early or more than 12 h late out of its copy
(`plausible` in `realtime.ts`), unless they are cancelled: with such a delay the search doesn't have them at all. From DELFI and Entur a cancelled trip
with such a delay is left out too. In the copies of
2026-12-24, 28 of 27,192 trips with delays were that early, and all were errors. The largest real delays were
3.7 h (SNCF) and 3.3 h (Netherlands).

It sees only the `delay` fields. Which day a trip belongs to is MOTIS' part, as it knows the timetable
([`nigiri-days.patch`](../../scripts/data/transit-motis/README.md)): many publishers name a trip without its date
(about 90 French networks on 2026-12-24, Sofia since 2026-12-26), and a bus at 1:30 belongs to the timetable of the
day before ("25:30"). Without that patch its delay goes to the next night's bus. So don't run this service with a
MOTIS that lacks it: from 26 December 2026 until MOTIS had it, the service held back trips without a date (but
for cancelled and added ones) from midnight UTC to 5:00 in Central Europe. Where the relay itself checks the
trips against the timetable (`rt_adapter`, [above](#realtime)), it still leaves undated ones out from 22:00 to 4:00 UTC.

`GET :8096/health` lists each feed (`realtime`: served, bytes, age of the last answer and of
the copy, ok/failed counts, last error).

<a id="after-a-restart"></a>**After a restart** (the daily import restarts the service, an update makes a new container) the
service goes on with the copies of before, in the volume `transit-realtime`
(`TRANSIT_RT_DIR`). Asking 250 feeds again takes about a minute, and a feed that MOTIS gets a
503 for has no delays until the next minute: on 2026-12-24 that hit 82 feeds after the import,
and all of them after an update. A copy from before is served only while the publisher's last
answer **and** the feed's own timestamp are at most 5 min old, until the publisher answers
again; the rest is deleted at the start. A feed whose own timestamp is older (11 of 237 that
day, some by weeks) misses that first minute as before. The service must stay up for the 10 s
Docker gives it on a restart (it ignores SIGTERM): MOTIS is back after a second, and asks for
its feeds at once.

Then the new process has to load its files, and until it opens its port the gateway answers 502:
11 s on the server on 2026-12-27, 6 of them for Europe's 82,862 hiking routes. So those load after
the port is open, and only hikes wait for them. What is left are mostly the airports (2.3 s, for plans)
and the start of Node itself. It needs the restart: the lists of shared vehicles and realtime feeds, the
station exits, the occupancy and the credits belong to one import, and are read once.

`TRANSIT_RT_RELAY=0` (import) makes MOTIS fetch the feeds itself again, as does
`TRANSIT_STREET_GRAPH=1`. Only the container relays (compose sets `TRANSIT_RT_FEEDS_FILE`):
`pnpm dev:transit` on the host doesn't ask the publishers unless that is set, so a second
copy next to the container doesn't double the requests. While the transit service runs
only as `pnpm dev:transit`, MOTIS can't reach it and has no realtime.

Measured over 25 min on 2026-12-04: 16 requests per Dutch feed and 24 to the DE mirror,
none refused; MOTIS read each feed 25 times without an error (before: 13 of 30 per Dutch
feed failed). Match rates (MOTIS' log) with a fresh timetable, through the transit service:
NL trip updates 89 %, NL train updates 99 %, NL alerts 93 %, DE alerts 99.7 % (2026-11-20,
fetched by MOTIS: 94.6 %, 98.2 %, 97.7 %, 100 %). The app shows realtime when MOTIS
has it for a leg/departure: times in green (on time) or red with "+N" (late), changed
platforms outlined in red, cancelled trips struck through, service alerts as
[notices](#service-notices).

### Stop boards

The place card of a stop lists what leaves next within 150 m of it (`/v6/stoptimes`, web `transit/Departures.tsx` and `board.ts`,
Android `ui/DepartureBoard.kt` and `core/api/Board.kt`). A railway station's pin can be far from the platforms
(Dublin Connolly is 236 m from the timetable's Connolly). When a named railway station or its building has no
trains in that answer, the apps ask once more for trains within 250 m. Only trains matching the station's name,
local name or an alias join the local services, in time order. Buses and trams keep their 150 m radius.
The open card remembers a match for refreshes, filters and Show more.

At a big station 12 rows are only 2 to 7 minutes, so:

- The apps ask for 60 rows (7 kB, 12 are 3 kB) and show 12, then more on request, up to 150. MOTIS refuses more than 200, and
  one minute at Berlin Hbf can have over ten beyond what was asked for. It is one longer list each time and not pages: only within one answer can
  the service see a train's two listings, and which notices are general.
- A kind (trains, trams, buses …) is asked for with `mode`, so it reaches much further than the mixed board. MOTIS can't filter by line: the apps do,
  in 150 rows of the line's kind. The kinds and lines to choose from are those of the answers so far. Trains are listed by their class
  ("ICE"), not by number.
- **Arrivals** need `arriveBy=true` and `direction=LATER`: without a direction MOTIS answers with the arrivals before the time.
- When a refresh fails, the rows still to come stay, and the board says that they couldn't be updated.

### Timetables that have ended

Many publishers put up next year's file late. From 1 January the apps would say "no departures" for all of Milan or Poznań, although the
buses run. So they say **"We have no timetable for this stop from 1 Jan 2027 yet. Buses and trains may still run."** The old timetable isn't
continued: nobody knows what changed.

1. **The import finds out** (`scripts/data/transit-ended.py`, daily) from the publishers' files as downloaded. It writes
   `data/ended-stops.sqlite` next to MOTIS' files: the stops, the day, and the departures a day that ended. If a publisher's download has
   nothing new, `transit-store.py` keeps the last file, so last month's trips are still there to compare with. When a new file is in, the
   next import leaves its stops out.
2. **The transit service answers** (`apps/transit/src/ended.ts`) `/v6/stoptimes` and `/v6/plan` with
   `noTimetable: { from: "2027-01-01", partly?: true }`. It looks the stops up in the file when asked, and holds none in memory.
3. **The apps say it**: on a stop's board instead of "no departures", or with `partly` that some departures may be missing, and in
   directions when that is so within 500 m of the start or the destination. An app or a server from before this just doesn't have the field.

**When a file has ended.** On the first day from which on it never again has a quarter of the trips of the busiest of the 14 days before. Not
on the last day it names: Bastia's goes on for months with 10 trips a day instead of 525. A gap after which the trips come back is none. A
last weekend that is like those before belongs to the timetable: usual is the middle of what that day of the week had in the four weeks before.
It can end in steps, each stop with the day of its own: Milan's has no trams and 18 of 130 bus lines from 28 December, the metro until the 31st.

**Which stops are told.** Each kind of vehicle for itself: those with a departure in the last 7 days before, with less than half of their
departures on every day after, without a week-long break earlier in the file, and not closed on a day when the rest of the file ran as usual.
So a closed stop, one of school buses in the holidays or of a seasonal line stays silent. So does a stop without Sunday service: its file goes on. On a board with other departures, the service also needs a quarter as many missing ones as
there are others: three coaches a day are no news at a main station. In directions, 20 a day.

**Measured** on all 550 files of 30 December 2026 (GitHub's runner, 1 to 2 min of the daily import, a file of 9 MB):

| | |
|---|---|
| Files that end within the 60 imported days | 129, of them 69 by 5 January |
| Their stops | 182,523, of them 29,164 by 5 January |
| Told stops with nothing else within 150 m on 5 January | 25,396 (87 %) |
| Told stops where another file has a line of the same name within about 100 m | 50 of 29,164 |

The other 60 end later (Prague's last full day is 12 January, Paris' 27 January): there the note is for those who ask for a day further ahead.

What it gets wrong or doesn't see:

- **Dinan** (`fr-dinamo`, `fr-distribus-2`) has no trips from 3 or 4 to 17 January and then goes on. School holidays look the same, so it stays silent.
- **A season's operator** whose whole file ends with the season can get the note: nothing in the file says that it is one.
- **Two files of one town**: when the old one ends and the new one has the same lines, its stops say that departures may be missing (46 stops
  of `fr-reseau-urbain-l-bus-2`). Those are most of the 50 above.
- **A station whose trains leave far from its pin** (150 to 250 m) has no note on its board of trains only: it could be another station's.
- **A new file that begins empty** has no trips to compare with: silent.
- A file that loses less than three quarters of its trips is silent (`fr-metropole-aix-marseille-2`: 1,540 to 564).

### An open connection

A plan's delays are those of the moment of the search. While a connection is open and visible, both apps ask again how its
trains run (web `transit/live.ts` and `LiveTrip.tsx`, Android `core/api/LiveTrip.kt` and `ui/LiveTripUi.kt`):

- One `/v6/trip` (about 1 kB, 30 to 100 ms) for each ride that wasn't over when the times were last known, every minute, every 10 minutes if the trip starts in more
  than 3 hours. Nothing is asked for the other connections, for a hidden page or app, or after the arrival (at the latest 3 hours after it). MOTIS can also refresh a whole
  connection (`refresh-itinerary`), but calls that experimental, and the gateway doesn't forward it.
- The answer is the whole run. The ride's two stops are found in it by their planned time together with the stop's id or a place within
  500 m. If they aren't there (after an import an id can be another run's), the ride stays as it was and counts as not updated.
- Walks move with their trains, as in a new search. A change **no longer works** when the train before arrives too late for the walk, or when a
  ride is cancelled or leaves out the stop. The apps then offer the way on from [Missed changes](#missed-changes) that came with the plan, but only
  after asking about its trains too: not if one of them is cancelled or gone by then. Otherwise they offer a new search.
- What changed is said above the connection (from 2 minutes on, and only of rides still to come) and marked at the stops, next to when the apps last asked. The
  feeds are up to about 2.5 minutes older than that. If a request fails, the old times stay with their age.

Notices, forecasts and fares stay those of the search: `/v6/trip` doesn't have them.

### Service notices

MOTIS 2.11 passes on every alert of a ride and its stops as the publisher sent it. The transit service makes
`notices` of them (`apps/transit/src/notices.ts`), on the rides and stops of a plan and on the rows of a
departure board, and both apps only display those. What it decides:

- **When.** A notice counts only if its period covers the ride: at a stop the planned or expected time there, on a
  ride any time from boarding to getting off. Most alerts are about the coming weeks. An end of 0 (`1970-01-01`) is an open end.
- **Where.** A ride has its own alerts, and those of the stops where one gets on and off ("tram 26 doesn't stop here").
  Alerts of the stops on the way are left out: they are for the people there.
- **Once.** The Dutch feed has many alerts twice, with a headline cut at 100 characters and with a whole one. Notices with the
  same words are one, also if a ride and its stop both have them.
- **`general`.** A holiday timetable is an alert of each line and stop of an operator, and `effect` doesn't tell it from
  a line that is diverted: on 2026-12-24 it was unknown or "other" for 2,184 of 2,204 alerts. So a notice is general if three
  lines of the answer have it ("TGV 6607" is a train and not a line), on a board also if all rides of an operator's trams (buses,
  metros …) have it and those are of two lines or more, or every row. In a plan only three lines
  count: its few rides go the same way, so a closed track is on all of them. The apps show general ones once (on a trip: below it),
  two or more of them folded, and the others at the ride.
- **Order.** The ones about the ride first, of these the one with the shortest period: a power cut of two hours says more than works of three months.
- **Text.** Plain text without links, cut at 1,500 characters. Feed texts are untrusted: the apps never render them as HTML.

A few notices are only about one line but not about a problem (an operator's holiday notice when only one of its lines is
on the board): nothing in the feeds tells them apart. Nearly all notices of stops come from the Netherlands, a few from Lyon and
Brussels (boards of 32 stations, 2026-12-24); those of rides also from DELFI and SNCF.

Android apps from before `notices` show the headlines in a ride's `alerts`, so a plan still has them there, the general
ones last (those apps show three). The apps show those headlines if a transit service sends no `notices`.

## Bike and scooter sharing (GBFS)

Public transport trips can include **shared bikes and scooters** ("Use shared bikes and
scooters", URL `rent=1`): the transit service reads the GBFS feeds and plans rental legs
before, after or instead of transit (`preTransitModes`/`postTransitModes`/`directModes` =
`WALK,RENTAL`), in MOTIS' format ([Streets](#streets)). A rental leg shows the system, the
vehicle type, the pick-up station and the operator's web link.

**Only walking hides connections, not a shared vehicle.** MOTIS leaves out every trip that takes as long as the
fastest direct one, and so did we: in Prague a bike of 14 min hid all trams of 15 and 16, and one trip was left.
Now every trip on the first page is only held to the walk, as without sharing (`fastestDirect` in `plan.ts`). A
ride to or from a stop that takes as long as riding the whole way isn't offered (`shorterRides`, before MOTIS
plans). Later pages know no direct trips and leave out neither. A connection can still come with a ride to its stop
instead of a walk, or to another stop with a better line: MOTIS leaves out a trip when another one leaves no
earlier, arrives no later and has no more changes, however one gets to the stop.

On web and Android, **Rent a bike or scooter** in Bike or Transit asks only for direct
rides now (`directModes=RENTAL`, empty pre/post modes). Both walks count toward the
one-hour limit. The service returns at most the three fastest systems (shared cars, which
the list leaves out, count too), so a city with more operators shows only those. The regular transit search keeps its shorter limit and sharing preference.
Operators can report a pickup or a return station. The plan includes no vehicle counts,
remaining battery ranges or prices.

- **The list.** [`scripts/data/sharing-feeds.jsonl`](../../scripts/data/sharing-feeds.jsonl) has a line per
  system: id, country, address, licence and where it was read, whom to name with which page.
  A system with `off` is known and left out, for the reason given there. `sharing-feeds.py` reads
  it for the served countries (`REGION_COUNTRIES`), `import-transit.sh` writes the result to
  `data/transit/live/gbfs-feeds.json`, and a box that gets its imports from elsewhere writes
  it from its own checkout's list (`refresh-transit.sh`). The systems that need a header are in
  `gbfs-header-feeds.json` next to it: a transit service from before the headers, also after a
  rollback, reads only the first file and would ask these publishers without.
- Feeds are untrusted: the files a feed lists (and redirects) must be https on the feed's own
  domain, never an IP address or internal host; responses are capped at 8 MB (the largest real
  file has 4.5, nextbike's zones in Zürich; from about 12 MB on a file made for it ended the whole service,
  since V8 can't stop `JSON.parse` when the heap is full); implausible timestamps, coordinates and station areas are dropped. Of all the families only Beryl broke
  the rule: `gbfs.beryl.cc` lists files at `beryl-gbfs-production.web.app`. The list has the
  latter address, and `web.app`, where anybody can get a name, counts as a public suffix, like
  `opendatasoft.com`.
- **When the poller's thread ends**, another starts after a minute and knows from the first when it may ask
  for each file again. The feed it was reading is left out for 6 hours (`/health` says so).
- Names encoded as for an address (`M%c3%a9diath%c3%a8que`, Calais) are decoded, but never those of an ODbL
  system ([Licences](#licences-of-the-sharing-systems)).
- If a MobiData BW feed returns 404, check the
  [GBFS manifest](https://api.mobidata-bw.de/sharing/gbfs/v3/manifest.json) and
  [change log](https://mobidata-bw.de/pages/breaking-changes) for renames and removals.

**To add a system**, add its line: read the licence at the publisher's page or in the feed
(`system_information`: `license_id`, `license_url`) and put that address into `licence_at`. Check that
no system of the list has the same vehicles, that it has some, and that they can be left
somewhere else than where they were taken. The 40 systems that were empty on 2026-12-25 are `off`, many
of them perhaps only for the winter: look again in April 2027. Then
`node --expose-gc apps/transit/scripts/gbfs-snapshot.ts --query <lat>,<lon>` shows what the service
makes of it.

### The systems

| Operator | Systems | Countries |
| --- | ---: | --- |
| nextbike | 136 | DE 41, HR 21, CZ 16, ES 11, AT 8, RO 6, SI 6, GR 4, SK 4, BA 3, FR 3, CH 2, IT 2, PL 2, SE 2, BE, CY, LV, PT, XK 1 each |
| Donkey Republic | 37 | FI 11, CH 6, DE 6, NL 5, BE 3, DK 3, GB 2, FR 1 |
| MobiData BW (Call a Bike, Dott, Lime, Voi and others, cars) | 44 | DE |
| Entur (Ryde, Voi, Kolumbus; [needs a client name](#entur-norway)) | 28 | NO |
| sharedmobility.ch (Velospot, Voi, Dott, Pick-e-Bike, LIEmobil; [needs a contact address](#sharedmobilitych-switzerland)) | 11 | CH 10, LI 1 |
| Ecovelo | 27 | FR |
| JCDecaux | 17 | FR 6, BE 2, ES 2, SI 2, IE, LT, LU, NO, SE 1 each |
| Beryl | 16 | GB |
| Urban Sharing (Oslo, Bergen, Trondheim, Milano, Rouen, Verona, MEVO) | 7 | NO 3, IT 2, FR, PL 1 each |
| PBSC (MonaBike, Velo Sântana, Bizi, BicinRivas, Bicing, BIKI, BiciCoruña) | 7 | ES 5, MC, RO 1 each |
| Ganxeta Reus | 1 | ES |
| MOBY and Bleeper (Dublin) | 2 | IE |
| other French systems (Vélib', V'Lille, Le vélo TBM, VélôToulouse, STAR …) | 18 | FR |
| esel.ac (Aachen) | 1 | DE |

352 systems in 30 countries, 313 of them without Entur and sharedmobility.ch (2026-12-28). Donkey Republic's systems are
accounts, not places: several can list the same bikes, one of them with the stations (the Oxford one and eleven
others). Check a new one against those we have by its vehicles.

Systems of one operator are alike, so a sample of each family is a fixture
(`apps/transit/test/fixtures/gbfs`, `gbfs-families.test.ts`).

### Licences of the sharing systems

Read on 2026-12-25 where nothing else is said; for the families by a script in every single feed.

| Systems | Licence | Where it says so |
| --- | --- | --- |
| nextbike (`gbfs.nextbike.net`) | CC0 | every feed: `license_id: CC0-1.0` |
| Donkey Republic | CC0 | every feed: `license_id: CC0-1.0` |
| MobiData BW (Call a Bike and the fleets of Baden-Württemberg) | DL-DE-BY 2.0 | the records of its catalogue, <https://mobidata-bw.de/dataset/bikesh>, [`escootch`](https://mobidata-bw.de/dataset/escootch), [`cargobike`](https://mobidata-bw.de/dataset/cargobike), [`carsharing`](https://mobidata-bw.de/dataset/carsharing): "Lizenz: Datenlizenz Deutschland Namensnennung 2.0". See the [scooter exceptions](#bundled-scooter-feeds) below |
| Beryl | CDLA-Permissive 2.0 | every feed: `license_url: https://cdla.dev/permissive-2-0/` |
| JCDecaux | Licence Ouverte 1.0 | every feed: `license_url: https://developer.jcdecaux.com/files/Open-Licence-fr.pdf`: "Mentionner la paternité de « l'Information » : sa source (a minima le nom du « Producteur ») et la date de sa dernière mise à jour" |
| Oslo, Bergen, Trondheim (Urban Sharing) | NLOD 2.0 | <https://oslobysykkel.no/en/open-data>, <https://bergenbysykkel.no/en/open-data>, <https://trondheimbysykkel.no/en/open-data>: "The data is published under the Norwegian Licence for Open Government Data (NLOD) 2.0" |
| BikeMi Milano (Urban Sharing) | NLOD 2.0 | <https://bikemi.com/dati-aperti>: "I dati pubblicati ai sensi di Norwegian Licence for Open Government Data (NLOD) 2.0" |
| Verona Bike | NLOD 2.0 | [Operator open data](https://bikeverona.it/en/dati-aperti/tempo-reale) |
| MEVO / Inurba | CC BY 4.0 | [Gdynia's MEVO datasets](https://otwartedane.gdynia.pl/dataset?q=MEVO), including bikes outside stations. Their [licence link](https://opendefinition.org/licenses/cc-by/) specifies 4.0 for data. |
| Dublin City Council, MOBY and Bleeper | CC BY 4.0 | [MOBY](https://data.gov.ie/en_GB/dataset/moby-bikes), [Bleeper](https://data.gov.ie/en_GB/dataset/bleeperbike) and [public stands](https://data.gov.ie/en_GB/dataset/dublin-public-cycle-parking-facilities) |
| PBSC in Spain, Monaco and Sântana, Ganxeta in Reus | CC0 | The operators' [GBFS 3.0 system_information](https://github.com/MobilityData/gbfs/blob/v3.0/gbfs.md#system_informationjson) files omit both licence fields. In 3.0 this indicates CC0. We check the version, fields and system id when reading the feed. A [catalogue default](https://github.com/MobilityData/gbfs/issues/910) or blank fields in 2.x don't suffice. |
| Entur (Norway) | NLOD 2.0 | <https://entur.atlassian.net/wiki/spaces/PUBLIC/pages/1883439205>: "All data exchanged with Entur will be distributed as open data under the NLOD-license." |
| sharedmobility.ch (Swiss Federal Office of Energy) | Opendata BY | <https://github.com/SFOE/sharedmobility/blob/main/Access%20the%20data.md>, read 2026-12-26: "Open use. Must provide the source. […] You may use this dataset for commercial purposes. You must provide the source (author, title and link to the dataset)." One licence for all operators' data; its open feed names none for a single one |
| esel.ac | CC BY 4.0 | the feed: `license_id: CC-BY-4.0` |
| the other French systems | Licence Ouverte 1.0 or 2.0, or ODbL | the record of each on transport.data.gouv.fr (`licence_at`) |

**ODbL.** We take only French systems that transport.data.gouv.fr lists under its
[conditions for the ODbL](https://doc.transport.data.gouv.fr/le-point-d-acces-national/cadre-juridique/conditions-dutilisation-des-donnees/licence-odbl):
"L'ensemble des données sous licence ODbL présenté sur le Point d'accès national se voit appliqué les
conditions particulières susmentionnées". By these, data has to be shared alike only when it is
"de même nature, de même granularité, de même conditions temporelles et de même emprise
géographique". We show the data and answer questions with it, and name the source with a link to
the licence. Each system stays a data set of its own in memory, never merged into a table with others. We
make no corrected copy: a value that is wrong stays as it is or is left out. The name from our own list that the apps show for
some systems (`ownName`: "Vélib’ Paris", where the feed calls itself "Paris") is a label next to the unchanged data, no
corrected copy, and the credit names the publisher as before. A new ODbL system
outside France needs a decision of its own (a test holds the list to that).

**Credits.** An answer names only the publishers of the vehicles in it: the service puts
`credit` on each rental leg and the publishers used, each once, into `credits.sharing`
(`apps/transit/src/sharing-credits.ts`). Web and Android go by the legs on screen, with a link to
the licence. An operator has one credit for all its systems, not one per city. All of them, with the time of
their newest data (the Licence Ouverte asks for it), are at `/api/transit/v1/credits#sharing`.

An app that names the publisher of each leg says so with `credits=1` in its request. Android up to 0.9
and web pages opened before that don't, and can't be told apart: every release sends the same
parameters and OkHttp's own `User-Agent`. Android up to 0.8 has a fixed list of five publishers. So a
request without `credits=1` gets only vehicles of those five and of CC0 systems, which need no
credit (`forOldApps`, 237 of the 304 systems on 2026-12-25), and always all five in
`credits.sharing`: Android 0.9 and those pages put the last answer's publishers under every trip on
the screen. The list of the five must not grow: those apps name nobody else.

#### Bundled scooter feeds

Checked 2026-12-28. The apps show the operator's name in a trip, even without a logo.
The [MobiData BW catalogue](https://mobidata-bw.de/dataset/escootch) lists live data for
all three operators below and includes the GBFS 3.0 resource under
[DL-DE-BY 2.0](https://www.govdata.de/dl-de/by-2-0).

- **Bolt** is `off` in the catalogue for MobiData BW (3 systems), sharedmobility.ch (2) and Entur (8).
  [Karlsruhe](https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_karlsruhe/system_information),
  [Stuttgart](https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_stuttgart/system_information) and
  [Reutlingen/Tübingen](https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_reutlingen_tuebingen/system_information)
  link [Bolt's agreement](https://bolt.eu/en/legal/micromobility/security-gbfs-license/).
  It allows availability display subject to conditions including an authorised interface,
  a 15-minute age limit and written permission to use the trade name (§2.i).
  Neither the German nor the Swiss data grant above documents that permission.
  [NLOD §3](https://data.norge.no/nlod/en/2.0) excludes trademarks with narrow exceptions
  for embedded logos and attribution. Before re-enabling a bundle, confirm the right to
  name Bolt in trips and the terms for that interface, including [plans left open](#on-demand).
- **Lime BW** stays enabled pending the Europe coverage review on 31 December 2026.
  The original coverage reviewer will follow up with the maintainer. Its
  [metadata](https://api.mobidata-bw.de/sharing/gbfs/v3/lime_bw/system_information) points to
  [Lime's terms](https://www.li.me/legal/public-gbfs-terms). These restrict public display
  and aggregation. Permitted display requires a refresh at least once a minute and at most
  ten minutes' retention. The catalogue does not resolve that conflict. Swiss Lime stays off.
- **Hopp Konstanz** uses the MobiData BW grant above with MobiData BW credit.
  Its [metadata](https://api.mobidata-bw.de/sharing/gbfs/v3/hopp_konstanz/system_information)
  links a [privacy policy](https://hopp.bike/privacy-policy/) about personal data.
  It sets no separate GBFS reuse terms. This applies only to the bundled feed.

### Bike systems checked on 2026-12-27

All seven Urban Sharing feeds get `Client-Identifier: openwebmap-transit` on their own host.
Verona Bike and MEVO, the seven PBSC systems above and Ganxeta need a recent `last_reported`
on each station as well as a fresh status file (under 15 minutes). A station needs positive flags
and matching numbers by type for a pickup, and an available dock for a return. We leave out
individual bikes duplicating docked ones. MEVO also lists free-standing bikes with their own
reports and ranges in metres. We route them back to a station. For
[Verona](https://bikeverona.it/en/how-it-works) (06:00 to midnight) and
[A Coruña](https://www.coruna.gal/bicicoruna/gl/normas?argIdioma=es) (07:00 to 01:00)
we check the local times of the ride itself. The latter's feed says 24 hours.

**Dublin.** MOBY (2023) and Bleeper (2066) both call themselves Dublin, list no stations
and forbid pickup and return by default. We use the operator names and check each reported
position against the zones for its type, without moving a bike to a nearby permitted point.
We ask for availability at most every five minutes. For returns we intersect Dublin City
Council's public Sheffield stands (checked daily) with parking pins in each feed.
[Bleeper](https://www.bleeperactive.com/pages/parking-fines) requires both, and
[MOBY](https://mobybikes.com/) asks for a stand in a permitted zone. Only local zones
(up to 100 m across the bounding box, observed pins about 20–50 m) count. A broad allowed
zone can come first. A prohibition still rules a rack out. This leaves out some real returns,
including places outside the council's data. On 27 December this gave 362 MOBY and 447 Bleeper
stands, with 537 of 844 and 1,249 of 1,372 bike positions usable for pickup respectively.

### Where a ride may end

`GbfsView.canEndRide` (`store.ts`) decides by the first rule that says something:

1. the feed's own: `return_constraint` of the vehicle type, zones and `global_rules`;
2. a feed with stations and without such rules: only at a station, or in a zone that allows it. Before,
   an unknown rule let a bike stay anywhere outside of the zones, so a nextbike could be left at
   any door of a city whose operator charges for that. In the systems that draw free zones,
   85 % of the free-standing nextbikes (5,461 of 6,434) stand inside one, and systems without
   zones have next to none;
3. a feed without stations: anywhere outside of the forbidden zones. An empty list of stations doesn't
   count as none: then only `global_rules` can allow it (esel.ac does).

**Nothing is offered from a system until every file with rules that its `gbfs.json` lists (types, stations,
zones) has loaded once** (`incomplete` in `/health`): without its zones a scooter could be left anywhere.

A station with no free dock takes no return, but only where the list says `docks`: JCDecaux, Urban
Sharing, PBSC (Clermont-Ferrand, Valence), Bordeaux, Lille, Marseille, Rennes and Vélib'. Others say 0 where
bikes can be left: more than half of nextbike's stations, all without docks of Donkey Republic, and 65 of
80 in Calais. Ecovelo's numbers don't add up to the capacity, and Beryl never says 0. When a system isn't
in either list, nobody had a sample to judge by.

A car that has to go back to where it was taken (`roundtrip_station`, all of Citiz, stadtmobil and
teilAuto) is never offered. Bikes that a feed lists both as docked and as vehicles count once.

### On demand

**A system is asked at the pace of its own `ttl` while somebody plans near it and for 20 minutes
after, otherwise every 6 hours** (`src/gbfs/polling.ts`: `HOT_S`, `IDLE_INTERVAL_S`).

- A plan near a system that has been idle waits for its fresh numbers, at most 4 s. If they
  don't come it takes those we have when they are within the 15 minutes below, and goes without the system
  otherwise. The next plans don't wait for that publisher again until it has answered. Only the live files
  (stations' status, vehicles) are waited for, before the plan takes one of the three slots for rentals.
- Files are never asked for before their `ttl` is over, and at most once a minute; the ones that hardly
  change (stations, types, zones) at most once an hour. Conditional requests where the
  publisher has them. A file that several systems list (one `vehicle_types.json` for Ecovelo's 27) is
  asked for once for all of them.
- **Vélib' in Paris** is the one exception: its files say a `ttl` of an hour, and its record on
  [data.gouv.fr](https://www.data.gouv.fr/datasets/velib-velos-et-bornes-disponibilite-temps-reel)
  "Ces jeux de données sont actualisés chaque minute selon la norme GBFS 1.0". The numbers do change
  by the minute (62 of 1,526 stations after a minute and a half, 134 after five, 2026-12-25; only the
  stations' `last_reported` moves once an hour). So the list has `every` 60 s for its live file, with `every_at`.
- One host gets at most 4 requests at a time and one every 200 ms: nextbike and Donkey Republic have a hundred
  systems on one server each. The first round after a start therefore takes some minutes. The systems a
  plan waits for don't wait for the gap, and may have 4 more at a time: up to 8 to one host.
- **15 minutes.** Where vehicles stand and how many a station has is neither used nor kept for longer
  than 15 minutes after the fetch, or after the file's own `last_updated` if that is older
  (`MAX_STATUS_AGE_S`, `GbfsStore.dropOld`; used for 10 s less, since what got too old is deleted
  every 10 s). That goes for a file with a longer `ttl` too: it isn't asked for again before that is over, so
  its system is left out in between. None of those in use has one except Vélib', which has `every`
  (2026-12-25; Entur's weren't looked at). Stations' places, zones, vehicle types and names
  stay, and of the vehicles the cells of about 5 km they were in: that is how a plan finds a system that
  nobody has asked about for a while, which then is fetched. These cells only decide whom to ask and are
  never shown. After such a gap the poller
  asks for the file in full: a "not modified" can't bring back what is deleted. The service writes no
  feed to the disk, and there is no tool to save one. No cache of ours has vehicles in it: the
  gateway and the service worker don't cache `/api/transit`, and the service's own caches hold
  walks and the streets' geometry. A page that stays open shows the plan it has until it asks again.
  The server's 15-minute limit alone cannot ensure that a plan left open meets
  [Bolt's display conditions](#bundled-scooter-feeds).
- While a feed's station status is stale none of its stations take returns.
- **Memory.** The poller, in a thread of its own, packs each parsed file (JSON, zstd), and the store
  keeps only those bytes with the 0.05° cells that have stations or vehicles
  (`src/gbfs/packed.ts`). A plan opens the systems within its reach (`GbfsStore.near`): they
  are built from the packed files in slices of 5 ms and stay built in a cache of bounded size
  (`MAX_BUILT_BYTES`), where a system is rebuilt right after each of its polls. It leaves when the cache
  is full, or when its status gets too old: usually some 35 minutes after the last plan near it. With room for
  16 MB of files, Oslo's five systems (13.6 MB) and Berlin's two (6.1 MB) pushed each other out, and each search in
  turn built them again: 0.1 to 0.3 s on a laptop, 0 to 10 ms when they are still there. So it is 32 MB since
  2026-12-26. Measured with the cache full, three plans with shared vehicles computed at once (`RentalPlanner`'s
  limit; more wait), a system rebuilt every 0.3 s and the service's heap cap (256 MB), without its poller, twice each:

  | Room for files | 16 MB | 32 MB |
  | --- | ---: | ---: |
  | Highest heap, with garbage | 157, 163 MB | 193, 205 MB |
  | Highest RSS | 480, 489 MB | 509, 523 MB |
  | Heap afterwards, garbage collected | 39, 40 MB | 73, 80 MB |

  With 15 plans at once it also ran through with a heap cap of 128 MB.
- Status per feed: `GET :8096/health` (`idle`: nobody plans there; `stale`: its status is too old; `error`).
  `/v1/sources` has a line per operator for the monitor
  ([hosting](../hosting.md#feeds-that-are-too-old)).

**Measured** on 2026-12-25 in a container with production's limit (768 MB) and Node settings, for 15
minutes each: 15 plans with shared vehicles at once in 15 cities, again and again from the first second,
while all 250 live delay feeds are relayed; the last two minutes without plans. One run each, with at most
6 searches at once in MOTIS ([below](#how-many-searches-at-once)).

| | Before: 58 systems, all polled all the time | 304 systems, on demand |
| --- | ---: | ---: |
| Highest memory of the container (`memory.peak`, with page cache) | 375 MB | 410 MB |
| Highest without page cache | 361 MB | 391 MB |
| Usual with plans, without page cache | 293 MB | 329 MB |
| Settled, two minutes after the last plan | 251 MB | 264 MB |
| Highest RSS of the process | 426 MB | 443 MB |
| Requests to publishers a minute, from the sixth on | 280 | 80 |

Plans take some 35 MB more, probably as more of them find a vehicle for the whole way (719 of 780, before 318
of 795).
The poller and store alone, with 319 systems polled all the time, stayed below 192 MB (RSS, without a
container). The container's limit and the heap cap (256 MB) stay.

With all 304 polled at their `ttl`, as if somebody planned everywhere, it would be about 530 requests a minute
(270 to nextbike, 103 to Donkey Republic, 78 to MobiData BW), with all idle about 7,500 a day. The
first round takes 4 to 5 minutes: until then a plan misses the systems that weren't looked at yet.

Some publishers' numbers are old when we get them, whatever we do: on that day Vilnius' file was 32 days old
(never used), `car-ship`'s 13 minutes, and Beryl's 8 to 10, since it is made about every 15 minutes: a
system of theirs can be missing for a minute.

### Entur (Norway)

The scooters and bikes of 28 systems (Voi, Ryde and Kolumbus' bikes) come from Entur, which asks every
client for a name in the header `ET-Client-Name`, as "company-application". They are in the list with
`header`, come to the service in a file of their own (`gbfs-header-feeds.json`), and are **off until `TRANSIT_ENTUR_CLIENT_NAME` is set** in `infra/.env`: without it
the sharing service sends Entur nothing. On 2026-12-28 the [live service](https://openwebmap.org/api/transit/v1/sources)
listed all 36 systems before the [Bolt pause](#bundled-scooter-feeds). The three car systems remain
`off` pending a check of their return rules. Oslo, Bergen and Trondheim's city bikes come from Urban Sharing itself.

### sharedmobility.ch (Switzerland)

The Swiss Federal Office of Energy publishes 46 systems (an operator can have several, Dott has five). It has two feeds:

- **GBFS 2.3**, in which each of them is a normal system, which it recommends. Every client has to send a mail address in
  the header `Authorization`, else it answers 401. The 11 systems we use are in the list with `header`, like Entur's, and
  **off until `TRANSIT_SHAREDMOBILITY_CONTACT` is set** in `infra/.env`: without it the service sends nothing there.
  Give an address of the project there, no private one. One with a space or a line break in it counts as not set.
- **GBFS 2.0** without a key, all operators in one system. It has no vehicle types and calls the scooters of Voi and Lime
  "E-Bike", so people would be sent to a bike where a scooter stands. Not used.

On 2026-12-27 we set the address and loaded all 13 systems enabled at the time. **Their data is often too old to use.** On that day (a Sunday,
40 samples from 08:42 to 17:03, `free_bike_status`):

| System | Within 15 minutes | Age, middle | Oldest |
| --- | ---: | ---: | ---: |
| Pick-e-Bike Basel | 31 of 40 | 7 min | 45 min |
| LIEmobil | 29 | 2 min | 44 min |
| Bolt Basel, Dott St. Gallen | 21 | 12, 14 min | 7 h, 2 h |
| Dott Rorschach | 18 | 19 min | 1.8 h |
| Dott Zürich | 14 | 33 min | 4 h |
| Bolt Zürich | 9 | 1.7 h | 7 h |
| Pick-e-Bike Fribourg | 7 | 2.3 h | 7 h |
| Dott Basel | 5 | 3.7 h | 7 h |
| Velospot (its stations: 5) | 2 | 2 h | 7 h |
| Dott Romanshorn | 1 | 5 h | 7 h |
| Voi (standing since 02:13) | 0 | 10 h | 15 h |
| Pick-e-Bike Aubonne (since 1 February) | 0 | 330 days | 330 days |

- **`last_updated` is the age of the data**, not only an old stamp: 398 times it was the same as in the sample before, and
  the file was the same each time.
- **The platform stands still, not the operator**, at least for nextbike Switzerland, whose own feed we use: that was
  never older than a minute, while the platform's copy was up to 2.6 hours old. Then 90 of 398 stations had another number of bikes.
- So the 15 minutes stay as they are for these systems too. Each goes on by itself after a gap, and is offered again then.
- The publisher says "near real-time" and names no interval. Its [issues](https://github.com/SFOE/sharedmobility/issues) have
  older gaps (#22, #40) and slow answers (#49).

What the files say (2026-12-27): all 13 have `vehicle_types`, none names a licence of its own, all zones could be read, and no
file was on another server. Pick-e-Bike's and LIEmobil's call themselves "Basel" or "Liechtenstein": the list has `ownName` for them.

**When a system of this feed is missing or new:**

- `/health` has the number of vehicles and stations of each system, and its errors. A system that lists its zones
  on another server shows one, and nothing of it is offered until its zones could be read once: the address goes only to `https://sharedmobility.ch`. (The zones of
  the 2.0 feed are at `uvek-gis.admin.ch`.)
- In the files themselves, asked for with the address: whether it has `vehicle_types`, and whether its
  `system_information` names a licence of its own. A status is deleted 15 minutes after its `last_updated`, also when newer
  requests fail.

The other 35 are `off` in the list: Donkey Republic and nextbike come from their own feeds,
[Bolt and Lime](#bundled-scooter-feeds) have terms of their own,
and cars and cargo bikes that go back to where they were taken are of no use to a trip.

**Size** (2.0 feed, 2026-12-26): 12,957 stations and 22,433 vehicles of all 46 take 0.9 MB packed. In the cache of
32 MB for systems in use Voi takes 2.1 MB and Velospot 1.6 MB, without the zones and vehicle types.

### Not included

- **ODbL outside France:** City Bikes Helsinki, swabi Augsburg and MugiBIKE Vitoria-Gasteiz.
- **Warsaw** (Veturilo): its nextbike feed answered 404 on 2026-12-26, perhaps for the winter: look again in March 2027.
- **London** (Santander Cycles): no GBFS feed.
- **NS OV-fiets** (OpenOV, CC BY-SA 3.0 NL). Returning elsewhere costs extra and is forbidden for electric bikes.
- **Poppy** (Belgium) publishes available cars but the feed lacks usable return areas. **FlexO**
  (Orléans) gives neither a status timestamp on the JSON export nor a reliable match to the marked stands.
- **Blue-bike** has no confirmed GBFS grant and the feed misses return restrictions.
  **Getaround** cars were empty or round-trip in the samples. For **Lime**, **Bolt**,
  **Dott**, **ZEUS**, **Voi**, **Bird** and the other candidates, see the
  [publisher checks and exclusions](../research/2026-12-licences-sharing.md).
- **French systems whose licence isn't clear:** the feed says ODbL and the record
  Licence Ouverte 2.0 (Épinal, Annecy, Grand Est, Brest, Avignon, Pau, Pompey, Auray, Sens, Vichy,
  Auxerre, Saint-Étienne), or the record says none (Caen, Metz).
- **Cars** that go back to where they were taken (17 of Citiz, and others), and cars without stations
  (Leo&Go): no trip can use them, or it can't say where to leave them.
- Copies of another system, company fleets, test systems and systems without any vehicle: `off` in
  the list, each with its reason.

## Memory

**Now** (no street graph, [Streets](#streets)): MOTIS holds the timetable `tt.bin` (1.7 GB
with CH, 1.3 GB without) and shapes (0.7 GB, hardly touched). Without CH (2026-12-04) it ran at
**full speed with a 1.5 GB limit** (patched image, page cache evicted before each run, 3
passes of `scripts/data/bench-transit.py` through the transit service; plan p50 / p95); with
CH 2 GB is fine and 1.5 GB a little slower ([opentransportdata.swiss](#opentransportdataswiss-ch)):

| Limit | plan | quick plan | departures |
|---|---|---|---|
| 4 GB (uses 1.95 GB) | 113 / 262 ms | 79 / 155 ms | 2.4 / 4.9 ms |
| 2 GB | 107 / 273 ms | 77 / 148 ms | 2.4 / 4.4 ms |
| 1.5 GB | 109 / 261 ms | 78 / 152 ms | 2.4 / 4.5 ms |
| 1 GB | 183 / 438 ms | 86 / 180 ms | 33 / 217 ms |

Heap ~0.4 GB with realtime, the rest page cache. These limits (`compose.*gb.yml`) need
the patched image (`MOTIS_IMAGE`, below): the upstream image reads `tt.bin` into its heap,
1.8 GB right after start with realtime and 1.9 GB after a few parallel plans, with peaks of
2.1 GB (2026-12-04, all realtime feeds applied through the transit service). At the 2 GB
limit of `compose.16gb.yml` the kernel killed it under the e2e tests; give the upstream image
`MOTIS_MEMORY=3g` (measured without CH: with it its heap grows by about the 0.4 GB `tt.bin`
grew, not measured). The rest of this section is the history
with MOTIS' own street graph (until 2026-11-27, `TRANSIT_STREET_GRAPH=1`).

What the server held (DE + NL + LU, 60 days): the timetable `tt.bin` (1.4 GB), the street
graph `osr/` (5.4 GB, of which `routing.bin` 1.7 GB), stop↔street matches
(`way_matches.bin`, 1 GB) and shapes (0.7 GB). The last two are hardly touched at runtime.
MOTIS 2.11.4 reads `tt.bin` and `routing.bin` into the **heap**: 3.2 GB of anonymous
memory right after start, 3.5 GB after the benchmark below. Without swap, the kernel can't
reclaim any of it. Everything else is `mmap`ed page cache. No newer release changes this
(2.11.4 is the latest; `master` on 2026-11-18 didn't either).

**Patched image.** `scripts/data/build-transit-motis.sh` builds
`localhost/openwebmap-motis:2.11.4-mmap` with the patches in `scripts/data/transit-motis/` (and
an upstream PR draft there): both files are mapped copy-on-write instead. The build checks
afterwards that the memory patches, the [ticketing fix](#import) and the
[walks between stops](#walks-between-stops) are still applied.
Two more patches make a search's memory and time depend on what it touches instead of the
size of the timetable, with the same answers
([measurements](../../scripts/data/transit-motis/README.md#search-and-realtime-patches)). Another
stores [equal arrival and departure times once](../../scripts/data/transit-motis/README.md#equal-arrival-and-departure-times-once).
It changes the file format: image and timetable go live
[together](../../scripts/data/transit-motis/README.md#switching-a-server). The import also writes `tt_bounds.bin`,
[a smaller graph](../../scripts/data/transit-motis/README.md#a-smaller-graph-for-the-lower-bounds) that makes searches faster
and that MOTIS can do without. An
[optional build](../../scripts/data/transit-motis/README.md#optional-build-compact-import)
imports GTFS more compactly; it is off.

- **Getting it onto the server:** the `localhost/` name can't be pulled from any registry,
  so a host without it fails instead of fetching a stranger's image. Either run the build
  script on the serving host (~1 h, 6 GB), or build elsewhere (e.g. the remote build host)
  and copy it: `docker save localhost/openwebmap-motis:2.11.4-mmap | ssh SERVER docker load`.
  Or push it to your own registry, next to the images CI builds (`hosting.md#deploying`),
  and select it under that name:
  `docker tag localhost/openwebmap-motis:2.11.4-mmap ghcr.io/<owner>/openwebmap/motis:2.11.4-mmap`,
  then `docker push` it (after `docker login ghcr.io` with a token that may write packages).
- **Selecting it:** `MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap`, exported in the
  shell or as a line in `infra/.env`. Compose interpolates the `motis` service's image from
  those two only; the repo-root `.env` isn't used for that. `import-transit.sh` reads the
  same: the shell variable first, then `MOTIS_IMAGE=` in `infra/.env`. The original memory
  patches gave identical answers for upstream and patched imports of Luxembourg, and for
  44 requests on DE + NL + LU (2026-12-09, no realtime, stops around 12 stations,
  departures, 10 stop-to-stop plans and the trips of their first itineraries, 851 items).

- Heap: **0.2 GB** after start and 0.5 GB after the benchmark, instead of 3.2 / 3.5 GB. The
  rest is page cache the kernel can drop and re-read.
- **Same results:** 50 responses are byte-identical apart from `debugOutput` timings (plan,
  quick plan, stoptimes, trip, map/stops; 340 itineraries + stop times), at every memory
  limit below. With GTFS-RT and the 62 GBFS feeds on the live data, realtime matching and
  rental legs work as before.
- **Same speed:** 6 runs each, alternating, no limit, nothing swapped: plan p50 / p95 127.5 /
  346.8 ms (2.11.4) vs 122.8 / 343.7 ms (patched); stoptimes 1.9 / 3.9 ms for both. Single
  runs on this busy host vary by ±10–15 %.

**How much RAM MOTIS needs.** Container limit, no swap, the data evicted from the page
cache before each run (otherwise pages cached by earlier containers aren't counted against
the limit). Benchmark `scripts/data/bench-transit.py` (`run` times it and saves the
responses, `compare` diffs two runs): 21 city pairs (plan with 5 + with 1 itinerary), 7
stoptimes, trip, map/stops; 3 passes. Plan p50 / p95 in ms:

| Limit | 2.11.4 | patched |
|---|---|---|
| none (uses 7.4 GB incl. page cache) | 142 / 370 | 147 / 404 |
| 7 GB | 154 / 361 | 174 / 416 |
| 6 GB | 370 / 893 | **144 / 388** |
| 5 GB | 851 / 1,157 | 516 / 1,237 |
| 4 GB | 3,603 / 4,958 | 1,230 / 1,955 |
| 3 GB | out of memory at start | 2,189 / 4,405 |
| 2 GB | out of memory at start | 4,279 / 6,108 |

The data a broad query mix keeps touching is ~5–6 GB either way: the timetable, plus
the street graph for walking to and from the stops. The patch brings full speed down from
7 GB to 6 GB. Below that it slows down gradually instead of failing, and on a shared server
the kernel can lend MOTIS' cache to Valhalla and Photon while transit is idle. Most of the
remaining ~4 GB is the street graph. Without it (`street_routing: false`, crow-fly
`radius` offsets; not usable as is, see below), MOTIS needs 1.9 GB and runs at full speed
with a 1.5 GB limit.

**Full speed assumes the working set stays resident.** The table above has no realtime and
no sharing. With the live config, GTFS-RT rebuilds the realtime timetable every minute and the
62 GBFS feeds are polled. That brings the heap of the patched image to 0.5–0.9 GB, and the
working set to **≈ 6–7 GB**. Measured on a copy of the live data: page cache evicted before
start, 3 benchmark passes, then 5 min idle while the updates continue, then the first call
of each plan again. Plan p50 / p95 in ms:

| | warm | first call after 5 min idle (very first) | sharing plan, Berlin | heap |
|---|---|---|---|---|
| patched, 7 GB | 162 / 396 | 135 / 354 (220) | 5.5 s | 0.5–0.9 GB |
| patched, 6 GB | 185 / 577 | 181 / 494 (315) | 9.4 s | 0.5–0.9 GB |
| 2.11.4, 7 GB | 202 / 491 | 206 / 501 (457) | 7.2 s | 3.5–3.9 GB |

So the production limit for the `motis` container is **7 GB** with the patched image. At 6 GB
the p95 is ~45 % worse and sharing plans are slower. Upstream at 7 GB is slower than the
patched image at 7 GB. Not one of these runs hit the out-of-memory killer.

**Settings that don't help** (measured): `n_threads: 4` instead of one per core (12) saves
~100 MB (~10 MB per thread) and caps parallel requests, so it stays `0`. A shorter
`num_days` doesn't shrink `tt.bin`: each trip's operating days are a fixed 512-day bit set
(Luxembourg: 8,605 KB for 60 days, 8,604 KB for 14). What a shorter window does shrink is
the number of trips, once those that never run in it are left out before the import
([Import memory](#import-memory)). Dropping shapes only saves disk (0.7 GB).

## Streets

MOTIS has no street graph of its own: the transit service (`apps/transit`,
[ADR 0012](../decisions/0012-transit-street-legs-via-valhalla.md)) computes the ways to and
from the stops with Valhalla and hands them to MOTIS as offsets (`POST /api/v6/plan` with
`fromOffsets`/`toOffsets`, MOTIS 2.11.4 has it). It serves `/api/transit/v6/plan` with MOTIS'
parameters and answer format, so the app didn't change.

- **Walks:** one Valhalla tree per start and destination (`/expansion`, action isochrone,
  pedestrian at osr's 1.2 m/s; the destination's tree reversed), the stops around from
  MOTIS (`/api/v6/map/stops`) placed on it; whole minutes, rounded up, like MOTIS did. The
  walk legs' geometry is read from the same tree; a direct walk too when it fits in it, else
  one `/route`. Start and destination points that land on a road tunnel or a ferry line
  are placed off it first (a point next to the Reichstag landed on a supply tunnel).
  A tree with fewer than 100 nodes may be a piece of footways that nothing joins to the rest (two terminals
  of Bucharest's airport). It is asked for again, up to 300 m around and without ferries: where Valhalla
  finds a joined way too, that is added, with the straight way to it counted.
  A tree takes 15–50 ms, placing ~150 stops on it ~10 ms; both sides in parallel, cached
  for a minute (the app asks for a quick and a full plan of the same trip). Valhalla sends trees as
  protocol buffers (`format: "pbf"`): the same edges, times and coordinates (to 0.1 m) as GeoJSON in a fifth of
  the bytes, and less than half the wait.
- **Longer walks** than the 15 min the apps ask for are offered when they are worth it:
  [below](#longer-walks).
- **Wheelchair:** with `pedestrianProfile=WHEELCHAIR` (the app's "Wheelchair: step-free
  walks") the walks to the first and from the last stop use Valhalla's pedestrian costing with
  `type: "wheelchair"`, with their own cached trees, and no shared vehicles. That costing
  still takes escalators and sometimes steps (the trees reach Bonn Hbf's platforms by
  escalator), so every walk of the answer is matched once more (`trace_attributes`
  `edge.use`): one with `steps` or `escalator` is routed again around them
  (`exclude_locations`, up to three rounds) and the trip starts earlier or arrives later by
  the difference; with no way round, the walk stays and is marked `steps: true`, which the
  app shows as "This walk has steps or an escalator".
  If the pin itself snapped to the excluded steps and Valhalla finds no route, we try once
  more with a 5 m search at that pin and no lift penalty. We never widen the search at a
  platform. The path must be within 5 m of both the pin and its old position on the steps,
  and both directions and matched edges must be free of steps and escalators. Even then the
  short link to the pin could cross floors. The walk gets the `stepsUnchecked` warning and
  cannot rule out a public transport connection.
  A longer step-free walk is only used when the
  trip still starts at or after the time asked for (arrives by it, with "arrive by"; earlier
  and later pages are not held to it). The walk the whole way is checked before it decides
  whether public transport is looked for at all: one with steps doesn't count. Kölner Dom → Köln Hbf: 969 m / 14 min instead of 451 m / 7 min round the
  cathedral terrace's stairs. MOTIS gets the parameter too but, without its street graph,
  ignores it (identical answers, checked 2026-11-27): changes between stops are not step-free
  planned. The feeds say little more: `wheelchair_accessible` is 0 (no information) on every
  trip of DE, NL and LU, and `wheelchair_boarding` is known for 29k NL stops but almost no
  German ones (MOTIS answers every leg `NOT_ACCESSIBLE`), so the app says to check with the
  operator.
- **Sharing:** the service polls the GBFS feeds itself and combines walk → vehicle → ride →
  return → walk ([Bike and scooter sharing](#bike-and-scooter-sharing-gbfs)): per operator
  and vehicle type the nearest three vehicles or stations and the nearest in each of eight
  directions (at most 16), one bike tree each (shared by vehicles within 100 m), reverse
  trees towards the destination and the return stations or allowed parking spots near it
  (no-parking zones), point-to-point times for shared cars and for whole trips by bike.
  Geofencing and return rules as in MOTIS' parser. Ride times: Valhalla `cycling_speed`
  18 km/h with `use_hills`/`use_roads` 1 gives osr's 4.2 m/s (median ratio 1.006 over 130
  rides from MOTIS answers); 30 s to unlock, 30 s to return, as in osr. Shared cars would use
  Valhalla's car times (~1.6× osr's in cities, where osr ignores junctions), but every car
  feed in our list is round-trip only (stadtmobil, teilAuto, …), so cars aren't offered.
  MOTIS offered them for direct trips as one-way rides between two stations (e.g. stadtmobil
  Milchhof → Heidehofstraße, `returnConstraint: ROUNDTRIP_STATION`), which the operator
  doesn't allow.

  A city has thousands of vehicles, and several fleets on the same corners. So near the destination
  only the ones that can still win are looked at: per stop the most promising first, until the rest
  can't be faster any more: the tree of rides knows how soon anything at a distance is reached. The walks from the stops to the 32 vehicles most used are
  computed exactly, each tree only as long as a walk still counts (mostly 2 to 8 min instead of 14).
  Where such a small tree reaches a stop only from more than 15 m away, or not at all, and `/locate`
  knows a nearer street, the long tree is asked after all: the stop may be on the other side of a
  railway. Otherwise both find the same walk, as Valhalla lists every street that begins within the
  time to its end (checked on 2026-12-26 around 7 points: none of 10,000 missing). Where a vehicle
  may be parked near a destination in a no-parking zone is looked up once for all types of an
  operator with the same rules.

  Opening Transit after the duration preview or changing a filter asks for a new plan.
  The service repeats the GBFS queries, range and geofence checks, stop selection and
  timetable search. For 30 s it can reuse the untimed street geometry, distances and
  times between **public points** from Valhalla (pickup → stop or return station,
  return station → stop and stop → pickup). This cache holds no trip endpoints,
  vehicle identifiers, availability or decisions about a ride. It checks the graph build
  and Valhalla version on each plan, places each point again and requires the same
  costing, direction, time contour and exact coordinates. A missing build id or a
  tunnel or ferry placement falls back to fresh routing.

  A full set of trees can take tens of MiB. Only the edges leading to the requested
  points are kept, with shared edges stored once at the original precision. The whole
  cache is limited to 256 entries and 6 MiB of arrays. A result over 768 KiB is used
  in full for that plan and left out of the cache.
- **Limits:** at most 6 parallel Valhalla requests, 3 sharing plans at a time, 16 plans
  (at most 8 far ones; 64 far and 64 near ones waiting, then 503) and
  [6 searches in MOTIS](#how-many-searches-at-once). Memory: ~0.2 GB idle (heap ~60 MB), up to ~0.45 GB under 4
  parallel sharing requests (heap cap 256 MB). Per client (`X-Client-IP` from the gateway):
  30 plans at once then one per 2 s, plans with sharing 10 then one per 5 s (429 beyond): trips in
  cities can have 15 places, so one client's burst leaves 5 to others, also when they ask for shared
  vehicles (its far ones can take all 8). A sharing plan gives its turn back before it waits in
  MOTIS' line. One whose clients have all gone away when its turn comes is skipped; one that has
  begun is finished.

### First trips at once

A plan isn't done when MOTIS has found trips: the service then looks for shorter walks between stops, for longer walks
to other stops and for the ways on after missed changes. On long distances that takes longer than the first search. So
the apps ask with `early=true` (only ours, MOTIS doesn't know it), and the service answers in two lines (JSON Lines, `application/jsonl`):

1. the trips of the first search, as soon as they are there;
2. the plan, the same as without `early`.

An answer with nothing to show before the plan is ready is an ordinary one: no trips in the first search, in a wheelchair (each walk is checked for steps first),
with shared vehicles ([they have steps of their own](#trips-in-two-steps)), or trips that may be much slower than walking. If the rest fails, the second line is missing and the apps keep the
first trips. Apps and services from before this work with the new other one: what isn't asked for isn't sent, and an old service ignores the question.

**What is in the first line** goes through the same rules as the plan (`suggestBy` in `changes.ts`): trips with more changes that save next to
nothing stay out, and one is suggested. What a missed change costs isn't known yet, so every risky one counts as half an hour. Measured on
55 long trips in Europe (2027-01-01): of the 238 first trips 235 were in the plan, which had 11 more, and the suggested one was the same in 47 plans. Without
those rules 63 of 304 would have gone again. The first line came after about a third of the time.

**In the apps** the first trips look like any, but "Earlier" and "Later connections" wait for the plan. It then replaces them. A trip that somebody has
opened meanwhile stays open, and stays in the list when the plan hasn't got it (web: `withChosen` in `state.tsx`, Android: `keeping` in `TransitSharing.kt`). Otherwise
the suggested one is opened. The chances are only asked for with the plan.

### Trips in two steps

Looking for shared vehicles takes the service about three times as long as the trips alone. The web and
Android apps therefore send two requests when shared vehicles are on (`planInSteps` in the web app's
`transit/motis.ts` and Android's `core/api/TransitSharing.kt`). They ask without shared vehicles first,
then with them. The service knows nothing of it.

- **The first list** shows the first usable answer straight away and supplies the preselected trip. Usually
  these are the trips without rentals. If that request fails or comes back empty before the whole answer,
  the whole answer makes a single list.
- **The second list** usually adds the trips with a rental leg. If the whole answer arrives first and includes
  rentals, it stays intact and the second list adds the ordinary trips missing from it. Trips common to both
  answers stay where they first appeared, including on later pages. When the whole answer comes first with
  no rentals, the apps keep just that list.
- **The line above the connections** says which trips are still being looked for and becomes a button that
  leads to the second list. If the other request fails or finds no further trips, the line says so. The first
  list and its buttons stay in place and the selected trip stays selected.
- **Why not one merged list:** MOTIS doesn't add trips with shared vehicles, it replaces others with them. It leaves out
  a trip when another leaves no earlier, arrives no later and has no more changes, so a trip on foot goes once
  a bike reaches the same line. In 25 questions in as many cities and regions (2026-12-26, for a Monday at 10:00) 310 trips
  came without sharing and 330 with it, only 112 of them in both: 198 on foot were gone, and of the 218 new ones
  217 had a shared vehicle. (The other one came where the first list was empty.) In Oslo, Berlin, Köln, Wien and
  Milano no trip was in both. A list replaced by the second answer would change under the finger.
- **Earlier and later trips** use the cursors and search options of their own list, in either order. While
  the second one is empty it has no buttons and follows the first, page by page (`useSharedPages`, one more request each).
- With [arrival estimates](#chances) on, the apps ask how sure the first list's arrivals are as soon as it
  appears. They use the other answer's id only if it adds trips, since MOTIS has to search the whole answer
  again. Its estimates leave the first list's suggestion alone.
- **History:** the second list is a page of its own (`SHARING_PAGE`), so Back returns to the first one. When the list goes,
  with another question or a refresh, that page becomes the trip's: there is no new one.
- **A new question** cancels both requests. With shared vehicles off, in a wheelchair or with an own bike there is one request
  as before.

**The second request waits** for the first answer, at most 0.7 s (`HEAD_START_MS`). Both use the same 6 places in
Valhalla, and a first plan sent at the same moment waits behind the walks and rides of the second. 12 trips against
openwebmap.org, one after another, medians (slowest):

| | First trips | Everything |
|---|---|---|
| One request | 1.63 s (2.9) | 1.63 s (2.9) |
| Two at the same moment | 1.05 s (1.9) | 1.74 s |
| **Two, the second after the first** | 0.56 s (0.77) | 2.34 s (3.2) |

The first request adds about a fifth to the CPU time of a search with sharing (24 s for the 25 questions without, 110 s
with; from the containers' counters, a rough number). It can't make the service refuse
anybody sooner: a plan with sharing also counts as a plan, and its own limit (10 at once, then one per 5 s) is
used up long before that of all plans (30, then one per 2 s), also at two plans a search.

### How many searches at once

MOTIS runs one search per core at once, and [spare threads help](../../scripts/data/transit-motis/README.md#several-threads-for-one-search)
with the large steps of each. Without a limit a few long trips take all cores, and trips in a
city, departure boards and live delays wait behind them. So the transit service asks for at most
6 searches at once (`TRANSIT_MOTIS_SEARCHES`), at most 4 of them for far trips
(`TRANSIT_MOTIS_FAR_SEARCHES`), and the others wait in line (`line.ts`). On the server's 8 cores
that leaves two for everything else (one while it works out [chances](#chances), one plan at a time and
in a line of their own), and two of the 6 for trips in a city. More at once hardly get
more done, each just takes longer (table below). The limit also bounds MOTIS' memory.

- **Every search counts**, also those a plan starts by itself (longer walks, missed changes).
  Each has a place of its own and none holds one while waiting for another, so plans can't
  lock each other out. All departures of a missed-changes request are one search here; MOTIS
  limits [their extra threads](../../scripts/data/transit-motis/README.md#several-departures-in-one-request) itself.
- **Far trips** (50 km or more) and near ones can't take each other's last places, neither here nor among
  the 16 plans. A search took MOTIS 13–19 ms of CPU for trips up to 15 km and 220 ms beyond
  300 km (medians).
- **A plan whose user has gone** leaves the line. A search that runs keeps its place until MOTIS
  answers: MOTIS doesn't stop when its client is gone (1.1 s of CPU either way).
- **After 10 s** a plan that still has to wait is refused with the "busy" 503, before the apps
  give up by themselves at 15 s. They say that many trips are being planned.

Whole plans while eight far trips are always being planned, 30 trips in cities one after another
(2026-12-25, a busy 12-core PC, two rounds in turns):

| Limit (far) | City trip, median / slowest 10 % from | Far trip, median / slowest 10 % from |
|---|---|---|
| none | 4.6 / 8.7 s | 6.2 / 10.4 s |
| 4 (2) | 0.9 / 2.8 s | 6.4 / 9.8 s |
| **6 (4)** | 1.0 / 4.2 s | 5.8 / 8.9 s |
| 8 (6) | 1.5 / 3.7 s | 5.2 / 9.4 s |

MOTIS' own memory (the cgroup's `anon`, without the page cache), measured 2026-12-25 on the
Europe timetable, on a busy 12-core PC, with a fresh MOTIS for each row: 101 real searches of
trips of 60 to 900 km, always so many at once.

| At once | Peak, image with `nigiri-search.patch` | All 101 | Slowest 5 % from | Peak, image before it | All 101 |
|---|---|---|---|---|---|
| 1 | 402 MB | 28 s | 0.9 s | 577 MB | 58 s |
| 2 | 452 MB | 19 s | 1.2 s | 922 MB | 34 s |
| 4 | 531 MB | 14 s | 1.6 s | 1,246 MB | 26 s |
| 8 | 695 MB | 12 s | 2.5 s | 2,053 MB | 27 s |
| 15 | 790 MB | 10 s | 3.1 s | 2,701 MB | 25 s |

It starts at 250–390 MB, and most of a peak is given back within seconds. 15 searches in cities at once
peaked at 716 MB (2,510 MB before the patch). With an image from before
`nigiri-search.patch` a burst can therefore reach a 2 GB limit: the shared MOTIS of a PC was killed twice
that way on 2026-12-25. With a current one memory is no reason for the limit. Both were measured
before missed changes were one request.
Not in line, as they need little: 15 departure boards at once took 20 MB, 15 trips'
details nothing that shows. Hikes ask one at a time anyway.

### Longer walks

In Geisingen (Pfronstetten) a bus only comes when it is called, and school buses in term time. Two
kilometres on, in Huldstetten, line 260 runs to Reutlingen without a change. The apps ask for walks of up
to 15 min to and from the stops and asked for longer ones only if that found nothing, so that bus was
never offered. Allowing 45 min everywhere is no answer: MOTIS doesn't look at how far people walk, and
offers 40 min on foot to arrive a minute earlier *instead of* the bus round the corner.

So the plan has two searches (`apps/transit/src/longwalks.ts`): the one asked for, whose trips all stay,
and one for walks of up to 45 min (30 where more than 100 stops are near, a city) in the time the first
one's page covers.

- **What a long walk costs:** every minute beyond the limit asked for counts twice in the second search,
  so of two long walks MOTIS takes the one that is worth it. The answer has the real times again.
- **What is worth it:** a trip is offered if, against each trip already there, it saves more minutes
  (leaves later, arrives earlier; a change less is 5) than it walks more. Minutes lost at the other end
  count a third: nobody waits all night to be there half an hour earlier.
- **On-call buses** (Rufbus, Anrufsammeltaxi) don't make a walk to a bus that runs pointless. The
  second search leaves out those typed so: 3,762 of DELFI's lines (route type 715, MOTIS' `ODM`; 171,000 of
  3.4 million trips). Others only say it in their name, as the A26 in Geisingen does ("Rufbus A26",
  type 3). If the first search has one of those, the stops beyond the limit are searched on their own, or
  MOTIS would drop the walk for the on-call bus. Before a trip is chosen, the apps say that an `ODM` or
  `FLEX` ride usually needs advance booking. For a `BUS` with only a name like that, they suggest checking
  with the operator and keep its departures separate from ordinary ones. The name alone proves no booking rule.
- **Pages:** a trip is only compared with those on its page. At a page's edge one can show up that isn't
  worth it next to a trip of the page before or after (6 of 445 on 396 pages); looking there too made the
  search half as expensive again. A page has at most 5 trips more than the first search found. Where
  little runs, a page can cover a week: then longer walks are looked for in 21 hours at a time until some
  are found, and the page ends there. The next one goes on.
- **Changes** don't use the [walks between stops](#walks-between-stops): MOTIS would drop trips for ones
  that walk even more to arrive a minute earlier. Checking for that as the first search does cost
  about a third more of MOTIS' CPU time per plan, and only 3 of 88 trips gained (2026-12-24).
  At most one change more than on the page's own trips is looked for: more is worth it for 7 of 633 walks, and
  takes MOTIS a tenth longer (in villages two thirds).
- **Time:** the second search costs MOTIS about as much again as the first, for the same time of day. So it is left
  out if that would be more than 2 s: across countries, and when MOTIS is busy. Where little runs, the first
  one took long because it went through days: only the share of the 21 hours counts then (up to 8 s for the
  first one). 3 s after the first search the plan goes out without the longer walks. MOTIS doesn't notice that
  nobody waits any more, so the search tells it the time left (`timeout`).
- **Slow plans:** if MOTIS' first search took over 3 s, the next two together get 30 % of that time: the one
  that puts [walks between stops](#walks-between-stops) right, then this one, which only looks at the first
  21 hours then. What isn't done by then is left out. The apps wait 15 s. ([Missed changes](#missed-changes)
  are looked at after that, for up to 2.5 s more.)
- **Side by side:** a plan needs up to four kinds of answers from MOTIS, and only waits where one depends on
  another. The trees for 45 min on foot start with the first search. When that is done, three things start at once:
  the search that puts walks between stops right, the one for longer walks (its page is known then) and the
  look-up of what [missed changes](#missed-changes) cost for the trips so far. The first of the three may change the plain
  trips. If that changes what the others would ask (one more change allowed, another train), only that is
  asked again. If the first search took over 1 s for the time of day, the longer walks wait for the plain trips as before:
  they might be left out. Three plans at most do this at once, the others compute the trees when it is their turn.
  Each search still waits for [its turn](#how-many-searches-at-once). Measured 2026-12-25 on the Europe timetable, one
  plan at a time: 11 trips of 80 to 650 km took 6.2 s together instead of 11.3 s (a busy 12-core PC, fastest of 5
  each, in turns), 13 trips 122–675 ms each instead of 174–992 ms (GitHub's runner, medians), with the same answers.
  With four plans always at once on 4 cores it gains nothing (1.02 and 1.04 s on average): MOTIS is busy anyway. MOTIS'
  work is the same for most plans; where the first of the three changes the trips, some look-ups were for nothing (at most 5 %
  more search time over 72 plans).
- **Not** in a wheelchair, nor for the duration on the mode tab (`numItineraries=1`), which the apps
  ask for with every route.

**What it brings and costs.** Measured on 2026-12-24 on GitHub's runners: 571 plans (200 from villages, 137 within
big cities, the others over 3 to 700 km) on the timetable with France, MOTIS with 2 GB and 3 processors, a real
Valhalla for the waiting times. 129 plans got a longer walk: 46 of the 200 from villages, 24 of 137 within big cities.
What the first search finds stays, but trips at the end of a page that got too long move to the next one.
"At first" is the version of the same morning (#786): 90 min around the page, all changes, up to three searches, and
no limit for MOTIS.

| | without longer walks | at first | now |
|---|---|---|---|
| MOTIS' processor time, four clients | 281 s | 698 s | 420 s |
| Answer, four clients: median / slowest 20th | 0.16 / 3.3 s | 0.87 / 5.2 s | 0.42 / 3.8 s |
| Plans that took over 3 s, four clients | 32 | 123 | 56 |
| Plans that ran out of time for them, four clients | | 48 | 4 |
| Answer, one client: median / slowest 20th | 0.13 / 2.0 s | 0.31 / 4.0 s | 0.30 / 2.8 s |
| Wait added to a plan that takes under 0.3 s: median / slowest 20th | | 0.07 / 0.59 s | 0.07 / 0.36 s |
| the same, 0.3–0.7 s | | 0.47 / 1.4 s | 0.37 / 1.2 s |
| the same, 0.7–1.5 s | | 1.0 / 3.3 s | 0.83 / 1.7 s |
| Plans with a longer walk | | 122 | 129 |

Of 614 pages 600 have the same trips as at first; one plan lost its longer walks (from
Westphalia to Friesland in the night of New Year's Eve), eight others got some. Memory isn't the problem: MOTIS used its 2 GB with and without the longer walks,
read 2.0 to 2.3 GB from disk either way, and there were no errors. Not measured: plans with shared vehicles or park
and ride, and a timetable with [walks between stops](#walks-between-stops).

A tree for 30 min on foot takes Valhalla 194 ms in the middle of Berlin (15 min: 61 ms), one for 45 min 6 ms
in Geisingen. Three plans at most look for longer walks at once, the others wait: in a city each
holds ~30 MB.

### Much slower than walking

The apps ask for a walk the whole way of up to an hour, and the first page has nothing
slower than that walk. With shared vehicles they ask for 20 min, which is meant for the ride: the service
looks for a walk of up to an hour then too. (A ride routed exactly only after that can make a trip a few
minutes longer than the walk. It stays: without it its tram would be gone.) For longer ways nobody compared: from the Gare du Nord to the Gare de Lyon, 67 min on
foot, the app offered trains by way of Strasbourg (3 h 27 to 7 h), because the metro isn't in the timetables.

So a trip that takes three times as long as walking the whole way, or longer, is dropped, for walks of up to two
hours (`withoutMuchSlowerThanWalking` in `plan.ts`). The walk is shown if no trip that is left is faster. A trip that
is only slower than a long walk stays: many would rather sit in a bus. The street route is only asked for when a trip
takes three times as long as the straight line, and after 2 s the plan goes out without the comparison. Wheelchair plans
are left alone, because that walk isn't checked for steps. No walk the whole way takes a ferry, which may not run then
(ferries with a timetable are trips); only walks of up to 15 min come from the walking tree, which can't tell.

If nothing but the walk is left, the apps ask again with walks of up to 45 min to the stops, as always when they find
nothing: such a search takes two plans. The web app lists the walk with the
connections when none is faster (`withWalk`), in a wheelchair one with steps only when there are none.

Measured on 2026-12-24 on 239 random trips of 1.5 to 11 km in Normandy, Baden-Württemberg's countryside, around
Venlo, Brno, Paris, Lyon and Berlin, at noon, in the evening, at night and on a Sunday: 32 had trips and a walk
of one to two hours. 4 of their 245 trips go (one took 14 hours, next to 45 min), and none loses its last one.

### Compared with MOTIS' own street graph

**Same results?** Measured on a copy of the timetable (no realtime) with and without the
street graph: 250 random trips in 25 cities and between them (walk ≤ 15 min), and twice 80
trips with sharing in 15 cities on one frozen snapshot of the 62 feeds, served to both
(2026-11-27, `data/experiments/transit/`, git-ignored):

| | MOTIS + osr | MOTIS + transit service |
|---|---|---|
| Walking time to the stops MOTIS used (372) | – | mean +5 s; same minute 186, longer 103, shorter 83, 13 not reached |
| Walking: earliest arrival (195 trips both planned) | | same ±1 min in 145, earlier by > 2 min in 18, later in 17 |
| Walking: planned by only one of them | 4 | 1 |
| Sharing: earliest arrival (154 trips both planned) | | earlier by > 2 min in 31, later in 25, same ±1 min in 66, median 0 |
| Sharing: planned by only one of them | 4 | 2 |
| Sharing: latency, one client, p50 / p95 | 0.6–0.7 / 3.4–3.6 s | 0.5 / 1.4–1.5 s |
| Sharing: latency, 4 parallel clients | 1.9 / 7.3 s | 2.1–2.3 / 3.7–3.9 s |
| Walking only: latency, one client, p50 / p95 | 145 / 967 ms | 157 / 956 ms |
| Walking only: plan under the whole-stack load (`hosting.md#smaller-boxes`) | 220 / 673 ms | 198–209 / 463–471 ms |

A plan without sharing costs ~10–30 ms more on an idle server (two Valhalla trees instead
of osr's ~8 ms) and is faster under load and with limited memory. Of the 4 walking trips
only MOTIS + osr planned, two hit the 15 min walking limit by seconds, and in one our direct
walk (16 min) is faster than its transit trip (19 min), so MOTIS' own rule drops that. A ride must beat walking the same distance (unlocking and returning included), as MOTIS'
exact search on one graph did by itself; otherwise small differences between the walking
and riding trees let 20–100 m "rides" win.

Where single trips differ, it is mostly Valhalla and osr reading OSM differently (a path one
of them walks and the other doesn't, an underground platform reached from another entrance)
— both ways. Valhalla also walks slower on steep slopes (Heidelberg's Königstuhl: 0.8 m/s
uphill, osr always 1.2 m/s), and rides take Valhalla's bike routes, which avoid some main
roads osr rides on (Stuttgart's Neue Weinsteige): there whole-trip rides can pass the
20 min limit that osr stayed under. The trips only MOTIS + osr planned start in the water of
the Kiel Förde and on forest tracks above Heidelberg. Not rebuilt: wheelchair profiles, elevators and indoor levels from osr (the app
doesn't use them).

Comparison scripts and raw results were in `data/experiments/transit/` (git-ignored), and
the old setup's data in `data/transit.street-graph`; neither is kept any more (the latter
deleted on 2026-12-18). Only `apps/transit/scripts/walkcmp.ts` is left (MOTIS with osr on
:18101, without on :18102). To compare again, the old setup has to be built anew with
`TRANSIT_STREET_GRAPH=1` ([Import](#import)) into a `data/transit` of its own:
`import-transit.sh` always writes into `data/transit` (in a worktree, a link to the main
checkout's), and its default target swaps the result into the running stack.

## Ways inside stations

A stop is a point on the map, and a walk to it used to end on the street above. But the way from the
street down to the platform takes one to three minutes in many stations, and some have their only entrance at the far
end. Some publishers say in their file (`pathways.txt`) how many seconds each part of the way takes. Where they do, a walk leads
through one of the station's exits:

- **Import:** `transit-exits.py` finds the quickest way between each platform and each exit, in both directions,
  and writes it to `station-exits.json`. A way with a part that has no time isn't used. Only metros without any times get
  [an estimate](#metros-without-times).
- **Walks** (`throughExit` in `apps/transit/src/exits.ts`): the walk to the exit plus the publisher's time, over the
  exit where the sum is smallest. Never quicker than the straight line between exit and platform, because Budapest counts only the
  stairs. The line on the map goes to that exit too.
- **Shared vehicles and park and ride** reach a stop by other ways, so they get an estimate of what the
  station adds (`extraInside`). Otherwise a bike would seem quicker than it is.
- **As before:** stops only buses call at, platforms without times, and trips in a wheelchair (the times
  count stairs).
- **Changes to a stop of another station** take at least the straight line plus the way inside, and
  [walks between stops](#walks-between-stops) their time plus the way inside (`add_ways_inside` in `nigiri.walks.patch`, which
  reads the same ways from `station-ways.txt`). Between two stations that both have ways only the longer one counts,
  because they may be joined below the street. Nothing is added where the other stop is a railway station without ways (it may be
  the same station in another file), and where the file has its own time for the change. This counts in wheelchair
  plans too: a way with lifts is seldom quicker.
- **Not yet:** walks to and from the stops of hikes, and where one gets to in time.

**Who gives times** (files of 2026-12-30, all 550 looked at):

| | Platforms with times | What they are |
|---|---|---|
| Germany (`de`) | 8,795 | from the regions' planners, per lift, stairs and corridor. Berlin, Munich, Stuttgart and Dortmund have them, Hamburg, Cologne and Leipzig don't |
| Austria's railways (`at-oebb`) | 2,597 | the same kind. They agree with the file's own times to change (half of 1,436 pairs and more to the second). Vienna's metro is in another file, without ways |
| Paris (`fr-idfm`) | 1,488 | **an estimate without depth**: always 1.27 s per metre of the straight line between entrance and platform. The places of the entrances are real, but a deep station gets no more time than a shallow one: 14 s for Abbesses, 36 m below the street. So walks in Paris are still too short at deep stations |
| Budapest (`hu-bkk`) | 103 | per flight of stairs or escalator, in steps of 15 s |
| Mallorca (`es-mallorca`) | 2 | |

Prague, Sofia and the Basque Country have ways without times, or with times for lifts and escalators only.

**What it changes** (2026-12-30, 12 random places per city, walks of up to 15 min; trips on 2027-01-12):

| | Median, seconds more | 90 % below | Trips that arrive later |
|---|---|---|---|
| Dortmund | 91 | 140 | 2 of 10 |
| Munich | 61 | 112 | 1 of 10 |
| Budapest | 31 | 109 | 2 of 12 |
| Paris | 18 | 62 | 7 of 12, by 1 to 4 min |
| Stuttgart | 15 | 98 | 4 of 10 |
| Berlin | 8 | 86 | 1 of 11 |

Those who arrive later now would have missed the train they were shown, by the publisher's own times (in Paris by its estimate).

**Checked against an official planner** (EFA-BW, 48 trips, 86 walks to or from platforms with times in Stuttgart, Munich,
Dortmund and Berlin): 25 of our walks were more than 2 min shorter than EFA's, now 12 are. The median gap went from 122 s to 27 s in Munich and from 132 s to 91 s in Dortmund. EFA also walks more slowly than we do.

Few walks become longer than they really are. Of the 86, this many were longer than EFA's:

| Longer than EFA's by | Before | Now | Newly | No longer |
|---|---|---|---|---|
| more than 1 min | 9 | 10 | 2 | 1 |
| more than 2 min | 7 | 7 | 2 | 2 |
| more than 3 min | 3 | 2 | 0 | 1 |

51 walks came closer to EFA's time by more than 5 s, 22 moved away from it.

**Changes between stations** (2026-12-30, the whole timetable imported with and without them, 626 trips between random stops in 11
cities):

- 87,623 of the import's links between stops get longer, and some 7,200 of the 399,096 usable walks between stops by a minute or more.
- 57 trips arrive later, mostly by 1 to 10 minutes, at most by 20. None is lost, none arrives earlier. Hamburg and Linz don't change.
- Checked against the official planners (EFA-BW, Wiener Linien) around those trips: of 99 changes that they offer at stations with ways,
  the import now allows 97. The other two are one change at Berlin's Nollendorfplatz, with 3 minutes here and 2 there. From Stuttgart's
  light rail to the S-Bahn below the main station the planner needs 5 minutes, as we do now. It was 2.
- `tt.bin`, the import's memory and the time per search stay the same.

It costs 6.5 MB of memory and up to 25 ms of computing per 30-minute walk in the middle of Paris.

### Metros without times

Most metros give no times for the way inside, Vienna, Stockholm, Prague, Milan, Lisbon and Hamburg among them. **For these we estimate:
the straight line from a mapped entrance to the platform, and 45 seconds.** The entrances are OSM's `railway=subway_entrance`, from the
monthly map build (`subway-entrances.json`). `transit-exits.py` gives an entrance to the nearest metro station within 200 m, and to
platforms at most 50 m farther away than that one. For changes the estimate only counts to and from stops on the street (bus, tram): two
metros often meet below it, and files without parent stations (Vienna's) make two stations of one. Platforms with a publisher's time keep it, and metros without a mapped entrance stay as they were.

It is an estimate: a very deep station needs longer, one right below the street less. 45 seconds are what the publishers' own times
leave beyond the straight line (the middle of 36 s in Berlin and 58 to 88 s in seven other German cities; 13 s in Budapest).

**Checked against official planners.** The seconds were chosen in the first two rows. London, Oslo and Stockholm were asked afterwards,
with the rule unchanged (2026-12-30, walks of 150 to 450 m to random metro stations):

| | Walks | Typical error before | Now | Over 2 min too short | Over 2 min too long |
|---|---|---|---|---|---|
| Vienna (Wiener Linien) | 27 | 102 s | 48 s | 11 → 2 | 0 → 1 |
| Munich, Berlin, Dortmund, Stuttgart (EFA-BW), as if they gave no times | 41 | 126, 119, 132, 57 s | 77, 54, 96, 47 s | 20 → 7 | 2 → 1 |
| London (TfL) | 54 | 171 s | 154 s | 39 → 30 | 2 → 3 |
| Oslo (Entur) | 50 | 56 s | 38 s | 8 → 5 | 2 → 1 |
| Stockholm (SL) | 49 | 144 s | 77 s | 25 → 10 | 5 → 2 |

(The Tube isn't in our timetable, London is only a test of the rule. TfL walks more slowly than we do, which explains much of the rest.)

**OSM's level doesn't help:** 927 platforms with publishers' times have one. With a fixed 45 s the mean error is 32 s, with the best
number of seconds per level (25) it is 32 s too: level -2 is 38 s in Berlin and 74 s in the Ruhr area.

**Trips from door to door** (2027-01-01): 2,050 platforms get the estimate. Of 95 trips between random places in ten cities 21 arrive later, by 1 to 3
minutes, two by 4 and 7, and one earlier. In 90 more trips in Vienna, Stockholm and Oslo 50 of 634 suggestions are replaced. The cities' planners
offer 8 of those 50. Instead of each of these 8 we now show one that leaves within 3 minutes of it and arrives at most a minute later.

**Changes** (2027-01-01, the whole timetable imported without and with the estimate): 120,691 links between stops are longer because of ways
inside stations, 87,557 without it. `tt.bin` keeps its size. Of 953 trips from stop to stop in 16 cities 73 arrive later, in the middle by 4
minutes and at most by 21 (Lisbon 20, Vienna 12, Prague 11), none earlier, and none is without an answer. Of these, the 18 in Vienna, Stockholm
and Oslo were compared with the cities' planners:

- 15: the planner has nothing either that leaves as late and arrives before ours.
- 2: it has, by walking to or from another stop, which trips from stop to stop don't look for.
- 1: a connection we lose. The planner allows 3 minutes from tram 2 to the U2 at Vienna's Rathaus (207 m), we now need 4, and arrive 6 minutes later.

Of 87 more changes between metro and street in Vienna's planner we now forbid 6, all from tram 6 to the U4 at Margaretengürtel (2 minutes there, 3 with us).
As if German metros gave no times either, it is 3 of 33: none of 11 in Munich, 10 in Nuremberg and 3 in Vienna, but 3 of 9 in Berlin
(Hansaplatz and Nollendorfplatz, bus 106 to the metro).

**Not checked:** the later trips of the other cities, Lisbon and Prague first. Their planners need a login, an app or a person (pid.cz has
a bot check), and EFA-BW doesn't connect Hamburg's buses with its metro. Prague's file has the times of its escalators and the steps of its
stairs: they alone need 25 seconds more than the straight line (the middle of 58 stations, 7 at Vyšehrad and 75 at Náměstí Míru), without
detours and gates. So 45 seconds may be a little long at shallow stations, and are too short at deep ones.

## Walks between stops

Two lines often don't meet at one stop: people walk a few minutes from one to the other.
MOTIS links stops at most 100 m apart as the crow flies (`link_stop_distance`) and those the
feed links in `transfers.txt`. In Heidelberg, line 37 stops at "Neuenheim, Hirschgasse", and the
S-Bahn across the Neckar at "Heidelberg, Altstadt": 286 m straight across the water, 8 minutes
over the bridge. No feed says so. With a larger `link_stop_distance` MOTIS would send people through
the river, and it would treat stops that far apart as one.

So the import adds walks with their time over real streets, from Valhalla:

1. Our MOTIS (`nigiri.walks.patch`) looks, at the end of an import, for stops that aren't linked
   yet and where a walk of at most **7 minutes** is the best way to change: from stop A, B must be the
   nearest stop of some line and direction, and the other way round. That leaves few pairs in a
   city, where nearly every line has a stop closer by.
2. It takes the walks' times from `data/transit/walks.txt`, plus a minute to spare, but never less
   than either stop's own time to change. Pairs it has no time for go to
   `data/transit/build/walks-wanted.txt`.
3. After the import `transit-walks.py` asks Valhalla for those pairs, for the **next** import
   (a new stop gets its walks a day later). So an import needs no Valhalla. Pairs without a way
   are remembered as such. A walk is asked for again after 90 days, a pair without a way after 7:
   a new country's timetables may come before its streets.

The walks are in nigiri's second set of footpaths, the foot profile. The transit service asks for it
with `useRoutedTransfers=true`. Without our patch, or without any known walks, that set is
empty and MOTIS uses the default one: plans are as before. So the image, the timetable and the service
can be updated in any order and the plans stay right. For their speed, update the server's
[MOTIS image](#memory) before the first timetable with walks: an older build doesn't have the quick
search for them, and a search takes about twice as long. Hikes and Tours by public transport still use the
default set, and so do wheelchair plans: nobody checked these walks for steps.

MOTIS compares trips by departure, arrival and changes, not by how far one walks. So a trip that
walks 20 more minutes to leave 3 minutes later would replace the comfortable one. When a trip
has a walk of 6 minutes or more to another stop, the service asks MOTIS a second time without our
walks, only for the time around that trip (`withoutPointlessWalks` in `apps/transit/src/transfers.ts`).
A trip that was pushed out comes back when it saves more minutes on foot than it loses (a change
counts as 5). The one with the walk goes when it saves more than twice as many. The search for
[longer walks to the stops](#longer-walks) doesn't use the walks between stops.
The way on the map and its length come from Valhalla when the plan is made. If the cost of
[missed changes](#missed-changes) is already known, only the trips that stay need those walks.
Otherwise the service asks in parallel and waits only for the walks of the trips it shows.
After 2 s it uses a straight line for any walk still missing.

**What it brings** (Baden-Württemberg, 2027-01-11, door to door, against EFA-BW as under
[DE](#delfi-de)):

| | before | with walks |
|---|---|---|
| EFA's connections missed, the 88 trips the feature was built with (348 connections) | 42 | 35 |
| the same for 40 new random trips (186 connections) | 15 | 15 |
| earlier suggestions that got worse (of 1,560) | | 0 |
| trips that arrive ≥ 5 min earlier at some time, leaving within 4 hours (of 128) | | 19 |

So it helps some trips a lot (mostly by 20 min or more) and most not at all: the 40 new
trips show that the first row is no promise. Of the 35 still missed, 14 change between
stops more than 100 m apart that the rules above don't link. Walks of up to 10 minutes would
find one of the 35, with more long walks in the results.

**What it costs** (DE + NL + LU + CH):

| | before | with walks |
|---|---|---|
| `tt.bin` | 1,535 MB | 1,586 MB (350,000 walks) |
| import | ~1 min | + 3 s, same peak memory |
| MOTIS' heap after some hundred plans | 289 MB | 304 MB |
| plan, 62 rural trips, mean / p50 / p95 | 69 / 37 / 359 ms | 83 / 43 / 399 ms |
| plan, 40 trips in and between cities, mean / p50 / p95 | 47 / 45 / 103 ms | 63 / 51 / 163 ms |

The plans were timed on 2026-12-24 on a laptop, one at a time, four rounds in turns, before plans also
looked for [longer walks](#longer-walks): with those both columns are higher. Nearly all of the
extra time is the search without our walks (~40 ms), in a third of the plans. MOTIS' [search by
time](../../scripts/data/transit-motis/README.md#search-by-time-first-then-back) works with the walks too.

For these four countries' files the first import wants ~550,000 pairs, ~100,000 requests. With the feeds
of 2026-12-29 it wants 626,000. The daily run asks our server for 15 minutes, two at a time, which
answers 21,000 to 25,000 pairs. So from nothing it takes **about four weeks**, from south to north,
and until then the timetable lacks the walks not asked for yet. A new country's walks take days, too.

The list is kept with the feeds in the draft release `transit-feeds` (`transit-store.py restore-walks`
and `save-walks`, [hosting.md](../hosting.md#transit-imports-from-github-actions)). Until 2026-12-30 it was
only in GitHub's Actions cache, which is full: on 2026-12-29 the list with its 395,970 walks was gone
between two imports, and nothing said so. Now a run without a list, or with one much shorter than the
last, says so in its summary and fails after the upload.

On 2026-12-30 the list was filled once on a GitHub runner, with our map's graph and a Valhalla there: 823,138 pairs
in five rounds of asking and importing, 399,096 of them walks of at most 7 minutes. (A pair that turns
out too far makes the import want the next stop, hence the rounds.) About 140 pairs got no answer in any
round. They are asked for again every day, which costs seconds. Against a list of 29 December's size
the complete one adds 5 MB to `tt.bin` and 1 to 4 % to the p95 of a search. It is in the store since 2027-01-01.
The tools are on the branch `t3/transit-walks-trial`: the workflows `tw-fill.yml` (fills the list) and
`tw-measure.yml` (asks MOTIS the same questions with several lists, as our transit service does: `trial/ask.ts`).

A local import asks the local Valhalla for up to 20 minutes (`TRANSIT_WALKS_URL`,
`TRANSIT_WALKS_MINUTES`; the whole list took 11 minutes here). `import-transit.sh walks` only asks.

Check the import on a tiny feed, offline (a known walk is used, an unknown pair is asked
for, a pair without a way isn't linked):

```bash
MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap python3 -I scripts/ci/smoke-transit-walks.py
```

## Local and regional transport only

"Local and regional transport only" in the app (web `reg=1`, Android "Regional only") asks
MOTIS for every mode except high-speed and long-distance trains, night trains, coaches and
planes (`transitModes`, `REGIONAL_MODES` in `apps/web/src/transit/motis.ts` and the Android
`core/api/Transit.kt`): no ICE, IC/EC, FlixTrain or FlixBus, for tickets such as the
Deutschlandticket. A line's class is its GTFS `route_type`:

- **DE (DELFI):** ICE 101, IC/EC and night trains 102, FlixBus 201 (coach). The ICs where
  the Deutschlandticket is valid (IC 56, IC 87 …) are coded as regional (106), so they stay.
  A few regional lines are coded as long-distance and are left out wrongly (SÜWEX RE 1
  as 102, RE 25 as 101; 2026-11-21 feed).
  The long-distance trains of operators without lines of their own are coded as regional
  too, all on a line "DRF": European Sleeper, WESTbahn, night and charter trains, also the
  car shuttle to Sylt (8 operators, 208 trips in the 2026-12-19 file).
  `transit-prepare-feed.py` gives them their operator's name and 102, or 105 when the
  operator is a night train (`CLASS`). "DRB" are the regional ones and stay. One operator's
  DRF line also has 4 trips of a museum railway (Schorndorf – Welzheim), left out with it.
- **FlixBus, BlaBlaCar Bus:** plain buses (3) in their own files, coaches (200) with the list's `bus_class`.
- **NL (OpenOV), LU (ATP):** every train is plain rail (2), which MOTIS treats as regional.
  For the long-distance ones `import-transit.sh` imports the unpacked feed with a
  `routes.txt` that names their class by `route_short_name` (`transit-prepare-feed.py`): NS
  International's ICE and Eurostar (101), EuroCity, Eurocity Direct and GoVolta (102),
  Nightjet (105); CFL's TGV (101). Without that, the ICE Amsterdam–Frankfurt was kept
  between Köln and Düsseldorf: MOTIS merges it with the DE feed's copy and the plan showed
  the Dutch one. Domestic trains stay regional, the Intercity direct (with its
  supplement) too: the option is about German tickets.
- **CH (opentransportdata.swiss):** the feed's own classes, left as they are (2026-12-11
  file): TGV 101; IC, EC, ICE and Railjet 102; IR 103; panorama trains (Glacier and Bernina
  Express) 107; rack railways 116; special trains (EXT) 117. The option is about German
  tickets, so Swiss trains aren't sorted further.

The app says this next to the option and asks to check the ticket's conditions.

## Missed changes

MOTIS weighs departure, arrival and the number of changes, nothing else. A trip with five
changes of 6 minutes is as good to it as a direct train a little later, and it doesn't say what
happens when a change fails. The connection list of both apps therefore asks with
`missedChanges=true` (ours, `apps/transit/src/changes.ts`), and the service

- **looks for the way on** after every change that may fail: from that station, a minute after
  the missed train left, to the destination, by any line. The trip's ride gets
  `ifMissed: { risky, stranded?, itinerary? }`. No `itinerary`: there is no other connection within a day.
  Ways of missing it that aren't covered: a train so late that the way on is missed too.
- **marks a change `risky`** when a trip's changes cost 10 minutes or more on average (how often
  each fails × how much later one arrives, only those that cost half an hour or more): the worst
  of them, and any that reaches 10 minutes alone. The apps then say so in the list.
- **suggests one** (`recommended`, first page only): the least of arrival (departure when
  arriving by a time) + a quarter of the travel time + the changes + what missed changes cost on
  average. A change is worth 8 % of the quickest trip, 5 to 25 minutes. The apps open that one
  and label it, unless "Fewer transfers" or a preferred mode says otherwise. None is suggested where
  [walking](#much-slower-than-walking) is quicker than all of them. In a step-free search, a walk
  with steps, an escalator or an incomplete check rules out a recommendation for that trip.
  Such a walk also can't suppress a recommendation for another trip, even if it goes the whole way.
- **leaves out trips** with more changes that save next to nothing: another trip with fewer
  changes and no more risk leaves and arrives within half of what the changes are worth.
  In a step-free search the simpler trip can't have a worse walk warning. Known steps or
  an escalator count as worse than an unchecked walk.

**How often a change fails** (`lateChance`) depends on the classes of the two vehicles, the minutes
left after the walk to the platform, and the country in which the arriving vehicle was an hour before (as far
as the trip shows its way; without measured delays there, the country of the stop): a train that comes from Germany to
Basel is as late as German trains are. It goes by the stops' positions:
MOTIS' `tz` is the feed's and says "Europe/Berlin" in Zurich too. MOTIS has one mode for all regional
trains, so a regional express (RE, IR, MEX …) is told by its name.

- **Trains, trams, buses and metros in Switzerland** and **trains in Germany** are measured: `apps/transit/src/change-risk.json`,
  from what trains, trams and buses really did. Switzerland: 4 to 22 November and 1 to 22 December 2026,
  [actual data](https://data.opentransportdata.swiss/en/dataset/ist-daten-v2) of opentransportdata.swiss ([terms of use](https://opentransportdata.swiss/en/terms-of-use/)). Germany:
  1 to 24 October and 1 to 29 November 2026 (without the 11th), [Deutsche Bahn Data](https://huggingface.co/datasets/piebro/deutsche-bahn-data)
  by Piet Brömmel, CC BY 4.0.
- **Everywhere else, and for all other vehicles, it is a guess**, the same in every country: how
  often a class is late (65 % of long-distance trains, coaches and planes, 35 % of other trains, 30 % of the rest) and
  how fast that gets less likely with more minutes. Onto a kind that wasn't measured counts as onto
  a regional train.

| Changes that fail | with 5 min to spare | with 10 min | the guess |
| --- | --- | --- | --- |
| Long-distance onto regional, Switzerland | 14.5 % | 8.9 % | 42.9 %, 28.2 % |
| Long-distance onto regional, Germany | 38.4 % | 26.9 % | 42.9 %, 28.2 % |
| Regional express onto regional, Switzerland | 3.6 % | 1.4 % | 12.9 %, 4.7 % |
| Regional express onto regional, Germany | 18.3 % | 9.6 % | 12.9 %, 4.7 % |

**Is it right?** Learned from the first of those months and compared with vehicles that really met at a station in the second
(2026-12-26: nine days in Germany, five in Switzerland at a quarter of the stations; `change_risk.py --pairs`, which reads the
table as the service does, minutes between two columns included):

| Minutes to spare | Germany: the table says | really missed | Switzerland: the table says | really missed |
| --- | --- | --- | --- | --- |
| 2 to 4 | 17.0 % | 14.0 % | 7.9 % | 9.2 % |
| 5 to 7 | 9.4 % | 8.2 % | 2.5 % | 2.8 % |
| 8 to 10 | 6.0 % | 5.8 % | 1.1 % | 1.2 % |
| 11 to 15 | 3.8 % | 3.8 % | 0.6 % | 0.6 % |

For single pairs of kinds and minutes it is 1.7 and 0.8 points off on average, 6.8 and 5.4 at most: onto a suburban train in Germany
fewer changes fail than it says, onto a bus in Switzerland more. These are any two vehicles at a station, not only
changes that somebody planned. The table itself hardly changes from one month to the next (0.6 points in Switzerland, 0.5 in Germany; the guess
is 9.2 and 4.0 away from the second month's), which says that it is steady, not that it is right. In 32 plans of openwebmap.org weighed again with it (2026-12-25),
9 instead of 22 of 44 Swiss trips get a warning, 33 of 134 instead of 34 of 135 German ones; the suggested
trip stayed the same in all. Ways on looked for: 67 instead of 74, and 163 instead of 151.

What the table can't say: it is the risk before the trip starts, also when live times are known; the
two vehicles count as independent (what that costs is in the comparison above, trains that wait included); a train that
doesn't run at all isn't in it; and a German train nobody reported looks punctual. Make it again with
`apps/transit/replay/change_risk.py` (what it needs: that folder's README). The way on and its
arrival come from the timetable, with live times where a feed has them.

**What it costs.** One departure per change, searched for up to 2 hours after the trip's own arrival, and
without that limit only if that finds nothing. Changes that fail in less than 3 % of cases aren't looked at, a
train several trips change to once, at most 12 per plan (the likeliest to fail). They go to MOTIS in one
request ([several departures in one
request](../../scripts/data/transit-motis/README.md#several-departures-in-one-request)), which prepares
the search for the destination once and works on it with up to four threads; those with nothing go into a
second one. After 2.5 s, or 12 s after the plan began, the plan goes out with what is known. The time on the Transit
tab, Outings and designed Tours don't ask for it. An older MOTIS image gets one request per change, 4 at a
time, as before 2026-12-25: right, but without the saving.

Measured on 2026-12-25 with 571 plans, the timetable with France, live times and MOTIS on a GitHub
runner with 4 processors (villages, cities and long trips; "before" is one request per change):

| | All trains | Regional only |
|---|---|---|
| MOTIS' computing time per plan without missed changes | 0.53 s | 0.57 s |
| … what missed changes add, one person at a time, before → now | 0.44 → 0.27 s | 0.49 → 0.29 s |
| … what they add with four people at once, before → now | 0.40 → 0.28 s | 0.44 → 0.28 s |
| Requests to MOTIS for them per plan, before → now | 6.1 → 0.9 | 5.9 → 0.9 |
| Answer, one person at a time, mean, before → now | 0.71 → 0.69 s | 0.78 → 0.74 s |
| Answer, four people at once, mean, before → now | 1.6 → 1.4 s | 1.5 → 1.3 s |
| … the slowest 5 % take at least | 5.4 → 5.1 s | 6.1 → 5.8 s |

Without a time limit both find the same trips, warnings, suggestions and ways on (286 plans, and all 1,142
before the last change to the patch). With the 2.5 s it depends on what fits in. One person at a time: 6,131 →
6,141 ways on known, 1,197 → 1,198 trips with a warning, 4 plans differ. Four at once, all processors
busy: 5,970 → 5,914 and 1,140 → 1,098, probably because one request gets less of a busy machine
than several side by side.

MOTIS' searches got faster right after that ([one look-up per
line](../../scripts/data/transit-motis/README.md#one-look-up-per-line)). With it, one person at a time and
286 of the plans, missed changes add 0.28 → 0.19 s (all trains) and 0.44 → 0.24 s (regional only), and the
mean answer takes 0.55 → 0.57 s and 0.76 → 0.73 s. The ways on are the same.
`apps/transit/scripts/missed.ts` measures this against any MOTIS.

Tried and left out: a second search with at least 15 minutes at every change, for the safer
trips MOTIS drops. It added one trip in 66 plans.

**With local and regional transport only** (the Deutschlandticket) the way on is looked for with
the same modes: a missed change never leads to an ICE. That is Deutsche Bahn's rule too: also with
a delay a long-distance train needs a ticket of its own, except when the last connection of the
day fails ([bahn.de](https://www.bahn.de/faq/deutschlandticket-verspaetung-ice-nutzung), read
2026-12-24). [§ 11 EVO](https://www.gesetze-im-internet.de/evo_2023/__11.html) says when: one can't
get there before midnight any more, or was to arrive between 0:00 and 5:00 and is an hour late or
more; up to €120 is paid back. The service marks such a change (`ifMissed.stranded`, by the clock at the
destination), and the apps then name the exception if this option is on and the whole trip is on local
transport in Germany (`deutschlandticketCovers`). That nothing arrives before midnight any more they
say to everyone. Regional trips change far more often, so many small
risks add up (14 trips between cities at 9:00 and 18:00 on a Tuesday, 2026-12-24):

| | All trains | Regional only |
|---|---|---|
| Changes per listed trip | 1.1 | 2.8 |
| Listed trips with a warning, each change judged alone (≥ 20 %, ≥ 30 min) | 41 of 132 | 18 of 135 |
| … the changes of a trip judged together, as now | 42 of 132 | 45 of 135 |

A second search with 5 minutes more at every change found a better
trip in 1 of 30 regional plans.

## Chances

`chances=true` (ours, `apps/transit/src/strategy`; the apps ask for it with the option "Show how sure the arrival is", which is off by default) puts a `chancesId` into a plan. With it, `GET /api/transit/v6/chances?id=…` says when
one gets there on each connection of that plan, in its order:

```json
{ "trips": [{ "chances": { "likely": "2026-12-28T15:37:00.000Z", "sure": "2026-12-28T16:39:00.000Z", "inTime": 0.97, "guessed": true }, "recommended": true }, {}] }
```

It is a question of its own, so that a plan doesn't wait for it: across town it takes a tenth of a second, across Germany mostly less than one and at most three. The service keeps what it needs for it for five
minutes, in memory only. After that the answer is 404, and the app does without.

- `likely`: there by then in half of the cases, `sure`: in 95 of 100. No `sure`: too much would have to go right to name a time.
- `inTime`, with "arrive by" only: the chance to be there by the time asked for.
- `guessed`: it is no more than a guess, and an app mustn't show it as a percentage. The delays of a vehicle on the way aren't measured where it runs, or those of what at least 1 in 100 would have to take when something goes wrong.
  Measured are trains, trams and buses in Switzerland and trains in Germany. No coach, plane, ship or cable car is, and none counts as the train or bus it comes closest to.
- `recommended`: the connection to suggest by these chances, on a page on which the plan suggests one: the least of the arrival to expect + a quarter of the travel time + the changes. With "arrive by" it is the last
  connection to leave that is there in time in 95 of 100 cases, or else the surest one.

It means: take this connection for as long as its changes work out, and the best way on when one doesn't. How it is made:

1. **How late vehicles are** (`delays.ts`, `delay-curves.json`): the chance of each delay by country, kind of vehicle, how late it is now and how far ahead the stop is.
   Measured for the same places and days as [how often a change fails](#missed-changes), but learned from the first of the two months only; elsewhere the guess that is described there. Made by
   `apps/transit/replay/delay_curves.py`. It includes that some vehicles don't run at all. Behind a border a train keeps the delays of the country it comes from for an hour.
2. **The question** (`chances.ts`): MOTIS gets the plan's connections and these delays. It looks at every vehicle one could catch until two hours after the last
   connection arrives; if that is after 22:30, until 8:00 in the morning. Connections that arrive more than four hours after the first one go without chances.
3. **The answer** is ours, in MOTIS ([The chances of a trip](../../scripts/data/transit-motis/README.md#the-chances-of-a-trip)): the chance of each minute of arrival, for each connection.

It is a port of the search in [`apps/transit/replay`](../../apps/transit/replay/README.md), which was sent through past days, and gives the same expected arrival on its random
timetables. MOTIS' ordinary searches are a weaker way: made of 60 of them, the chances kept 80 % (68 to 94) of what looking at all vehicles wins in the replay of
real days in Germany. There are no chances when MOTIS gives up (a trip across half of Europe is too much to look at), doesn't
answer within 10 s, or is a build without this. One plan's chances are worked out at a time, beside the plans, so that nobody's plan waits for them.

Delays and cancellations come together. Where another train hadn't run in the hour before, 18 to 24 % of the regional and suburban ones didn't either (2 to 4 % otherwise), and where the last
four or more to the same next stop hadn't, 80 to 84 % (Germany, October 2026). So the curves also have what vehicles do after trouble, and MOTIS uses that for whoever has been let down on the way. Before
the first trouble two vehicles still count as independent, which makes MOTIS' chances too hopeful: what it called 80, 95 and 99 % was 76, 90 and 95 % on real days in Germany. `real()` in `chances.ts` corrects that, so no chance
is ever above 97 %. With that, "95 % sure by" was true for 95.1 % of the recommended trips in Germany and 94.6 % in Switzerland (there with a range of 91.4 to 97.1 %, so not proven to be above 93 %), on days kept aside for this check (trips planned before they start, without live delays), and as often for somebody who has only the app to go by. How that was measured, and how well it holds: [Does the finished service keep its word?](../../apps/transit/replay/README.md#does-the-finished-service-keep-its-word-rules-of-25-december-2026-before-the-first-run).

The apps show the plan first and put one line under each connection when the answer is there: "95 % sure by 16:39", or with "arrive by" "97 % sure to be in time" (never more than 97). The opened trip says it in
a sentence. With "arrive by", "Recommended" goes to the last connection to leave with 95 %, over all pages, and when none has that, a hint says to look at earlier ones. Without an answer the line goes
away and the connections stay.

What it can't say: tickets for one train only
aren't known; a change that the timetable allows in less time to some trips only (`short-transfers.ts`) counts as possible for
all when it is part of the way on after a missed one; and nothing is measured outside Switzerland and Germany.

### Following a trip

"Follow this trip" (web, part of the same trial) shows somebody on their way the next step: where to get off or what to take, when, from which platform, and when they are there. Another way appears only
when a train is cancelled or will be missed, or when another way has become clearly better.

`POST /api/transit/v6/follow` (ours, `apps/transit/src/strategy/follow.ts`) answers it. The server doesn't know who follows what: the app sends the trip each time, in a body, so that it is in no log. As for any plan
with chances, what those are worked out from (trip ids, times, the stops near both ends) stays in the server's memory for five minutes, under a random id.

```json
{ "query": "fromPlace=…&toPlace=…&chances=true", "rides": [{ "tripId": "…", "fromStopId": "…", "departure": "2026-12-28T08:00:00Z", "toStopId": "…", "arrival": "2026-12-28T09:00:00Z", "walk": 240 }], "start": "2026-12-28T07:50:00Z", "said": { "ride": 0, "aboard": false }, "told": { "missed": 1, "better": false } }
```

`query` is the plan's. `rides` are by the timetable, `walk` the seconds on foot after each; `fromParentId` and `toParentId`, the stations, help to find a stop that is at another platform now. `start`: when they were to leave. Before that no
way starts, else any earlier train would look better. `told`: what the app shows already, a ride that they will miss or a better way. That holds until it is wrong by two minutes, so that it doesn't come and go with each minute of a
delay. The answer:

- `rides`: the same rides with the times of now. None: the timetable has been replaced since.
- `known`: what is known of each ride's delay, and when that was live. The app keeps it with the trip and sends it with the next question. Live data can be gone for a while (a publisher is down, and MOTIS answers with the timetable's times), but
  a train that was 20 minutes late isn't in time because of that. So where nothing is live the service goes on with the last known delay, also for the ways from the train's next stops. `since`: how old that is. The apps say so, and
  there are no [chances](#chances) then: MOTIS would work them out for a train in time. A train that was cancelled stays cancelled until something live is said about it, and
  is none of the other ways either. When only its arrival is known to be late, it still leaves by the timetable.
- `at`: the ride they are in or wait for, **by the clock**. Nobody has to say where they are. The clock can't know who missed a train that was on time, or caught one that they should have missed: they say so themselves (`said`).
- `broken`: the first ride that doesn't work any more: `cancelled`, `missed`, or `skipped`, when it runs but leaves out the stop where they get off. Who sits in such a train goes on from its next stops,
  and from its last one once it has ended there.
  Whoever is stranded a walk away from their destination also sees the walk (`plan.direct`, up to 30 minutes), below the vehicle to take,
  or above it when that leaves more than an hour from now.
  Who says that they sit in a train that is reported as cancelled is believed: it runs.
- In a wheelchair, `plan` has no way with a walk that has steps. One that couldn't be checked is marked, and the apps say so.
- `plan`: the ways from here, with a `chancesId` as any plan. In a vehicle they start at the stations it still gets to, with two minutes to change to any platform, or it is best to stay in it. (Where the
  timetable asks for more time between two vehicles, `short-transfers.ts` checks that change too: MOTIS doesn't know that there is one.) At a stop they start there. `own`: the first
  one is what is left of their trip. The [chances](#chances) suggest another way only when it saves five minutes or, with "arrive by", makes being in time five percentage points more likely.
  When a ride is `broken`, they always suggest another way, if there is one: to go for the lost train all the same (it may be late as well) can be as good, but it is no advice.

A train that goes on under another number is one ride: the app sends its parts (`stay`: one stays in the vehicle of the ride before), and `at` and `broken` name the first of them. Its live times come for each part, and the
way is planned with the whole of it, so nobody is told to change where only the number does. (That is common: 257 of 2,486 vehicles sampled at 28 stations in seven countries on 28 December 2026.)

The chances take MOTIS 0.2 to 2.4 s a trip, and it works out one at a time, so 25 to 300 people a minute can have new ones. The app asks for them again only when a time, the trip's state or a way has changed, else after five minutes.
Without them (too many people, or MOTIS doesn't know the trip) nothing is suggested in place of a trip that works, also not the way out from when it didn't. New times and what is wrong are shown at once, a new way out only when its chances are there: the best one
must not change under somebody's eyes a second later.

How sure an arrival is belongs to its times: the app drops that when they change, until the new chances are there. A way that it suggests stays, unless it now loses against their trip.

The web app asks once a minute while somebody looks, but only every half hour until 90 minutes before they leave and from 30 minutes after they should be there. It goes on by the clock with the last times when there is no connection, as in a tunnel.
The trip and those times are kept in `localStorage`, because phones forget pages that aren't looked at. They are deleted when the trip is ended, or three hours after it should have been over.

Not known yet: how often its suggestions are right on real days. The [check](../../apps/transit/replay/README.md) is about plans made before the trip.

## Bikes

"Take my bike along" (web `bikes=1`, the same label on Android) asks MOTIS for trips that carry
bikes (`requireBikeTransport`). An Outing whose Tour is a bike ride asks for it by itself,
there and back (GLOSSARY.md). Leaving the bike at the station is not planned: there is no
data on bike parking at stops.

Few feeds say whether a trip takes bikes. In DELFI 3,339,041 of ~3.4 M trips have
`bikes_allowed` 0 ("no information") and 67k say yes; LU has no data; NL has real data for
~95k trips. MOTIS reads "no information" as no (`default_bikes_allowed: false`), so Köln →
Bonn with a bike on a Monday morning found only night trains. `import-transit.sh` therefore
sets defaults by class of transport (`clasz_bikes_allowed`, `BIKES_ON_BOARD`):

| Class (MOTIS `clasz`) | Bikes where the feed says nothing |
| --- | --- |
| `REGIONAL` (RE, RB, the ICs coded as regional) | yes |
| `SUBURBAN` (S-Bahn) | yes |
| `SUBWAY` (U-Bahn, metro) | yes |
| `TRAM` | yes |
| `SHIP` (ferries, lake boats) | yes |
| everything else (ICE, IC/EC, night trains, coaches, buses, cable cars …) | no |

A feed's own yes (1) or no (2) wins over these. The rules are a guess about the usual case
(regional trains in Germany carry bikes, with a ticket and outside rush hours in places), so
the app says that it assumes them and asks to check with the operator.

Checked with the LU feed alone (no bike data) in a test MOTIS, Luxembourg → Ettelbruck on a
Saturday morning: without the defaults no trip with a bike, with them the same 5 trains as
without a bike.

The legs to and from the stops stay walks (at most 15 min, then 45): the transit service
has no bike access mode, so a bike Outing shows walking time between the station and the
Tour, and a plan never offers riding the whole way. MOTIS doesn't say whether a trip's bike
flag came from the feed or from these defaults, so the app shows one note on the option
instead of marking single trips.

## Park and ride

"Drive to a P+R car park" (web `pr=1`, the same label on Android) plans the start of a trip
as a drive to a park-and-ride car park, parking, and a walk to the stop; an Outing by "Park
and ride" uses it there and comes back to that car park (GLOSSARY.md). Only at the start: the
car stays at the car park, so the destination side and a plan's way back don't drive.

**Data.** OSM car parks (`amenity=parking`) tagged `park_ride=*` (anything but `no`) or
`hiking=yes`. They come from OSM, not from the timetables: `build-overlays.sh` extracts them
from `region.osm.pbf` with osmium (`transit-carparks.py`, ~75 s for the 8.5 GB region) into
`data/tiles/carparks.json`, with the overlays, so they arrive wherever those are built
(`update-region.sh`; on openwebmap.org the monthly `remote-build.sh`, whose daily timetables
come from a GitHub runner without the region file). The transit service reads the file at
start and again when it changes (checked every 10 min). On 2026-12-11: 12,033 car parks, 9,612 for park and ride
(6,355 without a name: the app shows "P+R") and 2,432 for hikers. A "Kiss+Ride" (14 of them,
for dropping off) isn't one. Names with "P+R" and ParkAPI's P+R type were not used: the tags
are the most complete source.

**How** (`apps/transit/src/parkride.ts`, ADR 0012's pattern): the 30 P+R car parks nearest
in a straight line within reach, the drive to each (one Valhalla matrix), the stops up to a
10-minute walk from each (one walking matrix per car park), and per stop the best of drive +
5 min to park + walk, handed to MOTIS as `CAR` offsets with the walks. MOTIS' `CAR` leg comes
back as the drive and the walk (routed then). The whole way to the stop stays within
`street_routing_max_prepost_transit_seconds` (30 min), so drives of up to ~25 min.

The tab's time estimate, the full plan and later pages can share the best drive and walk
to each stop for one minute (32 starts). The start, time budget, walking speed, car park
index and Valhalla graph must match. These matrices have no `date_time`, so Valhalla
uses static speeds and ignores live closures. The service checks
`tileset_last_modified` on each request, alongside the first matrix on a miss. Timetable
imports restart the service with MOTIS. Up to 16 calculations may outlive their requests
so the full plan can use a cancelled preview's work: one that no request has come back for
within half a second is cancelled, so previews for a start that has moved on don't hold up
other plans. A request whose shared calculation fails tries once itself. Each plan still asks
MOTIS for its own departures and routes its own legs.

- A drive must save time: MOTIS keeps one for its fewer changes even when a trip without it
  leaves no earlier and arrives no later (from Köln Neumarkt to Düsseldorf: 81 min by car and
  S-Bahn next to 43 min by tram and train); such a trip is dropped.
- No shared vehicles at the start with it (both would be `CAR` offsets), none in a wheelchair
  (the walk from the car park isn't checked for steps).
- `GET /api/transit/v1/carparks?lat&lon&radius` (≤ 5 km) lists the car parks near a point:
  an Outing by car prefers one for hikers (`hiking=yes`, or "Wanderparkplatz" and the like by
  name) near the Tour's start over the nearest car park.

Checked against the local stack (MOTIS and Valhalla of 2026-12-11), first trips on a Saturday
or Monday morning:

| Trip | On foot to the stops | With park and ride |
| --- | --- | --- |
| Mechernich-Kommern → Köln Hbf | 80–93 min (bus, then train) | 64 min (6 min to a P+R, RE 22) |
| Rheinbach-Todenfeld → Bonn Hbf | 64 min (13 min walk, bus, S 23) | 44 min (22 min to a P+R, S 23) |
| Köln Neumarkt → Düsseldorf Hbf | 39–50 min | the same: no drive saves time |

## Airports

Search knows one point of each airport: the middle of its area, mostly on the airfield. From there no
stop is in reach, or only one at a staff gate, so a trip to "Flughafen Stuttgart" found nothing. Whoever
picks an airport wants its terminal: the transit service plans from and to one of its terminals
instead (`apps/transit/src/airports.ts`), for every app that asks.

- **Which point is an airport's:** the apps send coordinates only. The service computes the point
  search has from the airport's outline (PostGIS' `ST_PointOnSurface`, as Nominatim does): the same to
  the centimetre for all 156 airports compared on 2026-12-26. Only a place within 30 m of it counts. A pin elsewhere in the airport
  stays where it is.
- **Outlines** of airports and terminals come from OSM, with those of "At this place"
  (`data/geocoder/venues.geojsonl`, `scripts/data/build-venues.sh`). They are read at start and when
  the file changes. 879 airports have a terminal, in the outline or up to 500 m beside it. Without the
  file, or without a terminal, the plan goes to the airport's point as before.
- **Which terminal:** the largest first (at most four, none smaller than a quarter of it). Those tried last: piers
  and the like by name, those without a stop within 300 m (a terminal no longer in use), and those whose own stops
  are only reached by a long detour (behind security). If no trip is found (or only one slower than walking to the main terminal), the next one is
  tried for up to 5 s, between two airports every pair, at last the airport's own point.
- **Which side of it:** the one from which its stops are the shortest walk. From the middle of the
  building the walk often begins behind security: 22 min to Helsinki's station instead of 4. The
  side is looked up once per airport (~0.2 s, up to 16 walking trees) and kept until the service restarts, as an import makes it.
- The walk is a real one, to the terminal's wall. The walk's end has the terminal's name instead of
  MOTIS' `END`: the apps show it, so people see which terminal a trip goes to.

Of the 78 airports with the largest terminals 18 had a stop within 15 min of their point, now 61 have one
(2026-12-26); 14 of the others have no stop near a terminal in our timetables. Other large areas were
checked too: trade fairs, zoos, theme parks, universities and a race track get trips from their middle. In a large park or
harbour (Tempelhofer Feld, Bois de Vincennes) the middle is a place of its own, and the apps' second question, with walks of
up to 45 min, is the honest answer.

## Designed Tours

"Hike up here" on a summit's, hut's or viewpoint's card designs a Tour to it (GLOSSARY.md;
#178): the app proposes where the hike starts and ends, ranked by the whole Outing.

- `GET /api/transit/v1/tour-starts?lat&lon&sac[&max][&min]` (`apps/transit/src/tourstarts.ts`):
  the stops (one per name) and hikers' car parks within `max` seconds' hike of the goal
  (default 3 h, at most 4 h) and at least `min` (a stop at the summit is no start: left out
  before the quickest are chosen, so a viewpoint in a city still has some), with the hiking
  time. One Valhalla matrix from the goal with a hike's costing at the chosen SAC level (the
  web app's `hiking` options), not a tree: a 3 h walking tree is hundreds of MB. The 100
  nearest of each are timed, the 20 quickest answered. Rate-limited like plans.
- The client (`apps/web/src/outing/design.ts`, Android `core/outing/Design.kt`) takes the
  four quickest starts that are a hike (at least 20 min), one per place (stops within 1 km
  are one village). By public transport it plans the way there to each and the way back from
  each, from when the quickest Tour reaches the goal, one request each (no second try with
  long walks). Every start is paired with every end, up one way and down another included,
  and ranked by the time door to door, waits included: exact when the end is reached before
  the way back priced for it leaves, else estimated with that way back's ride after the hike.
  By car it drives to each hikers' car park and comes back to it (the same way: different
  paths up and down, which #178 asked for where they add little time, are left for later).
- For the best pairs, the app routes each hike from start to goal to end. As in the Outing,
  it uses DIN 33466 with heights, or the route time at a personal walking speed if longer.
  If the hike misses the connection or the return was estimated, the app asks for the next
  one. If the next departure is tomorrow, the next best pair takes its place. The app
  checks up to five pairs. A design takes up to 13 plans (4
  there, 4 back, 5 checked) and a tour-starts request of the rate limit's 30. By car every
  car park (four at most) gets its hike time before they are ranked.
- When the requests that decide fail (every way there, or every way back), the card says it
  failed; with starts but no connection there and back that day it says that, not "no stop".
- A chosen Tour's hike, its wheelchair setting off and its departure are for its trip only:
  the next trip has the options and time from before, and the device keeps those. The Outing
  then plans as any Outing does (with the user's own sharing setting and long walks if
  needed), so its Approach may differ from the one the suggestion was priced with.
- Without a time chosen a Tour leaves now between 06:00 and 10:00, else at 08:00 (the next
  day after 10:00).

Checked against the local stack (2026-12-11):

| Goal (SAC) | Stops | Hikers' car parks | Answer |
| --- | --- | --- | --- |
| Brocken (3) | 20: Schierke Eckerloch 45 min, … | 4: Oderteich 143 min, … | 0.12 s |
| Drachenfels (2) | 20: Königswinter 33–39 min, … | 15: Wanderparkplatz Dicker Stein 58 min, … | 0.17 s |
| Feldberg, Black Forest (2) | 20: Feldberg Hebelhof 46 min, … | 5: Wanderparkplatz Rinken 56 min, … | 0.08 s |
| Zugspitze (4) | 1: Zugspitzplatt 34 min (a cable car) | none | 0.13 s |

## Hikes

Hikes by public transport (GLOSSARY.md: Stage; #179): the waymarked hiking routes a trip from
home reaches, cut into Stages between two stops, or the Stages of one route picked on the map.

- **Data.** `scripts/data/hiking-routes.ts` makes the route relations of the overlays build
  (`build-overlays.sh`'s `routes.raw.geojsonl`, `route=hiking|foot`, named, at least 5 km) one
  line each: a relation's ways chained end to end, each time the nearest. When that leaves ways
  out (a spur or a variant cut the chain), chains from up to six starts that go on straightest
  at a junction are tried too, and the longest kept. Simplified to 20 m.
  `data/tiles/hiking-routes.json`, delivered with the tiles (`remote-build.sh`); the transit
  service reloads it when it changes. The region: 34,538 routes, 14.1 MB; built from the
  extract in ~3½ min (~5½ before each piece's directions were worked out once; nearest only:
  33,712 routes in ~2 min, every one of them kept, none shorter).
- **Longest, not best.** A spur longer than the arm it cuts off wins that way, and so does a
  variant walked back to the junction it left (the two `it.fails` tests in
  `hiking-routes.test.ts`). Rules against it were tried on the region (December 2026): a wrong
  turn at the line's first or last junction, where two other ways there go on straighter,
  costing the ways it leaves out up to the next junction. They fixed both tests but changed 52
  routes by more than 5 % and dropped 18 under 5 km, and of ~40 of them looked at on the map
  about 3 got better and 6 worse (a stage walked round its loop and lost its end, 25 km of the
  Jakobsweg Kärnten gone), the rest a coin toss at a fork: in real relations ways fork and join
  again at junctions and their ends often miss each other by more than 5 m, so the angles
  mislead. The lines that walk more than 0.5 km over ground they covered before (1,495 routes,
  ~2,000 km of it) are mostly right: lollipops, out along a stem, round the loop and back.
- **In memory.** `HikingRoutes` indexes runs of segments in a sparse grid of 0.01° cells.
  The builder writes one route per line inside the same JSON array. Both readers can
  read both files. With the new layout the service keeps the encoded lines and decodes
  coordinates and distances on demand. The cache holds up to 5,000 routes or 250,000
  points, whichever comes first, with room for one oversized route by itself.
  In a December 2026 comparison on 34,538 routes, all 626,271 hits from 103,614 searches
  matched in order. Process RSS after loading fell from 247 to 131 MB, after lookups
  from 324 to 313 MB and at peak through reload from 430 to 331 MB (decimal MB, Node 24,
  index alone). Cache misses can cost more CPU. The full service still needs a separate
  memory check when expanding coverage.
- `GET /api/transit/v1/hikes?lat&lon&time[&min][&max][&travel][&mintravel]`: from the 2
  nearest stops (one per name, within a 20 min walk) MOTIS' one-to-all gives every stop a trip
  reaches within `travel` (≤ 3 h; `onetoall_max_travel_minutes: 180` and
  `onetoall_max_results: 250000` in `import-transit.sh`: from Düsseldorf 3 h are 97,000
  stops, and over the limit MOTIS answers nothing; not routed by the gateway). The routes passing within 600 m of those
  stops give the candidate Stages: two stops on a route, starting at the one reached first and
  no sooner than `mintravel` (out of town), at most `max` hours on the flat (DIN 33466 at
  4 km/h; default 3–6 h) and at least a third of `min` (climb can make DIN three times the
  flat time: 10 km with 1,500 m up are 2.5 h flat, 6.25 h by DIN). Ranked by the trips there and back (the way back assumed
  as long as the way there to the end), bigger networks a little ahead. Each route keeps
  its best three pairs, with ties in stop order. Each route's best candidate comes first,
  then the second best of each and then the third. Only the first 24 can qualify. We time
  them in order with heights every 50 m (ups and downs under 5 m ignored), skipping duplicates
  of accepted Stages and stopping when the list is full. The heights come from the terrain archive
  (`data/tiles/terrain.pmtiles`, `TRANSIT_TERRAIN_FILE`, `apps/transit/src/heights.ts`, as for
  the weather card: ADR 0017), Valhalla's `/height` only for points outside it. A failed
  request drops the candidate; a point with no height at all leaves the climb unknown: timed
  on the flat, the answer without `ascentM`/`descentM`, and the clients show no climb (not
  "↑ 0 m"). We look up one line at a time, southernmost point first so each tile decodes
  down to the last row needed in one pass. The profile keeps the trail's direction for
  ascent and descent. We keep up to ten Stages within `[min, max]`, one per route and one
  per pair of places (routes sharing a trail give the same Stage).
- **Changing the Stage length.** In compose, `TRANSIT_HIKE_TIMETABLE` points at the
  `tt.bin` shared with MOTIS. With no street graph and a stop as the start,
  [MOTIS v2.11.4's one-to-all](https://github.com/motis-project/motis/blob/v2.11.4/src/endpoints/one_to_all.cc#L131-L134)
  uses the scheduled timetable alone. We check the running version, street graph and file
  identity on every search for a preset length. A different version, a street graph or
  missing information disables reuse. We always look up the starting stops and their walks
  again. For the same ordered stop ids, walk times, departure, travel band and timetable
  we can then reuse the first 24 pairs for each of the three lengths for 30 seconds. Only
  eight searches fit, keyed by a salted hash, with no home coordinates or client ids.
  Reloading the routes drops the pairs. Heights are still looked up on demand and the
  journey planner still uses realtime data.
- `GET /api/transit/v1/hikes/route?id&lat&lon[&min][&max]` looks for stops along the route
  (circles every 2.5 km) and pairs them across the picked point. In a town the 24 most
  centred pairs can all be too short. The service reserves one of the 24 height lookups
  per 2 km length band, then fills the rest in order of how well centred the pairs are.
  It returns up to three Stages, the most centred first, one per pair of places (stops
  within 1 km along the route count as one).
- Both are limited like plans with shared vehicles (per client), and one runs at a time: a
  one-to-all answer is ~20 MB of JSON for 90,000 stops (Frankfurt, 3 h). It is read with
  `node:http`, not `fetch` (Node 24's undici fails an assertion that ends the process when a
  large answer ends with the connection, as MOTIS' do: no Content-Length), and its stops are
  parsed one by one as they arrive, keeping only id, name and position.
- **Memory.** The service keeps `TRANSIT_MEMORY=768m` and a 256 MiB V8 heap. The routes stay
  on disk (a private copy; one row is read at a time), only their grid is in memory. With the
  earlier index it started at 344 MB and three 2–3 h discoveries at once took it to
  430 MB. The terrain lookups added ~85 MB
  (RSS after 900 route lookups with Stages, stable after the first 300: 437 against 353 MB
  without; the last 16 decoded tiles, ~1.3 MB each, and what malloc keeps of the decoding).
- **Web** (`outing/HikesPanel.tsx`, the "Hikes" chip; a hiking route's popup has "Stages by
  train and bus"): the Stage's length (2–4, 3–6, 5–8 h) and the trip there (up to 1 h, 1–2 h,
  2–3 h), the Stages on the map. Choosing one makes it the Tour of an Outing by public
  transport: from its first stop along the route to its last (the route as a track to follow,
  with heights for its DIN time), leaving at the time chosen for trips or the hiking day's.

Checked against the local stack with MOTIS' limits raised (2026-12-11, Saturday 08:00, trip
there up to 2 h, Stages of 3–6 h):

| From | Stages | Answer | First |
| --- | --- | --- | --- |
| Köln Hbf | 10 | 1.1 s | Jakobs-Pilgerweg Köln - Aachen, Köln Hbf → Frechen Königsdorf Bf, 20 km, 5.3 h |
| Bonn | 10 | 0.6 s | Linksrheinischer Jakobsweg, Bonn Stadthaus → Bad Godesberg Bf, 12 km, 3.6 h |
| München | 10 | 0.3 s | Traumpfad München-Venedig, Marienplatz → Pullach, 12 km, 3.4 h |
| Zürich | 10 | 0.1 s | Flughafen-Rundweg, Rümlang → Zürich Flughafen, 12 km, 3.0 h |
| Innsbruck | 5 | 0.1 s | Innsbruck Hbf → Leithen b. Seefeld, 19 km, 5.7 h, ↑ 596 m |
| Berlin (1–2 h there) | 10 | 0.4 s | E11, Wilhelmstrand → Josef-Nawrocki-Str., 15 km, 3.8 h |

With 2–3 h there, Köln, Düsseldorf and Frankfurt asked at once: 10 Stages each, answered one
after another in 7.8 s, the service at 430 MB at most.
The Eifelsteig picked near Gerolstein: Kerpen → Roth, 16 km, 5.0 h, in 0.3 s. Without a
band for the trip there the nearest Stages come first, which in a city are walks through it.

## Where one gets to in time

`GET /api/transit/v1/reach?lat&lon[&time]` (`apps/transit/src/reach.ts`) says where public transport
takes one from a place, leaving at any time within an hour from `time`:

- with `max` (seconds): the stops, each with the metres one can still walk from it;
- with `contours=20,40,60` (minutes, up to 4 of 5 to 90, `transitModes` as for plans): the area on the
  map per time, as GeoJSON. "Reachable within" shows it in the web and Android apps
  (`reach/transitArea.ts`, `core/api/TransitArea.kt`), three steps in one another.

Without an answer to draw, `none` says why: `no-stops`, `no-departures`, or `outside-timetable`
with the days the import has (MOTIS itself answers a day it has no timetable of with the stops one can
walk to, which would look like an answer).

**How.** MOTIS' `one-to-all` gives every stop reached in time after leaving *one* stop at *one*
time. So the service takes what really leaves the stops within a 20 min walk in that hour, one departure per
line and direction from the stop nearest for it, trains first, and searches from up to 24 of them,
spread over the hour. Around each stop reached there is a circle, as far as one can walk in the time that is
left: 20 min at most, the way taken as the straight line and 30 % (`DETOUR`). The circles are
merged (`reach-area.ts`); pieces under 0.25 km² and gaps under 1 km² are left out, and all areas
together have at most 12,000 corners, which a phone draws at once.

Leaving at four fixed times from the two nearest stops, the first idea, needs fewer searches and
finds only 42–92 % of the stops that 150 searches find in 60 min. 24 departures find 82–100 %
(89–100 % in 90 min).

**It is an estimate**, and the apps say so. Checked with `apps/transit/scripts/reach-check.ts` (2026-12-25): points
on streets, against the quickest real plan of that hour. "Too slow": in the area, but the trip
takes over 2 min longer. "In time": up to 1.5 km outside, and reached all the same.

| From, Wednesday 9:00 | 30 min: too slow | in time | 60 min: too slow | in time |
| --- | --- | --- | --- | --- |
| Berlin Neukölln | 5 % | 0 % | 0 % | 13 % |
| Hamburg Teufelsbrück (on the Elbe) | 5 % | 0 % | 0 % | 10 % |
| Köln Hbf | 0 % | 10 % | 3 % | 5 % |
| Stuttgart Schlossplatz | 0 % | 13 % | 3 % | 23 % |
| Zürich HB | 5 % | 3 % | 19 % | 3 % |
| Ulm Hbf | 8 % | 10 % | 3 % | 10 % |
| Marburg | 13 % | 13 % | 8 % | 20 % |
| Rheinbach (small town) | 3 % | 3 % | 3 % | 10 % |
| St. Goar (no bridge over the Rhine) | 33 % | 0 % | 25 % | 0 % |

40 points per number (120 for Stuttgart and Zürich at 60 min). Over all of them 8 % of the
points inside are too slow. A Sunday and a night (Berlin, Rheinbach) are no worse. The circles
are the reason, not the stops: they know no river, motorway or hill. Longer detours (50 or 70 %)
weren't clearly better. Asking the router for the way from every stop would be up to 14,000 searches per area.
Not counted: delays (MOTIS searches the timetable only) and whether a way is step-free.

**What it costs.** One search takes MOTIS 1–2 ms from a village, 5–30 ms from Ulm and 15–60 ms from
Berlin Hbf (4 MB of answer for 90 min, read as a stream). All of it, on the development PC:

| | 30 min | 60 min | 90 min |
| --- | --- | --- | --- |
| Berlin Hbf | 0.9 s, 14 kB | 2.2 s, 42 kB | 2.4 s, 60 kB |
| Frankfurt Hbf | 0.6 s, 10 kB | 1.3 s, 54 kB | 2.4 s, 61 kB |
| Ulm Hbf | 0.3 s, 4 kB | 0.6 s, 37 kB | 1.2 s, 62 kB |
| Marburg | 0.2 s, 2 kB | 0.3 s, 11 kB | 0.4 s, 32 kB |
| Rheinbach | 0.3 s, 5 kB | 0.5 s, 17 kB | 0.7 s, 40 kB |

(Compressed. Other threads kept the PC busy.) Limits, so that other people's trips don't wait for it:

- The searches stand in the same line as those of plans ([How many searches at once](#how-many-searches-at-once)).
- One area at a time, and hikes in the same row. Who waited 15 s for it gets 503, and the apps say that much is going on.
- A client has at most two areas in that row, being computed or waiting: a third takes the place of its oldest waiting one, which gets
  the 503. The same goes for hikes, counted by themselves, because somebody can have an area on the map and look for a hike; a hike
  that loses its place gets 429, as 503 tells the apps that there are no hikes here. When one is done, another client's area or hike
  goes first. So one client can hold others up for one area, not for ten.
- After 6 s no further searches start (8 are always done), and nothing goes on for a client that has left.
- It counts as a plan and as walks for the limits per client. The last 20 answers are kept for
  10 min, under a salted hash instead of the place.
- 90 min is the longest area: with more, most of a country is in reach and the answer says little.

Ten areas asked at once (Berlin, Hamburg, München …) while others plan trips: their plans took 196 ms
(median) and 350 ms (90 %), against 181 and 290 ms without. With ten 90-min areas it was 242
and 423 ms, and half of the ten were refused after 15 s. The service took 471 MB at most (limit 768 MB).

## Fares and "every N min"

**None of the timetables has fare data** (checked 2026-12-06): DELFI, OpenOV and ATP ship no
`fare_attributes.txt`/`fare_rules.txt` (Fares v1) and no `fare_products.txt`/`fare_leg_rules.txt`
(Fares v2). OpenOV's `ticketing_identifiers.txt` and `ticketing_deep_links.txt` are empty
(and CC BY-NC-ND). MOTIS 2.11 can return GTFS Fares v2 (`withFares=true`, experimental:
`Itinerary.fareTransfers`, `Leg.fareTransferIndex`), but only from fare files in the feeds.
Writing our own Fares v2 files at import time would work for Luxembourg (free) but not for
the Dutch per-km fares or the Deutschlandticket's "covered, no price", and needs a re-import
for every change: the client-side rules below do the same without one.

So the apps work out what a connection costs from published rules, as an honest label and
never a quote (`engine/crates/owm-core/src/fares.rs`, for both apps):

| Where | What the app shows | Rule |
|---|---|---|
| Luxembourg | "Free" | Public transport is free in 2nd class since 2020-03-01 (1st class and cross-border tickets aren't). Every ride's ends in LU. |
| Berlin, Potsdam, Hamburg, Munich | "€4.00 (Berlin AB)" | As for the Deutschlandticket, and every stop in one of these cities (the district in DELFI's stop id): the single ticket that covers the trip, at its published full adult fare (table below). The note says that a short-trip ticket can be cheaper and that the Deutschlandticket covers it. |
| Germany | "Deutschlandticket" | Every ride a bus, tram, U-Bahn, S-Bahn or regional train (MOTIS mode), both ends in Germany. Ferries, cable cars, on-demand buses: no label (it differs per line). No price elsewhere: the transport associations' fares aren't open data. |
| Netherlands | "≈ €11.60" (estimate) | Full adult fare: one NS journey per run of trains, from NS' 2026 price table per fare unit (`tariefeenheid`), fare units = km of MOTIS' shape + 1.5; buses, trams, metros: base fare (€1.16, €1.21 from 2027; once while changing within 35 min) + €0.20/km (€0.21 from 2027). |
| Anything else | nothing | Long-distance trains and coaches (ICE, IC/EC, FlixBus …), the lines in `own_fare` (below), trips across a border, ferries, shared bikes in the trip. |

- **Lines with fares of their own** (`own_fare`): MOTIS' mode can't tell them apart, so they
  are listed by agency or line name, per country, and a trip with one gets no label at all.
  - Netherlands: international and open-access trains (NS International, GoVolta, Eurobahn,
    Vias, Bentheimer, Flix), the Intercity direct (a supplement between Schiphol and
    Rotterdam), night buses (`N…`: flat fares, GVB €5.70), buses replacing trains
    (`… ipv trein`: NS charges the train fare), heritage railways and museum trams
    (Miljoenenlijn, Electrische Museumtramlijn).
  - Germany: what the Deutschlandticket doesn't cover although MOTIS calls it a regional
    train, tram or bus: Bayerische Zugspitzbahn, Wendelsteinbahn, Harzer Schmalspurbahnen,
    Molli, Brohltalbahn, Chiemseebahn, Autozug Sylt, steam and museum railways and trams (SDG's
    Weißeritztal- and Lößnitzgrundbahn by line name: DELFI lists them under "DB-Nahverkehr"),
    the airport buses of "Private nicht im VRN" and Dortmund's AirportExpress/AirportShuttle.

  Add a line there when a rule turns out wrong for it.

- **Country of a stop:** DELFI's stop ids are IFOPT ids with the country first (`de:05315:…`,
  `pl:…`). ATP's ids start with a country number (`0001`, `0002`, `0009` Luxembourg, `0003`
  Belgium, `0004` France, `0005` Germany): only Luxembourg's count. Other stops by the
  borders (`countryAt`, [the region](../architecture.md#the-region)). A German stop of the Dutch feed (Emmerich)
  stays unknown: no label rather than a wrong one. OpenOV's `stop_ifopt` would tell, but MOTIS doesn't pass it on.
- **NS fare units vs km:** on MOTIS' shapes units = km + 1.5 matched all four published 2026
  pairs from Schiphol (Amsterdam C 19, Leiden C 29, Den Haag C 44, Utrecht C 46). The table
  is NS' "Tarieven Consumenten 2026", valid until 2027-06-01 (the 2027 rise was put off to
  June). NS' table is "only valid on NS routes": regional trains by
  Arriva, Keolis or Qbuzz are priced with it too (a guess). The km rate is 17.8 (RET) to
  21.5 ct (EBS/Meerplus) per concession in 2026, +4.43 % in 2027 (EBS Haaglanden: base fare
  €1.16 → €1.21, 20.1 → 21.0 ct/km).
- **German single tickets:** the transport associations publish no zone data we could use
  (MVV's stop/zone list on opendata.muenchen.de was last updated in 2022, VBB and hvv have none), but
  four cities lie whole in one fare zone. DELFI's stop ids carry the district key
  (`de:11000:…` Berlin, `12054` Potsdam, `02000` Hamburg, `09162` Munich), so a trip whose
  stops are all in one of them needs that city's ticket:

  | Ticket | Districts | 2026 | 2027 | Source (checked 2026-12-09) |
  |---|---|---|---|---|
  | Berlin AB | Berlin | €4.00 | €4.00 | [VBB 2026](https://www.vbb.de/news/neue-fahrpreise-im-vbb-ab-1-januar-2026/), [VBB 2027](https://www.vbb.de/news/neue-fahrpreise-im-vbb-zum-1-januar-2027/) |
  | Berlin ABC | Berlin + Potsdam (Potsdam is in Berlin C) | €5.00 | €5.20 | same |
  | Hamburg AB | Hamburg (AB is the city and some towns around it) | €4.10 | €4.10 | [hvv 2027](https://www.hvv.de/resource/blob/176882/5e2b515babc1d28643afb5275f3e356b/PM260922_Tarifanpassung.pdf) ("unverändert bei 4,10 Euro") |
  | München Zone M | Munich (zone M is the city and some places around it) | €4.20 | €4.20 | [MVV 2027](https://www.mvv-muenchen.de/mvv-im-ueberblick/die-gesellschaft/presse/pressemeldung/neue-fahrpreise-im-mvv-zum-01012027/) (zone M "unverändert") |

  A trip only within Potsdam has Potsdam's own tickets: no price. Stops in the surrounding
  districts are only partly in these zones: no price. Kurzstrecke tickets (2–3 stops) are
  cheaper; the note says so instead of guessing what counts as one.
- **Dates:** every price applies from its date (`DE_SINGLES`, `NL_RATES` in `fares.rs`), for
  trips whose first ride leaves on or after it. German prices stop on 2028-01-01
  (`DE_FARES_UNTIL`), the Dutch estimate on 2027-06-01 when NS' 2026 table runs out
  (`NL_FARES_UNTIL`): after that the app shows "Deutschlandticket" or nothing rather than a
  stale price.
- **"Every N min"** (`frequency.ts`, `TransitFrequency.kt`): from the connections of one plan.
  The same lines between the same stops, at least three departures with gaps that agree (each
  within a quarter of the middle gap, ±1 min), timetabled times. Nothing from two
  departures or an irregular pattern.

**Getting real prices later:** EU Delegated Regulation 2024/490 (MMTIS) makes fare data
(NeTEx fare structures, zones, standard fares) part of what transport operators must publish on
national access points, with deadlines staggered up to 2028: watch Mobilithek (DE) and the
NDOV/NAP (NL). VBB, hvv & co. publish no machine-readable fares openly today; outer zones would
need zone geometries we don't have.

### Yearly upkeep (December/January)

The fares are hand-made tables with dates. Transport associations publish next year's prices in
September/October, NS in November/December (for 2027: a new table from 1 June). Each year, in
`engine/crates/owm-core/src/fares.rs` (both apps use it):

1. `DE_SINGLES`: add next year's price of each ticket (a row `(day_of(2028, 1, 1), cents)`) from the
   VBB, hvv and MVV price lists, then move `DE_FARES_UNTIL` to the end of that year.
2. NS: replace `NS_DIMES` with the new "Tarieven Consumenten" table and move `NL_FARES_UNTIL`
   to its end; recheck the fare units against the four Schiphol pairs. `NL_RATES`: add next
   year's national base fare and km rate (the "landelijke tarievenindex").
3. The Deutschlandticket note has no price, Luxembourg is free: nothing to do.
4. Update the tables and dates in this section and the tests in `fares/tests.rs`
   (the apps' own have a few prices: `fares.test.ts`, `TransitFaresTest.kt`).

Without upkeep the prices stop showing on their own (see "Dates"), they don't turn wrong.

## Limitations

- **Leg geometry** comes from the feeds' `shapes.txt`; trips without a shape are drawn as
  straight lines between their stops. MOTIS could compute missing shapes from OSM
  (`timetable.route_shapes`), at the cost of a much longer import.
- **Coverage** varies by operator and region. See the [country table](coverage.md) and
  [individual feeds](#in-use). For example, the default import includes Italian trains in
  [Lombardy and Sardinia](#basque-country-lombardys-trains-sardinia-bologna-ferrara-and-thessaloniki)
  but lacks a national rail timetable. Check the [live timetable credits](https://openwebmap.org/api/transit/v1/credits)
  for the feeds in the running service.
- **Walks between two stops while changing** take at most 7 minutes, where the feed doesn't
  list a longer one ([Walks between stops](#walks-between-stops)). Stops at most 100 m apart are
  still linked as the crow flies (`link_stop_distance`), whatever is between them: in
  Baden-Württemberg 542 of 57,724 such pairs are more than 400 s apart by street. Wheelchair
  plans, hikes and Tours only have these and the feeds' links. A change the feed forbids
  (`transfer_type` 3, none in the files of DE, NL, LU and CH) isn't known to MOTIS and may get a walk.
- **Via points** are ignored for public transport (start → destination only).
- **Reachable within** by public transport is [an estimate](#where-one-gets-to-in-time): walks are circles
  there, and a river without a bridge isn't known.
- **Step-free:** only the walks to and from the stops (see Streets); transfers, stations and
  vehicles are not checked.
- **Fares:** a label or an estimate only (see "Fares and every N min"); German single fares
  only within Berlin, Potsdam–Berlin, Hamburg and Munich.
- Timetables are valid until the next import (60 days from it), and Dutch delays need a
  timetable of the same day: refresh daily (`install-transit-timer.sh`, see the note at the
  top).

## Verifying

```bash
curl -s 'http://localhost:8096/api/v6/plan?fromPlace=50.9430,6.9583&toPlace=51.2199,6.7942' \
  | jq '.itineraries[] | {startTime, duration, transfers, legs: [.legs[] | .displayName // .mode]}'
curl -s 'http://localhost:8095/api/v6/stoptimes?center=52.3791,4.9003&radius=150&n=5' \
  | jq '.stopTimes[] | {displayName, headsign, realTime, dep: .place.departure, track: .place.track}'
```
