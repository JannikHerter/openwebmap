# Replay: would backup plans have helped?

Sends travellers through days that really happened, once per way of planning, and counts the minutes. It decides whether
OpenWebMap should answer with a strategy ("take the 9:04, if you miss Hanover the 10:31 still works") instead of one
connection. Research code: nothing here runs on the server or in an app.

## The verdict (25 December 2026)

**Yes, in both countries.** On sealed days, trips with a change:

| | | Best simple rule | `strategy` | Better by (95 % interval) | `foresight` |
|---|---|---|---|---|---|
| Switzerland, 1,317 trips on 22 days | minutes later than the timetable | 7.1 (`guess`) | **4.4** | 2.7 (2.0 to 3.5) | 0.7 |
| | at most 5 minutes late | 73.8 % (`roomy`) | **80.5 %** | 6.7 points (5.2 to 8.3) | 87.3 % |
| Germany, trains, 2,784 trips on 28 days | minutes later than the timetable | 32.5 (`guess`) | **27.7** | 4.8 (3.4 to 6.2) | 19.5 |
| | at most 5 minutes late | 42.1 % (`roomy`) | **46.2 %** | 4.1 points (3.1 to 5.1) | 52.2 % |

- Against following the connection that arrives first (`today`) it is 10.1 to 4.4 minutes in Switzerland and 40.0 to 27.7 in Germany. That isn't what the service
  recommends since #800, which weighs arrival, travel time, changes and missed changes: that was not measured.
- "95 % sure to be there by" was true for 97.6 % (Switzerland, named for 99 % of the trips) and 94.3 % (Germany, 94 %). That time is
  28 and 66 minutes after the timetable's arrival, in the middle.
- It arrives earlier than `guess` on 17 and 15 % of the trips, later on 4 and 5 %. On most trips there is nothing to win.
- `guess` is the same search with a rough guess instead of measured delays, so 2.7 and 4.8 minutes are what **measuring** wins. The search with the guess alone
  already loses 3.0 minutes less (1.9 to 4.2) than the best traveller that needs no measurement in Switzerland (`today`), and 2.9 less (1.5 to 4.2) in
  Germany (`naive`), where it isn't on time more often: that much a country without measured delays may win. (`live` knows the usual delays.)
  `borrowed` is no better than `guess`.
- Switzerland before and after the new timetable of 13 December: 2.7 minutes won both times, with delays learned in November.
- Cancellations known 2 hours before instead of 10 minutes (2 to 4 and 14 to 16 December, 357 trips): 7.1 minutes for the best simple rule (`guess`),
  3.8 for `strategy`, 3.3 better (1.3 to 5.6); at most 5 minutes late 73.7 % (`roomy` 0.25) and 79.3 %. So the gain doesn't hang on when we assume that
  a cancellation is announced.
- Hardly any question had a trip without a change (19), so this says nothing about those.

**Checked again after a review (26 December 2026).** The same questions with the corrected program: with closures known beforehand every row of `guess`, `strategy` and `foresight` is the same as before (all of Germany, and
Switzerland to 10 December), so the tables stand. New is what the review asked for:

- **If nobody knows in the morning that a line will be closed** (`FORESEEN=0`; the tables assume that everybody does, which is so for 2 to 8 % of the cancelled stretches of a day): `strategy` wins
  5.2 minutes in Germany (3.6 to 6.8; 27.9 against 33.1) and 2.6 in Switzerland (1.8 to 3.4; 4.6 against 7.2). "95 %" was true for 94.2 and 97.9 %. So the gain doesn't come from knowing the closures.
- **Only trips on which every time that counts was reported** (`SEEN=1`): 5.2 minutes in Germany (2,782 of 2,784 trips) and 2.7 in Switzerland (1,295 of 1,317), without knowing the closures either. When the first report of a vehicle comes at a later stop, the stops before it get that delay too; that
  is so for 0.15 to 0.22 % of the Swiss stops, and never in Germany.
- Who gave up isn't there, whatever time was named. That was counted as an arrival at 6:00 before; no share changes by it.

What it can't tell: German days have trains only, and a German train nobody reported can't be told from a punctual one, so it counts as on time (Swiss trips without a report are
left out). What was announced when isn't in the data (see the rules below for what we assumed).

| | Switzerland: minutes late | worst tenth | at most 5 late | Germany: minutes late | worst tenth | at most 5 late |
|---|---|---|---|---|---|---|
| `foresight` | 0.7 | 25.8 | 87.3 % | 19.5 | 127.2 | 52.2 % |
| **`strategy`** | 4.4 | 42.7 | 80.5 % | 27.7 | 164.3 | 46.2 % |
| `guess` | 7.1 | 50.8 | 72.5 % | 32.5 | 176.7 | 41.7 % |
| `borrowed` | 7.3 | 53.0 | 72.6 % | 32.4 | 178.9 | 41.9 % |
| `roomy` 0.1 | 8.0 | 57.8 | 73.8 % | 33.7 | 184.7 | 42.1 % |
| `roomy` 0.25 | 8.4 | 62.0 | 73.8 % | 35.2 | 192.2 | 41.3 % |
| `roomy` 0.5 | 8.9 | 63.6 | 71.4 % | 35.6 | 195.4 | 41.3 % |
| `wary` with `roomy` 0.1 | 8.0 | 56.4 | 73.4 % | 33.7 | 184.7 | 42.1 % |
| `wary` | 8.2 | 57.3 | 72.8 % | 33.3 | 180.7 | 42.0 % |
| `live` | 8.3 | 58.7 | 73.1 % | 33.3 | 180.7 | 42.0 % |
| `today` | 10.1 | 60.3 | 67.3 % | 40.0 | 211.2 | 37.8 % |
| `today_wary` | 10.2 | 60.5 | 66.7 % | 40.0 | 211.2 | 37.8 % |
| `naive` | 10.4 | 66.6 | 68.6 % | 35.3 | 191.9 | 41.6 % |
| `buffer` 2 | 11.8 | 73.5 | 65.5 % | 35.4 | 186.0 | 39.3 % |
| `buffer` 5 | 20.0 | 114.6 | 52.6 % | 38.8 | 195.8 | 36.7 % |

