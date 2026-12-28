# Questions to measure "ask the map"

`questions.json`: 55 questions about Ulm/Neu-Ulm, each with a gold query (`packages/shared/src/ask.ts`)
and checked answers. Written without looking at `apps/ask/src`.

**This is a development set, no proof.** The word lists, the facts' rules and the engine were improved with these
questions in sight, so the numbers below say what broke or got better, not how well a stranger's question is
answered. For that there are blind sets, written by others and kept out of the repository (`parse.ts --ids`): of
80, 100 and 140 such questions the word lists read 19, 16 and 2 right, 1, 0 and 1 wrong, and hand back the rest.

**Reference:** Tuesday 2027-01-12 15:00 Europe/Berlin, the Minster [9.9916, 48.3984], radius 3 km.

**How it was made:** the questions first, then the answers, searched in the raw OSM, Overture and
website texts of December 2026. A script checked every piece of evidence: the tag has that value,
the quote is on that page word for word, the place is open (or closed) then by its OSM hours, the
other place is that close. Twenty entries were drawn at random (18 different ones) and read against
the raw data.

| | |
|---|---|
| Language | German 29, English 14, French 4, Dutch 3, Turkish 2, Italian 2, Spanish 1 |
| Topic | eating 13, keyword 5, family 4, shops 4, sport 3, outdoors 3, accessibility 2, sights 2, route 2, work 1, dogs 1, rainy day 1, two things close together 1 |
| Special | outings with several stops 3, follow-ups 3, no good answer 4, unrelated 3 |

**Fields**

- `query`: the smallest faithful reading; `null` for unrelated questions. `alternatives` are as good.
  More values in `find` than the gold has are fine. `modelNeeded` is a guess.
- `answers.good` / `bad`: places with evidence (for a website its address, not its words: those aren't ours to
  publish). `complete: false` means there are more good ones, so
  a place that is in no list is not an error. `total` is the size of the whole set, where known.
- `answers.unsure`: may fit, not proven. Count it neither way.
- `answers.none`: nothing fits, the right behaviour is to say so.
- `answers.stops`: for outings, one such object per stop.
- Good places can have another main tag than the gold's `find` (a bar that serves Kässpätzle). `note`
  says so. Missing such a place is a gap of the tags, not of the query.

**Measured** (2026-12-26, Ulm; the first row 2026-12-24). "Stops": an outing counts once per stop. Only what
lies within the 3 km counts: what the app shows apart as further away doesn't.

| | Right place first | Right place in the top ten | Good places found | Known-wrong shown |
|---|---|---|---|---|
| Today's search (name search and categories, 48 questions) | 2 | 4 | 8 % | 2 |
| Word lists alone (54 stops) | 31 | 37 | 58 % | 3 |
| The gold queries: the engine and the facts alone (54 stops) | 45 | 48 | 76 % | 4 |

**Language models** (2026-12-28, one run with `model.ts`, all 375 questions for $2.79). The blind sets' 320 questions, read as the
service does it: word lists first, a model for what they hand back.

| | Right | Wrong | Handed back | Known set: right place first / in the top ten (54 stops) | A question costs | Median time |
|---|---|---|---|---|---|---|
| Word lists alone | 37 (12 %) | 2 | 281 | 31 / 37 | nothing | |
| Haiku 5.5 | 170 (53 %) | 133 | 17 | 37 / 43 | $0.0002 | 1.8 s |
| Sonnet 5.6 | 266 (83 %) | 50 | 4 | 40 / 49 | $0.0028 | 1.7 s |
| Opus 5.6 | 255 (80 %) | 58 | 7 | 37 / 46 | $0.0045 | 2.2 s |

- The first version answers one kind of place at a time (`ASK_OUTINGS` unset). With Sonnet: 243 right, 38 wrong, 4 handed back, and
  of 35 it says "not yet": all of them outings, day trips or follow-ups to another kind of place.
- With Sonnet alone it is the same 266: the word lists add answers without consent and without cost, but no right ones.
- "Wrong" is strict (`same.ts`). 12 of Sonnet's 50 only say of a wish that it wasn't understood, 3 drop one silently. Haiku's 133: 35 and 4.
- The cost is that of a busy hour. The instructions are cached for 5 minutes: a question that comes alone costs about
  $0.024 with Sonnet.
- The blind questions were written by models too, not by visitors, and one run says nothing about the spread.

The gold queries lose one stop since a diet and a dish need one proof: OSM says of four kebab shops that they have halal
food, but nothing says it of the döner. They come under "closest", with that tag.

Read alone (`parse.ts`), the word lists have 31 of the 55 right and hand back 20. The other 4 differ from the gold query in the hour
of a vague word ("this evening", "a café after lunch") or take a playground beside the beer garden for one of its own.

A reading counts as right (`same.ts`) only if every required wish is the same: also how near something else has to be, and
when that has to be open, the exact place, and no other food. More kinds of place than the gold has, and a wish marked "if possible", don't count.

**The scripts**

- `run.ts`: the answers, with the gold queries, the word lists or recorded readings.
- `parse.ts`: only the reading, also on a set that you must not look at (`--ids`).
- `places.ts`: questions about other towns, each against the store of its own (`<questions.json> <places.tsv> <stores dir>`):
  how many a perfect or a recorded reading answers from the map alone. Prints counts only.
- `scale.ts`: how many places a question looks at in a big region, and the CPU time of that.
- `proofs.ts`: every website proof the questions show, for a person to read.
- `model.ts`: asks real models once and records what they said. Costs money, has a hard limit.

**What I'm unsure of**

- "Under 15 €" with a dish named is judged by that dish's price. Some menus are from 2022 to 2024.
- "Quiet", "view" and "works for laptops" rest on what the places say about themselves.
- "Near" (200 to 300 m) and "on the way" (about 300 m off the car route) are my thresholds.
- OSM and the website disagree about the hours of some places (Billbar, Café Deins und Meins,
  Hôi An). The answers here hold with both.
- Good for a rainy day with children: only partly provable, `indoor` is hardly ever tagged.
