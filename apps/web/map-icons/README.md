# Map icons

The POI icons of our map style (ADR 0015). `scripts/build-sprites.ts` draws each one white on a
circle in its POI category's colour, into `public/map-sprites/` (and the Android app's offline
sprite). Which kind gets which icon is in `src/map/basemap/pois.ts`; a test fails for an icon
that is missing here and for a file here that no kind uses.

| Folder    | Source                                                                  | Version     | Licence |
| --------- | ----------------------------------------------------------------------- | ----------- | ------- |
| `maki/`   | [Maki](https://github.com/mapbox/maki) (`icons/`)                        | 8.2.0       | CC0 1.0 |
| `temaki/` | [Temaki](https://github.com/rapideditor/temaki) (`icons/`)               | 5.13.0      | CC0 1.0 |
| `carto/`  | [OpenStreetMap Carto](https://github.com/gravitystorm/openstreetmap-carto) (`symbols/`, same subfolders) | master, 2026-12 | CC0 1.0 |

Only the icons the style uses are copied, unchanged. Each was checked against its kind on a
contact sheet (`build-sprites --sheet out.png`); where an icon didn't fit, a better one from
these sets was picked (funeral directors, dance schools). To add one: copy the SVG into the
folder of its set, name it in `pois.ts` as `<set>:<path without .svg>`, then run
`pnpm --filter @openwebmap/web build-sprites`. Icons must be single-colour shapes (the builder
paints them white).
