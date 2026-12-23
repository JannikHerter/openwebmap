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

RESULTS_TABLE

What the kinds of query are:

| kind | example | before | after |
|---|---|---|---|
KINDS_TABLE

LOSSES

**Today's seven countries** don't change: MORE_SEVEN

## Which languages an index of Europe needs

LANGUAGES

## What it doesn't do

- Bulgarian and Macedonian in other romanisations than the road signs' ("Kurdzhali" for Кърджали, "Cair" for
  Чаир): the Latin spelling is the official one ("Kardzhali", "Chair").
- Names in Arabic, Hebrew or Armenian letters are only found as they are written.
- A house number is only found where OSM has it.
