# Files for the import of saved places

Read by the tests of the web app (`../importer.test.ts`) and the Android app
(`core/importer/ImporterTest.kt`): both must read the same places from them, those in
`expected.json`.

All places, names, notes and ids are made up; the coordinates are round numbers. The files have the
structure of the real ones:

| File | Structure |
|---|---|
| `Lisbon trip.csv`, `Wanderungen.csv` | A list of Google Takeout ("Saved"): [title, note, URL, tags, comment](https://developers.google.com/data-portability/schema-reference/save), a description above the header. The second one with a header in another language |
| `Saved Places.json` | Google's [starred places](https://developers.google.com/data-portability/schema-reference/local_actions), and a review, which looks the same |
| `Saved Places (old).json` | The same file until about 2022 |
| `Labelled places.json` | Google's [aliased places](https://developers.google.com/data-portability/schema-reference/maps): home, work and own words |
| `my-maps.kml` | Google My Maps: a folder per layer, HTML in descriptions, a line |
| `organic-maps.kml` | Organic Maps: a document per list, no folders |
| `osmand.gpx` | OsmAnd's favourites: the group in `<type>`, the address in an extension |
| `organic-maps.gpx` | One list per file, its name in the metadata |
| `openwebmap.gpx` | Our own export (`toGPX`) |
| `table.csv`, `table-comma.csv`, `my-maps.csv` | Coordinates in two columns, with decimal commas, and as WKT |

`expected.json`: per file the items, `at` = [longitude, latitude], `near` = the coordinates are
only roughly right, `more` = what else is saved with the place.

`drawings/`: files with tracks, routes and areas, for looking at them (`../drawings.test.ts`,
`DrawingsTest.kt`). Hand-written as well. Its `expected.json` has per file the shapes with their lines
(`null` = no height known there) and areas, the names of its places, and whether the file is damaged.

| File | What is in it |
|---|---|
| `recording.gpx` | A recording with a gap, an empty segment, missing and impossible heights, HTML in its name, a waypoint; one of a single point; one of none |
| `date-line.gpx` | A route across the 180° line and back |
| `cut-off.gpx` | A recording that ends in the middle of a point |
| `entities.gpx` | A DOCTYPE with an external and a growing entity: neither is expanded |
| `shapes.kml` | A line, an area with a hole that comes first, several geometries in one, a `gx:Track`, links and icons that must not be loaded |
| `shapes.geojson`, `bare-line.geojson` | Every kind of geometry, empty and broken ones among them; a file that is only a geometry |
