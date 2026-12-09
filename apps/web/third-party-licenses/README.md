# Supplied licence texts

Texts an npm package in the web app's bundle doesn't ship as a file, which
`third-party-licenses.ts` adds to its section: `<package name>.txt`, a scoped name with `__`
for the `/`. Either its licence when the package ships none (no LICENSE file, no "License"
section in the README; copy the file from its repository, unchanged), or a notice that is only
in a source comment of the bundled code (the minifier drops comments). Note each below.

| File          | Source                                                                    | Fetched    |
| ------------- | ------------------------------------------------------------------------- | ---------- |
| `pmtiles.txt` | [protomaps/PMTiles `LICENSE`](https://github.com/protomaps/PMTiles/blob/main/LICENSE) (unchanged since 2025-01-14) | 2026-12-09 |
| `opening_hours.txt` | The BSD-2-Clause notice in the header comment of `build/opening_hours.esm.mjs` (3.16.0), the parser's original author's | 2026-12-09 |
