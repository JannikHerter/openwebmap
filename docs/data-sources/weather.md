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
