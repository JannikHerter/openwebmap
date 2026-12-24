# 0024 — Questions are translated into a query, and only stored facts answer it

Status: proposed (2026-12-24)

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
  - *Only with a yes*, asked for when it is needed the first time. Addresses with a house number, phone numbers, e-mail
    addresses and links stay here: the model gets "[address 1]". "My mother" is found on the device.
  - *A hard limit per day* (`model/budget.ts`): the most a request can cost is booked before it is sent, and
    the sum survives a restart. A share per visitor on top. When it is used up, the word lists go on alone.
  - No key, no model: `ANTHROPIC_API_KEY` is only on the server.
- **The engine answers with checks** (`apps/ask/src/engine.ts`): for every wish *yes*, *no* or *unknown*, with
  the source, its words, its address and the date. "Fits" means every wish is a *yes*. If nothing fits, the app says so
  and shows what comes closest, with what is missing or unknown.
  - OSM and the website disagree: *unknown*, and both are shown.
  - What no source says, but usually follows, is shown as *probably*, with the reason: a snack bar's kitchen while it is
    open, a playground without hours, a playground that nobody names a price for. There are only these three.
  - A sentence with a "no" in it is never a *yes*, and a dish missing from the menu we read is *unknown*, not *no*.
  - Gluten-free and halal from a website are never a *yes*: "the website says so, please ask there".
  - Hours and prices older than 90 days don't count.
- **Facts come from the places' own websites**, read slowly and with every "no" respected, by rules that keep the
  sentence they read ([website-facts.md](../data-sources/website-facts.md)).
- **Off by default.** The service has a compose profile of its own (`ask`). Without it the app shows no sign of it.

## Consequences
- Every reason on screen can be checked with one tap on its source. All 98 website proofs that the test questions
  show were read once: every one stands on its page, one stretches it (a step-free parking space and seats, shown as "wheelchair
  access"). The round before had found ten misread ones, now fixed.
- What nobody wrote down stays *unknown*. "Quiet" is on 5 % of the sites, a changing table on almost none. More facts have
  to come from people or from other data, not from better reading.
- The word lists alone understand 33 of the 55 questions they were built with, but only 17 of 80 written by somebody
  who didn't know them. With other words they say that they don't understand, wrongly sure once in 80.
- Questions can hint at health or religion ("halal", "wheelchair"). So: consent, no logs, no copies on disk, and a
  section in the privacy policy before the model is switched on
  ([law](../research/2026-12-website-facts-law.md)).
- One more service (Node and one SQLite file) and one more thing to keep fresh: the crawl.
