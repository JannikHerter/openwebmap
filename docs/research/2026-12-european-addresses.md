# Addresses of every European country in search (2026-12)

The search knew how DE, NL, BE, LU, AT and CH write addresses ([expansion audit](2026-12-expansion-audit.md),
findings 5, 7 and 18). In Prague it read the postcode `110 00` as house number 110, in Madrid it found
nothing for "Calle Mayor 1, 3º B", and "Ermou 10, Athina" had no answer because the index has "Ερμού".

Now every country is a row of one table, [`engine/crates/owm-search/src/countries.json`](../../engine/crates/owm-search/src/countries.json)
(53 countries): postcode patterns, languages, the order of an address, abbreviations, generic street
words, words written in one with the name, double house numbers, blocks. How the search uses it:
[architecture](../architecture.md). How to add or change a row: [development](../development.md#search-geocoder).

## Before and after

Queries are real addresses and names of each country's Photon dump (2026-12-19), typed the ways people
there write them (`eval/gen-europe.ts`, 40 per country and variant, 100 for the British Isles and Poland, 150 for France and Monaco). "Before" is main's geocoder with an
index it built, "after" this branch's with its own. Recall@1 in percent: the first answer is the right one.

| country | queries | address | postcode | multilingual | full_name | all |
|---|---:|---:|---:|---:|---:|---:|
| **the 14 small ones** | 5840 | 76.8 → 97.7 | 99.1 → 99.1 | 36.3 → 96.8 | 86.6 → 86.6 | 75.7 → 96.7 |
| ad | 285 | 89.0 → 98.5 | 85.7 → 85.7 | 9.7 → 96.8 | 95.0 → 95.0 | 81.1 → 97.2 |
| al | 415 | 82.9 → 98.8 | 100 → 100 | 9.1 → 92.7 | 92.5 → 92.5 | 77.3 → 97.6 |
| bg | 476 | 60.4 → 91.9 | 100 → 100 | 84.9 → 100 | 82.5 → 82.5 | 72.7 → 93.7 |
| cy | 470 | 79.6 → 97.1 | 97.5 → 97.5 | 40.0 → 90.9 | 77.5 → 77.5 | 73.2 → 94.0 |
| cz | 572 | 73.3 → 98.8 | 100 → 100 | 90.9 → 100 | 80.0 → 80.0 | 79.2 → 97.4 |
| dk | 574 | 58.0 → 99.7 | 100 → 100 | 39.2 → 100 | 86.0 → 86.0 | 65.3 → 98.6 |
| ee | 425 | 65.4 → 96.3 | 100 → 100 | 7.7 → 100 | 82.5 → 82.5 | 64.7 → 96.2 |
| es | 742 | 87.7 → 98.1 | 96.9 → 96.9 | 31.8 → 95.5 | 88.8 → 88.8 | 88.1 → 96.8 |
| fi | 385 | 80.0 → 100 | 100 → 100 | 4.6 → 98.5 | 95.0 → 95.0 | 73.0 → 99.2 |
| fo | 333 | 74.0 → 100 | 100 → 100 | 61.5 → 100 | 87.5 → 87.5 | 81.4 → 98.5 |
| fr | 1251 | 83.7 → 98.5 | 86.3 → 86.3 | 19.6 → 94.1 | 83.3 → 83.3 | 81.7 → 93.6 |
| gb | 1010 | 61.3 → 98.1 | 100 → 100 | 16.1 → 96.8 | 88.0 → 88.0 | 70.2 → 97.4 |
| ge | 384 | 96.9 → 96.9 | 100 → 100 | 61.5 → 100 | 82.5 → 82.5 | 86.5 → 96.9 |
| gg | 857 | 77.0 → 99.8 | 100 → 100 | 80.0 → 100 | 93.0 → 93.0 | 84.2 → 99.1 |
| gi | 416 | 94.6 → 98.2 | – | – | 98.8 → 98.8 | 95.4 → 98.3 |
| gr | 496 | 69.3 → 99.3 | 100 → 100 | 43.0 → 93.5 | 82.5 → 82.5 | 70.4 → 97.0 |
| hr | 382 | 82.1 → 97.5 | 96.3 → 96.3 | 13.6 → 95.5 | 80.0 → 80.0 | 80.9 → 95.3 |
| hu | 531 | 76.3 → 96.3 | 100 → 100 | 3.7 → 98.8 | 80.0 → 80.0 | 70.1 → 95.9 |
| ie | 401 | 67.8 → 98.7 | 100 → 100 | 9.3 → 96.3 | 95.0 → 95.0 | 69.1 → 98.3 |
| im | 801 | 62.1 → 99.4 | 100 → 100 | 0.0 → 100 | 91.0 → 91.0 | 74.0 → 98.5 |
| is | 412 | 68.5 → 99.5 | 98.8 → 98.8 | 22.8 → 100 | 85.0 → 85.0 | 65.8 → 98.1 |
| it | 821 | 60.9 → 83.8 | 95.0 → 95.0 | 52.4 → 100 | 86.3 → 86.3 | 69.8 → 86.6 |
| je | 793 | 65.1 → 98.6 | 100 → 100 | – | 92.0 → 92.0 | 77.3 → 98.1 |
| lt | 418 | 83.8 → 93.3 | 100 → 100 | 15.5 → 100 | 67.5 → 67.5 | 75.8 → 93.1 |
| lv | 546 | 94.4 → 98.4 | 100 → 100 | 23.6 → 100 | 97.5 → 97.5 | 81.7 → 98.9 |
| mc | 837 | 91.4 → 99.3 | 100 → 100 | 66.7 → 100 | 96.0 → 96.0 | 92.1 → 98.7 |
| md | 465 | 77.5 → 97.5 | 100 → 100 | 21.5 → 80.0 | 67.5 → 67.5 | 72.7 → 92.9 |
| me | 411 | 81.3 → 98.8 | 98.8 → 98.8 | 3.9 → 98.0 | 90.0 → 90.0 | 75.9 → 97.8 |
| mk | 444 | 70.1 → 91.0 | 100 → 100 | 68.8 → 98.8 | 90.0 → 90.0 | 77.0 → 93.9 |
| mt | 459 | 93.9 → 99.6 | 100 → 100 | 38.9 → 99.1 | 87.5 → 87.5 | 81.5 → 98.5 |
| no | 413 | 57.1 → 100 | 100 → 100 | 23.1 → 92.3 | 95.0 → 95.0 | 68.0 → 99.3 |
| pl | 1159 | 72.8 → 97.5 | 91.5 → 91.5 | 45.8 → 94.9 | 81.0 → 81.0 | 75.3 → 94.9 |
| pt | 427 | 77.6 → 99.3 | 100 → 100 | 26.7 → 100 | 87.5 → 87.5 | 79.2 → 98.4 |
| ro | 443 | 74.3 → 97.1 | 100 → 100 | 2.3 → 93.0 | 85.0 → 85.0 | 72.9 → 96.2 |
| rs | 499 | 75.9 → 93.8 | 93.8 → 93.8 | 61.0 → 84.7 | 62.5 → 62.5 | 76.0 → 90.2 |
| se | 428 | 76.8 → 98.6 | 100 → 100 | 17.9 → 100 | 92.5 → 92.5 | 78.7 → 98.4 |
| si | 429 | 82.9 → 99.2 | 100 → 100 | 31.9 → 98.6 | 80.0 → 80.0 | 77.6 → 97.4 |
| sk | 610 | 71.8 → 98.8 | 100 → 100 | 21.7 → 95.0 | 78.0 → 78.0 | 72.0 → 96.9 |
| sm | 454 | 77.4 → 100 | 95.0 → 95.0 | – | 91.3 → 91.3 | 80.6 → 98.2 |
| tr | 436 | 65.4 → 82.1 | 100 → 100 | 1.3 → 88.2 | 90.0 → 90.0 | 62.8 → 87.2 |
| ua | 504 | 57.6 → 84.1 | 100 → 100 | 48.9 → 69.1 | 80.0 → 80.0 | 64.5 → 83.5 |
| va | 114 | 86.7 → 93.3 | – | 52.6 → 100 | 96.3 → 96.3 | 87.7 → 96.5 |

France and Monaco (2,088 queries) went from 85.9 to 95.6 %, the British Isles and Poland (4,620) from 76.0 to 97.4 %, both without a
lost query. French postcodes with their town are at 73 % before and after because the town itself comes first, not its postcode area.
These two groups ran on GitHub's runners, with a build from before the review's last fixes (which changed none of the small countries'
answers); their slowest queries got faster (p99 105 → 27 ms and 113 → 32 ms).

Czechia, Slovakia, Denmark and Hungary (2,287 queries) went from 71.7 to 97.2 %, with 585 won and one lost, whose answer now is
another entry of that house number in OSM, 15 m away. Addresses with one of a house's two numbers ("Nachajky 28, Krivany") went from 0 to 99 %. This run also
showed a mistake: "ul. Kutina 21/9" answered house 10/21 next door, because without its "ul." the query was only searched as
number 21, flat 9. Now "21/9" (and "16-14") is tried as one house's number first; the table is from before that.

Spain and Gibraltar (1,158 queries) went from 90.8 to 97.3 %, with 78 won and two lost: one address in Gibraltar whose house number
in OSM is "1 Alectoris Lane".

The Baltic states, Norway, Sweden and Finland (2,615 queries): none lost, 574 won. This run showed that a Norwegian dwelling number
("Svegane 62, H0201, Os") hid the house, 0 of 40. It is in Norway's row now (`flats`), and the table has Norway measured again with it
(40 of 40, none of the 413 lost). What is left in Lithuania is mostly villages whose houses have no street: "Rokoniai g. 9" isn't written there.

Italy, San Marino and the Vatican (1,389 queries): none lost, 228 won. The table has them without the lists of street words (see below).

Romania, Moldova, Serbia, Ukraine, Turkey and Georgia (2,731 queries): none lost, 510 won. Two gaps were left:

- Turkey's numbered streets ("1974 Sokak 22, 07160 Antalya"): 27 of 60 were right, of the other Turkish addresses 158 of 164. The answer was
  often the same house number in another numbered street. Solved since: [Türkiye's numbered streets](#türkiyes-numbered-streets).
- Ukrainian addresses in Latin letters: 1 of 40. The index has Ukraine's official spelling ("vulytsia"), the queries are in the
  older BGN one ("vulytsya"). Queries in the official spelling were not measured.

**Not measured yet:** BA BY RU XK. They have their row in the table, but
nobody has compared their real addresses before and after.

What the kinds of query are (the 14 small countries):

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

## Türkiye's numbered streets

36 % of the 263,397 houses with a number that OSM has in Türkiye are in a street with a number for a name: "1974. Sokak", "641/1. Sokak",
"4800/A Sokak". Main took that number for the house's. Measured on 2026-12-24 with an index of Türkiye alone, 2,188 queries drawn
from its houses, the right house first (%):

| Written | main | now |
|---|---|---|
| "1974. Sokak 22, Antalya", as in OSM | 91.9 | 100 |
| "1974. Sk. No:22, Antalya" | 90.9 | 100 |
| "1974. Sokak 22", the map near it | 73.7 | 100 |
| "641/1. Sk. No:8, İzmir" | 17.0 | 100 |
| "Kızıltoprak Mah. 1974. Sk. No:22/3 07160 Antalya" | 11.1 | 98.0 |
| the same in a street like "641/1." | 0 | 96.8 |
| "1974 nolu sokak no:22, Antalya" | 0 | 100 |
| Named streets, whole: "… Mah. Atatürk Cad. No:5 Kat:2 Daire:4 …" | 0 | 98.9 |
| Named streets, short, with their town or near the map | 97.7–98.9 | the same |
| Named streets typed without ı, ş, ğ, ç, ö, ü | 97.7 | the same |

What is missing to 100 % in the named streets are houses that OSM has twice under one address: the first answer has the address that was typed.
The usual set (1,098 queries of all kinds) went from 93.0 to 97.0 %, its addresses from 90.8 to 98.2 %, and isn't slower.

How: `numbered` and `quarters` in Türkiye's row, see [architecture.md](../architecture.md) (search). The rows apply only when their country is in the index,
so they don't yet. New for every country, from today on:

- "kat" and "daire" (floor, flat) are words before a flat's number. "Kat" is a floor in Croatian, Serbian and Bosnian too.
- The letter stays in "27/D Kat:2": the house 27/D before the house 27.
- A house found by the address in other words comes before its postcode alone, if a house number besides the postcode was typed.

Do Türkiye's rules disturb the other countries once they apply? Tried with the index of the 48 countries and the rules switched on: over 9,473
queries (all kinds in the 48 countries, and street names in two languages) every kind finds as much as main, first and among the first five.

## Street words in two languages

Spain's register writes "Calle", "Avenida", "Plaza" where OSM has the sign's "Carrer", "Avinguda", "Plaça" or the Basque "kalea";
Estonia's writes "Kalda tänav" where OSM has "Kalda". The words for each kind of street are one list per country (`kinds` in
`countries.json`), for the search and for comparing the registers with OSM. Measured on Barcelona, the Maresme, A Coruña and
Bizkaia and on the Harju and Tartu counties, with the same index for both programs:

| queries | | without the lists | with |
|---|---:|---:|---:|
| Spanish addresses with the street word in the other language ("calle de Fonteta 47, Barcelona") | 200 | 66.0 | 98.0 |
| Estonian addresses with "tänav" or "tn" | 200 | 94.0 | 100 |
| all kinds of queries there | 3,878 | 95.2 | 97.4 |
| addresses of Estonia's register (70.6 % of them are in OSM) | 524 | 65.8 | 67.9 |

In Friuli (Italy) "localita Cima Sappada 129" for a "Borgata …" or "Frazione …" went from 0 to 98.7 % (150 queries), all 1,552 queries there
from 85.5 to 95.4 %.

None of the 3,878 or the 1,552 is lost. Half of the gain in Barcelona is the house numbers: its registers' "94-90" was cut to 94 as soon as a
word had to be read another way.

## Which languages an index of Europe needs

One list of all 38 languages for everything would make each street of Portugal carry the Finnish name of its town. So there are
three tiers:

1. German, Dutch, English and French for every place, as today (`LANGUAGES`).
2. The languages of the place's own country (`languages` in `countries.json`: Swedish in Finland, Catalan in Spain, Irish in Ireland).
3. The other 34 (`PLACE_LANGUAGES`) only for towns, regions, countries and places of some importance (0.3 and more): that is where
   exonyms are searched ("Gümülcine", "Leghorn", "Рейкьявик").

Measured on the index of the 14 small countries (1.0 = today's four languages):

| index | size | names in other languages, R@1 |
|---|---:|---:|
| today's four languages | 674 MB | 36.3 % |
| three tiers, a country's names in each of its documents | 850 MB (+26 %) | 96.8 % |
| **three tiers, the countries' names known to the search itself** | **731 MB (+8 %)** | **96.8 %** |

The countries' names alone cost 18 %, because each address contains its country. Now the search takes a country's name off the end of the
query and looks in that country only (`Rules::country_words`).

France's index grows by 11 % (1,868 → 2,065 MB), the one of the British Isles and Poland by 0.3 % (2,047 → 2,052 MB). An index with all
38 languages for every place, and a comparison with Photon, were not measured.

Greek, Cyrillic and Georgian names also get a Latin key (`translit.rs`), so "Ermou 10, Athina" is found; it is part of the +8 %.

## What it doesn't do

- Bulgarian and Macedonian in other romanisations than the road signs' ("Kurdzhali" for Кърджали, "Cair" for
  Чаир): the Latin spelling is the official one ("Kardzhali", "Chair").
- Names in Arabic, Hebrew or Armenian letters are only found as they are written.
- A house number is only found where OSM has it.
