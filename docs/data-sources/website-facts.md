# Facts from places' own websites

What "Ask the map" ([ADR 0024](../decisions/0024-ask-the-map.md)) knows beyond OSM: opening and kitchen hours, dishes with
prices, and traits like "dogs welcome", each with the page, its words and the day we read it. So far only Ulm and
Neu-Ulm (box 9.90,48.34,10.07,48.45), in a research database that isn't published.

The law behind the rules here: [research/2026-12-website-facts-law.md](../research/2026-12-website-facts-law.md).

## What is there
Measured in December 2026, 717 named places to eat in OSM, 364 of them with a website, 169 more places from Overture. Of 307 of
their sites that could be read:

| Fact | Sites that have it |
|---|---|
| Opening hours in the text | 57–66 % |
| ... in schema.org | 14 % |
| Menu with prices | 38–41 % |
| Something vegan | 34 % |
| Terrace or garden | 23 % |
| Wheelchair access | 12 % |
| Kitchen hours | 7 % |
| "Quiet" | 5 % |
| Changing table | almost none |

Hours are the trap: of 100 places with hours in OSM **and** on their website, only 45 agree within two hours a week. That's
why a contradiction is shown as "unknown" instead of picking one.

## Reading politely (`apps/ask/src/crawl`)
- **Which sites:** only the address a place has in OSM or Overture. No platforms (Lieferando, Tripadvisor, Facebook …).
- **Every no counts:** robots.txt for our name and for `*`, a ban of known AI bots, TDMRep, `noai`/`noindex`/`nosnippet` metas and
  headers, and a sentence against text mining in the imprint or terms. A page that forbids snippets gives facts but no
  quote. 7 % of the sites say no.
- **Slowly:** one request at a time, 5 s apart on one host (or what `Crawl-delay` asks) and 1 s on one server, at
  most 6 pages of a site. Public addresses only: a site can't send us into our own network.
- **`ASK_USER_AGENT`** is required and should name a way to contact us and to opt out.
- **The pages' text is deleted** once the facts are read, after 30 days at the latest.

## From text to facts (`apps/ask/src/extract`)
- `match.ts` first asks whether the site is this place's: address, phone, or name and town. On a chain's site only pages that
  name this branch count. A page whose address names another town (`speisekarte-kirchheim.pdf`) never does, and if the map
  links a page for this town (`hotels.example/hotel-ulm`), prices count only from pages that name this branch: they may differ. The towns are those of all addresses in the crawl,
  without the ones that are a word too ("Essen").
- `hours.ts`, `menu.ts`, `traits.ts`, `jsonld.ts` read by rules. A rule needs a phrase that can hardly mean
  something else, and keeps the sentence as the proof (120 characters at most, none if it names a person).
- Two pages with different hours: no hours. A menu whose address says that it is more than 550 days old
  (`/uploads/2023/05/karte.pdf`): no prices.
- Only a table for every week counts. A season ("April bis Oktober"), a rhythm ("jeden 1. Sonntag im Monat"), an exception
  ("täglich außer Montag") or an unclear half of the day ("9 to 5") means no hours: we'd rather know less than say "open" at a
  closed door. "Täglich 10–22 Uhr" and "Dienstag Ruhetag" below it are read together; "Sonntag 12–20 Uhr" below it is unclear,
  and then the whole page gives no hours. What a page keeps elsewhere (a picture,
  a notice about next week) we can't see.
- What is gone, planned or for hotel guests only ("ehemaliger Biergarten", "nur für Hausgäste") is no trait.
- "Vegan" needs the dish's own words. By the heading above it, half of 477 dishes were wrong.
- A sentence with a "no" in it ("Kreditkarten werden nicht akzeptiert", "Rollstuhlgerecht: nein") is never a yes.
- `mentions.ts` finds dishes named without a price. Which words are dishes, the menus we read say. A word that museums
  and shops use at least half as often as restaurants ("nicht", "buchen") is none.
- `model.ts` is the alternative: a language model reads the page, and our code keeps only what stands on it word for word.
  Not in use, not measured yet.

## Trying it out
```bash
apps/ask/scripts/extract-osm.sh <region>.osm.pbf 9.90,48.34,10.07,48.45 osm   # places, and roads for "quiet"
ASK_USER_AGENT="<name/version (contact)>" node apps/ask/scripts/crawl.ts sites.txt crawl.jsonl
node apps/ask/scripts/build-store.ts --roads=osm/roads.geojsonl 9.90,48.34,10.07,48.45 \
  osm/pois.geojsonl overture.jsonl crawl.jsonl data/ask/ask.sqlite
pnpm dev:ask                                        # :8097
OWM_ASK=http://127.0.0.1:8097 pnpm dev:web          # the web app with it
```
Building the database for Ulm takes about 30 s (16,636 places, 9,300 facts, 6,900 dishes). Its files aren't in the
repository: they hold other people's words.

Without websites (`/dev/null` for a source there is none of) it answers from the map alone. That works for any region:
101,733 places of Luxembourg take 7 s and 20 MB. `eval/scale.ts` shows how much work a question is there. A file built by an
older version of the code isn't read: the service says so and stays off until it is built again.

**After a change** to the rules, run the evals ([apps/ask/eval](../../apps/ask/eval/README.md)): the answers may not get worse, and
`proofs.ts` lists every website proof that the questions show. Read them; no test can do that.
Reading all 1,300 stored traits of Ulm once found about 5 % misread ("Wir liefern Exzellenz", a hotel's garage, a prayer
breakfast). They are fixed at the rules, but the rules were made with Ulm's websites: expect as many in the next city, and read
them before it goes online.
