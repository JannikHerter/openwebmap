# 0032 — Questions are translated into a query, and only stored facts answer it

Status: accepted (2026-12-28), off by default

## Context
People ask a map for wishes: "vegan, under €15, open on Sunday", "a playground near a café with a changing
table, on the way to my mother". Today's search finds names, categories and a few filters. On 52 checked
questions about Ulm it has a right place among its first ten for 4 of 48, and answers 44 with nothing
([eval](../../apps/ask/eval/README.md)).

Two things are missing: understanding the sentence, and the facts. OSM has hours, kinds and some tags, but hardly
ever a dish, a price or a quiet corner. The places' own websites have them.

One rule stands above the rest: **never invent.** A wrong "yes, gluten-free" is worse than no answer.

Options looked at:
1. **A language model that answers**, with search results or websites in its prompt. The best sentences, and nobody can
   check them. A website could give it instructions. Every question costs money and leaves our server.
2. **Embeddings of places and questions**: finds what sounds alike, but "sounds like open on Sunday" isn't open on Sunday.
3. **Translate the question into a query, and let our own code answer that from facts with a source**
   (chosen).

## Decision
- **The query is the contract** (`packages/shared/src/ask.ts`): stops with kinds, dishes, traits, a price, a
  time and what must be nearby, where to look, and `notUnderstood` for the rest. The app shows it as chips, so
  people see how they were understood and can take a wish away.
- **Word lists read first** (`apps/ask/src/parse`): seven languages, no network, no cost. They only count as
  sure when every word of the question is used. A guess would be a wrong answer that looks right.
- **A Claude model only for what is left**, behind an interface (`QuestionModel`) that a small model of our own could
  take over. It returns the same query, checked again by our code. It never sees a place, a position or a
  website, and nothing it writes is shown as a fact.
  - *Only with a yes*, asked for when it is needed the first time. Addresses with a house number, coordinates, phone numbers,
    e-mail addresses and links stay here: the model gets "[address 1]". "My mother" is found on the device.
    Of the question before it gets only what was understood, without names, and the app shows that before it asks for the yes.
  - *The reply's form has 24 optional fields at most, and they come last* (`model/prompt.ts`): Claude 5.5 and earlier refuse
    more, and can skip an optional field that stands before a required one. Tried with real
    requests on 2026-12-28: of 1,125 replies 28 were no query, none was refused for the form.
  - *A hard limit per day* (`model/budget.ts`): the most a request can cost is booked before it is sent, and
    the sum survives a restart. Of requests and of the dollars, each visitor has a share. When it is used up, the word lists go on alone.
  - *Claude Sonnet 5.6, at most $5 a day* (2026-12-28): of 320 blind questions it read 266 right, Opus 5.6 255, Haiku 5.5 170 and
    the word lists 37 ([eval](../../apps/ask/eval/README.md)). So the word lists aren't grown any further. They stay for those who don't want
    the model, and may shrink.
  - No key, no model: `ANTHROPIC_API_KEY` is only on the server.
- **The engine answers with checks** (`apps/ask/src/engine.ts`): for every wish *yes*, *no* or *unknown*, with
  the source, its words, its address and the date. "Fits" means every wish is a *yes*. If nothing fits, the app says so
  and shows what comes closest, with what is missing or unknown.
  - OSM and the website disagree: *unknown*, and both are shown.
  - What no source says, but usually follows, is shown as *probably*, with the reason: a snack bar's kitchen while it is
    open, a playground without hours, a playground that nobody names a price for, a shop that nobody names a
    chain for, and a park with no big road or railway on the map near it, nor near any point of its edge (`traffic-noise.ts`). A car park, a bench or a viewpoint without hours counts like the playground. There are only these, and
    "17:00+": that says when a place opens, but not when it closes (after two hours it is *unknown*).
  - "Within 300 m" and the map in view are limits. What fits further away is shown in a group of its own.
  - Nothing on the map close by is shown as "none on the map", and is *unknown* at the edge of the area we have.
  - A sentence with a "no" in it is never a *yes*, and a dish missing from the menu we read is *unknown*, not *no*.
  - "Veganer Döner", "vegan breakfast": one line of the menu or one sentence has to say both, for vegan, vegetarian,
    gluten-free and halal alike. With two diets and a price it is still one line that has to be all of it. "Breakfast, and vegan
    dishes" are two wishes, each with its own proof (`ofMeal` in the query).
  - Gluten-free and halal from a website are never a *yes*: "the website says so, please ask there".
  - Hours and prices older than 90 days don't count.
  - What something is follows from all its tags, not from one: a river isn't a lake, an outdoor pool in January isn't
    a pool, a "Bäckerei Staib am Markt" is one of the Staibs (`places.ts`). Beside a lake means beside its shore.
- **The first version answers one kind of place at a time** (`onePlace` in `model/reader.ts`): no day trips, no outings with several
  stops, and a follow-up changes the search before but doesn't go on to another kind of place. The app says so, and offers to ask
  it as a new question. All of it is built and tested (the points below) and one setting away (`ASK_OUTINGS=1`): simple questions first, to learn from.
