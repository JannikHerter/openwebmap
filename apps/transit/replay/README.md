# Replay: would backup plans have helped?

Sends travellers through days that really happened, once per way of planning, and counts the minutes. It decides whether
OpenWebMap should answer with a strategy ("take the 9:04, if you miss Hanover the 10:31 still works") instead of one
connection. Research code: nothing here runs on the server or in an app.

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
| `today` | follows today's answer, looks for a new one when it no longer works |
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

## Data

- Switzerland: [actual data](https://data.opentransportdata.swiss/en/dataset/ist-daten-v2), source: opentransportdata.swiss. The portal keeps the
  last 50 days. Older months are only in an archive whose `robots.txt` forbids scripts, so we don't fetch those.
- Germany: [Deutsche Bahn Data](https://huggingface.co/datasets/piebro/deutsche-bahn-data) by Piet Brömmel, from Deutsche Bahn's timetable API,
  CC BY 4.0. Trains only.

Both are turned into the same small files, one per day, by `data/`. They aren't in the repository.
