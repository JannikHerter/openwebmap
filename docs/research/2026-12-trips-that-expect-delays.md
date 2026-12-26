# Trips that expect delays (December 2026)

Question: should OpenWebMap answer with a strategy ("take the 9:04, not the 9:12; if you miss Hanover, the 10:31 still gets you there at 13:20; 95 % sure
by 13:50") instead of one connection? Tested by sending travellers through real days: [apps/transit/replay](../../apps/transit/replay/README.md) has
the rules, written before the results, the data and the code.

**Yes.** On days nobody had looked at before, for trips with a change, against the best simple rule:

| | Minutes later than the timetable | At most 5 minutes late |
|---|---|---|
| Switzerland, all public transport, 22 days | 7.1 → **4.4** | 73.8 % → **80.5 %** |
| Germany, trains, 28 days | 32.5 → **27.7** | 42.1 % → **46.2 %** |

"95 % sure by" was true 97.6 and 94.3 % of the time.

This assumes that a line on which nothing runs all day is known to be closed in the morning. A review asked what happens if nobody knows: the strategy then wins 2.6 and 5.2 minutes instead of 2.7 and 4.8.

Not compared: what the service recommends since #800. That weighs missed changes too, but once, at the start. The nearest thing we sent travelling, the best way by the guess, asked for
once, loses 7.8 and 34.5 minutes.

## What it means for the product

- **Planning with chances wins even with guessed delays, and more with measured ones.** The best way without any measurement loses 10.1 minutes in Switzerland and 35.3 in
  Germany. The search with the guess the transit service has now (`lateChance`) loses 7.1 and 32.5, with measured delays 4.4 and 27.7. Measured in these two countries only.
- **A cancelled train is news about the next one of its line**, but where a line is closed all day people know it from the notices. An app that
  misses those notices strands its users: in the replay one waited twelve hours in Solothurn.
- On four of five trips the strategy arrives at the same time as somebody who always takes what arrives first by the usual delays. A backup is worth showing only where it changes something.
- **Most of it is a good answer at the start, with its backups.** Without any news on the way it keeps 80 % (72 to 87) of what the followed strategy wins against today's way of travelling in
  Switzerland and 66 % (61 to 72) in Germany. A better plan without its backups keeps 50 and 55 %. Following the trip comes second, and is worth more in Germany.
- **It depends on how one asks MOTIS.** A strategy among what ordinary searches find misses the trains that have left by the timetable but are late: 100 searches keep about two thirds of the gain of the answer at
  the start. One more search per change, from there and as of a quarter of an hour before one arrives, names many of them: with new questions that kept 80 % (68 to 94) in Germany, and to follow a trip 30 searches
  kept 89 % (81 to 96). We had asked for 80 and 90 % (the 80 after a first look at the idea), and ran only Germany. A first run said 77 %, because its travellers lost patience some minutes too early.
  So for the start ordinary searches just do in Germany, for following they just don't. We built a search of its own that looks at all trips for both: a choice, not a proof that nothing else would do.
- "95 % sure" can't be named for 1 % (Switzerland) and 6 % (Germany) of the trips. Then it must not be shown.

## What nearly fooled us

- A better idea tried on the questions that had led to it: 85 and 95 % there, 80 and 89 % with new ones.
- Rivals that were made badly: the first result was "31 minutes better", against a traveller who ran after every small gain.
- Trains cancelled on a part of their way that counted as cancelled altogether, and works on the line that nobody was told about: together they made 3.7 minutes look like 8.
- The textbook rule "leaves later, arrives earlier, so the other one can go" is wrong when the later train may not run.

## Data

Swiss actual data ([opentransportdata.swiss](https://opentransportdata.swiss/en/terms-of-use/), the last 50 days) and Deutsche Bahn's timetable API as collected by Piet Brömmel (CC BY 4.0). An archive of all German live
feeds (mirror.traines.eu) and the Swiss archive forbid scripts in their `robots.txt`; we use neither.
