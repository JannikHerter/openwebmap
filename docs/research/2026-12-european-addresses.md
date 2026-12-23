# Addresses of every European country in search (2026-12)

The search knew how DE, NL, BE, LU, AT and CH write addresses ([expansion audit](2026-12-expansion-audit.md),
findings 5, 7 and 18). In Prague it read the postcode `110 00` as house number 110, in Madrid it found
nothing for "Calle Mayor 1, 3º B", and "Ermou 10, Athina" had no answer because the index has "Ερμού".

Now every country is a row of one table, [`apps/geocoder/src/countries.json`](../../apps/geocoder/src/countries.json)
(53 countries): postcode patterns, languages, the order of an address, abbreviations, generic street
words, words written in one with the name, double house numbers, blocks. How the search uses it:
[architecture](../architecture.md). How to add or change a row: [development](../development.md#search-geocoder).

## Before and after

Queries are real addresses and names of each country's Photon dump (2026-12-19), typed the ways people
there write them (`eval/gen-europe.ts`, 40 per country and variant). "Before" is main's geocoder with an
index it built, "after" this branch's with its own. Recall@1 in percent: the first answer is the right one.

| country | queries | address | postcode | multilingual | full_name | all |
|---|---:|---:|---:|---:|---:|---:|
| **all** | 5840 | 76.8 → 97.7 | 99.1 → 99.1 | 36.3 → 96.8 | 86.6 → 86.6 | 75.7 → 96.7 |
| ad | 285 | 89.0 → 98.5 | 85.7 → 85.7 | 9.7 → 96.8 | 95.0 → 95.0 | 81.1 → 97.2 |
| al | 415 | 82.9 → 98.8 | 100 → 100 | 9.1 → 92.7 | 92.5 → 92.5 | 77.3 → 97.6 |
| bg | 476 | 60.4 → 91.9 | 100 → 100 | 84.9 → 100 | 82.5 → 82.5 | 72.7 → 93.7 |
| cy | 470 | 79.6 → 97.1 | 97.5 → 97.5 | 40.0 → 90.9 | 77.5 → 77.5 | 73.2 → 94.0 |
| fo | 333 | 74.0 → 100 | 100 → 100 | 61.5 → 100 | 87.5 → 87.5 | 81.4 → 98.5 |
| gr | 496 | 69.3 → 99.3 | 100 → 100 | 43.0 → 93.5 | 82.5 → 82.5 | 70.4 → 97.0 |
| hr | 382 | 82.1 → 97.5 | 96.3 → 96.3 | 13.6 → 95.5 | 80.0 → 80.0 | 80.9 → 95.3 |
| ie | 401 | 67.8 → 98.7 | 100 → 100 | 9.3 → 96.3 | 95.0 → 95.0 | 69.1 → 98.3 |
| is | 412 | 68.5 → 99.5 | 98.8 → 98.8 | 22.8 → 100 | 85.0 → 85.0 | 65.8 → 98.1 |
| me | 411 | 81.3 → 98.8 | 98.8 → 98.8 | 3.9 → 98.0 | 90.0 → 90.0 | 75.9 → 97.8 |
| mk | 444 | 70.1 → 91.0 | 100 → 100 | 68.8 → 98.8 | 90.0 → 90.0 | 77.0 → 93.9 |
| mt | 459 | 93.9 → 99.6 | 100 → 100 | 38.9 → 99.1 | 87.5 → 87.5 | 81.5 → 98.5 |
| pt | 427 | 77.6 → 99.3 | 100 → 100 | 26.7 → 100 | 87.5 → 87.5 | 79.2 → 98.4 |
| si | 429 | 82.9 → 99.2 | 100 → 100 | 31.9 → 98.6 | 80.0 → 80.0 | 77.6 → 97.4 |

What the kinds of query are:

| kind | example | before | after |
|---|---|---|---|
| address as people there write it | Θυσσου 27, 111 42 Αθήνα | 92.1 | 99.6 |
| without diacritics | Rua Doutor Manuel Inacio de Sousa 17, Horta (Matriz) | 90.0 | 99.3 |
| abbreviated | r. Casa Queimada 27, Quadrazais | 78.8 | 96.0 |
| with the word for "street" OSM leaves out | Ul. Hrvatski Čuntić 51, Petrinja | 4.6 | 97.5 |
| with a flat, floor or stair | Rua Nova 21, 1º Esq., Santo Amaro | 0.0 | 98.8 |
| a word written apart | Hvaleyrar braut 39B, Hafnarfjörður | 0.0 | 98.8 |
| postcode glued | ARGYROKASTROU 33, 85300 Κως | 77.8 | 97.8 |
| Greek or Cyrillic names in Latin letters | Chrysospiliotissis 6, Athina | 28.8 | 81.9 |
| street and number (and town) | Σκούφων 8 Χανιά | 98.7 | 98.8 |
| postcode (and town) | 44213 Sisak | 99.1 | 99.1 |
| a place's name in another language | Арклоу (Arklow), Gümülcine (Komotini) | 36.3 | 96.8 |

Of the 5,840 queries 4 are lost and 1,236 won. The four are names two places share, and the other one comes first now
("Fusine" near Croatia, "Prodromos" twice in Greece, "Agios Amvrosios" in Cyprus). What is still wrong in Latin letters is Bulgarian
and Macedonian spelled other than on the road signs (see below).

A country's name at the end, in the searcher's own language ("Kotorska 30 Podgorica, Черногория"): 260 such queries
in Turkish, Polish, Spanish and Russian went from 19.6 to 98.5 %.

**Today's seven countries**, on the index of openwebmap.org's region (only the program changes, not the index): of the
9,831 queries of the usual eval (`eval/gen.ts`, German, Dutch, Belgian and Luxembourgish places in 14 categories) none is lost and
one is won; 76 answers (0.8 %) differ in any of their results. Of 3,362 new queries from `gen-europe.ts` for AT, CH, LI, BE, LU
and NL none is lost and 563 are won (addresses 73.0 → 97.8 %), without a new index. CPU time per query (`schedstat`,
so the machine's load doesn't count): 6.8 → 6.4 ms for the usual queries, 10.3 → 5.5 ms for the new ones, because an address that is
understood no longer needs the typo-tolerant search, the expensive one.

**The phone's offline search** (region file 19–24.2° E, 37.6–43.4° N: Albania, North Macedonia, parts of Greece, Bulgaria and
Montenegro; 1,340 queries, `OfflineEvalServer`): no query that the server gets right and the phone doesn't, 2 the other way round.

