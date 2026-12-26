# Can other websites switch to our map by changing one line? (2026-12-24)

The experiments behind [ADR 0027](../decisions/0027-open-platform.md). The law is in a [note of its own](2026-12-open-platform-law.md).

## Short answer

**Often, but not always, and only where our data knows the site's country.** Of 20 real projects nobody had looked at, 12 worked at the
first try with only the script's address changed. That is the number to expect for a site we have never seen: about 6 of 10. Three more
ran too, but asked about places outside the 13 countries we had on 24 December.

After we corrected what the projects showed, 43 of the 50 main ones work and 16 of those 20 (the rest mostly lack our data). Those numbers say
that the mistakes can be found and corrected, not how the next site will do: they were counted on the same projects we corrected with.

The map's traffic of 1,000 small sites fits into what our one server has left. 100,000 would need about four more, € 70 a month, and nearly
three times the points a day that the platform gives out.

## Do real sites' projects run?

The projects were drawn by a rule fixed before anybody opened one (public repositories; 20 libraries and plugins that others build on, 30
ordinary sites and apps; 20 more kept aside). Each ran twice in a container without network: **before** with a recorder that answers like the
documented interface and writes down what the page makes, **after** with our script in its place and nothing else changed. "Works"
has a strict rule, fixed before the first run ([eval/README.md](../../packages/compat/eval/README.md)): no new error, no missing name, all
objects there, every step works, and the picture looks as the code says.

| | works | only our data is missing | partly or not |
|---|---|---|---|
| **20 projects we didn't know, first try** | **12** | 3 | 5 |
| the same, after correcting what they showed | 16 | 3 | 1 |
| main set, 50, after we corrected the layer with them | 43 | 7 | 0 |

"Only our data is missing" was tested, not guessed: in copies of these 10 projects we put a place in Germany where theirs was, and changed
nothing else. All 10 then worked. One of them (48) didn't at first and showed a mistake of ours that "no data for Tokyo" would have hidden.

The first try is the honest number for a site we don't know. Its five: a class we lacked stopped the whole page (`Settings`, now there); an old
library put its own `isOpen` on our info window (corrected) and asked for the weather library, which the original lost in 2015; deck.gl looks for
`WebGLOverlayView`, which we don't have, and draws correctly without it; one test page of ours was wrong; one plugin hides its own box at a
second click, and without Google's script we can't tell whether that is meant.

What broke in the main set until it was corrected, because it will come again:
- **Old pages change JavaScript itself.** Ext JS has its own `Array.prototype.find`. The layer uses its own helpers now.
- **A site's CSS counts on how things stand on the map:** controls with `!important` sides, plugins that look for an element by its `z-index`.
- **Order of events:** a callback defined after the script, `panTo` and `setZoom` in one breath, options read back as plain properties.
- **Values taken off their object:** `const { lat, lng } = place.geometry.location; lat()`.
- **An empty class is worse than none.** With a stand-in for `WebGLOverlayView`, deck.gl trusted it and drew nothing.

A page of ours that uses every class like a visitor would (`eval/classes.ts`) passes in Chromium, Firefox and WebKit, Safari's engine. Not
tested: a real iPhone.

## How much of the interface do sites use?

Counted by reading the projects' code with the TypeScript compiler (`eval/census.ts`), 50 projects. A count by hand in five of them, drawn at random, found that the
program had missed 5 % of the parts.

| The N most used parts (classes, methods, constants) | projects that need nothing else, of 50 | of the 30 ordinary sites |
|---|---|---|
| 50 | 5 | 6 |
| 100 | 7 | 12 |
| 200 | 15 | 15 |
| 300 | 22 | 30 |
| 470: all that any of them uses | 50 | 30 |

(The ordinary sites are counted by their own order of use. They need 243 parts in all, the libraries the rest.)

**Nearly every site uses something rare.** The commonest 50 parts cover half of what a project calls, but only one project in ten completely, and one
missing class can stop a whole page. So a small imitation of the common part would have failed; the layer has everything the 50 use, and the
documentation's types tell what else is missing (`test/conformance.test.ts`).

## Who carries the load?

**Map views are what costs, and even they are cheap. Search and routing hardly count.** Only the size of a first view and
the times are measured; how much sites ask is assumed.

A first view (`packages/compat/eval/weight.ts`, 600 × 450, one marker, 24 December):

| | Berlin, zoom 15 | Paris, zoom 12 |
|---|---|---|
| code (script 45, MapLibre and style 272, worker 130) | 447 kB | 447 kB |
| basemap tiles | 305 kB | 435 kB |
| fonts | 110 kB | 72 kB |
| sprite, shields, extra places | 94 kB | 126 kB |
| **all** | **0.95 MB** | **1.07 MB** |

Later views on the same site mostly come from the browser's cache, so 1 MB for each new visitor of each site.

_(Estimate)_ With 1,000 first views a month per site (a small shop or club), of which 10 % search three times and 2 % ask for a route:

| | 1,000 sites | 100,000 sites |
|---|---|---|
| map traffic a month | 1 TB | 100 TB |
| as an average | 3 Mbit/s | 310 Mbit/s |
| of what openwebmap.org's server may send (100 Mbit/s over a day, about 32 TB) | 3 % | 3 times all of it |
| searches and routes a day | 10,000 and 700 | 1,000,000 and 67,000 |
| points for them (a search 1, a short route 5), of the 500,000 a day for all sites | 13,000: 3 % | 1.3 million at least: **2.7 times all of it** |
| processor for them, average | nothing to notice | 0.3 to 0.8 cores, a few at the busiest time |
| servers besides today's one | 0 | 3 for the map's files, 1 for the questions |
| cost a month besides today's | € 0 | about € 70 (4 servers like today's at € 16.66) |

- The processor times: a search 10 to 40 ms, a route 0.2 to 0.4 s on our server (measured on faster machines in
  [2026-12-europe-one-box.md](2026-12-europe-one-box.md), which gives a factor of 2 to 4).
- **The points are for about 37,000 such sites.** For more, the total has to rise together with the servers.
- **One big site overnight** is the real risk, not many small ones. A million first views a day is 1 TB, all our server may send. That is
  why all other sites together get 500 GB a day, about half of the server's day, and 128 downloads at a time. Both count what a browser asks
  for, with or without our script. A site's own share (20 GB) is only an estimate, because a program can write any name into `Origin`.

**Several hosts.** The map's files are the same on every host and change once a month, so any number of hosts, run by anybody, can serve them. Two
things are missing for that: a list of hosts the script can choose from (with a second try when one is down), and checksums, so that a stranger's host can't change the map.
A CDN is the other way. Ours can't use one well: its caches don't keep parts of a file of 24 GB. It would need the map as single tiles
(`/{z}/{x}/{y}`), cut from the file by a small program behind the CDN. Neither is built. At 1,000 sites neither is needed.

## Who learns what

Checked in the runs: the layer sends no request to Google, also not where a page names a marker picture on its servers (ours stand in).
**The pages themselves still do:** 17 of the 50 projects and 7 of the 20 kept aside, nearly all for fonts (`fonts.googleapis.com`), four for pictures
an old plugin names (`markerclusterer`, `infobox`). Whoever moves to be rid of Google has to change those, too.

No request to our server has a cookie or says which page asks. The site's own address does come along (`Origin`): browsers send it, and the limits need it.
Our server counts by it and forgets it at midnight.
