# Outside hosts

Every host outside our own server that our services contact while they run: what for, under which
licence, and what we send there. The web and Android apps get this data only from our server
(ADR 0005; the gateway's Content-Security-Policy holds the browser to it).

`scripts/ci/outside-hosts.test.ts` compares this page with the code of the services
(`apps/places`, `apps/traffic`, `apps/transit`, `apps/geocoder` and the packages they use) and fails
when a host is missing here or no longer in the code. One line per host, sorted, in one of these:

- [Nothing about a request](#nothing-about-a-request): asked on a timer or in full, whoever uses the app.
- [Because of a request](#because-of-a-request): what we ask depends on what somebody does in the
  app. The last column names the section of the privacy pages that says so
  (`apps/web/public/privacy.html` and its five translations). If none does, change all six.
- [Only links](#only-links): in the code as a link to a licence or a publisher, never contacted.

Write addresses in the code in full (`https://host/…`), so that the test and a reader find them.
All these hosts see our server's address, never a visitor's. Not on this page: what the data scripts download (`scripts/data`, on our own machines and
GitHub's), the certificate authority that Caddy asks, and the server's monitoring and timers (docs/hosting.md).

## Nothing about a request

| Host | For | Licence |
|---|---|---|
| afir.digitraffic.fi | Charging in Finland | CC BY 4.0 |
| api.dataplatform.knmi.nl | Weather warnings in the Netherlands (we send KNMI's public key, or our own) | CC BY 4.0 |
| api.emobility-prod.prometheon.bfe.admin.ch | Charging in Switzerland | Opendata BY ASK |
| api.github.com | The newest release of our Android app | our own releases |
| api.hamburg.de | Traffic reports in Hamburg | dl-de/by-2-0 |
| api.mobidata-bw.de | Traffic, parking and charging in Germany | dl-de/by-2-0, CC BY 4.0 or CC0, per publisher |
| bestat.statbel.fgov.be | Fuel prices in Belgium | CC BY 4.0 |
| cita.lu | Traffic reports in Luxembourg | CC0 |
| data.bundesnetzagentur.de | Charging in Germany: the register's file | CC BY 4.0 |
| data.geo.admin.ch | Rain radar in Switzerland | CC BY 4.0 |
| data.rennesmetropole.fr | Traffic speeds in Rennes | ODbL 1.0 |
| data.stad.gent | Car parks in Ghent | Modellicentie Gratis Hergebruik |
| data.stadt-zuerich.ch | How busy Zürich's pools are | CC0 |
| data.strasbourg.eu | Traffic speeds in Strasbourg | Licence Ouverte |
| dataset.api.hub.geosphere.at | Rain forecast in Austria | CC BY 4.0 |
| datex.vegagerdin.is | Traffic reports in Iceland | CC BY 4.0 |
| donnees.roulez-eco.fr | Fuel prices in France | Licence Ouverte 2.0 |
| dxp.tii.ie | Charging in Ireland | CC BY 4.0 |
| eismoinfo.lt | Traffic speeds in Lithuania | CC BY 4.0 |
| electrokinisi.yme.gov.gr | Charging in Greece | CC BY 4.0 |
| energia.serviciosmin.gob.es | Fuel prices in Spain | CC BY 4.0 |
| ev.vialietuva.lt | Charging in Lithuania | CC BY 4.0 |
| feeds.meteoalarm.org | Weather warnings in the countries without a feed of their own | CC BY 4.0 equivalent, with conditions |
| geo.irceline.be | Air quality in Belgium | CC BY 4.0 |
| gitlab.com | Outlines of MeteoAlarm's warning areas, off unless `PLACES_METEOALARM_AREAS=1` | needs EUMETNET's permission ([licence-requests.md](licence-requests.md)) |
| luftdaten.umweltbundesamt.de | Air quality in Germany | dl-de/by-2-0 |
| lustat.statec.lu | Fuel prices in Luxembourg | CC0 |
| maps.dwd.de | Rain radar and weather warnings in Germany | CC BY 4.0 |
| metapi.ana.lu | Weather warnings in Luxembourg | CC0 |
| miv.opendata.belfla.be | Traffic speeds in Flanders | Modellicentie Gratis Hergebruik 1.0 |
| my.chargy.lu | Charging in Luxembourg (the key is part of the public address) | CC0 |
| nap-be.eco-movement.com | Charging in Belgium, only with our token, which we send | CC BY 4.0 |
| nap.dgt.es | Traffic reports in Spain | not confirmed, off unless named in `TRAFFIC_SOURCES` |
| ogc-api.geobasis-bb.de | Road works in Brandenburg | dl-de/by-2-0 |
| opendata-ajuntament.barcelona.cat | Traffic speeds in Barcelona: the streets | CC BY 4.0 |
| opendata.bordeaux-metropole.fr | Traffic speeds in Bordeaux | Licence Ouverte |
| opendata.ndw.nu | Traffic and charging in the Netherlands | NDW open data terms, charging CC0 |
| precoscombustiveis.dgeg.gov.pt | Fuel prices in Portugal | free reuse, naming source and time |
| proxy.transport.data.gouv.fr | Charging in France | Licence Ouverte 2.0 |
| restrictions.eismoinfo.lt | Traffic reports in Lithuania | CC BY 4.0 |
| s3.r1.cloud.eumetsat.int | Rain radar in the rest of Europe (EUMETNET OPERA) | CC BY 4.0 |
| tie.digitraffic.fi | Traffic in Finland | CC BY 4.0 |
| tipi.bison-fute.gouv.fr | Traffic on France's national roads | Licence Ouverte 2.0 |
| tourism.api.opendatahub.com | Traffic reports on the Brenner motorway | CC0 |
| verkehr.autobahn.de | Traffic reports on Germany's motorways | none stated ([ADR 0010](../decisions/0010-autobahn-traffic-feed.md)) |
| warnungen.zamg.at | Weather warnings in Austria | CC BY 4.0 |
| www.bcn.cat | Traffic speeds in Barcelona: the states | CC BY 4.0 |
| www.bundesnetzagentur.de | Charging in Germany: the page with the register's address | CC BY 4.0 |
| www.cita.lu | Traffic speeds in Luxembourg | CC0 |
| www.gencat.cat | Traffic reports in Catalonia | Llicència oberta d'ús d'informació - Catalunya |
| www.list.smwa.sachsen.de | Road works in Saxony | CC BY 4.0 |
| www.mimit.gov.it | Fuel prices in Italy | IODL 2.0 |
| www.verkeerscentrum.be | Traffic reports in Flanders | Modellicentie Gratis Hergebruik 1.0 |

## Because of a request

"Map tile" is the number of a square of the map that somebody looks at. We keep what we got for a
while, so most requests in the app cause none here.

| Host | For | Licence | We send | Privacy page |
|---|---|---|---|---|
| *.wikipedia.org | Descriptions of places | CC BY-SA 4.0 | title of the place's article | sources |
| *.wikivoyage.org | Travel guides | CC BY-SA 4.0 | title of the place's guide | sources |
| ags.cuzk.gov.cz | Aerial photos of Czechia | CC BY 4.0 | map tile | sources |
| api.mangrove.reviews | Reviews | CC BY 4.0 or CC BY-SA, per review | a review somebody publishes, edits or deletes, and its id before an edit; the name of the place while our copy of the region's reviews doesn't cover it | reviews |
| api.met.no | Forecasts where DWD has no station near | CC BY 4.0 | the nearest point of a 0.1° grid, height to 100 m | sources |
| api.openstreetmap.org | "Report a problem" | ODbL | text and position of the note | notes |
| api.panoramax.xyz | Street photos | per picture, only open ones | map tile, surroundings of a place, id of a picture | sources |
| commons.wikimedia.org | Photos | per file | position and Wikidata id of the place, names of its files | sources |
| data.geopf.fr | Aerial photos of France | Licence Ouverte 2.0 | map tile | sources |
| dienste.gdi-sh.de | Aerial photos of Schleswig-Holstein (its road works too, on a timer) | CC BY 4.0 | map tile | sources |
| files.mangrove.reviews | Photos in reviews | the review's | name of the file | sources |
| gdi.berlin.de | Aerial photos of Berlin | dl-de/zero-2-0 | map tile | sources |
| geo.api.vlaanderen.be | Aerial photos of Flanders and Brussels (Flanders' road works too, on a timer) | Modellicentie Gratis Hergebruik 1.0 | map tile | sources |
| geo.dgterritorio.gov.pt | Aerial photos of Portugal | CC BY 4.0 | map tile | sources |
| geo4.service24.rlp.de | Aerial photos of Rhineland-Palatinate | dl-de/by-2-0 | map tile | sources |
| geodienste.bremen.de | Aerial photos of Bremen | CC BY 4.0 | map tile | sources |
| geodienste.hamburg.de | Aerial photos of Hamburg (its traffic speeds too, on a timer) | dl-de/by-2-0 | map tile | sources |
| geodienste.sachsen.de | Aerial photos of Saxony | dl-de/by-2-0 | map tile | sources |
| geoportal.saarland.de | Aerial photos of Saarland, off by default | dl-de/by-2-0 (to be confirmed) | map tile | sources |
| geoportale.agea.gov.it | Aerial photos of Italy | CC BY 4.0 | map tile | sources |
| geoservices.bayern.de | Aerial photos of Bavaria | CC BY 4.0 | map tile | sources |
| geoservices.wallonie.be | Aerial photos of Wallonia | CC BY 4.0 | map tile | sources |
| gis.us.fo | Aerial photos of the Faroe Islands | Føroyakort terms | map tile | sources |
| inspire.geoportaal.ee | Aerial photos of Estonia | Estonian open data licence | map tile | sources |
| ipi.eprostor.gov.si | Aerial photos of Slovenia, off by default | CC BY 4.0 | map tile | sources |
| isk.geobasis-bb.de | Aerial photos of Brandenburg | dl-de/by-2-0 | map tile | sources |
| mapsneu.wien.gv.at | Aerial photos of Austria | CC BY 4.0 | map tile | sources |
| master.apis.dev.openstreetmap.org | "Report a problem" outside production | test data | text and position of the note | notes |
| npropendata.rdw.nl | Car parks in the Netherlands | CC0 | which car parks are in the area looked at (all of them on a timer too) | sources |
| opendata.dwd.de | Forecasts | CC BY 4.0 | id of the weather station near the place | sources |
| opendata.lgln.niedersachsen.de | Aerial photos of Lower Saxony | CC BY 4.0 | map tile | sources |
| owsproxy.lgl-bw.de | Aerial photos of Baden-Württemberg | dl-de/by-2-0 | map tile | sources |
| panoramax-storage-public-fast.s3.gra.perf.cloud.ovh.net | Street photos: IGN's files | per picture, only open ones | name of the file | sources |
| panoramax.ign.fr | Street photos | per picture, only open ones | id of a picture | sources |
| panoramax.mapcomplete.org | Street photos | per picture, only open ones | id of a picture | sources |
| panoramax.openstreetmap.fr | Street photos, and where there are some when the catalogue fails | per picture, only open ones | map tile, id of a picture | sources |
| service.pdok.nl | Aerial photos of the Netherlands | CC BY 4.0 | map tile | sources |
| sgx.geodatenzentrum.de | Satellite photos of the rest of Europe | Copernicus Sentinel data legal notice | map tile | sources |
| wmts.geo.admin.ch | Aerial photos of Switzerland | swisstopo OGD | map tile | sources |
| wmts1.geoportail.lu | Aerial photos of Luxembourg | CC0 | map tile | sources |
| www.gds-srv.hessen.de | Aerial photos of Hesse | free use without conditions | map tile | sources |
| www.geodaten-mv.de | Aerial photos of Mecklenburg-Vorpommern | free use with source note | map tile | sources |
| www.geodatenportal.sachsen-anhalt.de | Aerial photos of Saxony-Anhalt | dl-de/by-2-0 | map tile | sources |
| www.geoproxy.geoportal-th.de | Aerial photos of Thuringia | CC BY 4.0 | map tile | sources |
| www.ign.es | Aerial photos of Spain | CC BY 4.0 | map tile | sources |
| www.wikidata.org | Photos, address and phone number of a place | CC0 | id of the place's item | sources |
| www.wms.nrw.de | Aerial photos of North Rhine-Westphalia | dl-de/zero-2-0 | map tile | sources |

## Hosts the services learn while they run

These aren't in the code, so the test can't see them. They come from an answer or a list:

- **Wikimedia's image servers** (`upload.wikimedia.org`, `thumb.wikimedia.org`): the photos that
  Commons and Wikipedia name. We send the file's name.
- **The other Panoramax instances** (a dozen, such as `panoramax.osm.be`): the pictures of the
  catalogue lie there. The image proxy only asks instances with an open licence on
  `api.panoramax.xyz/api/instances` (`apps/places/src/proxy.ts`). We send the picture's id.
- **Realtime of public transport**: about 50 hosts, the `rt` addresses in
  `scripts/data/transit-feeds.jsonl` with their licence (`rt_licence`). On a timer, nothing about a request.
- **Shared bikes, scooters and cars**: the lists in `scripts/data/transit-feeds.sh` with their
  licence, and other addresses of the same provider that a feed names. On a timer, nothing about a
  request.
- **File stores behind a redirect or a download link**: KNMI's on Amazon S3 and the city of
  Zürich's (Datopian, Cloudflare R2). Nothing about a request.

To see what a service really contacts, record it with `scripts/dev/record-hosts.ts`.

## Only links

- basemap.at
- cartes.gouv.fr
- catalogo.datosabiertos.miteco.gob.es
- creativecommons.org
- cuzk.gov.cz
- dados.gov.pt
- data.europa.eu
- data.public.lu
- gds.hessen.de
- gdz.bkg.bund.de
- geobasis-bb.de
- geodaten.bayern.de
- geoportaal.maaruum.ee
- geoportail.wallonie.be
- github.com
- lvermgeo.rlp.de
- mangrove.reviews
- tlbg.thueringen.de
- www.bezreg-koeln.nrw.de
- www.e-prostor.gov.si
- www.foroyakort.fo
- www.geo.bremen.de
- www.geodaten.sachsen.de
- www.govdata.de
- www.hamburg.de
- www.laiv-mv.de
- www.lgl-bw.de
- www.lgln.niedersachsen.de
- www.lvermgeo.sachsen-anhalt.de
- www.opengis.net
- www.openstreetmap.org
- www.pdok.nl
- www.prix-carburants.gouv.fr
- www.schleswig-holstein.de
- www.swisstopo.admin.ch
- www.traffic4cyprus.org.cy
- www.vlaanderen.be
