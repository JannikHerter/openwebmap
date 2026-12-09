# Mapillary as a street-photo source (2026-12-09)

Question: how much would Mapillary add to our street photos (today Panoramax only), and is
it worth asking Mapillary in writing whether our setup is allowed? Follows
`research/2026-12-street-imagery.md` (branch `t3/street-level-imagery-viewer`), which put
Mapillary on "not now" without measuring it.

## Summary

- **Answer (2026-12-09): no.** Mapillary (community manager, support request 44992) won't
  approve showing its imagery in OpenWebMap: we offer turn-by-turn navigation, including on
  Android Auto, so §5(a) applies even if the photos never appear in the navigation view. No
  separate agreement or exception is possible; the other questions (proxy, attribution, open
  source, volume) "don't arise". Allowed: using the Mapillary layer in OSM editors (iD, JOSM)
  to improve OpenStreetMap (§13). Changes to the API or terms are announced on their blog and
  forum; there is no contact list. **So: no Mapillary in the product.** What is left is in
  [5. Alternatives](#5-alternatives-with-the-same-effect): the Commons copies and the
  contributors' own Panoramax uploads.

- **Coverage: Mapillary would close most of the gap.** Measured with a client token on the
  same 13 sample areas and the same method as the Panoramax figures, Panoramax + Mapillary
  reach 91–100 % of public road length in Berlin, Brussels, Cologne and Ghent (Panoramax
  alone: 2–74 %), mostly with 360° photos taken since Dec 2023. Luxembourg City goes from
  39 % to 82 %, Riedlingen from 14 % to 34 %, and rural samples from 0 % to 30–92 %
  (rural photos are often old and flat). Amsterdam is already complete with Panoramax.
- **Quality is good enough for our viewer, with a filter.** 360° photos are 5760 × 2880
  (GoPro Max) to 7680 × 3840, flat ones 4000 × 3000 and up; faces and plates are blurred.
  But part of it is junk (out of focus, a plate of food in a restaurant): drop
  `quality_score` < 0.5. Image URLs are signed and expire after 30 days.
- **The terms are the problem, and one clause is a hard conflict.** §5(a) forbids using
  Mapillary "with any products, systems, or applications for or in connection with
  real-time navigation or route guidance, such as to turn-by-turn route guidance". Our web
  and Android apps *are* turn-by-turn navigation apps. The rest is workable: the terms
  explicitly foresee "downloading individual images and serving them from your own
  servers" (with the Mapillary logo and a link per image), and say nothing about caching.
- **Recommendation (before the answer): not now for the product; yes, ask in writing (a
  cheap email).** Build nothing until a written answer covers the navigation clause, the
  proxy with a cache, and the attribution. Meanwhile use the free route: the Mapillary copies on Wikimedia Commons
  (no Mapillary terms) and asking the big Berlin contributors to upload to Panoramax too.

## 1. Coverage

Method (`data/mapillary-research/coverage.ts`, not committed): public roads (motorway …
living street) from our basemap at z15, sampled every 25 m; a sample counts as covered if a
photo or sequence lies within 20 m. Areas: 3 × 3 z15 tiles (~2.3 km square) in cities,
7 × 7 rurally, as in the street-imagery research.

- Panoramax: the federated catalogue's tiles (the 2026-12-06 snapshot of that research).
- Mapillary: `tiles.mapillary.com/maps/vtp/mly1_public/2/14/…` (`image` points and
  `sequence` lines, which carry `is_pano`, `captured_at`, `quality_score`), 2026-12-09.
- Commons: files directly in `Category:Images from Mapillary` near the area (CirrusSearch
  `nearcoord:`), date from EXIF or the file title, 360° = a 2:1 image.

Share of public road length with a photo: any / 360° / taken since Dec 2023.

| Area | Road km | Panoramax | Mapillary | Commons copies of Mapillary | **Panoramax + Mapillary** | Panoramax + Commons copies |
|---|---|---|---|---|---|---|
| Berlin Mitte | 64 | 2 % / 0 % / 2 % | 100 % / 96 % / 95 % | 14 % / 7 % / 0 % | **100 % / 96 % / 95 %** | 16 % / 7 % / 2 % |
| Berlin Kreuzberg | 57 | 4 % / 0 % / 4 % | 100 % / 99 % / 97 % | 0 % / 0 % / 0 % | **100 % / 99 % / 97 %** | 4 % / 0 % / 4 % |
| Amsterdam centre | 90 | 99 % / 99 % / 97 % | 100 % / 97 % / 57 % | 3 % / 3 % / 0 % | **100 % / 100 % / 98 %** | 99 % / 99 % / 97 % |
| Brussels centre | 104 | 74 % / 65 % / 72 % | 100 % / 100 % / 99 % | 2 % / 0 % / 0 % | **100 % / 100 % / 99 %** | 74 % / 65 % / 72 % |
| Luxembourg City | 73 | 39 % / 4 % / 38 % | 80 % / 6 % / 42 % | 0 % / 0 % / 0 % | **82 % / 9 % / 53 %** | 39 % / 4 % / 38 % |
| Riedlingen (town) | 40 | 14 % / 0 % / 14 % | 34 % / 11 % / 22 % | 0 % / 0 % / 0 % | **34 % / 11 % / 22 %** | 14 % / 0 % / 14 % |
| Cologne centre | 82 | 39 % / 0 % / 12 % | 91 % / 47 % / 72 % | 1 % / 1 % / 0 % | **91 % / 47 % / 73 %** | 40 % / 1 % / 12 % |
| Ghent centre | 98 | 24 % / 11 % / 23 % | 97 % / 82 % / 84 % | 0 % / 0 % / 0 % | **97 % / 83 % / 87 %** | 24 % / 11 % / 23 % |
| Rural: around Riedlingen | 71 | 0 % / 0 % / 0 % | 30 % / 15 % / 23 % | 0 % / 0 % / 0 % | **30 % / 15 % / 23 %** | 0 % / 0 % / 0 % |
| Rural: Brandenburg (Barnim) | 17 | 0 % / 0 % / 0 % | 92 % / 0 % / 1 % | 0 % / 0 % / 0 % | **92 % / 0 % / 1 %** | 0 % / 0 % / 0 % |
| Rural: Friesland | 42 | 0 % / 0 % / 0 % | 51 % / 39 % / 24 % | 0 % / 0 % / 0 % | **51 % / 39 % / 24 %** | 0 % / 0 % / 0 % |
| Rural: Ardennes (BE) | 22 | 31 % / 31 % / 31 % | 39 % / 20 % / 20 % | 0 % / 0 % / 0 % | **39 % / 31 % / 31 %** | 31 % / 31 % / 31 % |
| Rural: Ösling (LU) | 72 | 0 % / 0 % / 0 % | 31 % / 4 % / 4 % | 0 % / 0 % / 0 % | **31 % / 4 % / 4 %** | 0 % / 0 % / 0 % |

Reading the table:

- **Cities**: Mapillary adds the most where Panoramax is weakest: Berlin (2–4 % → 100 %,
  nearly all 360° and recent), Cologne (39 % → 91 %, 360° from 0 % to 47 %), Ghent
  (24 % → 97 %), Brussels (74 % → 100 %). In Amsterdam Mapillary adds nothing that matters
  (Panoramax has the city's own yearly panoramas). Luxembourg City: 39 % → 82 %, but
  mostly flat photos (360°: 9 %).
- **Rural**: Mapillary has something on 30–92 % of the roads where Panoramax has 0 %, but
  it's older and flatter: in Barnim 92 % of roads have a photo, but only 1 % since Dec 2023
  and none in 360°; in the Ösling 31 %, 4 % recent. Around Riedlingen and in Friesland, a
  third to half, partly from recent 360° drives (GoPro Max).
- **Commons copies** add little: 14 % of Berlin Mitte (7 % in 360°, all from 2020–2022), a
  few percent in Amsterdam, Brussels, Cologne; nothing elsewhere. The 2,000 files around
  Berlin Mitte cluster on a few streets.
- **Usable only** (`quality_score` ≥ 0.5, see below): the Mapillary figures drop by at most
  2 points (`coverage-q0.5.md`): the blurry captures sit on streets that also have good
  ones.
- Caveats: one snapshot per source (Panoramax 2026-12-06, the rest 2026-12-09); a photo
  taken on a parallel footway within 20 m counts; a sequence line counts along its whole
  length, also between photos far apart (same for both sources).

Who is behind it: in Berlin, most 360° photos are from a handful of OSM mappers. The biggest
by far is `eserte`, whose 360° sequences are also the ones re-published
on Commons, then `supaplex030`. A z14 tile in Berlin Mitte holds about 180,000 images, ~5 %
of them 360° (`tilestats.ts`).

## 2. Quality

Graph API `/images` in a ~1 km box around each centre (500 images nearest the centre; rural:
60 per cell of a 4 × 4 grid over ~9 km), 2026-12-09 (`quality.ts`). The sample leans to a
few dense sequences near each centre, so its 360° share is lower than the 360° *coverage*
above (Berlin Mitte: 2 % of the sampled images, but 96 % of road length has a 360° photo).

| Area | Images | Sequences / creators | 360° | Since Dec 2023 | Median year | Median width (360° / flat) | ≥ 4 MP flat | quality_score median (n) | Top cameras |
|---|---|---|---|---|---|---|---|---|---|
| Berlin Mitte | 500 | 83 / 11 | 2 % | 64 % | 2024 | 5760 / 4000 | 98 % | 0.71 (500) | GoPro HERO7 Black (276), Apple iPhone SE (116), GoPro HERO5 Black (35) |
| Berlin Kreuzberg | 500 | 68 / 11 | 16 % | 42 % | 2023 | 5760 / 4000 | 98 % | 0.68 (500) | GoPro HERO7 Black (213), Apple iPhone SE (154), GoPro GoPro Max (74) |
| Amsterdam centre | 500 | 35 / 14 | 26 % | 39 % | 2023 | 7680 / 4000 | 89 % | 0.77 (500) | GoPro HERO7 Black (165), GoPro HERO5 Black (54), GoPro GoPro Max (51) |
| Brussels centre | 500 | 79 / 15 | 24 % | 32 % | 2021 | 5760 / 4000 | 100 % | 0.72 (500) | GoPro GoPro Max (118), SAMSUNG SM-G900F (106), Apple iPhone (66) |
| Luxembourg City | 500 | 20 / 8 | 0 % | 27 % | 2020 | – / 4000 | 100 % | 0.68 (500) | Sony D5803 (176), OnePlus OnePlus Nord (106), GoPro HERO5 Black (90) |
| Riedlingen (town) | 500 | 21 / 10 | 19 % | 56 % | 2026 | 5660 / 4080 | 100 % | 0.69 (500) | Google Pixel 8 Pro (261), samsung SM-G930F (89), LG Electronics LG-R105 (77) |
| Cologne centre | 500 | 39 / 11 | 31 % | 33 % | 2022 | 7680 / 4032 | 86 % | 0.69 (500) | Apple iPhone 11 Pro (74), Apple iPhone SE (67), samsung SM-N910F (62) |
| Ghent centre | 500 | 34 / 14 | 19 % | 41 % | 2020 | 5760 / 4608 | 100 % | 0.74 (500) | Garmin VIRB (192), GoPro HERO11 Black (103), GoPro GoPro Max (51) |
| Rural: around Riedlingen | 490 | 18 / 7 | 61 % | 83 % | 2025 | 5760 / 4080 | 100 % | 0.78 (490) | GoPro GoPro Max (298), Xiaomi 2109119DG (62), samsung SM-S918B (47) |
| Rural: Brandenburg (Barnim) | 866 | 42 / 7 | 7 % | 21 % | 2021 | 5888 / 4000 | 96 % | 0.68 (866) | Apple iPhone SE (224), GoPro HERO7 Black (216), GoPro HERO8 Black (154) |
| Rural: Friesland | 911 | 42 / 6 | 26 % | 42 % | 2021 | 5660 / 4000 | 80 % | 0.72 (911) | Garmin VIRBXE (321), LG Electronics LG-R105 (151), GoPro GoPro Max (138) |
| Rural: Ardennes (BE) | 540 | 18 / 6 | 9 % | 15 % | 2017 | 5760 / 4096 | 100 % | 0.69 (540) | oneplu A000 (426), GoPro GoPro Max (47), samsung SM-A505FN (32) |
| Rural: Ösling (LU) | 812 | 34 / 5 | 3 % | 3 % | 2023 | 7680 / 4000 | 80 % | 0.60 (812) | GoPro HERO7 Black (474), Garmin VIRB (158), NIKON COOLPIX AW130 (109) |

Looked at by eye (samples in `data/mapillary-research/samples/`):

- GoPro Max 360° (most of the recent 360° photos): sharp and level in the samples. The
  bottom fifth is the car roof or the camera mount; Panoramax pictures have the same.
  GoPro HERO flat photos (Berlin): sharp, wide angle, taken from a bike.
- Licence plates and faces are blurred automatically (§6(a) of the terms: "technology
  designed to blur the faces … and vehicle license plates"). In samples the plates were
  blurred; a person in a restaurant photo was smeared out roughly.
- Junk exists: an iPhone SE sequence in Kreuzberg completely out of focus
  (`quality_score` 0.15), and a "street" photo of a schnitzel in a Cologne brewery (0.33).
  `quality_score` (0–1, in the tiles and the API since 2026-05) separates these; ≥ 0.5 keeps
  the GoPro and good phone photos. Coverage with that filter hardly changes (at most
  −2 points per area).
- Age: the median sampled photo is from 2017 (Ardennes) to 2026 (Riedlingen); the share
  taken since Dec 2023 ranges from 3 % (Ösling) to 83 % (around Riedlingen).
- Size for our viewer: the 360° originals (`thumb_original_url`, 5760 × 2880 and up,
  1.7–3 MB in three samples; the 2048 px version ~0.5 MB) come as one JPEG, not as tiles like Panoramax. The viewer would show the 2048 px
  version first and then draw the original scaled into its 4096 × 2048 texture.
- **Image URLs expire**: `thumb_*_url` are signed fbcdn links valid for 30 days (`oe`
  parameter); a changed `oe` gives 403. They load without a token, served with
  `cache-control: max-age=1209600`. A proxy must store the image id and fetch a fresh URL
  from the Graph API when it has none or it expired; our signed-URL proxy can't simply sign
  the fbcdn URL as it does for Panoramax.

## 3. Terms

Mapillary Terms of Use, effective date 15 February 2024 (current on 2026-12-09), issued by
Meta Platforms Ireland Limited, Swedish law: https://www.mapillary.com/terms. The images
themselves are CC BY-SA 4.0 (§3(b): "Your use of any User Content provided by other users is
subject to the Creative Commons Share Alike (CC BY-SA) license … unless we indicate
otherwise"), but getting them through the API, tiles or MapillaryJS ("Developer Tools",
§11(a)) is governed by the terms.

What applies to us, quoted:

| Clause | Text | For us |
|---|---|---|
| §5(a), navigation | "Use any Mapillary Services with any products, systems, or applications for or in connection with real-time navigation or route guidance, such as to turn-by-turn route guidance that is synchronized to the position of a sensor-enabled device, or with any systems or functions for automatic or autonomous control of vehicle or device behavior;" (among the things you may not do) | **Conflict.** openwebmap.org and the Android app (with Android Auto) have turn-by-turn navigation synced to the GPS position. Showing a street photo in a place card isn't navigation itself, but "in connection with … applications for … route guidance" reads on the app as a whole. Only Mapillary can say whether it's meant narrowly (no photos *in* the navigation view) or broadly |
| §11(a), purpose | Apps "must be designed to provide products or services that materially supplement those provided via the Mapillary Services and not to merely redistribute Content or create applications that substantially replicate the functionality of Mapillary Services." | Probably fine: a map with search, routing, transit and traffic supplements Mapillary; the photos are one feature. A Street-View-like layer with walking is closer to "replicate" than a photo in a place card |
| §11(a), registration | "You must register any application you intend to use with our Developer Tools with us to obtain a client_id … Each application must have a unique client_id." "Mapillary reserves the right to throttle usage, revoke client_ids, or exercise any other rights under these Terms if we suspect you are misusing the developer resources." | One server-side token; can be revoked at any time |
| §11(a), self-hosting + attribution | "If you are downloading individual images and serving them from your own servers, you must attribute the image(s) by visibly displaying the Mapillary logo and linking back to the Mapillary homepage or corresponding Mapillary image page." For API/tile data: "you must attribute the source of the data by visibly displaying the Mapillary logo and linking back to the Mapillary homepage." | **Our proxy is foreseen.** Logo + link per image in the viewer, and on the coverage layer. Plus CC BY-SA's own attribution (author, licence) |
| §5(a), copying | "Copy, reproduce, distribute, publicly perform or publicly display all or portions of the Mapillary Services … except as expressly permitted by us or our licensors." Also: no "data mining, robots or similar data gathering or extraction methods not approved by Mapillary"; access only "through the currently available, published interfaces that we provide". | Use the API, nothing scraped. Bulk-downloading for our own index would need permission |
| §5(a), privacy | "Make any attempt to re-identify or unblur any aspect of any Content, including any individual or license plate" | Fine, we don't |
| §3(a), §12, commercial | "Any use of the Mapillary Services for commercial purposes is subject to the additional terms in Section 12". §12: "You may use the Mapillary Services only for the following commercial purposes: (i) improvement, training, and development of products, services, maps, studies, platforms, websites, applications, software, algorithms, datasets, solutions, or technologies; and (ii) in the provision of services for or on behalf of one or more of your clients." Plus "technical safeguards and business processes that prohibit reidentification or unblurring". | Doesn't apply while OpenWebMap earns nothing (no ads, fees or sponsors; to be confirmed by the maintainer). If that changes, ask whether showing photos to end users counts as (i) |
| §20(b), §23(b), changes | "If reasonably possible, we will notify you in advance before discontinuing all or a portion of the Mapillary Services" but "we reserve the right to make changes without notice in certain circumstances". "Unless we say otherwise in our notice, the amended Terms will be effective immediately." | No notice period we can rely on |
| Caching, retention | Nothing. The terms never mention caching, storing, retention or deletion of downloaded images or data. | Unclear, not forbidden. Ask |

Limits (https://www.mapillary.com/developer/api-documentation#rate-limits, per app):
entity API 60,000 requests a minute, search API 10,000 a minute, **tiles 50,000 a day**.
Search boxes must be under 0.01 square degrees; radius search ≤ 50 m, ≤ 50 images.

The open-source part: the token can't live in the repository (it's a server secret, like our
other keys in the deployment's env). Forks and self-hosters would need their own app and
their own agreement; the code should treat Mapillary as optional (no token → Panoramax only).

### What to ask, and what a "yes" must cover

A "yes" is only useful if it covers, in writing (an email from a Mapillary/Meta address is
enough to rely on; a forum reply isn't):

1. **§5(a) navigation**: that showing Mapillary photos in a map app that also has
   turn-by-turn navigation is allowed, as long as photos aren't part of the navigation view
   (or, better, also in route previews).
2. **Server-side proxy with a cache**: fetching metadata, tiles and images on our server and
   serving them from our domain (so users' browsers never contact Meta), with a disk cache of
   images for up to N days (we'd propose 30, matching the URL lifetime) and of coverage tiles
   for a day or more.
3. **Attribution**: that the Mapillary logo with a link to the image page on each photo plus
   "© Mapillary" on the coverage layer satisfies §11(a), and permission to use the logo for
   that (§7 reserves the trademarks).
4. **Open source**: that the integration code may be public, and that self-hosters register
   their own app.
5. **Volume**: that our expected volume is fine (well under the published limits:
   coverage tiles cached server-side, a few thousand image views a day at most).
6. **Notice**: a contact and, ideally, notice before changes that would break it.

### Email draft (sent 2026-12-09; answered the same day: no, see the summary)

To: Mapillary support (help center request form, https://help.mapillary.com) — or a
Mapillary staff contact if we get one through the forum or the OSM community.

> Subject: Permission question: Mapillary images in an open-source map app (OpenWebMap)
>
> Hello Mapillary team,
>
> OpenWebMap (https://openwebmap.org) is a non-commercial, open-source map for Germany, the
> Netherlands, Belgium and Luxembourg built on OpenStreetMap: search, routing with live
> traffic from public road-authority feeds, public transport, and street-level photos. Today
> our street photos come from Panoramax only. In many places Mapillary has far more (in
> central Berlin, Mapillary photos cover nearly every street; Panoramax 2 %), and we would
> like to show them too. Before building anything, we'd like to make sure our setup is
> within your Terms of Use (version of 15 February 2024):
>
> 1. Our app also offers turn-by-turn navigation (web and Android, with Android Auto). We
>    would show Mapillary photos only when a user opens a place or taps the map, never in the
>    navigation view. Is that compatible with §5(a) on "real-time navigation or route
>    guidance"?
> 2. For our users' privacy, browsers never contact third parties directly: our server
>    fetches image metadata and images through the API with our app's client token and
>    serves them from our domain, caching images on disk for up to 30 days and coverage
>    vector tiles for about a day. Is this server-side proxy with a cache allowed?
> 3. Each photo would show the Mapillary logo linking to the image's page on mapillary.com,
>    plus the author and the CC BY-SA 4.0 licence; the coverage layer would show
>    "© Mapillary" with a link. Does this meet §11(a), and may we use the logo that way?
> 4. Our code is open source (the token is not published). Anyone hosting their own copy
>    would register their own app. Is that fine?
> 5. Expected volume is far below your published limits (coverage tiles are cached on our
>    server; a few thousand image views a day).
>
> If the answer to any of these is no, we'd be glad to hear what would work instead.
> We'd also appreciate a contact for changes to the API or terms that could affect us.
>
> Thank you,
> [name], OpenWebMap

Check before sending: "non-commercial" must be true (no ads, fees or sponsors), and the
volume in point 5 should come from the places service's real numbers.

## 4. Cost and risk

Work, if the answer is yes (rough):

| Part | What | Size |
|---|---|---|
| `apps/places` source | Search by point (radius search, ≤ 50 m, then a bbox), entity fetch, a picture as `StreetPicture` with `source: "mapillary"`, the token from the env, `quality_score` ≥ 0.5 | ~1 day with tests |
| Image proxy | Images keyed by Mapillary id (not by URL): resolve a fresh `thumb_*_url` when the cached one is gone or expired; disk cache as for Panoramax; allow `*.fbcdn.net` only via that path | ~0.5 day |
| Coverage tiles | Mapillary's z14 tiles are ~10 MB in Berlin, too big to pass to browsers. Either use only the `sequence` layer at z ≤ 13 and drop properties, or re-encode z14 to sequences only. Merge with Panoramax's layer or a second layer. 50,000 tile requests a day: cache on disk for a day+ (our region at z14 alone is far more tiles than that if crawled) | ~1–1.5 days |
| Walking in the viewer | Sequence neighbours (`/image_ids?sequence_id=`) and nearby photos (radius search) as the arrows | ~0.5–1 day |
| Attribution UI | Mapillary logo + link on each photo (web + Android), on the coverage layer; strings in 4 languages | ~0.5 day |
| Android | It gets the pictures from our server; only the logo/attribution and a source switch | ~0.5 day |
| Docs, ADR (an amendment to 0005: a non-open API behind the proxy) | | ~0.5 day |

About **4–6 days**, plus e2e tests. Bundle size: none (server side), a logo SVG.

Risks:

- **Terms or API change.** Meta can change the terms with immediate effect (§23(b)) and
  revoke the token (§11(a)). History: the v3 API was switched off for v4 in 2021, breaking
  every client; the 2026 changelog is active (radius search, `quality_score`, `on_foot`), so
  the API is maintained but moving. Keep Mapillary optional and behind one module, so losing
  it means "fewer photos", not a broken feature.
- **A "no" or no answer**: nothing lost but the email.
- **Privacy**: unchanged, as long as everything goes through our proxy (ADR 0004/0005).
- **Dependence on a big platform** sits awkwardly with the project's open-data pitch;
  Panoramax and Commons stay the primary sources, Mapillary fills gaps.

## 5. Alternatives with the same effect

| Option | What it adds | Verdict |
|---|---|---|
| **Mapillary copies on Commons** (`Category:Images from Mapillary`, 2.14 million files, CC BY-SA via Commons) | Measured above: 14 % of Berlin Mitte's roads (7 % in 360°, 2020–2022), 1–3 % in Amsterdam, Brussels, Cologne, 0 elsewhere. Commons terms only, our proxy already fetches Commons. No sequences: walking would use nearby files (most titles carry a Mapillary key, the user and the capture time, so a sequence can be rebuilt). | **Do it** with the Commons 360° source the street-imagery thread is adding: same code path; filter that category, prefer 2:1 images |
| **Ask the big contributors** (`eserte`, `supaplex030` in Berlin) to upload to Panoramax too | They own their photos; tools exist (`mapillary_download` by tykayn → Panoramax CLI, used in the OSM forum thread "Massive mapillary takeout for panoramax"). A few people cover most of Berlin | **Do it**: a forum post or message costs nothing; Panoramax then serves them without any terms question |
| **KartaView** (Grab, CC BY-SA 4.0) | `api.kartaview.org/2.0/photo` answers (the old `api.openstreetcam.org` doesn't), but the photos are old: within 500 m of Berlin Mitte 100+ (2016–2020), of Amsterdam, Brussels, Cologne, Luxembourg and Riedlingen 5–26 each, mostly 2014–2022. Uploads were reported broken in 2026 (OSM forum) | No |
| Mapillary embedded (MapillaryJS in the browser) | No proxy question, but every viewer sends IP and position to Meta | No: ADR 0004/0005 |
| Mapillary bulk import into Panoramax by us | CC BY-SA allows reuse of the images, but getting them in bulk through the API is "data gathering" the terms reserve (§5(a)) | No, unless Mapillary agrees |

## Recommendation

**Settled: no Mapillary in the product** (Mapillary's answer, 2026-12-09, in the summary).
Below, the recommendation as written before the answer.

**Not now for the product, but send the email.** Mapillary is the only source that comes
close to Google's coverage in our region (measured: 91–100 % of road length in Berlin,
Brussels, Cologne and Ghent, where Panoramax has 2–74 %), and the quality is fine with a
`quality_score` filter. But §5(a) forbids using it "in connection with"
navigation apps, which we are, and the terms leave caching open. Building 4–6 days of
integration on that is a bet against Meta's lawyers. Asking costs one email. If the answer
covers the six points above, build it as an optional source behind the proxy; if not, the
Commons copies and the contributors' own Panoramax uploads give part of the gain with no
terms risk, and are worth doing either way.

Registered for the measurement (2026-12-09, by the maintainer): a Mapillary account and a
read-only app "OpenWebMap research"; its token is not in the repository. After the "no" the
app is only good for further measurements.
