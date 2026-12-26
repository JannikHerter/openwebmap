# How right are our answers?

`apps/truth` asks OpenWebMap questions whose answer somebody measured, and says how often and why we are
wrong. It answers two things: which mistake to fix next, and whether a new engine may replace the
old one.

```bash
# driving times in the Netherlands (two files of NDW, 13 MB, CC0; not more often than every 5 minutes)
curl -O https://opendata.ndw.nu/reistijden_configuratie_meetlocaties.xml.gz
curl -O https://opendata.ndw.nu/reistijden_meetgegevens.xml.gz
node apps/truth/src/main.ts drive --stretches reistijden_configuratie_meetlocaties.xml.gz \
  --times reistijden_meetgegevens.xml.gz --engine today=http://localhost:8002 --out checks.ndjson
node apps/truth/src/main.ts report checks.ndjson --html scoreboard.html
```

Ask a Valhalla of your own, never the server: `--n 1000` (the default) are 1,000 checks per way of measuring,
and a request each, two at a time. Stretches without a check are asked too; the table at the end counts them.
A second `--engine new=http://localhost:8003` asks the same questions of both. The first one named is the
old one. Few cameras see enough cars in one minute: without the files of several minutes
(more `--times`) they stay under the 60 checks a comparison needs. `--by loop,car-data` leaves them out.

## One check

A question, our answers, what was true, a verdict: `Check` in `src/check.ts`, one JSON line each. Other
kinds of answers (departures, search) use the same lines, so `report` takes several files.

- **The truth has a range.** Every measurement is wrong in its own way (below). An answer is `off` when it is more
  than 20 % and 15 s outside that range, `unclear` when it is only wrong if the measurement were
  exact, and `ok` otherwise.
- **Never graded with our own input.** A stretch one of the engines knows gets no check: with live traffic (`#live`) every
  stretch but the cameras', with speeds learned from NDW's measurements (`#learned`) every one that isn't wholly inside the area they
  were kept from (`--held-back`, the GeoJSON polygon the training used). Say `#learned` when you name such an engine, the tool can't see it. The training must leave out the
  camera stretches (`GRT03_MORO`) everywhere: they are the one independent check of learned speeds, and the tool can't see that either.
  Checks from elsewhere say it with `truth.heldOut`; the report drops those that are false.
- **Too slow is no answer.** After a timeout an engine gets the same question once more. If the new one fails again, that counts as a mistake, or it
  could win on the easy roads alone. If the old one does, the question isn't compared (a busy machine looks the same). The report says how many there were.
- **Causes, not cases** (`src/causes.ts`). The report looks for the fact, or pair of facts, whose common error
  explains most of the total error, takes it out and looks again. "Primary roads: 35 % too long" is a
  thing to fix, 71 wrong stretches are not. So far for driving times only. The facts are the first engine's map's.
- **New against old** (`compare` in `src/score.ts`). Both get the same questions, and no answer counts as a
  mistake. The new one may replace the old one only if *every* group (country, truth, road class, limit) is
  shown to be better or about as good: with 95 % certainty at most 2 points further outside the truth's range and at
  most 5 more wrong answers in 100. An average would hide the group that lost, and "no difference found" may only
  mean that too few were asked: that is `not decided`. Groups under 60 checks are judged together, but each can
  still say no when its loss is large (about 10 points at 50 checks, 40 to 50 at 10). Smaller ones only show in the
  console's list of losses. More certainty needs more places (`--n`): the same stretch in two runs counts once.

## Driving times: what NDW measures

NDW, the Dutch road authorities' data platform, publishes the travel time of 67,000 stretches every minute.

| `truth.source` | How | How far it can be wrong |
|---|---|---|
| `ndw-camera` | number plates read at both ends (333 stretches in Rotterdam) | the best, but a car that parks on the way spoils the mean: the standard deviation widens the range |
| `ndw-loop` | speeds at loops in the road, added up over the stretch (motorways) | good on motorways |
| `ndw-car-data` | positions of cars and phones | 9 % too fast against the cameras in the median, a tenth of the stretches 31 %: it misses part of the waiting at lights. Against loops on motorways 4 % too fast |

Live routing uses the car data (`ndw-traveltime`) and loop speeds (`ndw-speed`), so an engine with live
traffic is judged by the cameras only. Without live traffic and learned speeds all three are held out.

Not a truth: Hamburg's traffic flow. It has four classes, and the km/h are our parser's.

**What a stretch isn't:** a trip. The measured roads are mostly the larger ones, and nobody turns off on
the way. A trip through side streets can be wrong for reasons these checks don't see.

## Results of 24 December 2026

A quiet morning before Christmas, no rush hour. Without live traffic:

| Dutch roads | Limit | Our time, median | Stretches | Judged by |
|---|---|---|---|---|
| Primary | 80 | 38 % too long | 334 | car data |
| Secondary | 80 | 54 % too long | 67 | car data |
| Primary | 50 | 17 % too long | 110 | car data, itself 9 % too fast in town |
| Secondary | 50 | 27 % too long | 148 | car data, itself 9 % too fast in town |
| Motorway | 100 | 4 % too long | 2,328 | loops |

The cause: Valhalla's graph takes the average speed of the road class and ignores a tagged
limit, so an 80 road and a 50 road of one class get the same speed. The fix, a patch of
the graph build (`speed-limits.patch`), has a pull request of its own.

**Is a disagreement really our mistake?** 100 of the 227 large ones among 1,000 random stretches were judged one by one, twice. The first
judge found 78 ours, 21 unclear and one false alarm; a stricter second one, who didn't know the first's
verdicts, 49, 32 and 19.

**Departures in Switzerland** (23 December, 2,000 departures against the record of what ran, opentransportdata.swiss): 61
disagreements, none shown to be ours. Most are lines the record never has. A plain "is it in the record?" check
is therefore not built.
