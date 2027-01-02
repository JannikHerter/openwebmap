# Which photos and place data can we show? (28 December 2026)

A public viewer can show an image without giving us the right to store a copy and
serve it from our own domain. [Our proxy](../decisions/0005-places-media-proxy.md)
does both. I used the browser to check publisher terms and catalogue records
where I could find them. The six country samples below come from the 27 December audit.
The earlier measurements describe those samples only.

**No new feed qualified.** The gaps with clear terms still have problems with
availability, location accuracy, relevance or privacy. No coverage count changes.

## Street photos

- **`street-ro` · 3D Discovery.** The [Romanian survey description](https://3ddiscovery.ro/inventar-gis-imagini-360/)
  and [Spatial Reality demo](https://3ddiscovery.ro/en/spatial-reality/) describe
  client access, face and plate blurring and a separate publication on Mapillary.
  [Section 2](https://3ddiscovery.ro/termeni-si-conditii/) explicitly prohibits
  unauthorised reproduction and use, including images. No permission for our cache,
  thumbnails or redistribution. The [national catalogue](https://data.gov.ro/api/3/action/package_search?q=panoramice&rows=1)
  still returned zero for `panoramice`.
- **Mapillary (Meta).** [Terms §5(a)](https://www.mapillary.com/terms) still exclude
  apps with real-time route guidance. [Support confirmed](2026-12-mapillary.md#summary)
  that this includes us even outside the navigation screen. Image licences, a logo,
  an API key or switching off prefetching cannot resolve that. A photographer can
  publish independently on Commons or Panoramax. Check that copy on its own merits.
- **`street-pt` · Lisbon.** Both [Rua de São Nicolau](https://commons.wikimedia.org/wiki/File:Rua_de_Sao_Nicolau_in_Lisbon,_Portugal_(55180118487).jpg)
  and [Rua Áurea](https://commons.wikimedia.org/wiki/File:Looking_down_Rua_Aurea_in_Lisbon,_Portugal_(55181211553).jpg)
  credit Philip Mallis under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  Commercial copies and caching are allowed. Credit the photographer, link the
  file and licence, mark changes and share adaptations alike. The earlier visual
  check found an unblurred face and plate on Rua Áurea. [Privacy and personality
  rights](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)
  remain separate. The 50 nearby files included food and interiors. No reliable
  street sequence or blur flag, so keep the Commons panorama search narrow.
  [Vias e Ruas](https://dados.cm-lisboa.pt/dataset/vias-e-ruas) offers street
  geometry under CC Attribution. [Olh'o'posto](https://api.panoramax.xyz/api/instances/olhoposto)
  already participates in Panoramax (charger photos, default CC BY-SA 4.0).
- **Grab / KartaView (both samples).** [§4](https://kartaview.org/terms) covers
  the imagery under CC BY-SA 4.0 with “© Grab and KartaView Contributors”.
  The same copying and adaptation rules apply. The [API FAQ](https://kartaview.org/doc/faq)
  gives anonymous clients 100 requests per hour, shared by everyone using our proxy.
  The API now answers. At 150 m it still returned empty lists in
  [Bucharest since 2022](https://api.kartaview.org/2.0/photo/?lat=44.435&lng=26.102&radius=150&startDate=2022-01-01)
  and [Lisbon since 2024](https://api.kartaview.org/2.0/photo/?lat=38.71&lng=-9.139&radius=150&startDate=2024-01-01).
  Only Bucharest gained a first hit in the [seven-point comparison](2026-12-coverage-followup.md#street-photos),
  from 2021 at the latest. No additional lookup for these results.

### Public surveys

- **Berlin.** The [Senate project](https://www.berlin.de/sen/uvk/mobilitaet-und-verkehr/verkehrspolitik/forschungs-und-entwicklungsprojekte/laufende-projekte/vermessungstechnische-strassenbefahrung-1076915.php)
  describes anonymisation and internal use of panoramas and point clouds.
  [Berlin Open Data](https://daten.berlin.de/datensaetze?search=Stra%C3%9Fenbefahrung)
  returned no matching dataset. The [2025 agreement on the 2021/22 images](https://wiki.openstreetmap.org/wiki/Berlin/Stra%C3%9Fenbefahrungsbilder-Freigabe)
  permits OSM contributors to derive OSM data. It grants no right to republish
  the photos. Keep the [Senate request](../data-sources/licence-requests.md) open
  pending privacy clearance and terms for the actual imagery.
- **Hamburg.** The [transparency register entry](https://suche.transparenz.hamburg.de/dataset/360-panoramabilder-mit-lidar-aufnahmen-fuer-oeffentliche-strassen-in-hamburg)
  for 360° images with LiDAR has DL-DE-BY 2.0 on the procurement documents.
  Its one resource is the award and specification file. No panorama release there.
- **Luxembourg.** The national catalogue returned zero for
  [panoramique](https://data.public.lu/api/1/datasets/?q=panoramique&page_size=5)
  and [mobile mapping](https://data.public.lu/api/1/datasets/?q=mobile%20mapping&page_size=5).
  No image service or grant established by those searches.
- **North Rhine-Westphalia.** [Open.NRW](https://open.nrw/suche?volltext=Panoramabilder)
  returned no dataset for “Panoramabilder”. This leaves rights unresolved, even
  where a municipality has commissioned its own survey.
- **Flanders.** [IMAGE-V's ownership notice](https://image-v.be/360-beeldendatabank/)
  says the Flemish project ended in June 2019. IMAGE-V has exclusive rights to
  the 2014–16 panoramas. Earlier access for government participants gives us no
  redistribution right. The viewer and orderable updates carry no open grant here.
- **Amsterdam.** [Kernregistratie Panoramabeelden](https://data.overheid.nl/dataset/jtwywakh0dstkg)
  is CC BY 4.0, already [represented in Panoramax](2026-12-street-imagery.md#sources).
  Keep per-picture terms. [Foxel](https://api.panoramax.xyz/api/instances/foxel)
  defaults to CC BY-NC-SA 4.0 and stays excluded.
- **Commercial imagery.** [Cyclomedia](https://www.cyclomedia.com/en-us/policy#terms)
  requires prior written permission for republication of website information.
  [HERE §4](https://www.here.com/en-gb/terms/here-end-user-terms) gives a limited
  personal licence. [Apple Maps](https://www.apple.com/legal/internet-services/maps/terms-en.html)
  restricts copying, extraction and competing services. [Google Maps Platform](https://cloud.google.com/maps-platform/terms)
  rules out rehosting, bulk Street View downloads and saving reviews, with caching
  limited to specific exceptions. No open proxy source established for any of these.

## Public toilets and drinking water

[Seven registers](../data-sources/facilities.md#sources-and-reuse) are already used.
That page records the filters, download limits, links and credits. I rechecked the
licences against the following records.

- **`nearby-at`.** [Graz](https://www.data.gv.at/api/hub/search/datasets/oeffentliche-wc-anlagen-graz)
  and Vienna's [WCANLAGE2OGD](https://www.data.gv.at/api/hub/search/datasets/146384fc-3f64-4482-a78a-2f082411a27d)
  and [TRINKBRUNNENOGD](https://www.data.gv.at/api/hub/search/datasets/2ed52078-7e55-40ea-8036-0d89118a06f4)
  distributions specify CC BY 4.0. Commercial reuse, copying and adaptation
  with attribution, licence link and change notice. [Vienna asks for](https://digitales.wien.gv.at/ogd-nutzungsbedingungen/)
  “Datenquelle: Stadt Wien – data.wien.gv.at”. Both advertised WFS 1.1.0
  GetFeature URLs (`outputFormat=json`) returned HTTP 500 and zero bytes again.
  Keep Graz only until Vienna's active flags, access conditions and fountain
  types can be checked. Misters and dog fountains must stay out.
- **`nearby-fr`.** [Eau de Paris](https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/fontaines-a-boire)
  and [Ville de Paris](https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/sanisettesparis)
  both specify ODbL. Keep the attribution and public share-alike export of both
  transformed registers. [Lyon](https://www.data.gouv.fr/datasets/toilettes-publiques-de-la-commune-de-lyon)
  offers [Licence Ouverte 2.0](https://www.data.gouv.fr/pages/legal/licences/etalab-2-0) (commercial reuse and adaptation with source and
  update date). In the previous check only 32 of 138 sites matched within 25 m.
  Named matches were up to 205 m off and separate sites shared coordinates.
  Leave Lyon out until locations and access can be trusted.
- **`nearby-de`.** [SenMVKU toilets](https://daten.berlin.de/datensaetze/offentliche-toiletten-wfs-ad2c0c24)
  and [BWB water](https://daten.berlin.de/datensaetze/trinkwasserbrunnen-wfs-47dba2c3)
  both carry DL-DE-Zero 2.0. Commercial copies and changes require no attribution.
  This applies to those registers independently of the street survey.
- **`nearby-nl`.** [RIVM / Drinkwaterkaart](https://datacatalogus.rivm.nl/dataset.xhtml?persistentId=doi:10.21945/BBC9E2D1-01B7-4942-B3D0-5C9F23A8FEC7)
  specifies CC0, with a suggested citation. [Amsterdam's terms](https://maps.amsterdam.nl/open_geodata/terms.php)
  permit commercial use and adaptation. Keep those terms and the free-original
  notice when redistributing a dataset, avoid implied endorsement and city marks.
  Attribution is optional. No municipal photographs imported.

## Place photos and descriptions

- **Commons.** The [extra interior and night views](2026-12-places-followup.md#more-photos-of-known-places)
  excluded four Free Art License files and one custom credit. [FAL 1.3 §§2–4](https://artlibre.org/licence/lal/en/)
  allow commercial copying and adaptation. Supply the authors, access to the
  original and the licence, identify modifications and share adaptations under
  the same or a compatible licence. The work must remain separately accessible.
  **Adding a link for `FAL` alone would miss credits.** Compare [imageinfo](https://commons.wikimedia.org/w/api.php?action=query&pageids=117653129%7C21956342&prop=imageinfo&iiprop=extmetadata&format=json&formatversion=2)
  with these two FAL file pages. [St Matthias](https://commons.wikimedia.org/wiki/File:Berlin_Winterfeldtplatz_asv2021-11_img3.jpg)
  asks for “A.Savin, Wikipedia” where `Artist` gives only “A.Savin”.
  [Berlin TV tower](https://commons.wikimedia.org/wiki/File:Berlin_-_Berliner_Fernsehturm4.jpg)
  has a username in `Artist` and requests a full name and linked website in
  `Permission`. The current request omits that field. [Bmz](https://commons.wikimedia.org/wiki/Template:Bmz)
  permits use with a specific Amsterdam department credit. The generic
  “Attribution” label cannot identify that grant. [GFDL §2](https://www.gnu.org/licenses/fdl-1.3.html#section2)
  requires the licence and notices with copies. The extra lookup rejects FAL,
  GFDL and generic “Attribution” labels. It cannot detect custom instructions
  on CC files either. Primary gallery paths such as P18 can still return FAL
  and [GFDL](2026-12-nearby-results.md#attribution-of-the-row-thumbnails).
  This existing credit gap needs separate review.
- **Flickr / Openverse.** [Flickr's API terms](https://www.flickr.com/help/terms/api)
  require an appropriate key, a commercially reusable photo licence for commercial use,
  removal of cached photos made private and removal within 24 hours on owner request.
  [Openverse](https://docs.openverse.org/terms_of_service.html) does not verify
  the licences and requires compliance with the host's terms. No general right
  to mirror the results and [no reliable place link](2026-12-place-photos.md#sources-considered).
- **Railway Stations.** [The publisher](https://map.railway-stations.org/impressum)
  distinguishes CC0 and CC BY-SA per photo. Rechecked the [Belgian listing](https://api.railway-stations.org/photoStationsByCountry/be).
  Of 565 active stations, 423 had a CC0 photo without the outdated flag.
  [Luxembourg](https://api.railway-stations.org/photoStationsByCountry/lu)
  still had none. Rights were already clear for this sample. The station records
  have country, station ID, short code, name and coordinates. Our place lookup
  has no corresponding railway identifier. Every sampled station in the
  [eight-city check](2026-12-place-photos.md#measured-coverage) already had
  a photo after the Commons changes. Prove matching and first-photo gains
  before adding a new proxy host. No assumption of face or plate blurring.
- **Descriptions and guides.** [Wikimedia's reuse terms](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use#7._Licensing_of_Content)
  and [Wikivoyage](https://en.wikivoyage.org/wiki/Wikivoyage:Copyleft) allow
  attributed reuse of article text under CC BY-SA 4.0. Link the article and
  licence and mark adaptations, retaining share-alike. A listing is editorial
  content, not a visitor rating. [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing)
  statements are CC0. That covers the description and file reference, while a
  linked image or [brand logo](https://www.wikidata.org/wiki/Property:P154)
  has its own rights. The [Name Suggestion Index](https://github.com/osmlab/name-suggestion-index)
  uses BSD-3-Clause. Matching a brand that way neither licenses its logo nor
  establishes a branch photo.

## Reviews, inspections and food businesses

- **Mangrove and lib.reviews.** [Mangrove §8](https://mangrove.reviews/terms)
  permits commercial reuse with credit, source, licence and changes identified.
  The [standard](https://open-reviews.net/standard/) defaults to CC BY 4.0
  only for a missing licence. Keep the existing per-review checks and links,
  including BY-SA, for the mirror and attached media. Generated summaries
  lack verified provenance and stay out. [lib.reviews](https://lib.reviews/terms)
  releases review text under CC BY-SA and warns about third-party material.
  Its [daily dumps](https://lib.reviews/static/downloads/dumps) overlap the
  [existing imports](2026-12-ratings-reviews.md#other-open-sources). No new
  set of independent reviews established. A bridge repost adds no new visit.
- **MapKy / fooodz.** [MapKy](https://github.com/gillohner/mapky-app) stores
  user-owned content on Pubky. The MIT licence on its [record definitions](https://github.com/gillohner/mapky-app-specs)
  does not grant rights to the reviews. No verifiable fooodz publisher or content
  licence located under that spelling. [AT Protocol guidelines](https://atproto.com/guides/product-guidelines)
  give no blanket licence to copy posts. Both remain unresolved.
- **Commercial reviews.** [Tripadvisor's API](https://tripadvisor-content-api.readme.io/reference/caching-policy)
  permits caching only location IDs. [Yelp](https://www.yelp.com/static?p=tos)
  restricts copying and redistribution. [Foursquare consumer terms](https://foursquare.com/legal/terms/foursquare-consumer-services-terms-of-use/)
  limit use to non-commercial purposes. Its [open POI records](../data-sources/overture-places.md#licence)
  are separate. [Michelin](https://guide.michelin.com/en/terms-of-use)
  reserves database rights and restricts copying the Guide. No review or
  selection import. OSM hotel classifications remain distinct from review scores.
- **Belgium.** [FAVV / AFSCA](https://favv-afsca.be/nl/gebruiksvoorwaarden)
  permits copying only for non-commercial purposes with source and date.
  Multimedia needs prior permission. Exclude its hygiene ratings.
- **Netherlands.** The [NVWA catalogue](https://data.overheid.nl/dataset/inspectieresultaten)
  says CC0 and available, but its [RDF distribution](https://data.overheid.nl/dataset/inspectieresultaten/rdf)
  says “Databron nog niet beschikbaar” and links to a planned dataset.
  The [inspection viewer](https://www.openbare-inspectieresultaten.nvwa.nl/bedrijfsinspecties/horeca-ambacht-en-retail)
  describes results and a two-year recency rule. No downloadable register found.
  [NVWA's CC0 default](https://www.nvwa.nl/service/copyright) excludes photos
  and video and preserves third-party rights. The [export request](2026-12-ratings-reviews.md#other-open-sources) remains relevant.
- **Germany.** [Topf Secret](https://fragdenstaat.de/kampagnen/lebensmittelkontrolle/)
  obtains individual reports. [FragDenStaat §5](https://fragdenstaat.de/nutzungsbedingungen/)
  covers users' own contributions with CC0 and gives its view on official works.
  That does not clear every attachment, third-party work or personal detail.
  No general import.
- **UK.** [FSA terms](https://ratings.food.gov.uk/terms-and-conditions)
  apply [OGL 3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
  to ratings data. Credit the source, keep ratings current or show the update date,
  and exclude protected logos and graphics. The [Cambridge sample](2026-12-places-followup.md#missing-food-businesses-in-the-uk)
  included shared points and canteens. Registration alone cannot locate a public
  entrance or verify that customers can visit. Keep the register for comparison
  only. Even for existing cards, the 80 exact names within 150 m in Cambridge
  were candidate matches. We have no validated way to tie an inspection to
  the correct business at a shared site or after a change of operator.

## Inside venues and menus

[Venue outlines, floors](../data-sources/venues.md) and [menu links](2026-12-menus.md)
already come from [OpenStreetMap](https://www.openstreetmap.org/copyright)
under ODbL. The open database covers the recorded URL. The publisher of each
linked PDF, photo, description or ordering page controls its content.
[Schema.org's terms](https://schema.org/docs/terms.html) license the vocabulary,
including [Menu](https://schema.org/Menu). They give no general permission to
cache or republish a restaurant's dishes, descriptions, prices or images.
Keep outbound links and avoid fetching arbitrary hosts through the proxy.
