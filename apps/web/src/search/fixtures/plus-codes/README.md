# Plus code test data

The test data of Google's Open Location Code reference implementation,
https://github.com/google/open-location-code/tree/main/test_data, copied unchanged at commit
`83986da0156bbf51fba33d0327d8ca4b7f955c89` (2026-12-06). Copyright 2014 Google Inc., licensed
under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0, the text in `LICENSE`
here). `NOTICE`: the notice as the original code has it, also shipped in the web app's
`third-party-licenses.txt`.

- `encoding.csv`: latitude, longitude, the same as integers, code length → code
- `decoding.csv`: code, length → its area (south, west, north, east)
- `shortCodeTests.csv`: full code, reference spot, short code, and whether the line tests
  shortening (S), recovering (R) or both (B)
- `validityTests.csv`: code → valid, short, full

`apps/web/src/search/plusCode.test.ts` and the Android app's `PlusCodeTest.kt` both read them.