## The rules, written down before the first result (2026-12-24)

**Days.** The test days stay closed until the method is fixed on the others. A result on them counts once: whatever is changed
after looking at it must be tested on days nobody has looked at yet.

| | Learn delays | Try things out | Sealed |
|---|---|---|---|
| Switzerland, all public transport | 4 to 22 November 2026 | 23 to 30 November | 1 to 23 December (new timetable from the 13th, shown apart too) |
| Germany, trains | 1 to 24 October 2026 | 26 to 31 October | November, without the 11th (looked at in earlier research) |

**Questions.** Two places, drawn by how many departures they have, 5 to 150 km apart in a straight line (Germany: the timetable's trip
takes 1 to 6 hours), leaving between 6:00 and 21:00 at a random minute. Main result: trips on which the timetable's best
connection has two rides or more. The same questions for every traveller.

**Travellers.** All walk equally fast, need the same time to change, and know the same at each minute: where each vehicle was last seen
and how late. Nobody knows a delay before it has happened.

| | |
|---|---|
| `timetable` | what the timetable promises (not a traveller) |
| `today` | follows the connection that arrives first by the timetable and today's delays, looks for a new one when it no longer works |
| `live` | **the rival**: at every stop and every few minutes takes the connection that arrives first as things stand. Each vehicle is foreseen as late as such vehicles usually are by then, given how late it is now. Of two ways that arrive at the same time it takes the one with more time to change |
| `naive` | the same with "as late as it is now" as the forecast |
| `buffer` | simple rule: like `live`, with extra minutes at each change (2 or 5) |
| `roomy` | simple rule: like `live`, but a minute missing to ten minutes of time at a change counts as 0.1, 0.25 or 0.5 minutes |
| `wary` | simple rule: like `live`, but counts on no vehicle of a line whose last known run was cancelled, where most of the later ones don't come either; also with 0.1 of `roomy` (`wary1`), and `today` with the same rule (`today_wary`) |
| `guess` | simple rule: weighs missed changes with one fixed guess of delays, the one in the transit service since #800 |
| `strategy` | weighs missed changes with the delays learned before |
| `borrowed` | `guess` with what is learned about cancelled lines: for countries where no delays were ever measured |
| `foresight` | knows the whole day beforehand: nobody can be quicker |

**Marks.** Minutes later than the timetable, on average and for the worst tenth; share that arrives at most 5 minutes after the
timetable's arrival; whether "95 % sure by 13:50" is true 95 % of the time. Differences come with an interval from drawing
whole days again, because trips of one day share their disruptions.

**The idea is dead in this form if**, on the sealed Swiss days, `strategy` wins back less than 2 of the about 7 minutes between
`live` and `foresight` **and** is on time less than 5 points more often than `live`; or if `buffer`, `roomy` or `guess` do as well (within 0.3
minutes and 1 point). Then the simple rule is what we ship.

**Made stricter on 24 December, on the try-out days, before opening a sealed one:** `live` loses to `today` there, because it runs after
every small gain. So the strategy has to beat the *best* of `today`, `naive`, `live`, `buffer` and `roomy`, chosen on the try-out days, by the
same margins. On the same days we saw that a cancelled train is a strong sign for the next one of its line (Swiss regional
express: 5 % are cancelled, but 80 % after a cancelled one). The strategy learns that, so the simple rules got it too (`wary`), and count
as rivals like the others.

## Frozen on 24 December 2026, 20:30, and reopened at 21:30, before opening a sealed day

A review before the final test found four things that would have made it worthless. No sealed day had been read. Corrected since:

- Swiss trains cancelled on a part of their way were taken for cancelled altogether (200 to 550 a day).
- Works that close a line all day were "announced" ten minutes before each train, so `guess` stood in Solothurn for twelve hours. Now everybody knows in
  the morning of a stretch on which nothing of a line runs all day (4 runs or more, all cancelled). This helps those who believe the timetable most.
  A train that is cut short on its way is announced ten minutes before that, not before it starts.
- The simple travellers didn't see changes that work only by their own forecast.
- The score compared with `live` instead of `guess`, and hid how often no time could be named for "95 % sure".

**The table below is from before these corrections.** It stays here to show how much they matter.


The program is the one of the commit that adds this section. On the try-out days, trips with a change, minutes later than the timetable and
share at most 5 minutes late:

| | | `foresight` | `today` | `live` | `wary` | `guess` | `borrowed` | `strategy` | "95 %" was true |
|---|---|---|---|---|---|---|---|---|---|
| Switzerland | questions the mistakes were found on (557 trips) | 4.3, 77 % | 16.7, 57 % | 19.6, 60 % | 16.2, 59 % | 16.0, 63 % | 12.2, 63 % | **8.3, 70 %** | 97.4 % |
| | new questions (559) | 2.1, 81 % | 14.0, 61 % | 17.7, 62 % | 15.1, 61 % | 14.5, 64 % | 9.1, 64 % | **6.4, 73 %** | 97.3 % |
| | cancellations known 2 hours before, not 10 minutes (180) | -0.8, 83 % | 11.0, 63 % | 11.7, 63 % | 11.7, 63 % | 7.7, 68 % | 7.8, 68 % | **5.5, 73 %** | 97.8 % |
| Germany | questions the mistakes were found on (491) | 17.5, 49 % | 35.9, 34 % | 36.1, 36 % | 36.1, 36 % | 32.3, 38 % | 31.3, 38 % | **25.0, 43 %** | 95.3 % |
| | new questions (497) | 21.1, 50 % | 42.5, 34 % | 39.2, 36 % | 39.2, 36 % | 35.5, 37 % | 35.5, 37 % | **28.8, 44 %** | 95.0 % |
| | cancellations known 2 hours before (497) | 21.1, 50 % | 41.2, 34 % | 38.9, 36 % | 38.9, 36 % | 35.3, 37 % | 35.8, 37 % | **29.4, 44 %** | 94.5 % |

So:

- **The rival is `guess`**, in both countries: over both sets of questions no simple rule loses fewer minutes or is on time more often.
- **Alive** if on the sealed Swiss days `strategy` wins at least 2 minutes against `guess`, or is on time at least 5 points more often, **and** no simple
  rule comes within 0.3 minutes and 1 point of it. Germany is judged the same way, for itself.
- `borrowed` is the same search without measured delays. If it does as well as `strategy` (0.3 minutes and 1 point), the measured curves aren't worth
  their upkeep, and we ship `borrowed`.
- "95 % sure" may be shown if it is true for 93 % or more of the sealed trips.
- Also reported, whatever they say: every traveller, each country, Switzerland before and from 13 December, the worst tenth, trips without a change, and Switzerland with cancellations known 2
  hours before, because much of the Swiss gain comes from not trusting a line in trouble before anybody says so.
- Sealed questions: seed 3; 60 a day in Switzerland (1 to 22 December; the 23rd only gives the morning after), 100 in Germany (1 to 29 November
  without the 11th).

## Frozen for good on 24 December 2026, 22:43, before opening a sealed day

The program is the one of the commit that adds this section. The try-out days once more with the corrections (seed 2), trips with a change,
minutes later than the timetable and share at most 5 minutes late:

| | `foresight` | `today` | `live` | `roomy` (0.25) | `wary` | `guess` | `borrowed` | `strategy` | "95 %" was true |
|---|---|---|---|---|---|---|---|---|---|
| Switzerland, 557 trips | 3.0, 85 % | 17.3, 61 % | 12.0, 70 % | 12.2, 70 % | 11.4, 70 % | 10.6, 67 % | 10.6, 67 % | **6.9, 75 %** | 96.7 % (named for 98 % of the trips) |
| Germany, 497 trips | 21.1, 50 % | 43.3, 34 % | 38.6, 37 % | 40.7, 37 % | 38.6, 37 % | 36.1, 37 % | 36.1, 37 % | **30.0, 44 %** | 94.6 % (94 %) |

These rules replace the ones above:

- **The rival is whichever simple rule turns out best on the sealed days**, for minutes and for punctuality apart: of `today`, `today_wary`, `naive`, `live`,
  `buffer`, `roomy`, `wary`, `guess`. That is harder than one chosen before.
- **Alive** if `strategy` loses at least 2 minutes less than the best of them, or is on time at least 5 points more often than the best of them. Switzerland and Germany are
  judged each for itself. The verdict is on the average; if the interval reaches below 0 it is called unproven.
- `borrowed`: the measured delays are worth their upkeep only if `strategy` beats it by more than 0.3 minutes or 1 point.
- "95 % sure" may be shown if it is true for at least 93 % of the trips it is named for, and it is named for at least 90 %. Where it can't be named, the app must not say it.
- Reported whatever they say: every traveller, the worst tenth, trips without a change, Switzerland before and from 13 December, and Switzerland with cancellations
  known 2 hours before.
- Sealed questions: seed 3; 60 a day in Switzerland (1 to 22 December; the 23rd only gives the morning after), 100 in Germany (1 to 29 November without the 11th).

## Does one have to follow the trip? (rules of 25 December 2026, 3:25, before the run)

`strategy` asks again at every stop and every few minutes. An app that isn't open doesn't. Three travellers in between, with the same search:

| | |
|---|---|
| `once_guess` | gets the best way by the guess at the start, follows it, and asks again only when it doesn't work any more |
| `once` | the same with the learned delays |
| `paper` | gets the whole strategy at the start, with what to take after each missed change, and hears no news on the way; asks again only when the vehicle on the paper is cancelled or nothing on it is left |

They get the questions of the sealed days, which have been read since. Nothing is tried out or changed on them: one run, whatever it says. What there is to
win is the difference between `today` and `strategy`. Judged by the minutes, each country for itself:

- `paper` keeps **three quarters or more**: a good answer at the start is the product, and following the trip an extra.
- `paper` keeps **less than half**: following the trip is the product. Backups shown at the start are there to calm, and must not be sold as more.
- In between: both.
- `once` against `once_guess`: what measured delays are worth to an app that doesn't follow.

