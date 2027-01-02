# Heritage, venue counts and aircraft data · 28 December 2026

This review covers sources outside the country-by-country transport and imagery inventory.
The decision concerns automated collection, reuse and public distribution in OpenWebMap.
A publisher may offer different terms for its website, its API and individual datasets.
No requests or registrations were submitted.

## Heritage names

**Switzerland.** The Federal Office for Civil Protection (FOCP/BABS) lists the
[national KGS inventory](https://opendata.swiss/en/dataset/kulturguterschutzinventar-mit-objekten-von-nationaler-bedeutung)
under [open use](https://opendata.swiss/en/terms-of-use#terms_open), including commercial
reuse. Credit is recommended. If used, credit the office, title and linked dataset.

The [30 June 2026 distribution](https://data.geo.admin.ch/api/stac/v0.9/collections/ch.babs.kulturgueter/items/kulturgueter)
contained 3,434 objects. The [LV95 ZIP](https://data.geo.admin.ch/ch.babs.kulturgueter/kulturgueter/kulturgueter_2056.xtf.zip)
matched the publisher's SHA-256 `b0b3b5b590cc4db4f80206b3b04822f1a211aff18fc8ea91298ca186a9c15829`.
To repeat the screening:

1. Take `Beschreibung` and `Punktkoordinate` from the XTF's `KGS_Objekt` records.
   Convert C1 and C2 with `lv95ToWgs84` in the address importer. The existing
   `worshipName` filter accepted 381 titles.
2. Get © OpenStreetMap contributors' Swiss places of worship via
   [Overpass](https://overpass.private.coffee/) with
   `area["ISO3166-1"="CH"][admin_level=2]->.ch; nwr[amenity=place_of_worship](area.ch); out center;`.
   The 28 December sample had 7,007 objects, 1,606 without a name or localised name.
3. Run `matchNames` separately on the inventory and the existing Swiss Wikidata CSV.
   Compare the matched OSM IDs. All 19 unnamed places matched by KGS already had a
   Wikidata match. Some titles describe a castle and chapel together.

**Keep out.** No additional names in this screen, and substituting the combined
titles could make existing labels worse. This uses bounding-box centres for ways and
relations. A full rebuild with building outlines could give different results.

| Other register | Publisher evidence and decision |
|---|---|
| Lower Saxony | The [vector API](https://geodatendienste.denkmalatlas.niedersachsen.de/xtraserver-webapi/denkmale/v1) specifically names CC BY-SA 4.0. Its [records](https://geodatendienste.denkmalatlas.niedersachsen.de/xtraserver-webapi/denkmale/v1/collections/protectedsite/items?f=json&limit=2) carry a site name, object type and geometry. The [names file](../data-sources/worship-names.md) combines the matches with OSM under ODbL. [Sections 3(b) and 4](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en) cover adaptations and substantial database reuse. ODbL is absent from the [compatible licences](https://creativecommons.org/compatible-licenses/). Keep out of this combined export pending separate permission or a compatible publication design. |
| Brandenburg | The [specific terms for WFS, WMS and GML](https://gis-bldam-brandenburg.de/index.php?page=nutzungshinweise.php) require written consent for publication. The contractor exception does not cover our public API. |
| Bavaria | The [atlas](https://www.blfd.bayern.de/denkmal-atlas/index.html) and [notice](https://www.blfd.bayern.de/blfd/impressum/index.html) do not establish an open grant for a reusable, georeferenced list. |
| Austria | The [annual list](https://www.bda.gv.at/service/unterschutzstellung/denkmalverzeichnis/denkmalliste-gemaess-3-dmsg.html) has CSV downloads for each state. The [office's notice](https://www.bda.gv.at/impressum.html) requires approval for commercial use. No separate grant found on the download page. |

## Venue occupancy and footfall

The [occupancy service](../data-sources/occupancy.md) needs measured counts tied to
specific venues, permission to retain history and permission to show derived charts.

| Source | What the publisher says | Decision |
|---|---|---|
| [Munich pools and saunas](https://www.swm.de/baeder/auslastung) | [SWM's copyright notice](https://www.swm.de/impressum) expressly includes data and requires prior written consent. | No separate grant found for the readings. Ask before polling. |
| [KIT Seatfinder](https://www.bibliothek.kit.edu/seatfinder.php) | The [library notice](https://www.bibliothek.kit.edu/76.php) permits credited educational, scientific and private redistribution. Commercial use requires approval. | No public service grant identified. Wi-Fi activity and manual counts are used to estimate occupancy. |
| [Darmstadt ULB](https://www.ulb.tu-darmstadt.de/lernen_arbeiten/lernort_ulb/freie_arbeitsplaetze/index.de.jsp) | [CC BY 4.0](https://www.ulb.tu-darmstadt.de/impressum.de.jsp) explicitly covers the page's text. The linked graphs are served by KIT Seatfinder. | Do not extend the text licence to the numbers. |
| [Kassel](https://www.uni-kassel.de/ub/lernen/lernort-bibliothek/seatfinder-platzbuchung.html) | The [notice](https://www.uni-kassel.de/ub/rechtliches/impressum.html) permits credited use of public texts. The library describes a trained occupancy estimate and says Seatfinder is unavailable. | No confirmed grant for the estimates, and no working feed established. |
| [Trier PLATO](https://www.uni-trier.de/bibliothek/a-z/p/platztacho-plato) | Counts people entering and leaving two campuses. Neither the service page nor the [notice](https://www.uni-trier.de/impressum) identified an open data licence. | A candidate for permission to store and republish counts. |
| [Amsterdam Crowd Monitor](https://api.data.amsterdam.nl/v1/docs/datasets/crowdmonitor.html) | The API documentation marks access public but displays a dash for the licence. | No grant identified. The [previous sample](2026-12-popular-times.md) also ended in March 2024. |
| [hystreet](https://hystreet.com/agb) | Section 1.2 limits the free service to consumers using it privately. | No public feed on those terms. A separately licensed municipal release would need its own check. |
| [Telraam API v2](https://faq.telraam.net/en/api-v2) | The provider calls public legacy counts open data, excluding private installations. The [participant terms](https://telraam.net/en/terms-of-use) cover personal device access. | No specific public redistribution terms established in those documents. Counts measure passing traffic, not occupancy of a venue. |

## Aircraft positions and airport schedules

Recheck of the open questions in the [flight study](2026-12-flights.md). No live
aircraft feeds were polled.

- [Virtual Radar Server](https://www.virtualradarserver.co.uk/FlightRoutes.aspx)
  links its [standing data repository](https://github.com/vradarserver/standing-data).
  The [licence](https://github.com/vradarserver/standing-data/blob/main/LICENSE) confirms
  CC0 1.0 directly. The [route schema](https://github.com/vradarserver/standing-data/tree/main/routes/schema-01)
  links callsigns to airport sequences without dates or departure times. It cannot
  supply a timetable or confirm an actual flight. The separate [adsbdb](https://www.adsbdb.com/)
  route data requires express permission.
- [adsb.lol](https://api.adsb.lol/docs) publishes data under ODbL. Its
  [access plans](https://www.adsb.lol/sponsor) require sponsorship for commercial use.
  The feeder allowance is personal. Confirm coverage of a public map before relying on
  a free key.
- [adsb.fi](https://github.com/adsbfi/opendata/blob/main/README.md) restricts its
  open data API to personal non-commercial use. [Airplanes.live](https://airplanes.live/terms-of-use/)
  allows personal non-commercial or internal business use under its standard grant.
  Neither establishes public redistribution for this service.
- [OpenSky](https://opensky-network.org/about/terms-of-use) requires a written licence
  for commercial entities. We did not establish a grant for this integration.
- [Schiphol's previous conditions URL](https://developer.schiphol.nl/apis/flight-api/conditions)
  redirected to sign-in. The 10 December limits remain historical evidence only.
