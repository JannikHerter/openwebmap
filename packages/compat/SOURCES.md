# Where this layer's knowledge comes from

The layer defines the names of the Google Maps JavaScript API, so that code written for it runs on
OpenWebMap. It was written anew. Used were only:

| Source | Licence | For what |
|---|---|---|
| [`@types/google.maps`](https://www.npmjs.com/package/@types/google.maps) 3.67.1 | MIT | names, parameters, types; read by `test/api.ts`, not shipped |
| [The API's documentation](https://developers.google.com/maps/documentation/javascript/reference) | CC BY 4.0 | behaviour; no text copied |
| [js-samples](https://github.com/googlemaps/js-samples), [js-api-loader](https://github.com/googlemaps/js-api-loader), [js-markerclusterer](https://github.com/googlemaps/js-markerclusterer) | Apache-2.0 | test cases; not shipped |
| Public projects that use the API | their own | which calls sites make, and what they expect back; not in this repository (`eval/README.md`) |

Not used, and nobody who works on this may: Google's maps script in any form, a Maps Platform key,
answers of Google's services, its tiles, pins, icons and map styles. Where the documentation doesn't say how
something behaves, we decide it ourselves. AI agents: don't write down code you remember from there either.

One exception to report: on 2026-12-24 the agent that collected the public projects opened a file in one of them that
turned out to be a saved copy of the script's small loader (4 kB). It was never run, passed on or used, and is deleted.
That agent wrote none of the layer's code.

Shipped with it: [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) (BSD-3-Clause) and
[pmtiles](https://github.com/protomaps/PMTiles) (BSD-3-Clause).

OpenWebMap is not affiliated with, endorsed by or sponsored by Google. Google Maps is a trademark of
Google LLC.