**Result** (1,317 Swiss and 2,784 German trips with a change; minutes later than the timetable, share at most 5 minutes late, and how much of what `strategy` wins against `today` is kept):

| | Switzerland | | | Germany | | |
|---|---|---|---|---|---|---|
| `today` | 10.1 | 67.3 % | | 40.0 | 37.8 % | |
| `once_guess` | 7.8 | 71.1 % | 40 % | 34.5 | 39.5 % | 45 % |
| `once` | 7.5 | 75.0 % | 46 % | 33.2 | 40.1 % | 56 % |
| `paper` | 5.5 | 77.1 % | **81 %** (71 to 90) | 31.6 | 43.1 % | **68 %** (59 to 76) |
| `strategy` | 4.4 | 80.5 % | 100 % | 27.7 | 46.2 % | 100 % |

- By the letter of the rule: the answer at the start is the product in Switzerland, in Germany both. But the limit of 75 % lies within both ranges, and later sets of questions say 64 to 90 %
  for Switzerland (seeds 7 to 10), 50 to 86 % for Germany (seeds 7 to 11). All sets together: 80 % (72 to 87) and 66 % (61 to 72). So **in both countries most of it is a good answer at the start**, and
  following the trip adds the rest: more in Germany (the difference is 4 to 23 points). `once` keeps 50 % (39 to 60) and 55 % (51 to 59) over all sets.
- What each part wins: the better plan (and a better new one when it breaks) 2.6 minutes in Switzerland and 6.9 in Germany (`today` to `once`), its backups 2.0 and 1.6 more (`once` to `paper`).
- Measured delays instead of the guess, without following (`once_guess` to `once`): 0.4 minutes in Switzerland (-0.5 to 1.0, so not shown) and 1.3 in Germany (0.3 to 2.4).
- Following the trip adds 1.0 (0.6 to 1.7) and 3.9 minutes (2.8 to 5.0).

## Can the server find the strategy? (rules of 25 December 2026, 3:35, before the run)

`strategy` looks at every vehicle of the country. MOTIS doesn't do that; it answers ordinary searches, several in one request. `net10` and `net30` weigh only
the trips that 10 or 30 ordinary searches find (the first arrival, those that leave after it, from each change the way on if it is missed, and so on), and those found
earlier on the same trip. On the try-out days, new questions (seed 7):

- One of them keeps **nine tenths or more** of what `strategy` wins against `today`: the service can build the strategy from MOTIS' answers.
- Neither does: the service needs a search of its own.

`NET=10,30` switches the two on: they take several times as long as all others together. `QUICK=1` leaves out the simple rules but `guess`, `QUICK=2` also all that are narrowed. A traveller who is left out
(with `EARLY=1` also `asks30`, `asks100` and `plain100`) has "never there" in its column: `score.py` says nothing sensible about it.

**Result (239 Swiss and 498 German trips on the try-out days, program of commit 3e4b00801):** `net10` keeps 78 % of what `strategy` wins in Switzerland and 95 % in Germany, `net30` 78 and 93 %. So
**not good enough in Switzerland**. What is missing are trains that have left by the timetable but are late: a change onto them is impossible on paper, and these searches
don't name it. (We first wrote that no ordinary search does. Wrong: one that starts at the change a quarter of an hour before one gets there does, see the end of the next part.)

## And the answer at the start? (rules of 25 December 2026, 6:53, before the run)

At the start hardly any of those trains is late yet. `paper10` and `paper30` are `paper` among the trips that 10 or 30 ordinary searches find, some of them as if each change were a quarter of an hour too short or took five minutes more. New
questions on the try-out days (seed 8). One of them keeps **nine tenths or more** of what `paper` wins against `today`, in each country: the service can build the
answer at the start from MOTIS' answers. If not, that needs the search of its own too.

**Result (seed 8, thrown out):** `paper10` and `paper30` kept 32 and 14 % in Switzerland, 30 and 43 % in Germany. A review found out why: they waited in Berlin from 22:17 to 5:46 for an
S-Bahn that was still on their short list, instead of asking again. With all trips the list is full and that never happens, so only the narrowed ones paid for it.

**Rules for the repetition (25 December 2026, 7:46, before the run).** `asks` is `paper` that also asks again when the next vehicle on its list leaves in more than 20 minutes and the answer isn't from
this moment. `asks30`, `asks100` and `asks300` do the same among the trips of so many searches. Each search here finds one connection; MOTIS finds about five per request, so
these are about 6, 20 and 60 requests, and it takes several changes in one. New questions on the try-out days (seed 9). One of them keeps nine tenths or more of what `asks` wins against `today`, in each
country: the service can build the answer at the start from MOTIS' answers. If not, it needs a search of its own.

**Result (seed 9, thrown out too):** 67 to 74 % in Switzerland, 77 to 86 % in Germany. The second round of the review found that the searches with changes "too short" let people travel back in
time: who was there at 10:15 took the 10:00 and counted as on time, so the quickest way was to ride trams in circles, and the trains they were made to find were never named. `net10` and `net30` had no such searches.

