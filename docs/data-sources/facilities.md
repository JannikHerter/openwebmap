# Public toilets and drinking water in Nearby

The web and Android apps ask the geocoder first. For these two categories they also ask
`/api/places/v1/facilities?lon=…&lat=…&km=…` for the nearest 100 records of each register
in the search circle (at most 25 km). Publishers receive no search coordinates. The phone
skips this request when using its offline index. A missing register leaves the OSM list usable.

A location from a register can add a result or give details on the list and the card
opened from it. Both clients keep the OSM identity, name, position, access and hours.
A single site within 12 m of a single same-kind result can supply details unless the
result has restricted access. A possible duplicate within 45 m (80 m in Graz) adds no pin.
Two new pins of one kind have to be at least 15 m apart. This compares against the search
results, which can omit unnamed places or stop at 50. It cannot establish that the map
has no other object there.

The register's hours and conditions appear as text in the source language. Only OSM hours
can put a place in “Open now”. A Paris outage on a match prevents that, and an outage alone
adds no result. The date shown is the register update, not the last inspection. Access to
parks and buildings, frost and maintenance can still prevent a visit.

## Sources and reuse

Checked 2026-12-27. The numbers below count accepted records before matching.

- [Eau de Paris](https://opendata.paris.fr/explore/dataset/fontaines-a-boire/)
  (1,323) and [Ville de Paris](https://opendata.paris.fr/explore/dataset/sanisettesparis/)
  (569), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The JSON exports
  give service status, reasons for fountain outages and WC hours, accessibility and baby
  changing facilities. Skip urinals, delegated paid lavatories with uncertain public
  access and implausible hours of an hour or less. Each transformed register is available
  in full for free under the same licence at
  `/api/places/v1/facilities/paris` on the serving gateway.
  It includes source links. These databases stay separate from the OSM index.
- [SenMVKU Berlin](https://daten.berlin.de/datensaetze/offentliche-toiletten-wfs-ad2c0c24)
  (437) and [Berliner Wasserbetriebe](https://daten.berlin.de/datensaetze/trinkwasserbrunnen-wfs-47dba2c3)
  (234), [DL-DE-Zero-2.0](https://www.govdata.de/dl-de/zero-2-0).
  The WFS lists public buildings and participating businesses as well as street toilets.
  Keep conditions, hours and known euro fees and payment methods. Skip records without
  hours, key-only, cemetery, event and urinal entries. Fountains with restrictions are
  left out. The register gives May to October, narrower than the operator's general season.
- [Drinkwaterkaart.nl via RIVM](https://datacatalogus.rivm.nl/dataset.xhtml?persistentId=doi:10.21945/BBC9E2D1-01B7-4942-B3D0-5C9F23A8FEC7)
  (3,253), [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
  The national WFS also contains taps in Belgium. Keep single sites in the Netherlands,
  distinguish daytime access, skip faults and descriptions warning of restrictions.
- [Gemeente Amsterdam](https://maps.amsterdam.nl/open_geodata/?k=240) (29).
  The original is freely available from the municipality. The [Maps Data terms](https://maps.amsterdam.nl/open_geodata/terms.php)
  also apply to the adapted Amsterdam data. Both CSV and GeoJSON contained 112 sites
  despite the catalogue saying 262. Only public toilets with usable hours qualify.
  No parking ticket sites, urinals, event or fair-weather sites or photos.
- [Stadt Graz, Öffentliche WC-Anlagen](https://www.data.gv.at/datasets/oeffentliche-wc-anlagen-graz)
  (43), filtered and converted from CSV, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Use LAM and PHI in degrees. The register has no hours. Some facilities close for winter
  and some need a key. Omit dedicated accessible-only and cemetery sites.

## Operation

`apps/places/src/facilities` reads each served country's registers in sequence on start
and once a day. Failed downloads retry hourly. `PLACES_FACILITIES=0` disables the reader. Each request is limited to 30 s
and 5 MB. A failed refresh leaves the previous records for at most three days from download.
Paris exports must match the catalogue count and expire 14 days after publication. Graz
expires a year after the file modification date. Other registers have no reliable edition
date. WFS response times do not date the underlying observations. See `/v1/sources`
for poll failures, dates and counts.
