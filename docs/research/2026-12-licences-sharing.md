# Shared transport licences, 28 December 2026

**No new feed passed both checks.** A planner needs permission to poll, cache,
filter and publish availability in journeys, including commercial reuse. It
also needs fresh pickups and a way to tell where the ride may end. A point on a
map answers only the first half of a rental enquiry.

This covers the 49 `sharing-*` rows in the 27 December gap audit, its five
additional notes, the [open requests](../data-sources/licence-requests.md),
[transit exclusions](../data-sources/transit.md#not-included) and all 138
`off` rows in the [catalogue](../../scripts/data/sharing-feeds.jsonl).
Seven of those rows cite Lime's terms. The other 131 already have operational
reasons, including duplicates, unavailable or seasonal fleets, restricted users,
territory, round trips and missing return rules. Keep them off. The catalogue
gives each ID and reason. No changes to existing coverage or credentials.

I checked public catalogues, operator terms, downloads and feed metadata in
the browser. Counts dated 28 December below are spot checks. The other leads
and the 27 December samples come from the audit and its implementation notes.
An inaccessible source stays out. No account creation, requests to operators
or tests with credentials.

- [GBFS 3.0](https://gbfs.org/documentation/reference/#system_informationjson)
  gives a specific meaning to two empty licence fields, [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
  The [existing direct bike integrations](../data-sources/transit.md#licences-of-the-sharing-systems)
  check version, system ID and both fields. CC0 allows copying, caching,
  adaptation and commercial publication without attribution or share-alike.
  Silence in 2.x, a converted feed or a [database default](https://github.com/MobilityData/gbfs/issues/910)
  cannot establish the operator's permission. No new system is enabled on an omission.
- [CC BY 4.0][tr2] allows those uses with attribution, source and licence
  links and an indication of changes. No share-alike. A credit for a static
  location file cannot license a different live feed.

## Belgium — sharing-be

**Blue-bike. Keep the 5 December request open.** [De Lijn discovery](https://api.delijn.be/gbfs/gbfs.json)
leads to [GBFS 2.3 metadata](https://api.delijn.be/gbfs/system_information.json)
without a licence. The [Blue-bike catalogue record](https://transportdata.be/dataset/locations)
covers its own location service. Its [machine-readable record](https://transportdata.be/api/3/action/package_show?id=locations)
says `other-nc` (non-commercial). The other [search result](https://transportdata.be/api/3/action/package_search?q=bluebike)
is tariffs.

[De Lijn's Dutch licence](https://data.delijn.be/content/Licentie%20voor%20gratis%20hergebruik%20_opendata%20portaal_2024.pdf),
articles 2–5, permits copying, publication, adaptation and commercial reuse
of products offered under it, with “bron: De Lijn” and no implied endorsement.
Its [products](https://data.delijn.be/products) and
[Open Data service](https://data.delijn.be/product#product=5978abf6e8b4390cc83196ad)
list transit and search APIs. I found no link applying that grant to Blue-bike.

Even with permission, [vehicle types](https://api.delijn.be/gbfs/vehicle_types.json)
say free-floating and the [single Vlaanderen zone](https://api.delijn.be/gbfs/geofencing_zones.json)
doesn't require station parking. [Blue-mobility's conditions](https://blue-bike.be/algemene-voorwaarden/)
require a Blue-bike return location and distinguish same-zone back-to-many
returns, surcharges and cargo bikes. The feed doesn't encode that distinction.

## Operators and national access points

**Dott — sharing-dk, sharing-gb, sharing-no, sharing-hu, sharing-de.**
[Roskilde][dk2], [Copenhagen](https://gbfs.api.ridedott.com/public/v2/copenhagen/system_information.json),
[Region Hovedstaden](https://gbfs.api.ridedott.com/public/v2/region-h/system_information.json)
and [Bristol](https://gbfs.api.ridedott.com/public/v2/bristol/system_information.json)
all returned GBFS 2.3 without a licence. Frederikssund and [Malvik][no8]
were offline, [Miskolc][hu7] unknown. [Danish rider terms][dk3] don't
license the data. The [partner API](https://ridedott.com/api-license/) is
for internal development, bars publishing or passing on the data and restricts
competitor aggregation. No separate public GBFS grant found.

[NRW's Dott record](https://mobilithek.info/offers/-8480245242944963466)
links [MDD NRW terms](https://mdd.gorheinland.com/nutzungsbedingungen).
This is a distinct, free but purpose-limited service. Registration, approval
and a certificate are required. End-user access must remain free, bulk
retrieval must be prevented and data deleted on termination. No access tested.

**ZEUS — sharing-de, sharing-se, sharing-gb.** Correct the earlier assumption
that no feeds exist. [Bamberg](https://zeus.city/api/v1/mds/gbfs/bamberg/system_information.json),
[Halmstad][se5] and [Cheltenham](https://zeus.city/api/v1/mds/gbfs/cheltenham/system_information.json)
have public 2.2 metadata without a licence. No GBFS grant identified on the
[terms page](https://zeusscooters.com/terms-and-conditions/).
[Regensburg](https://mobilithek.info/offers/699284021244211200) reports historical totals.

[Freiburg's offer](https://mobilithek.info/offers/-4044534561323674321)
explicitly licenses the municipal [WFS](https://geoportal.freiburg.de/wfs/gdm_sharing/gdm_sharing?SERVICE=WFS&REQUEST=GetCapabilities&VERSION=2.0.0)
under [DL-DE-BY 2.0](https://www.govdata.de/dl-de/by-2-0).
Commercial copying, caching, transformations and republication are allowed.
Use “Datengrundlage: ZEUS Scooters GmbH, https://zeusscooters.com”, link the
source and licence and mark changes. No share-alike. A two-feature GetFeature
sample of `ms:zeus` had points, reservation and disability flags, range and
rental links. The city advertises 60-second updates but the features have no
report time and the WFS supplies no return zones. This grant doesn't cover
other ZEUS feeds.

**Bolt, Lime, Voi — sharing-de, sharing-gb, sharing-ch, sharing-se and sharing-bg.**

- [Liverpool][gb1] points to the [Bolt agreement][gb3] §§1–2. Availability
  display is allowed via authorised interfaces. No misleading changes, no
  general dataset redistribution, no retention or display over 15 minutes
  behind the latest data. Even the trade name requires written permission.
  The apps name the operator and open plans can outlive the server cache.
- [Uppsala][se0] links [Lime's public GBFS terms][ch3] §§1–3. Internal
  non-commercial use only by default. Scooter display needs a specific legal
  mandate, attribution, at least minutely refresh and at most ten minutes'
  retention. Aggregation requires specific legal permission. Copying, modifying,
  publishing or building a database is otherwise restricted. The [Uppsala
  proposal][se2] concerns sharing with the city.
- [MOBIDROM][de0] lists eight Bolt cities, Lime in Dortmund and Essen and
  Voi, with five-minute updates. [CC BY-SA 4.0][de3] permits commercial sharing and changes with credit,
  licence link, change notice and share-alike for adaptations. This doesn't
  resolve the feed terms above. The 2.3 systems list required authorisation.
  Voi overlaps the existing German feed. [Antwerp Voi](https://api.voiapp.io/gbfs/be/7a4cb689-a2ee-409d-a5fe-49d2e8d50717/v2/335/system_information.json)
  has no 2.3 licence. [Voi](https://www.voi.com/mobility-partners) describes partner access.
- [Basel 100415][ch0] says CC BY 4.0 with Geodaten Kanton Basel-Stadt credit
  and an [OSM permission][ch2]. Its ten-minute cycle cannot meet Lime's
  refresh rule. [Swiss federal terms][ch4] allow commercial use with author,
  title and dataset link and require client identification for 2.3. No
  separate resolution of Lime's conditions found. Leave all seven Swiss
  Lime entries off. Nine Swiss Bird fleets were sparse or empty, [Uster][ch5] empty.
- **Existing coverage to clarify separately.** [MobiData BW](https://mobidata-bw.de/dataset/escootch)
  labels its bundle DL-DE-BY 2.0, but its own [Lime](https://api.mobidata-bw.de/sharing/gbfs/v3/lime_bw/system_information)
  and [Bolt](https://api.mobidata-bw.de/sharing/gbfs/v3/bolt_stuttgart/system_information)
  metadata still point to those operator terms. [Konstanz Hopp](https://api.mobidata-bw.de/sharing/gbfs/v3/hopp_konstanz/system_information)
  points to privacy information. The trade-name question also applies to the
  two Swiss Bolt feeds (Basel and Zürich) and eight Entur Bolt feeds, all
  conditional on request headers. Confirm which permissions pass through before
  expanding. This review of unused sources leaves existing integrations unchanged.

**Hopp — sharing-cy, sharing-is, sharing-hu, sharing-se, sharing-fo.**
[Paphos][cy2], [Limassol][cy3], [Reykjavík][is2], [Akureyri][is3],
[Békéscsaba][hu5] and [Kiruna][se3] point to a [privacy policy][is4].
[Service terms][is5] §10 require permission for content unless otherwise
allowed by law. No separate GBFS grant found. [Donkey Reykjavík][is7] declares
CC0 but [reported zero vehicles][is8]. [Cyprus Bolt][cy5] CC BY covers
station locations. [RideNow][cy6] describes rentals.

**Bird, Getaround — sharing-at, sharing-ch, sharing-va.**
[Wiener Neustadt][at5] and [Rome][va3] link a [missing agreement](https://www.bird.co/wp-content/uploads/2019/03/GBFS-Data-License-Agreement-2018-09-25.pdf).
[Transit partnerships](https://bird.co/transit/) give no substitute grant.
Getaround [Graz][at3] and [Innsbruck][at4] again had no cars on Monday
28 December. Direct 3.0 metadata ([Graz][at0], [Innsbruck][at1]) doesn't
establish one-way rentals. [WM Auto][at7] lists stations annually.

## French licence mismatches — sharing-fr

The [national catalogue](https://transport.data.gouv.fr/api/datasets?type=vehicles-sharing)
and the feeds still differ. The [French ODbL conditions](https://doc.transport.data.gouv.fr/le-point-d-acces-national/cadre-juridique/conditions-dutilisation-des-donnees/licence-odbl)
narrow share-alike to data of the same kind, granularity, time conditions and
geographic extent. [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)
allows commercial use, caching and transformation with attribution and
licence notice, and can require offering a derivative database under the
same terms. Keep the project's rule requiring a French access point record
that supports this treatment. Don't pick the easier licence or assume dual licensing.

| Network | Catalogue | Operator metadata on 28 December |
| --- | --- | --- |
| [Épinal](https://transport.data.gouv.fr/datasets/vls-vilvolt-agglomeration-depinal) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/epinal/en/system_information.json) |
| [Annecy](https://transport.data.gouv.fr/datasets/stations-velonecy-60-min-gbfs) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/annecy/en/system_information.json) |
| [Vélo Fluo Grand Est](https://transport.data.gouv.fr/datasets/vls-velo-fluo-grand-est) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/velo-fluo/en/system_information.json) |
| [Brest](https://transport.data.gouv.fr/datasets/velo-a-assistance-electrique-en-libre-service-velozef-en-temps-reel) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/brest/en/system_information.json) |
| [Avignon](https://transport.data.gouv.fr/datasets/donnees-velopop-temps-reel-sur-lagglomeration-du-grand-avignon-velos-electriques-en-libre-service) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/avignon/en/system_information.json) |
| [Pau](https://transport.data.gouv.fr/datasets/idecycle-velos-en-libre-service-au-standard-gbfs) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/pau/en/system_information.json) |
| [Pompey](https://transport.data.gouv.fr/datasets/velos-a-assistance-electrique-en-libre-service-velomoove-bassin-de-pompey) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/pompey/en/system_information.json) |
| [Auray](https://transport.data.gouv.fr/datasets/vls-aqta-auray-quiberon-terre-atlantique) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/auray-quiberon/en/system_information.json) |
| [Sens](https://transport.data.gouv.fr/datasets/service-brennus-a-velo) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/sens/en/system_information.json) |
| [Vichy](https://transport.data.gouv.fr/datasets/velos-en-libre-service-vivelo) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/vichy/en/system_information.json) |
| [Auxerre](https://transport.data.gouv.fr/datasets/donnees-gbfs-service-vls-dauxerre) | Licence Ouverte 2.0 | [HTTP 500, previous ODbL unresolved](https://gbfs.partners.fifteen.eu/gbfs/3.0/auxerre/en/system_information.json) |
| [Caen](https://transport.data.gouv.fr/datasets/liste-des-stations-velolib-et-disponibilite-en-temps-reel-4) | Unspecified | [ODbL 1.0](https://gbfs.partners.fifteen.eu/gbfs/3.0/caen/en/system_information.json) |
| [Metz](https://transport.data.gouv.fr/datasets/fichier-gbfs-eurometropole-de-metz) | Unspecified | [ODbL 1.0](https://gbfs.graoulib.fifteen.eu/gbfs/3.0/metz/en/system_information.json) |
| [Saint-Étienne](https://transport.data.gouv.fr/datasets/flux-temps-reel-velivert) | Licence Ouverte 2.0 | [ODbL 1.0](https://gbfs.sigma.fifteen.eu/gbfs/2.2/saint-etienne/en/system_information.json) |

## Other unresolved operators

| Audit ID | Evidence and decision |
| --- | --- |
| sharing-hr, sharing-gi | [Hvar][hr1] lists CC0 but [nextbike discovery][hr2] still failed. [Rijeka Hoppy][hr4] 3.0 [had no vehicles][hr5] on 28 December. [Gibraltar terms][gi1] §§8.2–8.3 limit service content to personal, non-commercial use and restrict automated retrieval. No Gibraltar feed grant found. |
| sharing-lv | [RIDE Riga][lv1] 3.0 has neither licence field. [Status][lv4] again had zero vehicles on 28 December. [City rules][lv6] describe zones only. |
| sharing-hu | [BKK][hu0] grants CC BY 4.0 for listed data with BKK Zrt. credit. [FUTÁR][hu1] needs an API key and its spaces field is a placeholder. No evidence that this covers [Inurba MOL Bubi][hu3] 2.3, which gives no licence. |
| sharing-fi | [HSL / Fifteen][fi1] ODbL outside the French conditions. [All 456 stations][fi2] closed on 28 December, consistent with [winter closure][fi3]. [Fintraffic][fi5] supports commercial reuse under CC BY 4.0 but [access][fi6] requires a key. |
| sharing-de, sharing-es, sharing-gb | swabi Augsburg and MugiBIKE Vitoria-Gasteiz remain outside the [French ODbL arrangement](../data-sources/transit.md#licences-of-the-sharing-systems). No Santander Cycles GBFS established. For Stirling and Swansea, [nextbike UK](https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_uk/gbfs.json) and [nextbike UU](https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_uu/gbfs.json) both failed discovery. |
| sharing-nl | [Check Amsterdam][nl7] and [Cooltra Nijmegen][nl8] use 3.0 with no explicit grant. Check's [74 zones](https://api.ridecheck.app/gbfs/v3/amsterdam/geofencing_zones.json) allow starts only for mopeds, which the planner would route as bikes. [Felyx](https://www.felyx.com/nl/support/faq.html) and its [Dutch terms](https://cooltrasftp.ecooltra.com/TERMS_CONDITIONS/TERMS_CONDITIONS_NL.pdf) require designated areas and a rack for bikes. [Nijmegen](https://maas.zeus.cooltra.com/gbfs/nijmegen/3.0/en/geofencing_zones.json) allows returns globally despite 170 polygons. No safe return rule established for the 260 available A300s sampled. |
| sharing-pt | [BORA!][pt2] 3.0 with no express data grant. On 28 December 37/39 [station reports][pt3] were within 15 minutes of the file timestamp, up from zero in the previous follow-up. [Rules][pt5] arts. 9(15) and 12(6) forbid even riding outside the bike's municipality. [Discovery][pt1] has no geofences for the 14 municipalities. [08–20][ptfaq] and [one hour per rental][ptops] also apply. [Lisbon GIRA][pt6] CC BY-SA 4.0 is daily. |
| sharing-sk | [White Bikes][sk2] 2.3 lacks a grant. [Open software][sk0] doesn't cover data, and [dock counts][sk3] can be null. [ANTIK Košice][sk4] 2.1 lacks terms and [all 302 stations][sk5] were empty. [BikeKIA][sk7] catalogue CC0 unconfirmed after [failed discovery][sk8]. |
| sharing-tr | [AAR Bike][tr0] via [LINKA][tr4] 2.3 specifies no licence despite [catalogue CC BY][tr1]. [Konya's own CC BY][tr8] covers locations. The audit found capacity errors, a distant test station and stale vehicle reports. |
| sharing-lu | [CIGL Esch][lu0] reserves rights. Its Vël’Ok map and [configuration][lu1] give no export grant. [CFL Mobility FLEX][lu3] CC BY 4.0 was dated 4 December in the audit and [requires return to origin][lu5]. |
| sharing-rs | [NS Bike terms][rs3] concern rentals and reserve rights. No public reuse terms for [the map counts][rs2] or proof of seasonal freshness. [SuBike][rs4] lists locations and [Anygo][rs5] advertises rentals. |
| sharing-si | [Gorenjska Bike][si0] had 73 stations in the audit, with no reliable observation time. [MM Ibis][si3] licenses its software annually. Neither that nor [rental terms][si4] establishes availability rights for Gorenjska, Pecikl or Postojna. |
| sharing-gr, sharing-mt, sharing-me, sharing-ro | [CityBikes terms][mt4] require prominent linked credit and warn that upstream data may lack open licensing. The [300 requests/hour][mt3] allowance cannot settle those rights. [ThessBike][gr4], [Patras][gr5] and [Athens][gr6] showed 2025 data. Other Cyclopolis leads lacked verified rights. [Greek NAP][gr7] lists software. [Tallinja][mt1] still showed 13 empty stations dated 26 December, with no grant in the [operator terms][mt6]. [Tivat][me0] was offline, [Budva][me6] paused and [Hop Montenegro][me4] has a user agreement only. Cluj below. |


## Other availability checks

Counts in this section are from **27 December** (coverage audit and
[follow-up with the planner](https://github.com/JannikHerter/openwebmap/pull/1202)).
The numbers describe those samples only. The links distinguish the source of the
data from the source of the operating rules.

| Audit ID | Source and decision |
| --- | --- |
| sharing-be | [Poppy][be0] grants CC BY 4.0 for the pickup resource. Credit Poppy, link the source and licence and mark changes. Discovery failed and the zone request was refused. The [parking rules][be3] differ by vehicle and area. No licensed live return polygons established. See Blue-bike above. |
| sharing-fr | [Orléans Métropole][fr0] publishes FlexO under [Licence Ouverte 2.0][fr3]. Commercial use, copying and adaptation with Kéolis Orléans Métropole and date of update. The export lacks the status time and return flags. Only 243 of 319 stands matched within 10 m in the follow-up. [Designated stands matter][fr2]. |
| sharing-cz | nextbike [IP][cz4], [KN][cz5] and [JC][cz6] declare CC0. No bikes in the 18/47/47 stations before [launch][cz0]. Recheck after New Year including inter-system returns. [Golemio][cz8] requires a token. |
| sharing-ie | [MOBY][ie0] and [Bleeper][ie1] already integrated under CC BY 4.0 with Dublin City Council and operator credits, five-minute polling and restricted returns. The additional audit sample found 1,777 potential starts, no proof of returns. The landed change checks type-specific zones and stands. |
| sharing-it | [Verona Bike][it0] already integrated with operator credit, [NLOD 2.0][it3] and Client-Identifier. [Trentino][it4] describes seven real-time CC BY 4.0 resources. Lavis and Trento requests failed and the prior check recovered no payload from any of the seven. |
| sharing-pl | [MEVO stations][pl2] and [availability][pl3] via Gdynia already in the catalogue. The [linked CC BY definition][pl4] resolves to 4.0. Keep client identification and station returns. Warsaw Veturilo discovery failed, recheck in spring. |
| sharing-li | LIEmobil already conditional via the Swiss publisher. The [MobiData copy][li3] had two current reports out of 37 and duplicate vehicles. |
| sharing-no | [Entur][no0] requires ET-Client-Name. 36 conditional feeds, no configuration change. The prior manifest check found 34 Getaround systems, no direct Dott replacement. [Bodø][no3], [Hyre and Otto][no1] require round trips, Alta was empty. [Hertz][no5] also requires same-site return. [Farte][no6] ended. Check [AtB][no7] next season. |
| sharing-nl | [OpenOV][nl1] links [CC BY-SA 3.0 NL][nl2]. Commercial copying and adaptation require NS OV-fiets/OpenOV credit, a licence link and changes marked, with adaptations shared alike. [NS][nl5] charges extra for returns elsewhere and rules them out for e-bikes. The feed doesn't support unrestricted one-way journeys. |
| sharing-mc | [MonaBike][mc4] already integrated with CAM credit. The direct 3.0 declaration by omission differs from [Mobility Database][mc6] CC BY. Use the existing version and identity guard. |
| sharing-es | [Zaragoza][es0] allows commercial reuse and adaptation under its [notice][es2]. Name the city, preserve update and reuse metadata, meaning and non-endorsement. Conflicting station states and old timestamps rule out this copy. Bizi already uses direct GBFS, checked against the [operator map][es3], alongside BicinRivas, Bicing, BIKI, BiciCoruña and Ganxeta. [Madrid][es4] requires [identification][es5] for dynamic data. |
| sharing-ro | [Sântana](https://santana.publicbikesystem.net/customer/gbfs/v3.0/system_information) already uses the direct 3.0 guard. [Sibiu][ro3] had no bikes, as did Hunedoara and Moinești. Dej and Târgu Mureș had weeks-old positives. [Cluj][ro6] was marked closed despite positive counts. No permission inferred from the CityBikes conversion. |

## Leads without an operator export

The [GBFS registry][al0] is a discovery aid. The following leads from the same
audit did not establish a licensed, usable live feed. They are links for a future
recheck, not evidence that no such service exists.

| Audit ID | Evidence and remaining gap |
| --- | --- |
| sharing-ad | [Cicland][ad0] and [AMTA][ad2] describe stations. No licensed inventory from them, [Izi][ad3] or the [pilot][ad4]. |
| sharing-al | [Tirana][al2] bicycle counts, [Shkodër][al3] plans and [Rentout][al5] bookings give no reusable live fleet. [BinBin][al1] reported leaving Tirana. |
| sharing-ba | nextbike already listed. [e-GO][ba4] reserves rights and [BinBin][ba6] lists locations. No authorised bulk availability. |
| sharing-bg | [Burgas][bg3] gives fleet totals, [SPARK][bg5] a consumer service. No live grant identified. Lime as above. |
| sharing-ee | [Tartu][ee0] CC BY 4.0 with Tartu Linnavalitsus credit covers capacity. No equivalent licence established for the live map or authorised Tallinn Bolt endpoint. |
| sharing-fo | [Hopp][fo1] is a historical lead. [Rent a Bike][fo4], [RentLocal][fo5] and [municipal plans][fo6] did not identify a live export. |
| sharing-gg, sharing-je | [EVie terms][gg2] cover rentals. [EVie][gg1] has round trips and Jersey also has one-way cars. Withdrawn bike schemes ([Guernsey][gg5], [Jersey][je3]). No licensed local live data. |
| sharing-im | [Visit Isle of Man][im1], [Cycle 360][im2] and [Liftshare][im3] are listings, hires or ride matching. |
| sharing-lt | [Cyclocity][lt1] already covered. [JUDU][lt2], [CityBee][lt5], [SPARK][lt6] and [Bolt][lt3] did not establish another licensed endpoint. |
| sharing-md | No authorised local feed established for [Bolt][md1], [amiGO][md4] or [FAST FOX][md5]. |
| sharing-mk | [BinBin][mk0] privacy information and [Avant2Go][mk2] parking locations give no vehicle data licence. |
| sharing-sm | [AASS][sm3] and [San Marino Experience][sm4] lack a licensed fleet export. [Corrente Rimini][sm6] is outside. |
| sharing-va | [Employee rentals][va0] and [Rome][va1] systems do not establish Vatican pickup rights. [Cooltra][va6] was empty. |
| sharing-xk | [CACTTUS / BinBin][xk0] and [Casper][xk3] describe apps. No permission to harvest a guest map. [Prishtina nextbike][xk5] CC0 already listed with corrected metadata link. |

[ad0]: https://cicland.ad/estacions/
[ad2]: https://www.amta.ad/ca/places/cicland-passeig-del-riu/cicland-passeig-del-riu
[ad3]: https://www.becier.ad/es/izi-2/
[ad4]: https://comusantjulia.ad/ca/actualitat/noticies/el-comu-posa-en-marxa-una-prova-pilot-de-micromobilitat-amb-patinets-electrics/
[al0]: https://raw.githubusercontent.com/MobilityData/gbfs/master/systems.csv
[al1]: https://www.kap.org.tr/tr/api/file/download/4028328da17e515d01a18cd47858492e#page=3
[al2]: https://opendata.tirana.al/transporti/
[al3]: https://bashkiashkoder.gov.al/wp-content/uploads/V-II-Propozimi-i-Planit-SUMP-Shkoder-.pdf#page=67
[al5]: https://rentout.ai/pdf/en_terms.pdf
[at0]: https://getaround.com/gbfs/v3/graz/system_information
[at1]: https://getaround.com/gbfs/v3/innsbruck/system_information
[at3]: https://getaround.com/gbfs/v3/graz/vehicle_status
[at4]: https://getaround.com/gbfs/v3/innsbruck/vehicle_status
[at5]: https://mds.bird.co/gbfs/v2/public/wienerneustadt/system_information.json
[at7]: https://www.mobilitaetsdaten.gv.at/daten/standorte-von-carsharing-wm-auto
[ba4]: https://e-go.ba/en/terms-of-use/
[ba6]: https://www.binbin.tech/en/locations/?country=bosnia-and-herzegovina
[be0]: https://transportdata.be/dataset/poppy-shared-car-availability-gbfs/resource/6b20fc12-f462-44d6-9a62-a94cf1c5fea3
[be3]: https://help.poppy.be/en/articles/248322-where-can-you-park-and-where-not
[bg3]: https://www.burgas.bg/bg/novini/100-velosipeda-shte-sa-na-razpolozhenie-na-burgazlii-ot-4-mart
[bg5]: https://www.spark.bg/en
[ch0]: https://data.bs.ch/api/explore/v2.1/catalog/datasets/100415
[ch2]: https://data-bs.ch/stata/dataspot/permalinks/20240822-osm-vektordaten.pdf
[ch3]: https://www.li.me/legal/public-gbfs-terms
[ch4]: https://github.com/SFOE/sharedmobility/blob/main/Access%20the%20data.md
[ch5]: https://mds.bird.co/gbfs/v2/public/uster/free_bike_status.json
[cy2]: https://api.hopp.bike/gbfs/cy-paphos/en/system_information.json
[cy3]: https://api.hopp.bike/gbfs/cy-cyprus/en/system_information.json
[cy5]: https://www.traffic4cyprus.org.cy/dataset/bolt
[cy6]: https://ridenow.tech/terms_en
[cz0]: https://nextbikeczech.com/servirujeme-kola-pribor-u-stolu-nesmi-chybet/
[cz4]: https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_ip/cs/system_information.json
[cz5]: https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_kn/cs/system_information.json
[cz6]: https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_jc/cs/system_information.json
[cz8]: https://api.golemio.cz/docs/static/output-gateway/openapi-public.json
[de0]: https://www.mobilitaetsdaten.nrw/api/ckan/de/dataset/e-scooter-sharing-nrw
[de3]: https://creativecommons.org/licenses/by-sa/4.0/deed.de
[dk2]: https://gbfs.api.ridedott.com/public/v2/roskilde/system_information.json
[dk3]: https://ridedott.com/terms-and-conditions/denmark/
[ee0]: https://www.arcgis.com/sharing/rest/content/items/a1eb7d891db049a58475994115da47fe?f=json
[es0]: https://www.zaragoza.es/web/espacio-de-datos/servicio/catalogo/6260
[es2]: https://www.zaragoza.es/sede/portal/aviso-legal
[es3]: https://bizi.zaragoza.es/es/mapa-de-disponibilidad
[es4]: https://datos.madrid.es/dataset/900021-0-bicimad-gbfs
[es5]: https://mobilitylabs.emtmadrid.es/sip/terms-of-use
[fi1]: https://gbfs.theta.fifteen.eu/gbfs/3.0/helsinki/en/system_information.json
[fi2]: https://gbfs.theta.fifteen.eu/gbfs/3.0/helsinki/en/station_status.json
[fi3]: https://www.hsl.fi/en/citybikes/helsinki
[fi5]: https://mobility.mobility-database.fintraffic.fi/
[fi6]: https://mobility.mobility-database.fintraffic.fi/gbfs/swagger-ui/doc.json
[fo1]: https://www.fm1.fo/hopp-torshavn-vann-aftur-i-landsraettinum/
[fo4]: https://rentabike.fo/useful-info/
[fo5]: https://www.rentlocal.fo/about
[fo6]: https://www.torshavn.fo/media/glclkmwk/gerdabo-k-fyri-by-ra-dsfundin-23-oktober-2025.pdf#page=22
[fr0]: https://data.orleans-metropole.fr/api/explore/v2.1/catalog/datasets/station_status_flexo
[fr2]: https://tao-mobilites.fr/fr/O6v-Velo.html
[fr3]: https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf
[gb1]: https://mds.bolt.eu/gbfs/3/412/system_information
[gb3]: https://bolt.eu/en/legal/micromobility/security-gbfs-license/
[gg1]: https://evieondemand.com/how-to-use-evie
[gg2]: https://evieondemand.com/terms-conditions
[gg5]: https://www.itv.com/news/channel/2023-04-04/evie-scraps-electric-bike-business-in-guernsey
[gi1]: https://behoppy.eu/terms-conditions/
[gr4]: https://api.citybik.es/gbfs/2/thessbike/station_status.json
[gr5]: https://api.citybik.es/gbfs/2/easybike-patra/station_status.json
[gr6]: https://api.citybik.es/gbfs/3/athens-bikes/station_status.json
[gr7]: https://data.nap.gov.gr/dataset/multimodal-trip-planner
[hr1]: https://mobilitydatabase.org/feeds/gbfs/gbfs-nextbike_ol
[hr2]: https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_ol/gbfs.json
[hr4]: https://hoppy.rideatom.com/gbfs/2304/v3.0/system_information
[hr5]: https://hoppy.rideatom.com/gbfs/2304/v3.0/vehicle_status
[hu0]: https://opendata.bkk.hu/data-sources
[hu1]: https://opendata.bkk.hu/docs/futar-openapi.yaml
[hu3]: https://gbfs.urbansharing.com/molbubi.hu/system_information.json
[hu5]: https://api.hopp.bike/gbfs/hu-bekescaba/en/system_information.json
[hu7]: https://gbfs.api.ridedott.com/public/v2/miskolc/gbfs.json
[ie0]: https://data.gov.ie/en_GB/dataset/moby-bikes
[ie1]: https://data.gov.ie/en_GB/dataset/bleeperbike
[im1]: https://www.visitisleofman.com/see-and-do/active-and-adventure/cycling/cycle-hire-and-tours
[im2]: https://www.cycle360.com/blog/bike-hire-on-the-isle-of-man-cycle-360/
[im3]: https://hub.liftshare.com/regional/isle-of-man
[is2]: https://api.hopp.bike/gbfs/reykjavik/en/system_information.json
[is3]: https://api.hopp.bike/gbfs/is-akureyri/en/system_information.json
[is4]: https://hopp.bike/privacy-policy/
[is5]: https://hopp.bike/tos
[is7]: https://stables.donkey.bike/api/public/gbfs/3.0/donkey_reykjavik/system_information.json
[is8]: https://stables.donkey.bike/api/public/gbfs/3.0/donkey_reykjavik/vehicle_status.json
[it0]: https://bikeverona.it/en/dati-aperti/tempo-reale
[it3]: https://data.norge.no/nlod/no/2.0
[it4]: https://dati.trentino.it/dataset/stazioni-bike-sharing-emotion-trentino
[je3]: https://www.channel103.com/news/jersey/evie-bikes-bleak-future-in-jersey-as-service-is-completely-removed/
[li3]: https://api.mobidata-bw.de/sharing/gbfs/v3/liemobil_liechtenstein/gbfs
[lt1]: https://api.cyclocity.fr/contracts/vilnius/gbfs/v3/station_status.json
[lt2]: https://judu.lt/atviri-duomenys/
[lt3]: https://bolt.eu/en/cities/kaunas/
[lt5]: https://citybee.lt/en/packages/
[lt6]: https://spark.lt/en/faq/
[lu0]: https://www.velok.lu/
[lu1]: https://www.velok.lu/js/config.js
[lu3]: https://data.public.lu/fr/datasets/flex-carsharing-by-cfl-1/
[lu5]: https://www.flex.lu/fr/comment-ca-marche
[lv1]: https://rideride.rideatom.com/gbfs/27/v3.0/system_information
[lv4]: https://rideride.rideatom.com/gbfs/27/v3.0/vehicle_status
[lv6]: https://www.riga.lv/lv/jaunums/koplietosanas-elektroskrejriteniem-un-velosipediem-noteiks-atruma-ierobezosanas-un-novietosanas-zonas
[mc4]: https://monaco.publicbikesystem.net/customer/gbfs/v3.0/system_information
[mc6]: https://mobilitydatabase.org/feeds/gbfs/gbfs-mona_bike
[md1]: https://bolt.eu/en/cities/chisinau/
[md4]: https://www.amigosharing.md/amigocar
[md5]: https://foxscooters.md/ro
[me0]: https://api.citybik.es/v2/networks/bicincitta-tivat
[me4]: https://hoplagit.com/en/user-agreement-me
[me6]: https://www.budva.me/clanak/zimska-pauza-sistema-javnih-bicikala-budva-bike-share
[mk0]: https://www.binbin.tech/en/gdpr-legal-obligations/
[mk2]: https://avant2go.mk/resources/locations
[mt1]: https://api.citybik.es/gbfs/3/tallinja-bike/station_status.json
[mt3]: https://docs.citybik.es/api/
[mt4]: https://docs.citybik.es/api/tos
[mt6]: https://www.publictransport.com.mt/terms-and-conditions/
[nl1]: https://gbfs.openov.nl/ovfiets/system_information.json
[nl2]: https://creativecommons.org/licenses/by-sa/3.0/nl/
[nl5]: https://www.ns.nl/service-en-contact/deur-tot-deur-diensten/ov-fiets
[nl7]: https://api.ridecheck.app/gbfs/v3/amsterdam/system_information.json
[nl8]: https://maas.zeus.cooltra.com/gbfs/nijmegen/3.0/en/system_information.json
[no0]: https://developer.entur.org/pages-mobility-docs-mobility-v2/
[no1]: https://api.entur.io/mobility/v2/gbfs/v3/manifest.json
[no3]: https://api.entur.io/mobility/v2/gbfs/v3/getaroundbodo/vehicle_types
[no5]: https://www.hertzbilpool.no/
[no6]: https://www.farte.no/bysykkel-avsluttes/
[no7]: https://www.atb.no/elsparkesykkel-og-elsykkel/aktuelt/elsykler-og-elsparkesykler-med-ny-ordning-i-2026
[no8]: https://gbfs.api.ridedott.com/public/v2/malvik/gbfs.json
[pl2]: https://otwartedane.gdynia.pl/dataset/stacje
[pl3]: https://otwartedane.gdynia.pl/dataset/dostepnosc
[pl4]: https://opendefinition.org/licenses/cc-by/
[pt1]: https://gbfs.primelayer.pt/gbfs-smartmobility/gbfs/v3/gbfs.json
[pt2]: https://gbfs.primelayer.pt/gbfs-smartmobility/gbfs/v3/system_information.json
[pt3]: https://gbfs.primelayer.pt/gbfs-smartmobility/gbfs/v3/station_status.json
[pt5]: https://files.diariodarepublica.pt/2s/2025/04/081000000/0057300580.pdf#page=6
[pt6]: https://dados.emel.pt/en_GB/dataset/57181518-0708-4fb5-a7d1-69875dee8478/resource/6636f49a-cc67-4c1b-942a-43c58d427518/download/documentacao_girastations.html
[ptfaq]: https://www.cimvdl.pt/bora/faq/
[ptops]: https://www.cimvdl.pt/bora/como-funciona/
[ro3]: https://sibiu.publicbikesystem.net/customer/gbfs/v3.0/station_status
[ro6]: https://api.citybik.es/gbfs/3/clujbike/system_information.json
[rs2]: https://app.nsbike.rs/stanje
[rs3]: https://nsbike.rs/uslovi-koriscenja/
[rs4]: https://suparking.rs/en/subike-3/
[rs5]: https://play.google.com/store/apps/details?hl=en&id=anygo.ct.ms
[se0]: https://data.lime.bike/api/partners/v2/gbfs/uppsala/system_information
[se2]: https://www.uppsala.se/contentassets/b61c2f7c8377425da0a81693e1e5749a/5.-nya-villkor-vid-markupplatelse-for-elsparkcyklar.pdf#page=8
[se3]: https://api.hopp.bike/gbfs/se-kiruna/en/system_information.json
[se5]: https://zeus.city/api/v1/mds/gbfs/halmstad/system_information.json
[si0]: https://gbike.scbikes.com/api/stations/public-list-with-bikes?format=json
[si3]: https://www.scbikes.com/en/cooperate-with-us/
[si4]: https://www.gorenjska.bike/documents/gorenjskabike/Dokumenti/Splosni-pogoji-in-pravila-uporabe_scan-pdf.pdf
[sk0]: https://cyklokoalicia.sk/biele-bicykle/
[sk2]: https://whitebikes.info/gbfs/en/system_information.json
[sk3]: https://whitebikes.info/gbfs/en/station_status.json
[sk4]: https://gbfs.sharing.antik.sk/v2/antiksharing_ke/en/system_information.json
[sk5]: https://gbfs.sharing.antik.sk/v2/antiksharing_ke/en/station_status.json
[sk7]: https://mobilitydatabase.org/feeds/gbfs/gbfs-nextbike_ak
[sk8]: https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_ak/gbfs.json
[sm3]: https://www.aass.sm/site/home/trasporti.html
[sm4]: https://www.sanmarinoexperience.com/it/la-tua-vacanza-outdoor/
[sm6]: https://corrente.app/pagina/rimini/
[tr0]: https://aarbike.com.tr/
[tr1]: https://mobilitydatabase.org/feeds/gbfs/gbfs-linka_aar_bike
[tr2]: https://creativecommons.org/licenses/by/4.0/
[tr4]: https://app.linkalock.com/api/gbfs/D2uRLGw8vBa2FJxa8/system_information.json
[tr8]: https://acikveri.konya.bel.tr/dataset/paylasimli-kiralik-bisiklet-istasyonlari-konumlari
[va0]: https://vaticanstate.va/it/novita/3573-da-febbraio-noleggio-a-medio-e-lungo-termine-auto-ibride-a-basso-impatto-ambientale-seconda-fase-del-programma-per-i-dipendenti-a-cura-dei-servizi-economici-e-mobilita-del-governatorato.html
[va1]: https://romamobilita.it/wp-content/uploads/2025/02/TM2-pagine.pdf#page=2
[va3]: https://mds.bird.co/gbfs/v2/public/rome/system_information.json
[va6]: https://maas.zeus.cooltra.com/gbfs/rome/3.0/en/vehicle_status.json
[xk0]: https://www.cacttus.com/projects/binbin-mobilitet-smart-urban
[xk3]: https://itp-prizren.com/tenant/casper-scooter/
[xk5]: https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_gs/en/system_information.json