## Which languages an index of Europe needs

One list of all 38 languages for everything would make each street of Portugal carry the Finnish name of its town. So there are
three tiers:

1. German, Dutch, English and French for every place, as today (`LANGUAGES`).
2. The languages of the place's own country (`languages` in `countries.json`: Swedish in Finland, Catalan in Spain, Irish in Ireland).
3. The other 34 (`PLACE_LANGUAGES`) only for towns, regions, countries and places of some importance (0.3 and more): that is where
   exonyms are searched ("Gümülcine", "Leghorn", "Рейкьявик").

Measured on the index of the 13 small countries (1.0 = today's four languages):

| index | size | names in other languages, R@1 |
|---|---:|---:|
| today's four languages | 674 MB | 36.3 % |
| three tiers, a country's names in each of its documents | 850 MB (+26 %) | 96.8 % |
| **three tiers, the countries' names known to the search itself** | **731 MB (+8 %)** | **96.8 %** |

The countries' names alone cost 18 %, because each address contains its country. Now the search takes a country's name off the end of the
query and looks in that country only (`Rules::country_words`).

Greek, Cyrillic and Georgian names also get a Latin key (`translit.rs`), so "Ermou 10, Athina" is found; it is part of the +8 %.

## What it doesn't do

- Bulgarian and Macedonian in other romanisations than the road signs' ("Kurdzhali" for Кърджали, "Cair" for
  Чаир): the Latin spelling is the official one ("Kardzhali", "Chair").
- Names in Arabic, Hebrew or Armenian letters are only found as they are written.
- A house number is only found where OSM has it.
