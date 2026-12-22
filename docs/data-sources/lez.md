# Low-emission zones

Car routes show which low-emission zones they pass through ("Passes through Umweltzone Köln ·
green sticker required"). The zones are built into one static file,
`data/tiles/lez.geojson` (~0.75 MB), served at `/tiles/lez.geojson` and loaded by the
apps only when they show a car route.

The build writes a Brotli copy next to it (`lez.geojson.br`, 97 kB), which the gateway sends to
browsers and the Android app. Other clients, and a server without the copy, get the file
compressed per request (~200 kB). The gateway can't tell whether the copy belongs to the file:
after replacing `lez.geojson` by hand or with scripts from before the copy (2026-12-22), delete
`lez.geojson.br`. The server's monitor reports a copy older than its file.

```bash
scripts/data/download.sh lez     # ~1.5 min; also part of update-region.sh (step "lez")
```

| Country | Source | Licence | Notes |
|---|---|---|---|
| DE, BE, LU | OpenStreetMap `boundary=low_emission_zone` (from the merged region extract, osmium in a container) | ODbL | German Umweltzonen: green sticker required (motorcycles exempt). Belgian LEZ (Antwerpen, Gent, Brussel) with `motor_vehicle:conditional` rules. Zones that restrict only goods vehicles (`hgv` / `goods`, plain like `hgv=delivery` or `:conditional`, or `low_emission_zone=hgv`) count as goods-vehicle zones. LU has no LEZ. |
| NL | [NDW emission zones API](https://docs.ndw.nu/en/producten/emissiezones/) `https://data.ndw.nu/api/rest/static-road-data/emission-zones/v1/map` (GeoJSON, no key) | CC0 | Official: environmental zones (milieuzones) and the 2025+ zero-emission zones (vans and trucks), with `validFrom`/`validTo`. OSM's Dutch zones are dropped in favour of NDW. |

Normalisation (shared by the build script and the app): `packages/shared/src/lez.ts`. The app
shows only zones in force today and relevant to the chosen vehicle
(`apps/web/src/lez/lez.ts`):

- car: all-vehicle zones
- motorcycle / moped: the same minus German Umweltzonen
- truck: also zero-emission and goods-vehicle zones

## Limits

- The NDW map endpoint has no per-vehicle rules (Euro class, fuel). Dutch milieuzones
  therefore say "check whether your vehicle may enter", with a link to the municipality's
  rules.
- Routing doesn't avoid zones yet. That needs the vehicle's sticker/Euro class as an option,
  plus avoid polygons or penalised edges in Valhalla.
