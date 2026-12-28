# Low-emission zones

Car routes show which low-emission zones they pass through ("Passes through Umweltzone Köln ·
green sticker required"). The zones are built into one static file,
`data/tiles/lez.geojson`, served at `/tiles/lez.geojson` and loaded by the
apps only when they show a car route.

The build writes a Brotli copy next to it (`lez.geojson.br`), which the gateway sends to
browsers and the Android app. Other clients, and a server without the copy, get the file
compressed per request. The gateway can't tell whether the copy belongs to the file:
after replacing `lez.geojson` by hand or with scripts from before the copy (2026-12-22), delete
`lez.geojson.br`. The server's monitor reports a copy older than its file.

```bash
scripts/data/download.sh lez     # also part of update-region.sh (step "download")
```

| Country | Source | Licence | Notes |
|---|---|---|---|
| All countries except NL (see below) | OpenStreetMap `boundary=low_emission_zone` (from the merged region extract, osmium in a container) | ODbL | German Umweltzonen: green sticker required (motorcycles exempt). Belgian LEZ (Antwerpen, Gent, Brussel) with `motor_vehicle:conditional` rules, see [below](#euro-classes-for-cars). Zones that restrict only goods vehicles (`hgv` / `goods`, plain like `hgv=delivery` or `:conditional`, or `low_emission_zone=hgv`) count as goods-vehicle zones. |
| NL | [NDW emission zones API](https://docs.ndw.nu/en/producten/emissiezones/) `https://data.ndw.nu/api/rest/static-road-data/emission-zones/v1/map` (GeoJSON, no key) | CC0 | Official: environmental zones (milieuzones) and the 2025+ zero-emission zones (vans and trucks), with `validFrom`/`validTo`. OSM's Dutch zones are dropped in favour of NDW. |

Normalisation (shared by the build script and the app): `packages/shared/src/lez.ts`. The app
shows only zones in force today and relevant to the chosen vehicle
(`apps/web/src/lez/lez.ts`):

- car: all-vehicle zones
- motorcycle / moped: the same minus German Umweltzonen
- truck: also zero-emission and goods-vehicle zones

## Euro classes for cars

Where a zone's `motorcar:conditional` or `motor_vehicle:conditional` tag says which Euro class
diesel and petrol cars need, the build puts it into the zone's `car` field, with the day the
zone was last edited in OSM. Both apps then show the classes, the source and that day to
passenger cars, instead of "check whether your vehicle may enter". This works for any zone
tagged that way; on 2026-12-22 these were Brussel (diesel 6, petrol 3), Antwerpen and Gent
(both 5 and 2). All three matched the authorities' pages that day
([Brussel](https://environnement.brussels/media/21119/download),
[Antwerpen](https://www.slimnaarantwerpen.be/nl/lez/check-uw-voertuig/toelatingsvoorwaarden-vanaf-1-1-2020),
[Gent](https://stad.gent/nl/mobiliteit-openbare-werken/lage-emissiezone/toelatingsvoorwaarden-voor-de-lage-emissiezone)).

The parser reads fuels and Euro classes only. With anything else in the tag (hours, weights), a
class for only one of the fuels, or no edit date, the zone keeps the general text. German
Umweltzonen always keep the green sticker. No tag gives
hours today, so the apps don't state any.

## Limits

- Germany's [UBA map](../research/2026-12-licences-geo.md#low-emission-zones) has current
  and abolished zones. The licence for republishing its combined polygons remains unclear.
- Dutch milieuzones say "check whether your vehicle may enter", with a link to the
  municipality's rules. The NDW map endpoint has no per-vehicle rules. NDW's DATEX II file
  (`https://opendata.ndw.nu/emissiezones.xml.gz`, CC0, daily) has them, but they can't be
  shown to drivers as they are (checked 2026-12-22): it lets diesel cars into Utrecht from
  Euro 4, where [the city asks for Euro 5](https://www.utrecht.nl/wonen-en-leven/gezonde-leefomgeving/luchtkwaliteit/milieuzone/eisen-personenauto-voor-milieuzone),
  and read literally it bans every diesel car from zones that are for lorries only, such as
  [Breda](https://www.breda.nl/ontheffing-milieuzone).
- The Euro classes are as current as the zone's tag in OSM. The date shown is the last edit of
  the whole zone, not of its rules, and a tag nobody updated after a zone got stricter is too
  lenient. Hence the date, the source and the link to the authority's rules.
- Routing doesn't avoid zones yet. That needs the vehicle's sticker/Euro class as an option,
  plus avoid polygons or penalised edges in Valhalla.
