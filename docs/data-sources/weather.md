# Weather warnings

Place cards and routes show official severe-weather warnings ("Severe weather warning: icy
roads · until Sat 08:00"). The places service polls the feed every 5 minutes and answers
`GET /api/places/v1/warnings?points=lon,lat;…` with 1–200 points (a place, or up to 60
samples along a route). Browsers never contact the weather services.

| Country | Source | Licence | Status |
|---|---|---|---|
| DE | DWD Open Data, GeoServer WFS `dwd:Warnungen_Gemeinden_vereinigt` (merged municipality areas, CAP fields) | GeoNutzV / CC BY 4.0, attribution "Deutscher Wetterdienst" (shown with every warning) | ✅ |
| NL | KNMI Data Platform (warnings) | CC BY 4.0 | ❌ needs a registered API key (the anonymous key expires yearly) |
| BE | KMI/IRM | not open | ❌ |
| LU | MeteoLux warnings (data.public.lu, HVD, CSV per region) | CC0 (verify) | not integrated yet |

Only warnings of severity "moderate" or stronger are shown; "minor" ones (light frost,
light snow) are left out as noise. DWD's texts are German: the German UI shows the
headline, description and instructions; English and Dutch show the warning type and time.

## Rain radar (DWD)

- **Layer:** `dwd:Niederschlagsradar` from the DWD GeoServer WMS (`https://maps.dwd.de/geoserver/dwd/wms`),
  the German radar composite (RV product): 1 km, every 5 minutes, measured values plus a
  two-hour nowcast. The time dimension's end is the last forecast step, two hours after the
  last measurement.
- **Licence:** DWD Open Data, GeoNutzV / CC BY 4.0. Attribution "Deutscher Wetterdienst"
  (shown in the map attribution while the layer is on).
- **Coverage:** Germany and the border areas of NL, BE and LU. Outside the composite the tiles
  are grey with a magenta coverage line — that is DWD's rendering, not an error.
- **How we use it:** `apps/places/src/radar.ts` reads the layer's own capabilities (37 KB,
  every 2 minutes) and offers 13 frames (last hour and the forecast, 15-minute steps). Each
  frame is **one image of the whole radar area** (1200 px wide, Web Mercator, ~80 KB),
  fetched once for all users and cached in memory (measurements for good, forecast frames for
  5 minutes); the map shows it as an image source. While someone has the radar open, the
  service fetches the missing frames ahead, two at a time. Only frames in the product's window
  can be requested, so the proxy can't be used for arbitrary DWD requests.
- **Speed:** DWD renders the whole-area image in about 8 s (tile by tile, at 0.4–4 s each, the
  overlay took ~20 s to appear); cached frames come back in milliseconds.

## Air quality (Umweltbundesamt)

- **API:** Luftdaten API v4, `https://luftdaten.umweltbundesamt.de/api/air-data/v4`
  (`/stations/json` daily, `/airquality/json` for the last four hours, hourly). v3 is being
  switched off (410 "brownout" responses since November 2026).
- **Licence:** Datenlizenz Deutschland – Namensnennung – 2.0. Attribution "Umweltbundesamt mit
  Daten der Messnetze der Länder und des Bundes".
- **What we show:** the UBA air quality index (0 very good … 4 very poor) and the measured
  components of the nearest active station within 15 km, if its reading is at most 4 h old.
  Times in the API are German local time.
- **Not included yet:** Netherlands (Luchtmeetnet: the API works, but we found no stated
  licence — ask RIVM before adding it), Belgium (IRCEL-CELINE) and Luxembourg.