**Rules for the second repetition (25 December 2026, 9:39, before the run).** Who takes a vehicle that has left by the timetable now counts on it being that late from there on, and `asks` also asks again when
the vehicle is 20 minutes overdue. Three narrowed travellers: `asks30` and `asks100` as before, `plain100` without the searches with changes too short, so only with what MOTIS can do unpatched. For
narrower ranges the days are those of the sealed test (read since; nothing is tuned on them), with new questions (seed 10; 40 a day in Switzerland, 50 in Germany). Of what `asks` wins against `today`, in each country:

- `plain100` keeps nine tenths or more: the answer at the start is built from MOTIS' answers as they are.
- Only `asks30` or `asks100` does: the same, with a patch for the changes that look too short.
- None does: a search of its own is built for the start too. (To follow a trip that is the plan already, see above.)

**Result (seed 10; 879 Swiss trips on 22 days, 1,392 German ones on 28 days, with a change; programs of commits f7775ac19 and 3b3819f03):**

| Minutes later than the timetable | Switzerland | Germany | kept of what `asks` wins, Switzerland | Germany |
|---|---|---|---|---|
| `today` | 11.9 | 41.5 | 0 % | 0 % |
| `plain100` | 7.6 | 34.4 | 66 % (54 to 77) | 64 % (51 to 80) |
| `asks30` | 6.4 | 31.7 | 85 % (75 to 93) | 89 % (81 to 98) |
| `asks100` | 5.4 | 31.6 | 100 % (94 to 105) | 90.4 % (81 to 99) |
| `asks` | 5.4 | 30.5 | | |
| `strategy` | 3.6 | 27.6 | | |

- A hundred ordinary searches **asked this way** don't do, in neither country.
- By the rule a hundred searches with a patch for the changes that look too short do. In Germany that is a coin toss (when whole days are drawn again, 55 % of the draws reach nine tenths; one
  trip that ends the next morning is a third of the difference).

**The review found a better way to ask:** for each change one more ordinary search, from there and as of a quarter of an hour before one arrives. It names the trains that are late by then, and MOTIS can
do it as it is. On the same questions the answer at the start kept 88 % (80 to 96) in Switzerland and 85 % (73 to 99) in Germany, and to follow a trip (seed 7) 30 searches kept 96 % (83 to 114) and
95 % (86 to 105). That was thought of after seeing the results, on questions already used, so it needs new ones.

**Known weakness:** where a line is closed for an evening and its trains are cancelled one by one, `asks` counts on each next one again and rides back and forth (16 November, question 4: 522 minutes late, against
90 for `paper` and `strategy`). The apps must not send anybody back the way they came for a small gain.

**What was to be built, and the rules for the last run (25 December 2026, 18:57, before the run; its result below says otherwise).** The first version was to be built in the transit service, from MOTIS' answers as they are: that needs no
new MOTIS and does no harm, and the weighing, the delay curves and the apps are the same whoever finds the trips. This is a choice by cost, not a result. The run (`EARLY=1`, seed 11, all days of the sealed test, 40 and 50 questions a day)
says what it loses: `early100` of what `asks` wins, `net_early` (30 searches) of what `strategy` wins, against `today`, the lower of the two countries.

- Following keeps less than nine tenths: following waits for a search of its own inside MOTIS.
- The start keeps nine tenths or more: no search of its own is needed. Eight to nine tenths: the first version is built this way, and the search of its own stays on the list. Less: that comes first.
  (Eight tenths was chosen after seeing the review's 88 and 85 %; nine was the rule before.)

**Result (seed 11, Germany, 1,396 trips with a change on 28 days):**

| | Minutes later than the timetable | kept |
|---|---|---|
| `today` | 40.4 | 0 % |
| `early100` | 32.5 | **80.4 %** (68 to 94) of what `asks` wins |
| `asks` | 30.5 | |
| `net_early` | 28.8 | **89 %** (81 to 96) of what `strategy` wins |
| `strategy` | 27.4 | |

These are the numbers of a second run (26 December). A review found that `asks` and the travellers like it lost patience some minutes too early: the 20 minutes counted from when one has to set out for a vehicle, not from when it
leaves. The first run, with the same questions, had 32.8 minutes and 77 % (64 to 91) for `early100`; the rest is the same. The older sets of questions above weren't run again.

So **for the start, ordinary searches reach what the rules ask for in Germany, by a hair; for following a trip they miss it by one point**. When whole days are drawn again, 53 and 45 % of the draws reach the limits. The rules go by the lower of
the two countries, and Switzerland wasn't run: after the first run it couldn't have changed anything, now it could. What the review had found on the questions already used (85 and 95 %) was partly luck.
We decided after the first run, by its numbers, to build **the search of its own inside MOTIS first**, for both. By the rules and the new numbers the start could have been built without it, if Switzerland isn't worse.

One thing was corrected during the run. On 11 December a search went round in circles, and the program stopped by itself: a tram that had come 18 minutes early to
a stop where it waits counted as early from there on, and so arrived before it had left. Now nothing arrives before it leaves. Three days of this run done again (129 questions)
and 112 questions of the sealed test have the same rows as before, for every traveller. The review ran the first ten days of both countries again: all 500 German rows are the same, and in 400 Swiss ones 3 values
differ (two of `today`, one of `plain100`, by 5 to 20 minutes), which moves no share (of the 80 Swiss questions of 12 and 13 December only `today` was compared). So the days already done stay, and so does the verdict.

**What this doesn't show:** that a search of its own is *necessary*. The rules said what we would build, not what is impossible: both ranges reach over the limits (68 to 94 % around eight tenths,
81 to 96 % around nine), and only searches asked in these ways were tried. Building it was a choice: it keeps all of what is won, and answers with one question instead of thirty.

