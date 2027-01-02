# Public toilets and drinking water

In Nearby, the web and Android apps ask the geocoder. For these two categories they also ask
`/api/places/v1/facilities?lon=…&lat=…&km=…` for the nearest 100 records of each register
in the search circle (at most 25 km). Publishers receive no search coordinates. The phone
skips this request when using its offline index. A missing register leaves the OSM list usable.

When planning a trip, Along the route also checks the registers for an unfiltered Toilets
search. One request covers the route from its midpoint, with a radius of half the route
length plus 1.5 km. Beyond 47 km this would exceed the 25 km limit, so longer trips use
only the geocoder. Both clients match against up to 100 geocoder hits, add toilets within
1.5 km of the actual route, then choose up to 40 results spread along it. A dense area can
fill either source's limit. The list and the full place card credit the registers.

A location from a register can add a result or give details on the list and the card
opened from it. Both clients keep the OSM identity, name, position, access and hours.
A single site within 12 m of a single same-kind result can supply details unless the
result has restricted access. A possible duplicate within 45 m (80 m in Graz) adds no pin.
Two new pins of one kind have to be at least 15 m apart. This compares against the search
results, which can omit unnamed places or stop at 50 in Nearby and 100 along a route.
It cannot establish that the map has no other object there.

The register's hours and conditions appear as text in the source language. Only OSM hours
can put a place in “Open now”. A Paris or Madrid outage on a match prevents that, and an outage alone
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

### Madrid

The [city’s reuse terms](https://datos.madrid.es/pages/condiciones-generales-ayuntamiento-de-madrid)
allow commercial adaptation and redistribution. Both the catalogue and the downloads name
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The list and card credit Ayuntamiento
de Madrid, link the register and licence, and give the update date and the changes made.
These counts are from 28 December 2026.

- [Drinking fountains](https://datos.madrid.es/dataset/300051-0-fuentes/information).
  Of 2,322 rows in the daily JSON, 1,142 were in service for people, including mixed
  human and pet fountains. Another 1,157 were temporarily closed or out of service.
  Use these only for outage reports on matches. Skip unknown locations, uses and states.
  Green spaces can have gates and opening times. Keep the site directions and warn about
  access. A model name alone cannot establish wheelchair access.
- [Permanent public toilets](https://datos.madrid.es/dataset/300103-0-aseos-publicos-operativos/information).
  The city describes free timed use, universal design and baby changing tables across this
  network. The monthly CSV gives a commissioning date, no hours or current service state.
  The 16 December edition had 119 usable sites out of 130.

Both give ETRS89 / UTM 30N coordinates. Convert them and reject positions that disagree
with longitude and latitude by more than 10 m (11 toilets). Use the conversion alone only
when both geographic coordinates are explicitly null in the fountain file.

Against points of the same kind in the 26 December map tiles at zoom 15, 272 operating
taps (19 with grid coordinates only) and 24 toilets were more than 45 m away. These are
candidate additions. In ten separate 1 km searches with the local geocoder and the
facilities endpoint, the web matcher added all five sampled taps and five sampled toilets.
For example, the search at 40.397349, −3.603244 gained the tap on Calle Caliza and
the one at 40.377888, −3.711970 gained the toilet at Parque de Pradolongo.

## Operation

`apps/places/src/facilities` reads each served country's registers in sequence on start
and once a day. Failed downloads retry hourly. `PLACES_FACILITIES=0` disables the reader. Each request is limited to 30 s
and 5 MB. A failed refresh leaves the previous records for at most three days from download.
Paris exports must match the catalogue count and expire 14 days after publication. Graz
expires a year after the file modification date. Madrid's CKAN catalogue supplies the
current filenames, byte counts and publication times (`last_modified`, UTC). Accept only
the expected resource id, city download path, licence, format and size. Water expires
after 48 hours and toilets after 90 days from publication, even after a successful download.
The city can skip a monthly edition. The [September CSV](https://datos.madrid.es/api/3/action/activity_data_show?id=e0d5fbdf-d4e2-4129-afaa-e115c1dcd78a)
remained current for 77 days until 16 December.
Other registers have no reliable edition date. WFS response times do not date the underlying observations. See `/v1/sources`
for poll failures, dates and counts.
