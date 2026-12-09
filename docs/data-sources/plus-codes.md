# Plus codes (Open Location Code)

A plus code names a spot with a short code instead of coordinates: `9F4MG98H+G3` is the
Brandenburg Gate. Google Maps shows them on every place card ("9V5P+X3 Amsterdam") and
understands them in its search. People share them, and so do apps and websites without
street addresses. OpenWebMap reads them in search and shared text, and shows them on place
cards (web and Android app).

No data and no server are involved: a code is computed from the coordinates and back. The
algorithm is open (spec and reference implementations at
https://github.com/google/open-location-code, Apache License 2.0). Using it needs no API,
key or Google service.

## The format

- **Full code**: 8 digits, `+`, then 2 or more digits. The alphabet is `23456789CFGHJMPQRVWX`
  (base 20; no vowels, so codes don't spell words). Digits come in latitude/longitude pairs:
  the first pair is a 20° cell, then 1°, 0.05°, 0.0025°, 0.000125°. With 10 digits a code
  stands for a cell of about 14 × 9 m in Germany. From the 11th digit on, each digit splits
  the cell into a 4 × 5 grid (11 digits: about 3 × 2 m). 15 digits at most.
- **Padding**: shorter full codes are filled up with `0` up to the `+`: `9F4M0000+` is a 1°
  cell.
- **Short code**: a full code without 2, 4 or 6 leading digits (`9V5P+X3`, `+2VX`). It means
  the cell with those digits that is nearest to a reference spot. The reference must lie
  within half the size of the dropped digits' cell. With 4 digits dropped, which is what
  Google shows, the cell is 1°, so the reference must be within ±0.5° (about 55 km north–south
  and 34 km east–west here). The middle of any town the place is in is close enough.
- **Shortening**: the reference implementation drops 4 digits if the reference is within
  0.3°, 6 within 0.015° and 8 within 0.00075°.

## What we built

- `apps/web/src/search/plusCode.ts`: checking, encoding, decoding, shortening and recovering.
  A port of the parts we need of the reference `openlocationcode.js`, about 3.6 KB minified
  (1.7 KB gzipped). The reference module would be 4.6 KB minified (2.0 KB gzipped), is a UMD
  module, and needs 5 % of its encoding tests to be allowed to fail. Ours encodes in
  integers like the reference, but rounds a value a hair below a whole number to that
  number (40.6 × 25,000,000 is 1014999999.9999999 in floating point), so it passes all
  302 encoding tests. The Android app's `core/text/PlusCode.kt` is a port of it, file for
  file.
- Tests: both read the reference test data (encoding, decoding, short codes, validity),
  copied unchanged into `apps/web/src/search/fixtures/plus-codes` (README there: commit,
  licence; `LICENSE`: the Apache License text, `NOTICE`: the original's copyright). Both ports
  keep that notice in their header, and the shipped apps list the port with its licence
  (the web app's `third-party-licenses.txt`, the Android app's Settings → Open-source
  licences).
- **Search** (web `PlaceInput`, Android `AppViewModel.onQueryChange` and the Android Auto
  `SearchScreen`):
  - A full code gives a pin right away, with no request.
  - A short code alone ("F9VQ+93") is found near where the search looks: the user, or the
    middle of the map (`searchPivot`). In Android Auto: the car, else where the map was last.
    A code shared to the Android app before its map has shown anything: where the map opens.
  - A short code with a town ("9V5P+X3 Amsterdam", "Berlin, F9VQ+93") searches for the
    town and finds the code near the first city, town or district among the results
    (`firstSettlement`), else near the first result: not near a café called "Amsterdam" round
    the corner.
  - Short codes need 4 digits before the `+`, so "22+33" stays an ordinary search.
- **Place cards**: every card shows the place's 10-digit full code, with a copy button (web)
  or copied by a tap (Android).
- **Shared text** (`incoming.ts` / `Incoming.kt`): codes are found in sentences and brackets
  too ("Meet at 9F4MG98H+G3.", "Berlin (F9VQ+93)"). A full code in the text is the spot, and
  the title or the first line is its name ("Rijksmuseum\n9F469V5P+X3"). A line with a short code is
  searched for as typed.

## Why the full code on cards, not "9V5P+X3 Amsterdam"

Google shows the short code plus a town. A reader can only turn that back into the spot by
looking up the town, and that goes wrong when the name is ambiguous: there are many
"Neustadt"s. The full code works anywhere without a lookup, and Google Maps, Apple Maps,
OsmAnd, Organic Maps and plus.codes all read it. Our search reads both forms. Showing the
short form would need the place's town as its own field (`Place` only has a one-line
address) and a rule for when the town's name is unique enough.