**How big would that be?** What one can still catch and what still arrives in time (`COUNT=1`, 100 questions on one day each, one core on a busy laptop):

| | connections one can catch, median | of them those that arrive in time, median / 90 % / most | their trips, median | time to look at all of the first column, median / 90 % |
|---|---|---|---|---|
| Switzerland, everything | 310,000 | 147,000 / 338,000 / 520,000 | 11,600 | 0.28 / 0.52 s |
| Germany, trains only | 63,000 | 10,000 / 35,000 / 76,000 | 1,300 | 0.03 / 0.06 s |

Too much to hand from MOTIS to another service for each question. Inside MOTIS, which has the timetable in memory, it looks little enough, but the German table has trains only: Germany with its buses and trams, and all of Europe, were never timed.
Measured since, inside MOTIS: [what it costs on all timetables](../../../scripts/data/transit-motis/README.md#the-chances-of-a-trip).

## Does the finished service keep its word? (rules of 25 December 2026, before the first run)

Everything above is about the replay's own search. What the apps show comes from somewhere else: MOTIS' plan, the service's question and answer (`src/strategy/chances.ts`) and the search inside MOTIS
(`GET /v6/chances`). `service/` checks that: `days_to_gtfs.py` makes a timetable of the real days, MOTIS imports it, and `check.ts` asks the service's code for five connections and their chances, then sends
a traveller along each of them through what really happened.

The traveller does what the apps say: takes the connection as long as its changes work out. When one doesn't (missed, or the vehicle is cancelled, known 10 minutes before), or the next vehicle is more than 20 minutes overdue
after that, they ask MOTIS again from where they are, see how late the vehicles are at that moment, as on a departure board, and take what then gets there first. That isn't the same as
what the service's answer assumes (the best by the chances of all vehicles), so they are a little slower. Nobody sees the future. Lines closed all day aren't in the timetable, as in the replay.

Days the delay curves haven't seen: Germany 1 to 29 November (without the 11th), Switzerland 1 to 22 December. Questions as above: random rides' stops, 1 to 6 hours in Germany (trains only), 5 to 150 km in Switzerland,
between 6:00 and 21:00. Two thirds leave at a time, one third has to be there by a time.

- **"95 % sure by"** may be shown without calling it a trial if, for the recommended connections, it is true for 93 % or more in each country and named for 90 % or more of them (the replay's rule).
- **"97 % sure to be in time"**: of the connections said to be 95 % sure or more, 93 % or more are in time, in each country. And over all of them, what was said and what happened differ by at most 5 points on average.
- **"There by … in half of the cases"** is true for 40 to 65 %.
- If one of these fails, the option stays a trial, and the cause is looked for on half of the days (even ones) and checked on the other half.

(The rules were committed at 23:27, eb1fe773e; the first run was at 23:35.)

**First result: no.** Germany, even days (14 days, 420 questions, seed 21): "95 % sure by" was true for 88.5 % of the recommended connections (83.8 to 92.8), and connections said to be 95 % sure or more were
in time in 88.1 % (recommended) and 92.2 % (all). "Half of the cases" was right (53.6 %). Why (even days, the days the delays were learned on, and the replay's own runs of further up, which had all days):

- **The 94.3 % further up belong to somebody who hears the news every three minutes.** With the same promise `paper`, who doesn't, was there in 88.6 to 92.3 % of the cases, `foresight`, who knows everything, in 95.6 to 97.5 %
  (the German runs of seeds 8 to 11).
- **Trouble comes together**, and the search took every vehicle for itself. On seven days in October 14 % of the trains (same kind, same next stop) didn't run where the one before hadn't, 34 % after two, 86 % after six; otherwise 3 %. Of the
  regional trains 11 % are 10 minutes late 45 to 90 minutes after their start, but 30 % where another train had been 10 minutes late.
- Learning good and bad days apart explains little: on the worst eight of 24 days in October 25 % of the long-distance trains were 10 minutes late, on the best eight 19 %.

**What changed:**

1. `learn` also counts what vehicles do after others at the same stop (`Learner::trouble`): after one that came in time, 10 minutes late or more, or didn't run, each also for somebody who had been let down before that;
   and after 1, 2, 3, 4 in a row to the same next stop that didn't run. MOTIS uses that from somebody's first ride on.
2. A review found mistakes, in the search (it counted vehicles that had left before one got there as letdowns, and gave up too early on unlikely cases) and in `check.ts` (the traveller knew before boarding that a train would end early, and
   had to change again after a cancellation). Numbers from before that aren't kept here.
3. What is left has a shape: over all 3890 connections of the even days with a chance (840 questions, seed 21), what MOTIS called 70, 80, 90, 95, 98, 99 and 99.9 % was 67, 76, 85, 90, 93, 95 and 98 %. That is what one gets when delays come together
   and the search takes them for independent: the surer it is, the more its doubt is too small. The service corrects that (`real()` in `chances.ts`): the odds to the power of 0.85, and 25 of 1000 trips go wrong whatever they are. Two numbers, fitted to these connections;
   each half of the days gives nearly the same ones (0.9 and 0.03, 0.85 and 0.025). One factor for all chances fits worse (1.3 points off instead of 0.8).

What didn't help: four levels of lateness instead of two; steps for more than 90 minutes after the start (after 5 hours 49 % of the long-distance trains are 10 minutes late, after 2 hours 31 %, but the chances stayed the same);
following unlikely cases further; a traveller who asks the service again after each miss instead of taking what gets there first (91.0 and 91.3 %).

On the even days all rules hold then for the recommended connections, but that is what it was fitted to. Over all connections, what was said and what happened were 5.3 points apart in Switzerland, more than the 5 allowed: there the service
says too little.

| Even days | Germany, new questions (840, seed 23) | Switzerland (160 on 2 to 8 December, seed 23) |
| --- | --- | --- |
| "95 % sure by" is true, recommended | 96.0 % (93.8 to 98.0) | 97.2 % (96.2 to 99.1) |
| … and named for | 99.1 % | 99.1 % |
| said to be 95 % sure or more, in time: recommended / all | 95.0 % / 96.6 % | 97.6 % / 97.4 % |
| in time over all chances, said / was: recommended | 95.0 / 95.0 % | 95.3 / 96.2 % |
| … all | 81.0 / 81.5 % | 84.4 / 89.7 % |
| "half of the cases" is true | 54.6 % | 63.9 % |

The price: "95 % sure by" is 132 minutes after the planned arrival in the middle in Germany (it was 85 when it wasn't true) and 67 minutes in Switzerland.

**The check (written down and committed before the run):** the odd days, once, with the rules above, the version of this commit and MOTIS built from its patches (sha256 of the program: 2e99a2fc7f72…05b).
A review of this text found two rules that could be read in two ways, and that was put right, after the even days had been seen.

- Germany 1 to 29 November without the 11th: 14 days, 120 questions a day, seed 22. Switzerland 1 to 21 December: 11 days, 40 a day, seed 22. What this check says about the Swiss odd days hasn't been looked at. Of the German ones the total was
  seen once, in the very first run, together with the even ones (24 days; the rules failed); five later runs also had them, and only their even days were read. The replay further up had read all these days, for its own search. Every number that was fitted
  comes from even days.
- All rules, the 5 points too, judge the recommended connections. All connections are reported beside them, because the correction was fitted to all.
- A rule holds if the share itself is 93 % or more. The range (whole days drawn again) is reported, and where it reaches below 93 % the result is called "holds, not proven". The option needn't be called a trial then either, but January's days have
  to say the same before it is on for everybody.
- "Half of the cases" below 40 % is a failure. Above 65 % is reported as missed, but doesn't decide about the trial: the service then promises too little. (Relaxed after the even days, where Switzerland had 63.9 %: its delays are smaller than what MOTIS makes of
  them, 62, 76 and 82 % where it says 50, 70 and 80.)
- A question for which MOTIS had no answer counts as one without a "95 %" time.
- A run that breaks off is started again with the same seed and version, and nothing of it is read before.
- If Germany or Switzerland fails, the option stays a trial. There is no third half of the days: the next try then needs new ones (January).
- Germany is the weaker test: odd days in November have the weather and the building sites of the even ones between them. In Switzerland the delays come from the month before. But it can't show that the correction is
  right: there MOTIS' own chances fit at the top (its 95 % were 94.5 %). It shows whether the promise is safe where the correction isn't needed.
- Two things in `check.ts` are known to count against the service: a vehicle that leaves before its minute is missed by somebody who comes on it (5.7 % of the departures on 2 December in Switzerland), and somebody whose overdue train ends on the way can get
  stuck (one of 4,316 rows).

**Result (26 December 2026): all rules hold in both countries. In Switzerland "95 % sure by" holds, but isn't proven.** These are the numbers of a second run. A review found mistakes in `check.ts` after the first one,
all in the traveller, none in the service: it knew that a late train would come where an app can't, lost an hour when it looked for a way again, stayed where it was after a walk to an overdue train, and percentages that
the apps don't show (`guessed`) counted as named. Days, questions, rules and the correction's two numbers stayed as they were. In Germany "95 % sure by" was true for 94.8 % in the first run and 95.1 % now, in Switzerland
for 94.9 and 94.6 %, where it is now named for 92.9 % instead of 99.7 %: the rest is a guess and shown as one.

| Odd days, seed 22 | asked for | Germany (1,680 questions, 14 days) | Switzerland (440 questions, 11 days) |
| --- | --- | --- | --- |
| "95 % sure by" is true, recommended | 93 % | **95.1 %** (93.8 to 96.4) | **94.6 %** (91.4 to 97.1): not proven |
| … and named for | 90 % | 98.3 % (97.3 to 99.2) | 92.9 % (90.2 to 95.3) |
| said to be 95 % sure or more, in time, recommended | 93 % | 96.1 % (93.5 to 98.0) | 100 % (all 123; too few to tell from 98 %) |
| in time over all chances, said / was, recommended | 5 points | 94.2 / 94.5 % | 95.4 / 100 %: 4.6 points, just within |
| "half of the cases" is true | 40 to 65 % | 55.0 % | 62.0 % |
| All connections: "95 % sure by" is true | – | 95.0 % (92.8 to 96.6) | 96.8 % (95.7 to 97.9) |
| … said to be 95 % sure or more, in time | – | 97.4 % (95.9 to 98.8) | 99.7 % (99.1 to 100) |
| … in time over all chances, said / was | – | 79.8 / 80.8 % | 84.2 / 90.5 %: 6.3 points |

**And with a traveller who knows less?** The one above hears of every delay and cancellation, as soon as it is there. Three others got the same questions ("95 % sure by" is true, recommended trips):

| | Germany | Switzerland |
| --- | --- | --- |
| knows everything (`KNOWS=all`, above) | 95.1 % (93.8 to 96.4) | 94.6 % (91.4 to 97.1) |
| sees what a departure board shows, at the stop they are at (`KNOWS=stop`) | 94.5 % (92.9 to 95.9) | not run |
| has only the app and the train that comes or doesn't (`KNOWS=app`): no live times, as in production | 94.8 % (92.4 to 96.8) | 94.9 % (91.5 to 97.8) |
| knows everything, but lines closed all day were in the plan as if they ran (`FORESEEN=0`) | 94.6 % (93.2 to 96.0) | 94.2 % (90.5 to 97.1) |
| both: only the app, and no closures | 94.3 % (91.9 to 96.1) | 95.3 % (91.9 to 98.2) |

So the promise doesn't hang on news on the way, and hardly on knowing the closures. `stop` and `app` give up on a late train by the same rule, so what a departure board is worth is the difference of those two: nothing that shows here.
Whoever has only the app may wait for five cancelled trains in a row that nobody announces.

- What the rules say to that: the option needn't be called a trial any more, and it stays off for everybody who doesn't switch it on until January's days say the same. We go further and keep calling it one: these days have now been read more than once.
- Germany's 95.1 % is less than the 96.0 % of the even days (the same in both runs), on which the correction was fitted: the odd days are the ones to believe.
- In Switzerland the service says too little about being in time, and whoever goes by it leaves earlier than they would have to. The 5-point rule holds there by 0.4 points, and only because it judges the recommended connections. That was made clear before the
  first run, but after the even days had been seen. Over all connections (6.3 points) Switzerland would have failed it, by being too careful, not by promising too much.
- Part of that comes from our correction, which was fitted to Germany and never says more than 97 %. The rest was there before it: Swiss vehicles are less late than the curves learned in November make them, or trouble
  comes together less often there; which of these two isn't known. Without the correction, though, "95 % sure by" would have been true for only about 92 % of the recommended connections there and 91 % in Germany (looked at after the first run, not asked before).
- One German question and seven Swiss ones ("arrive by") had no chances of being in time that could be shown, and are left out of those rows.
- On trips on which every time that counts was reported (`score.py … seen`) it is 95.1 % in Germany and 95.5 % in Switzerland.
- The price is as before: "95 % sure by" is 131 minutes after the planned arrival in the middle in Germany, 62 in Switzerland.

What it can't show: the traveller and the service see the timetable at the start, not live delays, so the chances of a trip that starts now, with delays known already, aren't checked. In Germany there are only trains, no buses. And outside these two countries
the correction is a precaution, not a measurement: the delays there are borrowed, and the apps say so.

## Data

- Switzerland: [actual data](https://data.opentransportdata.swiss/en/dataset/ist-daten-v2), source: opentransportdata.swiss
  ([terms of use](https://opentransportdata.swiss/en/terms-of-use/)). The portal keeps the
  last 50 days. Older months are only in an archive whose `robots.txt` forbids scripts, so we don't fetch those.
- Germany: [Deutsche Bahn Data](https://huggingface.co/datasets/piebro/deutsche-bahn-data) by Piet Brömmel, from Deutsche Bahn's timetable API,
  CC BY 4.0. Trains only.

Both are turned into the same small files, one per day, by `data/`. They aren't in the repository.

## Run it

```bash
rust() { docker run --rm -v "$PWD":/w -w /w rust:1-slim-bookworm "$@"; }     # in this folder; no CI job runs the tests
rust cargo test --release && rust cargo build --release

data/swiss_days.sh <days>                                     # what the portal still has, 10 s between two days
python data/german_month.py <data-YYYY-MM.parquet> <days>/<YYYY-MM>    # needs duckdb; a folder per month: a file also has the end of the day before

r=target/release/transit-replay                               # needs zstd; about 1.3 GB of memory a Swiss day
$r learn  <model> <ch|de> <folder with GTFS stops and transfers|-> <days…>
$r replay <model> <ch|de> <GTFS|-> <questions a day> <seed> <days…>  > rows.tsv   # the last day only gives the morning after
python3 score.py rows.tsv [<first day> <last day>]            # RIVAL=roomy1 compares with that one instead of guess
```

The counts of `learn` also say how often a change fails. The transit service uses that table for its warnings
([Missed changes](../../../docs/data-sources/transit.md#missed-changes)):

```bash
python3 change_risk.py ch=<model>[,<model of later days>…] de=<model>[,…] > ../src/change-risk.json   # then `pnpm fix`
python3 delay_curves.py ch=<model> de=<model> > ../src/strategy/delay-curves.json   # the curves of the transit service
python3 change_risk.py --compare ch=<model> ch=<model of later days>        # how well one month foretells the next
python3 change_risk.py --pairs ch=<model> <later days…>                     # against vehicles that really met there
```

`ONLY=21,36` replays single questions, `LAPS=1` tells the trips, `LAPS=2` each decision, `NOTICE=120` announces cancellations 2 hours
before, `COUNT=1` counts what one search looks at. Trace a few trips before believing an average: that found most mistakes here. The runs above were made on GitHub's
runners: 80 Swiss questions take about 10 minutes there, 100 German ones 2.