- **"An hour by train at most" is an area, not a list of trips.** The device asks our own router (an isochrone) or the
  transit service (`/api/transit/v1/reach`: the stops one gets to, and how far one can walk from each) and sends only that shape
  along. The day out itself (the way there, the hours that day, the last way back) is put together on the device from
  two plans, like an Outing (ADR 0019).
- **"Something closer" and "cheaper"** compare with the first place of the answer before; the app fills in the number,
  the query only says which, and which places were compared so far, so none of them is the answer again. If the price of that place
  isn't known, the app says so and nothing fits.
- **One request has one budget of work** (`Lookups` in `engine.ts`): however many stops, routes and neighbours it asks
  for, places read and distances measured are counted together, the nearest places first. What is left when it is used up is
  *unknown*. Everybody waits for one thread: made-up requests took 40 seconds of it before, the worst we found now takes 3.
- **Something big is more than its middle.** A park, a wood or a car park has points along its edge, so "a park near a café"
  and "a café near a park" are the same distance. Where the nearest one is just out of reach, the answer is *unknown*, not *no*.
- **A price keeps its money.** "Under €15" is only held against prices in euros: nobody converts a Czech ticket.
  "kr" means the kroner of the country asked about. A menu that names another country's money is left out, and what counts
  as a main dish's or a coffee's price is only tried with euros, francs and pounds: menus in crowns, złoty or forints aren't
  read yet, so what a dish costs there is *unknown*.
- **A place counts only if it has the name that was asked for.** The search always finds something: for a word we misread
  as a name, a shop called like it. What every town has ("the station", "the old town") has to be near the map in view, what is far
  away has to be a town or well known, and a town may have its name in another language. Of several with the name the
  search's first hit counts if it is a town, a region or a sight. Of what many towns have (a street, a square, a village)
  it is the one in view: the Münsterplatz here, not its namesake in Bern. A town in the region whose name only goes on
  ("Naumburg (Saale)") beats a village far away that is called just that, and so does a quarter of the town in view (the
  Neustadt in Dresden). A river is no place to be near, the search only
  knows one point of it. Else the app asks which place is meant (`pick` in `apps/web/src/ask/ownWords.ts`).
- **What "not", "or" and "ideally" are about is read strictly.** "Not Aldi or Rewe" means neither, "ideally" ends at the
  comma, and where a sentence can mean two things ("no music and dogs") the words are handed back. The same goes for two
  sorts of food in one wish ("an Italian or a burger", "dinner and a bar"), and for two dishes ("schnitzel with fries"): a query
  asks for any of its dishes, so only an "or" joins them. "And then the cinema" adds a stop, and a bar "after the cinema at
  eight" has to be open an hour later at least. A word that only looks like ours without its dots is another word: "Küchen"
  (kitchens) aren't "Kuchen" (cake).
- **A meal is a time, and a night belongs to the day it begins on.** "Restaurant for lunch" is open at half past twelve,
  dinner at seven, today if nobody names a day, and the panel shows it. "Fr 18:00-02:00; Sa …" goes on until two on Saturday
  morning: the library we read hours with ends it at midnight, because Saturday has a rule of its own (`nightsOf` in `time.ts`).
- **Facts come from the places' own websites**, read slowly and with every "no" respected, by rules that keep the
  sentence they read ([website-facts.md](../data-sources/website-facts.md)).
- **What is typed goes to our own search first**, as every search does: Ask is offered in the same box. So the gateway's
  error log mustn't name requests (#1128 has to be live before Ask is switched on). The question and its places stay in
  the tab's history on the device, never in the address.
- **A day out is promised for one place only.** The list is what the timetable reaches. The way there, whether it is as short
  as asked, and the way back are checked for the place one chooses, and the plan says what isn't so.
- **Off by default.** The service has a compose profile of its own (`ask`). Without it the app shows no sign of it.

## Consequences
- Every reason on screen can be checked with one tap on its source. On 2026-12-24 all 98 website proofs that the test questions
  showed then were read one by one (by an AI agent): every one stands on its page and says what we say it does. Earlier rounds had found
  eleven misread ones, now fixed.
- What nobody wrote down stays *unknown*. "Quiet" is on 5 % of the sites, a changing table on almost none. More facts have
  to come from people or from other data, not from better reading.
- The word lists alone understand 31 of the 55 questions they were built with (4 more differ from
  the gold query, in the hour of a vague word or a playground beside the place), but only 19 of 80 written by somebody
  who didn't know them. With other words they say that they don't understand, wrongly sure once in 80.
- **A small open model on our own server is not good enough yet** (tried 2026-12-24 on GitHub's runners, 4 cores). Qwen 3.5 4B
  read 45 of 140 blind questions right, 85 wrong and only 10 not at all, at a median of 14.5 s. Taken only where it agrees with
  what the word lists understood, it is right 17 times and wrong 14 times. Gemma 4 E4B is worse (33 right, 76 wrong) and
  slower (median 42 s). A wrong reading that looks sure is the one thing we
  don't want, so `model/local.ts` is used by the evals only. A better model needs no other code.
- Questions can hint at health or religion ("halal", "wheelchair"). So: consent, no logs, no copies on disk, and a
  section in the privacy policy before the model is switched on
  ([law](../research/2026-12-website-facts-law.md)).
- One more service (Node and one SQLite file) and one more thing to keep fresh: the crawl.
