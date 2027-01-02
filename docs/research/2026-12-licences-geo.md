# Which extra places and addresses can we publish?

Checked 2026-12-28 in the publishers' catalogues, terms and download metadata. **Enable
RenderSEO and Birdeye in Overture Places.** Keep the existing address registers and zone
boundaries. The [country coverage table](../data-sources/coverage.md) has no
column for general POIs, addresses, basemap layers or emission zones. The candidates here
come from the import lists, their exclusions and earlier research.

## Overture Places

The [December release](https://stac.overturemaps.org/2026-12-16.0/places/place/collection.json)
marks the collection licence as `other`. Its `rel=license` points to the Foundation's
[per-source grants](https://docs.overturemaps.org/attribution/#places). Its
[December Places table](https://docs.overturemaps.org/guides/places/) names the contributors
together with Overture, the licence and the number of features in that release.
[Contributors](https://overturemaps.org/contributing-data-to-overture/) are asked to confirm
they can release the data under compatible terms.

| Source in the release | Worldwide | Regional candidates previously excluded | Decision |
|---|---:|---:|---|
| RenderSEO | 2,208 | 21 | CDLA-Permissive-2.0, include |
| Birdeye | 11,227 | 20 | CDLA-Permissive-2.0, include |

The counts in the last regional `data/overture/stats.csv` (27 December) for sources outside
the list are **before** category selection and duplicate removal. These are candidates with
a name, taxonomy, in-region coordinates and country, confidence at least 0.8 and open or
unspecified operating status. The next build will count how many survive. The SQL test
passes both through to the tile and search inputs and still rejects an unknown contributor.

- Use only the published [GeoParquet files](https://docs.overturemaps.org/getting-data/cloud-sources/).
  The public S3 listing for `release/2026-12-16.0/theme=places/type=place/` returned a file.
  Keep the monthly import and [release review](../data-sources/overture-places.md#a-new-release).
  The [60-day window](https://docs.overturemaps.org/release-calendar/) describes availability on
  Overture's storage. We need no calls to [RenderSEO's directory
  network](https://www.renderseo.com/directories-partners) or [Birdeye's subscription
  services](https://birdeye.com/terms/). No right to extract their other listings or reviews
  is inferred from this grant.
- [CDLA-Permissive-2.0 §§1–3](https://cdla.dev/permissive-2-0/) allows commercial use,
  local copies, changes and redistribution. Make the agreement text available with shared
  data, including modified data. There is no share-alike or mandatory credit, and no
  restriction on results. We name each source on its card and in the web and Android credits
  with a link to the agreement. The same grant covers Meta, Microsoft, BrightQuery, Uberall,
  PinMeTo, Krick, DAC and OpenTravel. AllThePlaces stays CC0. Foursquare stays Apache-2.0
  with its notice, excluded by [confidence](../data-sources/overture-places.md#the-confidence-limit).
- Selecting only places missing from OSM makes the selection an [OSM derivative
  database](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Horizontal_Map_Layers_-_Guideline).
  The [ODbL §§4.3–4.6](https://opendatacommons.org/licenses/odbl/1-0/) credit, share-alike
  and offer of the [method](../data-sources/overture-places.md#licence) still apply to the
  map, search and offline distribution. The other [map layers](../data-sources/map-layers.md)
  had no disabled general POI or basemap publisher awaiting permission.

## Other place data

- **UK Food Standards Agency.** [Open files](https://ratings.food.gov.uk/open-data),
  [terms](https://ratings.food.gov.uk/terms-and-conditions) and [OGL 3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
  allow commercial copying, adaptation and republication with source attribution, without
  share-alike. Exclude logos and third-party rights. The [API guidance](https://api.ratings.food.gov.uk/Help/BestPractices)
  prefers local processing of authority files for regular full refreshes. Keep for comparison.
  In [Cambridge](2026-12-places-followup.md#missing-food-businesses-in-the-uk), registrations
  included private kitchens and shared points, with no reliable visitor entrance or open status.
- **GeoNames.** The [town sample](2026-12-natural-language-search.md) tested ambiguity.
  [Daily extracts](https://www.geonames.org/export/) are CC BY, allowing commercial copies,
  changes and redistribution with credit. The web service has separate account and credit
  limits. The experiment identified no missing register or POI feed to import.

## Address registers

The [earlier measurements](../data-sources/addresses.md#left-out) explain why the following
registers were left out. A change in the licence list alone would not resolve those issues.
For [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en), commercial use,
storage, adaptation and redistribution are allowed. Keep attribution, source and licence
links and supplied notices, identify changes and preserve earlier indications of changes.
There is no share-alike term. This concerns copies of the data. A hosted service can have
its own access conditions.

| Publisher and check | Decision |
|---|---|
| Bavaria, LDBV [HK-BY](https://www.ldbv.bayern.de/produkte/liegenschaftsinformationen/hauskoordinaten.html), [usage rights](https://www.ldbv.bayern.de/produkte/nutzungsrechte_kosten/nutzungsrechte.html) and [open catalogue](https://geodaten.bayern.de/opengeodata/) | Order through customer service, €0.15 per object before discounts, €100 minimum. Navigation is an example use. No open HK-BY download or permission to republish the register found. Keep OSM. |
| [OpenAddresses](https://openaddresses.io/) and [Batch API](https://batch.openaddresses.io/docs) | Separate licences per source. A statement that the collection is open cannot replace the original grant. No account or separate import needed for registers already available directly or through Overture. |
| Netherlands, Kadaster [BAG Atom](https://service.pdok.nl/lv/bag/atom/bag.xml) and [features API](https://api.pdok.nl/kadaster/bag/ogc/v2) | The monthly Atom feed says CC0, the API reports Public Domain Mark 1.0. No rights obstacle identified for the CC0 data. OSM already imports BAG. Most sample misses were obscure suffixes. |
| Faroe Islands, Umhvørvisstovan [Adressur](https://www.foroyakort.fo/vevtaenastur), [Faroese](https://www.foroyakort.fo/um-foeroyakort/bruksraettur-og-treytir) and [English terms](https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english) | Commercial copies, changes and sharing allowed. Credit the agency, dataset and date or service, include the terms downstream and name the agency on the front page if other sources appear there. No endorsement or nautical navigation. Only seven additions. |
| Latvia, VZD [Valsts adrešu reģistrs](https://data.gov.lv/dati/eng/dataset/varis-atvertie-dati) | CSV and SHP, CC BY 4.0. Only 135 additions. |
| Denmark, DMI [DAR](https://danmarksadresser.dk/om-adresser/danmarks-adresseregister-dar) and [Dataforsyningen](https://dataforsyningen.dk/terms) | Free access. The [linked record](https://dataforsyningen.dk/data/4729) returned 404, DAWA documentation failed to resolve, and [Datafordeler](https://datafordeler.dk/dataoversigt/danmarks-adresseregister-dar/) timed out. The current general page directs users to dataset-specific terms. Could not reconfirm attribution for this copy. 99.7% already covered. |
| Norway, Kartverket [Matrikkelen – Adresse Leilighetsnivå](https://kartkatalog.geonorge.no/api/search?text=Matrikkelen%20Adresse%20Leilighetsniv%C3%A5&limit=1) and [terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk) | The catalogue marks the Kartverket product open, with weekly national files. Kartverket applies CC BY 4.0 to free products. Check external layers separately. 99.5% already covered. |
| Serbia, RGZ [Адресни регистар](https://data.gov.rs/sl/datasets/adresni-registar/) and [Serbian open data licence](https://data.gov.rs/sr/terms/) §§2–6 | House geometry in CSV and GPKG. Commercial copies, combination, changes and sharing allowed with agency, date, download URL and changes. No share-alike. Already assessed and left out for coverage (96.7%). |
| Czechia, ČÚZK [RÚIAN](https://cuzk.gov.cz/Predpisy/Podminky-poskytovani-prostor-dat-a-sitovych-sluzeb/Podminky-poskytovani-prostorovych-dat-CUZK.aspx) | Open exchange data under CC BY 4.0. Keep metadata, credit ČÚZK with year and describe changes. Overture loses the house versus cottage numbering distinction and worsened first results. |
| Lithuania, Registrų centras [address points](https://data.gov.lt/datasets/1351/), [text](https://data.gov.lt/datasets/1342/) and [localities](https://data.gov.lt/datasets/1287/) | All three CC BY 4.0. Overture's genitive place names would reach search. The separate [INSPIRE dataset](https://data.gov.lt/datasets/3546/) says CC BY-ND 4.0, unsuitable for publishing adapted data. |

The Austrian, Swiss, French and Polish leads in the [expansion audit](2026-12-expansion-audit.md)
and all ten additional German states are [already used](../data-sources/addresses.md#licences).
This review sent no notice to Lower Saxony. The operator tracks the
[LGLN address notice](../data-sources/licence-requests.md#lgln-address-notice).

## Low-emission zones

- **Germany.** The 2010 reference in the [feature survey](2026-11-feature-gap.md) is historical.
  The [Umweltbundesamt overview](https://gis.uba.de/website/umweltzonen/) lists 35 active
  and 23 abolished zones, content dated 26 August 2026. Its [active polygon layer](https://datahub.uba.de/server/rest/services/Lu/LU_UWZ_DFV_LRP/MapServer/7?f=pjson)
  returned 60 features on a count query. Feature count is distinct from zone count.
  [UBA section C](https://www.umweltbundesamt.de/datenschutz-haftung) allows commercial
  copying, alteration, combination and redistribution of §12a EGovG data with UBA and
  change credit. Its default for its own web graphics is BY-NC-ND. The map credits UBA
  **and the Länder**, with municipal inputs. The [service record](https://datahub.uba.de/portal/sharing/rest/content/items/0be9d19d9dee4b41a18951faf3e2df52?f=pjson)
  has no licence entry establishing coverage of the combined polygons. Keep OSM until
  that is clear. Use the table to check dates.
- **Netherlands.** [NDW terms](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden)
  default to CC0 unless the product overrides them. Commercial use, caching, alteration
  and redistribution allowed, credit appreciated, no share-alike. The [GeoJSON](https://data.ndw.nu/api/rest/static-road-data/emission-zones/v1/map)
  already supplies the Dutch zones. The [daily DATEX II file](https://docs.ndw.nu/en/producten/emissiezones/)
  remains unsuitable for driver advice because of the [checked rule mismatches](../data-sources/lez.md#limits).
- **Belgium, Austria and France.** The [Belgian authority pages](../data-sources/lez.md#euro-classes-for-cars)
  were used to check OSM. No separate publisher feed was excluded on rights grounds.
  The [IG-L and Crit'Air leads](2026-12-expansion-audit.md) concern how vehicle restrictions
  are represented. They identify no additional register awaiting a licence decision.
