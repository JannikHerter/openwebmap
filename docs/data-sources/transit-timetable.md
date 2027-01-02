# How our timetable is made

OpenWebMap plans public transport with one timetable, joined from many publishers' files. This page
says which files, what we change and how to build the same. The page "all publishers and licences"
under every result (`/api/transit/v1/credits`) links here. It is also "the method of making the
alterations" that the ODbL asks for ([below](#what-the-odbl-asks)).

## Which files

- [`scripts/data/transit-feeds.jsonl`](../../scripts/data/transit-feeds.jsonl): every file we know,
  with its address, its licence, the page where the licence was read and, when it isn't used, the
  reason (`off`). An import takes those of the countries in
  [`regions.sh`](../../scripts/data/regions.sh) that have no `off` and don't wait for an answer
  (`waits_for`, [below](#files-with-times-to-change-of-their-own)).
- `/api/transit/v1/credits` on the server: the files of the running timetable, with publisher,
  licence and date.

The files come from the publishers' own addresses every day. Nothing is added to them by hand.

## What we change

At download, [transit-feeds.py](../../scripts/data/transit-feeds.py) flattens Rīga’s single folder
and keeps trips marked `non_revenue_trip=0`. In the Generalitat Valenciana file it omits stops marked
“demanda” and keeps trips with at least two scheduled calls. It checks the line name for
“demanda” only if no stops on that line are marked. POLREGIO gives 25 stations one fallback position. We leave
out trips with any such shared position, a stop outside Poland and its border region, a station with
no known platforms at its position (an individual trip may lack the platform code), fewer than two calls, repeated sequence numbers, backwards
times or a straight-line speed over 200 km/h even with a minute for rounding. Unused POLREGIO
stops go too. A trip left out loses all its calls.

For [South Tyrol](transit.md#south-tyrol) we take STA’s rail routes whose IDs begin with `3-`,
except for the through trains on 124 and 400 listed by number in `sta_trips` in the download script.
We omit lines 140, 273, 811, B400 and SEV223.
The same checks on sequence, times and speed as for POLREGIO apply, with 120 km/h for buses
and 200 km/h otherwise. We keep the stops of the remaining trips and their parent stations.

[Additional filters checked on 28 December](../research/2026-12-licences-west.md#verification):

- For scheduled coaches in Nord we keep three-digit line numbers beginning with 8 or 9,
  optionally followed by E. In Aisne we keep three digits beginning with 5. This leaves out
  school circuits and on-demand variants. No stops or planned times are corrected.
- In the Barcelona metropolitan and Catalan intercity files, leave out trips with fewer
  than two calls or pickup or drop-off codes 2 or 3. In the latter we also leave out lines marked TAD, demanda or Clic.cat
  and trips qualified by separate notes. For AMB we limit regular days and exceptions
  to the dates confirmed by `feed_info.txt`.
- In Metro Transportes do Sul's file we skip macOS metadata and read the misspelled
  `DS_inveno` in the exceptions as `DS_inverno`. This removes winter weekday service
  on holidays when the publisher adds Sunday service (348 trips instead of 1,024 on
  26 March 2027).

Before the import, per file
([`transit-prepare-feed.py`](../../scripts/data/transit-prepare-feed.py)):

1. Trips that run on none of the next 60 days (and a week on either side) are left out, unless a
   stay-seated transfer names them. A file with no trip in that time stays whole.
2. Operators that another file has are left out (`drop_agencies` in the list, or `replaces` in the other
   file's line), or one line of an operator (`replaces_lines`: trams and buses across a border). Of a region's collection
   only the networks without a usable file of their own are taken, with their stops
   (`only_agencies`).
3. Trains named ICE, TGV, Eurostar, Nightjet … that the file calls plain rail (`route_type` 2) get
   the class of a long-distance train. Four more ways (`rail_class`): all plain rail in the file of an operator
   that has only such trains, in SNCF's file the class of the product that the stop ids name, and in ÖBB's
   the class before the train's number ("RJX 662", which becomes the line's name).
   For HŽ we treat train numbers 10–899 and 1000–1999 as long-distance (`hzpp`).
   There a line with trains of two classes, or trains and coaches, becomes two lines. Where a file says it by
   line, the list names the lines and their class, with a name if theirs says nothing (`rail_lines`: Norway's
   F4 to F7, Ireland's "rail"). Eurostar's and
   Trenitalia's trains get those names for a line name too (`rail_name`): the files have "NLAMA -> FRPNO"
   and "Milano Centrale/Paris-Gare-de-Lyon". SNCF's file has the train numbers in the column for the
   direction (`trip_headsign`): that column is named `trip_short_name`, and MOTIS shows the last stop.
   FlixBus and BlaBlaCar Bus call their coaches plain buses (`route_type` 3), which are local transport:
   they get the class of a coach (`bus_class`). BlaBlaCar's directions are codes ("NCE" for Nice), so that
   column gets a name that MOTIS doesn't read (`headsigns`). GZM gives the line number as the
   direction. We use it as the trip name instead of the run code, and the last stop as direction. In every file, a direction that is a code
   by its shape ("5802", "R462-03-R", "310_1-4_Retour"), or only says "Aller" or "Retour" (outbound and return), is left out, and MOTIS shows the last stop.
   So is a train's direction of one word in capitals that no station of its line has in its name ("UZAR", the mission code of an RER; "CIVIS",
   a kind of train near Madrid). Buses keep theirs: theirs are often places without a stop of that name.
   One that names places stays as it is ("7h05 NIORT - LA ROCHELLE"). One that is only blanks counts as none, also
   where a stop has one of its own: Rome's metro then shows the direction of the train.
   DELFI's file (Germany) calls the long-distance trains of small operators regional (`route_type` 106),
   all on a line "DRF": they get the class of a long-distance or night train, and their operator's name
   for a line name.
4. Stay-seated transfers that link trips in more than 10,000 ways, or in a circle, are left out.
   So are, in files where the list says so (`trip_transfers`), transfers between two single trips at
   one stop: MOTIS would apply their time to everybody there. Between two stops they stay, after the row for everybody. In DELFI's file, 180 s to change is a filler for nearly every stop
   (`filler_transfer`): between poles that only buses call at, at most 72 m apart, it becomes 120 s.
5. In files whose trips no realtime data names, trips that are the same in everything but their days become one trip that
   runs on all of these days, under the id of the one that ends last. In all files the ways on the map (`shapes.txt`) that
   no trip uses, or that are another one's copy, are left out
   ([details](transit.md#import-memory)).
6. **Calls at stops in a wrong place** are left out, in every file: a stop at latitude 0, longitude 0, or one of a village bus in St. Anton am Arlberg that the Swiss file has 39 km away.
   Otherwise a search rides there and goes on from the wrong place. The trip keeps its other calls, and no position is corrected.
   A call goes only when no vehicle of its kind could get to the stop from the calls before and after it, while these fit each other. A trip's first and
   last call go only when they are over 100 km away and no plane is that fast. Trips in which more than a third of the calls would go, or calls in several places of
   the region, stay as they are: there the order is wrong, not a position. So do trips whose times run backwards, or that
   would then begin or end without a time. Calls at latitude 0, longitude 0 (or without a position) go also when they are most of a trip, if two others are left.
   A file that would lose more than a tenth of its calls (and more than 100) stays as it is.
   The import's log and report have one line for every such file, with the stops farthest off, so that the publisher can be told
   ([`transit-prepare-feed.py`](../../scripts/data/transit-prepare-feed.py), 11.).
7. **A night bus that a file has in two service days** runs once: Rome's file has the bus at 1:54 as 25:54 of the day before
   and as 1:54 of the new day, so the boards showed it twice (up to 557 trips a night, 30 December 2026). The new day's copy goes, on the days when
   the day before has the trip: Rome's live delays name the other one. It has to be the same line and direction, the same stops, the same
   times to the second and the same access (wheelchairs, bikes). Two such trips of one service day stay two here, as they may be two buses
   (the merge of [same trips](transit.md#import-memory) makes one of them, as before). Trips that people can stay seated in for the next one go only
   as the vehicle's whole run, when the day before has it as one run too, and in a night when the clocks change nothing goes. A file that would lose more than a tenth of any day's
   trips (and more than 100) stays as it is. The report has a line for every such file too (12. in the script).

Everything else is copied byte for byte (stops, their names and coordinates, times), only empty lines
are left out: MOTIS can stop reading the file there.

In the import ([MOTIS](https://github.com/motis-project/motis) 2.11.4, open source, with the
settings that [`import-transit.sh`](../../scripts/data/import-transit.sh) writes; its loader is
[nigiri](https://github.com/motis-project/nigiri) at `18bf63c`: `stop.cc`, `build_footpaths.cc`,
`merge_duplicates.cc`):

7. **Walks between stops are added**: in one file between stops within 100 m, stops of the same name
   within 500 m and the platforms of a station, each at least 2 min; in two files between stops within
   300 m. A second set, which our plans use except with a wheelchair, also has walks of up to 7 min over
   real streets where they are the best way to change. Their times come from OpenStreetMap's streets
   ([Walks between stops](transit.md#walks-between-stops)).
8. **Transfer times are computed anew**, from these walks and the files' own transfers:
   - Every time between two stops is raised to both stops' own change time. That is the smallest one
     the file gives, rounded down here (up only for a change at the stop itself), or 2 min.
   - In a group of more than two linked stops the shortest chain counts, up to 15 min. But never less than
     the time a file gives for that change
     ([our patch](../../scripts/data/transit-motis/README.md#a-publishers-time-to-change)): 10 min from A to B stay 10,
     even when A–C–B takes 4. So a time can only get longer than the publisher's: by rounding up to whole minutes, by the 2 min, or by the
     walk below. Where the file allows certain trips or lines a shorter change there, MOTIS searches with the
     shorter time. The [transit service checks](../../scripts/data/transit-motis/README.md#which-trips-can-make-a-short-change)
     that only those trips or lines get it in a plan. A time for them alone makes no general minimum.
   - In such a group ways of more than 15 min aren't built. (Two stops linked only with each other keep theirs.) Where a shorter one exists, it gets the time that the file gives, even one over 15 min.
   - A transfer given in one direction links both, but its time is the minimum only in that direction. If the file
     doesn't give the way back, that one can be shorter over other stops. "Transfer not possible" (type 3)
     isn't read, so a walk can link such stops.
   - No transfer is shorter than the walk in a straight line (`adjust_footpaths`).
9. **Bikes on board**: where a file says nothing, regional trains, S-Bahn, metro, trams and ferries take
   them ([transit.md](transit.md#bikes)).
10. A trip that two files have is shown once (`merge_dupes_inter_src`) when both have the same number of
    stops, each within 600 m of the other's, at about the same times. When only one file allows boarding
    or alighting somewhere, that file's copy stays, and when each allows something the other doesn't,
    both do
    ([our patch, and which copy stays otherwise](../../scripts/data/transit-motis/README.md#the-same-train-in-two-feeds)).

While the server runs, delays, cancellations and alerts from the publishers' realtime feeds are
applied to the copy in memory.

## Build the same

With Docker, Python 3 and this repository:

```bash
scripts/data/build-transit-motis.sh   # MOTIS with our patches (scripts/data/transit-motis)
scripts/data/download-transit.sh      # the files, to data/transit/feeds
MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap scripts/data/import-transit.sh build
```

The timetable is then in `data/transit/build/data`. `TRANSIT_COUNTRIES="fr"` builds another set of
countries, `TRANSIT_ONLY_FEEDS="fr-star fr-tag"` exactly these files. More in
[transit.md](transit.md#import).

## What the ODbL asks

The initial review covered 142 files under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), all published at
France's national access point, transport.data.gouv.fr. The owner decided that on 2026-12-23: 140 of French networks, of which 33
[have times to change of their own](#files-with-times-to-change-of-their-own), and those of [FlixBus and BlaBlaCar
Bus](#coaches-across-borders). This is our reading of the texts, not legal advice.

**The licence** (read 2026-12-23): a database made from theirs "must be only under the terms of"
the ODbL (4.4 a), also when only answers from it are public (4.4 c). Whoever gets such an answer is
owed the database or "the method of making the alterations to the Database (such as an algorithm),
including any additional Contents" (4.6 b). An answer needs a notice where the data is from and that
it is under the ODbL (4.3).

**The access point's conditions** ([licence
ODbL](https://doc.transport.data.gouv.fr/le-point-d-acces-national/cadre-juridique/conditions-dutilisation-des-donnees/licence-odbl),
read 2026-12-23) narrow that for all its ODbL data except OpenStreetMap's:

> Il est précisé que la clause de partage à l’identique (article 4.4) concerne les informations de
> même nature, de même granularité, de même conditions temporelles et de même emprise géographique.

Its table says what has to be published again there, and what doesn't:

| Publish again | Not | With us |
|---|---|---|
| "Correction ou ajout de coordonnées géographiques", "… de noms des arrêts" | | We change neither |
| "Corrections des horaires théoriques planifiés" | "Horaires temps réel des prochains passages" | We change no planned time. Delays are realtime |
| "Ajout d'une ligne manquante appartenant au même réseau" | "Ajout d'une ligne […] d'un autre réseau que celui du producteur du GTFS initial" | We add other networks' files, no lines of the same one |
| "Ajustement des temps de correspondance" | "Ajout des cheminements piéton géolocalisés pour une correspondance" | MOTIS computes all transfer times anew, but none gets shorter than the publisher's (6 above). [Which files give some](#files-with-times-to-change-of-their-own) |

So other countries' timetables next to the French ones don't come under the ODbL.

**Live data under the ODbL.** SNCF's delays and alerts are part of the [dataset of its
timetable](https://transport.data.gouv.fr/datasets/horaires-sncf), under the same licence (read 2026-12-24; the page
names no other licence for the live feeds and no limit of requests). The table above has "Horaires temps réel des
prochains passages" among what needn't be published again. MOTIS holds them in memory, carries a delay on to
the stops after it, and replaces them every minute. The credits page names SNCF, the licence and the
dataset under live data too. The same applies to the French access point’s live data for Angers, Rennes and Montpellier.

**What we do for it:** the credits page names each publisher with its dataset and links the
licence. It says that our changes are under the ODbL too, and links this page, which is the
method. If we ever correct a French file ourselves (a stop's name, a time), the corrected file has to
go to transport.data.gouv.fr. Don't add such a step without that.

### Files with times to change of their own

On 28 December two more files with transfer pairs came in, Nord 1 and 2. Neither gives
a positive minimum time. The four Oise files stay off because 1,463 transfer times
would change. See the [publisher records](../research/2026-12-licences-west.md#région-hauts-de-france).

33 of the original 140 French files have a `transfers.txt` of their own. They waited for the question whether step 6 above is an "ajustement des
temps de correspondance". What the owner decided is in `QUESTIONS` in [`transit-feeds.py`](../../scripts/data/transit-feeds.py), and the files have
`"waits_for": "transfer-times"` in the list: `False` there switches all of them off again. Only Toulouse, Belfort, Concarneau and Rochefort
give any *times* (the last one is off, below). The others only list pairs of stops. No time that a file gives gets shorter (6 above).

All were read again on 2026-12-26: each has the ODbL at the access point, and each file was compared trip by trip with all
French files in use, FlixBus' and BlaBlaCar's. **30 of these are on:** Toulouse (`fr-tisseo`, 10,564 trips on 29 December), Belfort, Concarneau, Roanne, Aurillac,
Landerneau, Lannion, Oyonnax, Valserhône, Tain-Tournon, Douarnenez, Miribel, Trévoux, and the regional coaches of Isère, Loire, Ardèche, Puy-de-Dôme, Drôme,
Allier, Ain, Haute-Savoie, Savoie (two files), Cantal, Haute-Loire, the Cars Région Express and the ski shuttles of Isère, and since
30 December, when they had new files, Le Péage-de-Roussillon, Thiers and Liancourt. Those three give no times.

**Three are off, because their file ends on 31 December** and there was no newer one on 30 December: Rochefort, Ambérieu and Albertville.
The region's file has nothing after that day either. Once their publisher has a new file, take the `off` away.

**Lines in two files.** Normally the complete copy stays (`replaces_lines`). Around Montélimar
we compare individual trips instead (`not_in_bus_lines`). On every day the local bus runs in the
import window, one regional coach must serve all its stops in order, within 100 m and at the same
arrival and departure minutes. The coach may serve more stops. We keep the local trip if passengers
would lose a boarding, a drop-off or a ride through to another trip. Where the files disagree this
can leave similar trips in both. Even when the times agree, keeping a through ride can show a departure
twice. If the preferred file is missing or about to end, the other copy comes back.

| Line | Stays | Left out |
|---|---|---|
| E18 Montélimar – Privas | Montélimar's file: the same trips, and it has delays | Ardèche's |
| 27, 28, 30, 35, 35D, 52, 53 around Montélimar | Drôme's through coaches to Valence and Dieulefit and local trips such as the 08:57 from Montboucher on school days | Trips of Montélimar's file that Drôme covers, except those in a through ride |
| 283 Mende – Clermont-Ferrand | Lio's (Occitanie), which has more trips and stops | Cantal's |
| LTP01 near La Tour-du-Pin | The local network's (`fr-va`) | Isère's, the same trips |
| X Belfort – Montbéliard | Belfort's: both files have six trips a day that the other lacks or has twice | Montbéliard's, which has each trip twice |
| X33 Bellegarde – Divonne | The Cars Région Express', which has it all year | The Swiss file's, which has the same trips now and none in March and June |
| 272 Annecy – Geneva, 274 Sallanches – Geneva airport | Haute-Savoie's: 272 has two trips more on Saturdays and Sundays, 274 is the same | The Swiss file's |

A few single school trips between Ardèche, Drôme and Isère are still in two of the files (three on 7 January).

Line 283 stays in SNCF's file too, as K150: all of its trips are in Lio's, but only SNCF reports delays (seen on 2026-12-27, 7 of the 31 coaches
in its feed were late).

### The times to change we use, as files

The access point's [guide](https://doc.transport.data.gouv.fr/reutilisations-des-donnees/procedures-de-repartage-des-donnees)
(read on 2026-12-26) asks for changed ODbL data "sous le même format". Four of our French files give times: Paris, Toulouse, Belfort
and Concarneau. Our server gives out the `transfers.txt` of each with the times we use, and the dataset's page there links it once:

- `share_transfers` in [`transit-feeds.jsonl`](../../scripts/data/transit-feeds.jsonl) marks the feeds. While a feed is `off` it has no such file.
- **The import writes the files** (`transit-feeds.py transfers`, `transfer-times/` in the timetable's folder), so they always belong to the
  timetable in use. If one can't be written, it is missing that day, and the import goes on.
- **The transit service gives them out** at `/api/transit/v1/timetables/<id>-transfers.txt`, for example `fr-tisseo-transfers.txt`. The source,
  the licence, the day and what we changed are in `<id>-transfers.json`.

[`transit-transfer-times.py`](../../scripts/data/transit-transfer-times.py) applies the rule of 6 above to the publisher's own file. It was compared with
the changes in a timetable MOTIS built (2026-12-26, files of Denmark, Sweden and Luxembourg): all 112,076 between
two stops or at one that MOTIS offers have the same time, but for two Swedish stops over MOTIS' 255 minutes. A change of more than
15 minutes can be in the file though MOTIS doesn't offer it.

## What the Licence Mobilités asks

The timetable of Paris' region (`fr-idfm`) is under the [Licence Mobilités](https://cloud.fabmob.io/s/CJCEzKosfqqNBEx) (version of
February 2021, read on 2026-12-26). The owner accepted its terms on 2026-12-26. This is our reading of them, not legal advice.

| Article | It asks | What we do |
|---|---|---|
| 4.1 | Whoever publishes the file may ask who uses it | We load it from the national access point, which asks for nothing |
| 5.2 | No use "incompatible avec la stratégie de mobilité" of the authority: safety, less road traffic, more public transport, walking and cycling, less emissions. It names a use it objects to and gives at least three working days | We show public transport, walks and bikes next to the car. If such a letter comes: `off` in the list, and the next import is without it |
| 5.4 | A notice with every use, both names linked | The credits page has the licence's own sentence ("Contient des informations de …", `mobilites` in [`credits.ts`](../../apps/transit/src/credits.ts)) |
| 5.5, 5.6 d | Share alike, but only information of the same nature, detail, time and area, published at the access point | As for the [ODbL](#what-the-odbl-asks): we change no planned time and no stop's name, and add no line to the network. What we change is below |
| 5.6 d | Tell the publisher about errors | None known so far. Whoever finds one tells them |
| 5.7 | No misleading use, up-to-date and complete data, no operator favoured | A new file every day, its date on the credits page. All operators' trips are searched alike. Delays are missing, and the apps show planned times as planned |
| 5.8 | Give the changed database or the method of changing it | This page and the scripts it links are the method |

What we change in it: the regional trains (TER) are left out, because SNCF's file has them. The RER and Transilien get the class
of suburban trains, and their mission codes ("UZAR") are left out as directions. No time to change that the file gives gets shorter
([our patch](../../scripts/data/transit-motis/README.md#a-publishers-time-to-change)), but some get longer (6 above).

## What CC BY-SA asks

Three timetables are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/): Slovenia's
(`si-nap`), Tirana's (`al-tirana`) and Rome's (`it-roma`). Section 4 b makes a database with a substantial part of theirs
"Adapted Material" as far as our own rights in it go, "but not its individual contents". So the credits page
says that our own rights in the merged timetable are under CC BY-SA 4.0, and that the publishers' data
stays under their licences, as soon as such a timetable is loaded. The owner decided that on 2026-12-23.
DELFI's delays, cancellations and service alerts are under it too, but come in while the server runs and aren't part of that database.

Estonia's (`ee`) is under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/legalcode.en). Its section 4 (read on 2026-12-25) allows an adaptation "only under: (i) the terms of this License; (ii) a
later version of this License with the same License Elements as this License", so the same sentence about CC BY-SA 4.0 covers it. For a collection it "does not require the Collection apart from the
Work itself to be made subject to the terms of this License": the other publishers' data stays as it is. Estonia's own row on the credits page names and links 3.0.

## Coaches across borders

FlixBus (with FlixTrain) and BlaBlaCar Bus each publish one file for all of Europe. They are loaded because `eu` is in
`TIMETABLES` (`regions.sh`), whichever countries are in it.

- **Licence:** the ODbL, as the pages of [FlixBus'](https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1)
  and [BlaBlaCar's](https://transport.data.gouv.fr/datasets/blablacar-bus-horaires-theoriques-et-temps-reel-du-reseau-europeen)
  datasets say (read 2026-12-23). Both companies published them there themselves. Neither file names a
  licence, and we found no page of theirs that does. So the access point is the one place that gives us a
  licence, with its conditions, and the files are loaded by its addresses. FlixBus' leads to the very file at Flix.
- **What they add** in today's countries, per day (21 days from 2026-12-26):

| | Departures in the seven countries | Not in today's timetable | By country, new |
|---|---|---|---|
| FlixBus | 5,618 | 1,334 | AT 517, BE 262, NL 243, DE 157, CH 140, LU 14 |
| BlaBlaCar Bus | 133 | 112 | BE 37, CH 27, NL 26, DE 19, LU 3 |

- **DELFI's copy:** Germany's file has the FlixBus lines that touch Germany, and FlixTrain. Of its 13,579
  trips on those 21 days FlixBus' own file has all but 35. MOTIS joins most of the two (1,140 of
  1,280 in a small import), but every eighth trip is listed with other stops and would be there twice,
  some under the bare number ("820"). So DELFI's are left out while FlixBus' file is used (`replaces`).
  Without it, or when it ends within two weeks, the next import has DELFI's again. In those last two weeks some trips are there twice.
  The daily report names FlixBus' file when it wasn't confirmed for a week (`max_age_days`) or is about to end.
- **Not said by the files:** which rides can't be booked. Both allow boarding and alighting at every stop.
- **BlaBlaCar's file ends early:** the one of 2026-12-23 is complete until 3 January and has nothing after the
  5th. It puts up a new one every day, at the same address, with the rides on sale: the daily import takes it.
  Later dates find its coaches only once a newer file has them. Until then they are missing without a notice, and
  the import goes on. Its averages in the table count the empty days. FlixBus' goes to June 2027.
- FlixBus also publishes delays there. They aren't used yet.

## The same trips in two files

France's files were compared trip by trip on 2026-12-23: the same trip leaves its first stop and
reaches its last one at the same minute, both within about 400 m, on the same day (40 days from
2026-12-26). A file whose trips are (nearly) all in another one is off, and its `off` names the other.
That was so for 6 ODbL files and 14 others. Where two files share only some trips, `drop_agencies`
leaves out the operators the other file has (Saint-Nazaire's). The trains around Marseille and Nice are
in SNCF's file and in the region's, which has more trips. MOTIS joins those it recognises (8 above);
how many was not counted.

### Regional collections

Seven regions also publish one file with all their networks. 80 to 99 % of their trips are in the
networks' own files, so the collections are off: loaded together they would double the trips, and
the networks' own files have the realtime. Normandy's is on for eight networks without a usable file of
their own (`only_agencies`), Caen above all. Saint-Lô's and Vire's own files are broken. What only the others have is missing:

| Collection (`fr-agregat-…`) | Trips in own files | Only in the collection |
|---|---|---|
| `auvergne-rhone` | 95 % (almost all with Le Puy and Montluçon, whose own files didn't answer that day) | Montluel, the Puy de Dôme shuttle |
| `bretagne` | 95 % | Morlaix, Ploërmel, two thirds of Ille-et-Vilaine's coaches |
| `centre-val-loire` | 97 % | one line of the network MOVE (to a TGV station) |
| `nouvelle` (Nouvelle-Aquitaine) | 98 % | On: Yégo (around Capbreton), whose own file ends on 3 January 2027. Missing: the network named TAC |
| `pays-loire` | 99 % | Sovetours, héoh |
| `normandie` (Licence Ouverte) | 80 % | On: **Caen**, Alençon, Saint-Lô, Vire, Bayeux, Pont-Audemer, Bagnoles de l'Orne, and Flers, whose own file ends on 31 December 2026 |
| `grand-est` (Licence Ouverte) | 84 % (90 % with Metz, whose own file didn't answer that day) | On: Sélestat, whose own file ends on 31 December 2026. Missing: most of Moselle's coaches, the network named KEOLIS, a car-sharing service near Reims |

Another collection can be switched on in the same way. Caen is the one city of size among them: its own
file states no licence, the region's does. When a network's own file is switched on, the
network has to leave the collection's `only_agencies`.

**Grand Est is a fixed copy for now** (since 1 January 2027): the publisher's server refuses automatic downloads (403) since 30 December
2026, the national portal's too. The address is the portal's own public copy of that morning, under the same licence, with Sélestat's
trips until 31 August 2027. Changes after that day are missing. When the publisher's file answers again, go back to
`https://transport.data.gouv.fr/resources/83634/download`.

**When a network's own file ends**, look into its region's collection first: on 30 December 2026 it had departures in January
for three of 54 French files that ended by 3 January (Flers, Sélestat, Yégo). In Sélestat this costs the delays, as they name the trips
of its own file.

## Feeds that stay off

- **ODbL without the access point's conditions** (`eu-european-sleeper`, one departure a day more in today's countries, `me-zpcg`,
  `pt-metro-mondego-metrobus`, `pt-metrobus-porto`, `ro-brasov`, the bus shapes of
  `pl-warsaw-mkuran`): the whole merged timetable would have to be under the ODbL, and other
  publishers' licences don't allow that.
- **CC BY-SA 4.0**: `es-autobus-urbano-de` and `si-kranjska-gora`, and three Romanian feeds that others
  list as CC BY-SA, are off for other reasons (their `off`).
