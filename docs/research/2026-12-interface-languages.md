# Interface languages: which ones, and how to keep them right (2026-12)

Google Maps offers about 70 interface languages. OpenWebMap had English, German, Dutch and
French: the official languages of DE/NL/BE/LU (Luxembourgish aside), but not the large
communities in the region or its visitors. How the app handles languages now: [../i18n.md](../i18n.md).

## Who lives in and visits the region

Figures from official statistics (secondary sources marked); exact tables to check before
quoting.

**Germany.** Mikrozensus 2023: 77 % speak only German at home. After German, Turkish is the
most common home language (about 2.1 million mainly or only Turkish, Statista from the
Mikrozensus), then Russian (about 1.9 million; Destatis 2021: 1.54 million), Arabic (about
1.4 million, secondary source) and Polish (8 % of households with another language in 2017).
By citizenship (Ausländerzentralregister, end of 2024) Turkish, Ukrainian and Syrian citizens
are the largest groups, followed by Romanian, Polish and Italian.
[destatis.de](https://www.destatis.de/DE/Im-Fokus/Ukraine/_gesellschaft.html),
[presseportal (Destatis release)](https://www.presseportal.de/pm/32102/5973158),
[statista](https://de.statista.com/infografik/amp/35868/zuhause-gesprochene-sprachen-ausser-deutsch).

**Netherlands.** Born abroad, 2024 (CBS 85369NED): Turkey 225,500, Morocco 176,300 (Moroccans
speak Arabic and/or Tamazight), Poland about 245,000 of Polish origin (2026, allecijfers.nl
from CBS), about 145,000 Ukrainian refugees by the end of 2023.
[cbs.nl](https://www.cbs.nl/nl-nl/cijfers/detail/85369NED).

**Belgium.** Largest foreign nationalities: French, Dutch, Romanian, Italian; Moroccans are
the largest group acquiring Belgian nationality (5,647 in 2024). Brussels: French, Romanian,
Italian, then Spanish, Moroccan, Portuguese, Polish, Ukrainian.
[statbel](https://statbel.fgov.be/en/themes/population/population-movement/migration),
[Brussels Times](https://brusselstimes.com/belgium/1869490/what-are-the-most-common-nationalities-in-brussels).

**Luxembourg.** Portuguese 12.8–13.1 % of the population, French 7.1 %, Italian 3.7 %
(STATEC 2025). [statistiques.public.lu](https://statistiques.public.lu/en/actualites/2025/demographie-lux-en-chiffres-2025.html).

**Visitors** (overnight stays in Germany 2024, Destatis via the national tourist board):
Netherlands 11.9 M, USA 7.2 M, Switzerland 6.9 M, UK 5.3 M, Austria 4.4 M, Poland 4.2 M,
France 3.7 M, Italy 3.5 M. Apart from Poles and Italians, visitors are already served by
en/de/nl/fr. [germany.travel](https://www.germany.travel/media/pdf_5/DZT_Zahlenflyer26_GTM-Version_EN_Web.pdf).

## What the rest of the stack supports

| Language | Valhalla instructions | Map labels (`name:xx` in our tiles) | Plural forms | Script |
|---|---|---|---|---|
| Turkish (tr) | yes | yes | one, other | Latin |
| Polish (pl) | yes | yes | one, few, many, other | Latin |
| Ukrainian (uk) | yes | yes | one, few, many, other | Cyrillic |
| Russian (ru) | yes | yes | one, few, many, other | Cyrillic |
| Arabic (ar) | **no** (English) | yes | six | Arabic, RTL |
| Romanian (ro) | yes | yes | one, few, other | Latin |
| Italian (it) | yes | yes | one, many, other | Latin |
| Spanish (es) | yes | yes | one, many, other | Latin |
| Portuguese (pt) | yes (pt-PT, pt-BR) | yes | one, many, other | Latin |
| Persian/Dari (fa) | **no** | yes | one, other | Arabic, RTL |
| Kurdish (ku) | **no** | **no** | – | Latin/Arabic |

- Valhalla: tested on our instance with `directions_options.language`; unsupported languages
  answer in English. It also has bg, ca, cs, da, el, et, fi, he, hi, hu, ja, nb, sk, sl, sv,
  zh.
- Tiles: our Protomaps build carries `name:` in ar, bg, cs, da, de, el, en, es, et, fa, fi,
  fr, ga, he, hi, hr, hu, id, it, ja, ko, lt, lv, mr, mt, ne, nl, no, pl, pt, ro, ru, sk, sl,
  sv, tr, uk, ur, vi, zh-Hans, zh-Hant (`pmtiles show --metadata`). Most places in the region
  have no translation, so labels mostly stay local, as in Google Maps.
- Fonts: our Noto Sans glyph sets include Cyrillic, Greek and Arabic (with presentation
  forms).
- Search: our geocoder answers in de/nl/en/fr names and falls back to the local name; Turkish
  or Arabic searches for local places work as today.
- Voice: the app only uses voices that run on the device (`nav/voice.ts`). Windows, macOS,
  iOS and Android offer local voices for all of these languages (on Windows as optional
  speech packs); Linux has eSpeak NG. Where none is installed, the app says so.

## Right-to-left

Arabic (and Persian) need a mirrored layout, Arabic shaping and bidi for map labels. The web
app's CSS had about 80 physical properties (left/right margins, insets); they are logical
properties now, which changes nothing in left-to-right layouts. Map labels need no plugin:
MapLibre GL JS 6 shapes Arabic and runs the bidi algorithm itself (the old
`@mapbox/mapbox-gl-rtl-text` plugin is deprecated there; checked on our tiles, Arabic city
names render joined and in the right order). MapLibre Native (the Android app) bundles ICU.

## Keeping translations correct

The code is the small part. A language costs the ~610 texts once and every new text after
that, forever. A wrong safety text ("left" for "right", "road open" for "closed") is worse
than English. Options:

| Option | Hosting, privacy | Fit |
|---|---|---|
| Hosted Weblate, Libre plan | free for public libre projects, EU hosting, no account with us | JSON and Android XML, review states, PRs to GitHub; most open-source apps use it (e.g. F-Droid, OsmAnd) |
| Codeberg Translate | Weblate run by Codeberg e.V. (Germany) | same as above, for projects that want it there |
| translatewiki.net | Wikimedia volunteers | OSM's website uses it; needs message documentation for every key and an active project |
| Self-hosted Weblate | our server | one more service to run |
| PRs only | GitHub | fine for 4–6 languages with known reviewers, doesn't attract translators |

**Machine drafts** (like the Turkish and Arabic files here) are a good start for a reviewer,
not a substitute: they are listed apart and never chosen from the browser's language until a
native speaker reviewed them.

**A tension to decide later**: today a missing key is a type error, so whoever adds an
English text writes the other languages too. With community translators, new English texts
arrive before their translations; then the strict check should stay for the reviewed core
languages and the others fall back to English per key, with a coverage report instead of a
build failure.

## Bundle cost

Each dictionary is about 27–30 kB of JSON, about 10 kB gzipped. Before this change all four
were in the main bundle (~40 kB gzipped); now English is in it and the UI language loads as
its own file in parallel with nothing else (one extra request for non-English visitors, after
the main bundle, cached by the service worker afterwards). Twenty languages would have added
~200 kB gzipped to every visit; now they cost nothing until picked.

## Recommendation

1. **Now**: the infrastructure (done on branch `t3/expand-interface-languages`), and find
   reviewers for the Turkish and Arabic drafts before they leave draft status.
2. **Next languages, if reviewers exist**: Polish, Ukrainian, Turkish (reviewed), Russian,
   Arabic (needs Valhalla's Arabic locale upstream for a full experience), Romanian, Italian.
   Portuguese for Luxembourg, Spanish for visitors and residents.
3. **Later**: Persian/Dari and Kurdish (large refugee communities) need Valhalla locales
   first, Kurdish also map labels. Albanian, Bosnian/Croatian/Serbian, Greek, Bulgarian.
4. **Process**: Hosted Weblate (Libre) once there is more than one outside translator; a
   language leaves draft only with a named native reviewer.

## Decisions (2026-12-09)

- There are no native-speaker reviewers, so Turkish and Arabic ship as normal languages: no
  draft status, chosen from the browser's language like the others. Two AI reviewers checked
  the translations against English. A native speaker's corrections always win.
- The strict check stays for every language: a missing text is a type error, with no
  per-key fallback to English. That only changes if community translators arrive.
- The place types and the legal pages are translated too. The German privacy policy stays
  the binding one.

## Decisions (2026-12-23)

- The countries being added bring their languages: Spanish, Italian, Polish, Portuguese, Czech,
  Danish and Swedish, on the web and in the Android app, as machine translations with an AI
  proofreader each. No native speaker has read them.
- These seven may miss a text, which is then in English: the strict check for thirteen languages
  would have made every change to the apps more expensive. The six of today stay strict
  ([i18n.md](../i18n.md#languages-that-may-miss-texts)).
- Their legal pages aren't translated: the app links to the English ones.
