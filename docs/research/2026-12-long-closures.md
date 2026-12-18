# Long road closures: are they real? (December 2026)

Research for tuning `trustOf` (`apps/traffic/src/sources/ndw-closures.ts`). Today a closure
whose validity runs 365 days or longer, or a `publicEvent` running 7 days or longer, is
"soft". A soft closure is not closed for routing. It is only slowed to `PENALTY_SPEED_KPH`
(5 km/h) and marked `penalized: true`. The trigger was a user near Ehingen (Donau) who was
routed into a real closure on K7359/K7413 (bw-roadworks, 2026-03-30 → 2027-06-30, with a
signed detour "überörtliche Umleitung über Oberdischingen").

Data: production `GET /api/traffic/v1/events` and `/v1/sources` on 2026-12-18 at about
09:50 UTC, 12 tiles of 5.1° × 2.5° covering 2.4–17.7°E and 45.7–55.7°N, deduplicated by id.
The scripts and raw JSON were in the session scratchpad and are not kept.

## Summary

- **146 penalized closures** are active in production. **107 of them are penalized because
  they are long.** The other 39 are penalized for other reasons (GIPOD "plaatselijk
  verkeer", Hamburg part-time or one-way text, Verkeerscentrum).
- The long ones come from **gipod (72), bw-roadworks (25), hamburg (9) and bw-incidents
  (1)**. **ndw-closures has none.** That feed now holds only Rijkswaterstaat records (all
  "hard"). The municipal `publicEvent` records the rule was written for (a town square until
  2040) are no longer in it, and no long `publicEvent` closure exists in any feed today.
- 50 more long closures would be penalized, but they are `notPlaced` (not map-matched) and
  so do not reach the router.
- Sample of 34 records checked against reality:
  - **German road-authority records (bw-roadworks, bw-incidents, Hamburg LMS):** every
    decidable one was a real closure. That is 12 of 12 for BW and 3 of 3 for Hamburg, 2 of
    which were partial (one direction, or one lane with alternating traffic).
  - **GIPOD (Flanders):** of the 5 decidable records, 3 were stale or overstated. GIPOD's
    long periods are permit windows, often phased works over long zones.
- **Recommendation:**
  - Drop the duration rule for the German road-authority feeds. Long closures there
    should be **hard-blocked** like short ones.
  - Keep GIPOD's long zones soft, but at the strongest penalty (2 km/h) only when the zone
    is short and recently updated. Otherwise keep 5 km/h.
  - Keep the `publicEvent` ≥ 7 d rule.
  - A speed penalty cannot express "avoid unless there is no other way". Valhalla's
    traffic speeds bottom out at 2 km/h, so the closure itself has to be hard. The "no
    other way" case belongs to Valhalla's closure handling and a client-side retry with
    `ignore_closures` (see [Recommendation](#recommendation)).
- **Fix before changing the rule.** Hamburg reports "halbseitig gesperrt, Blockabfertigung"
  (one lane closed, traffic alternates through) as closures. When short, they are
  **hard-blocked today: 9 records**. If the length rule is dropped, the two long ones
  (Gustav-Adolf-Straße, and Lohbrügger Landstraße outside its weekday text rule) would be
  hard-blocked too.

## 1. What is penalized now

Sources (`/v1/sources`): autobahn 2313 items, ndw-closures 131, ndw-bridges 14, cita 23,
verkeerscentrum 379, gipod 1494, bw-roadworks 951, bw-incidents 30, hamburg 361, plus the
flow sources. The rest of the covered region has no closure feed: Austria, Switzerland,
Liechtenstein, and Germany outside Baden-Württemberg, Hamburg and the motorways.

### Why each of the 146 is penalized

| | bw-incidents | bw-roadworks | gipod | hamburg | verkeerscentrum | all |
|---|---|---|---|---|---|---|
| long (≥ 1 y) | 1 | 25 | 72 | 9 |  | **107** |
| gipod: "plaatselijk verkeer" (local access) |  |  | 35 |  |  | 35 |
| LMS text (part-time or one-way) |  |  |  | 3 |  | 3 |
| verkeerscentrum (always soft) |  |  |  |  | 1 | 1 |

The rest of this section is about the 107 long ones.

All active closures with a duration of a year or more, for context:

| source | penalized | hard-blocked | long but not placed (unmatched) | long, shown only |
|---|---|---|---|---|
| bw-roadworks | 25 | – | 15 | – |
| gipod | 72 | – | 26 | 87 (one direction only, or no line) |
| hamburg | 9 | – | 5 | – |
| bw-incidents | 1 | – | 1 | – |
| ndw-closures | 0 | 4 (RWS, national: always hard) | 3 | – |
| autobahn (own rules) | – | 12 | – | 23 |

### Duration

| | bw-incidents | bw-roadworks | gipod | hamburg | all |
|---|---|---|---|---|---|
| 1–1.5 y |  | 16 | 42 | 6 | 64 |
| 1.5–2 y | 1 | 5 | 17 | 2 | 25 |
| 2–5 y |  | 3 | 12 |  | 15 |
| ≥ 5 y |  | 1 | 1 | 1 | 3 |

60% are 12–18 months long, an ordinary one-season-plus construction job. The 365-day cut
catches normal roadworks, not only odd permanent records.

### Cause and measure

| cause | bw-incidents | bw-roadworks | gipod | hamburg | all |
|---|---|---|---|---|---|
| (none) |  |  | 60 | 9 | 69 |
| roadMaintenance | 1 | 12 |  |  | 13 |
| constructionWork |  | 13 |  |  | 13 |
| roadworks (GIPOD "WerfZone") |  |  | 12 |  | 12 |

- **Measure:** `roadClosed` in 97 records, none given in 10 (LMS).
- **Compliance:** all 107 are mandatory. None is `advisory`, because advisory records
  never close and so are never penalized.
- **Cause:** no `publicEvent` among them.

### Road class

| ref prefix | bw-incidents | bw-roadworks | gipod | hamburg | all |
|---|---|---|---|---|---|
| none / local | 1 | 6 | 72 | 8 | 87 |
| L (Landesstraße) |  | 9 |  |  | 9 |
| K (Kreisstraße) |  | 9 |  |  | 9 |
| B (Bundesstraße) |  | 1 |  | 1 | 2 |

Valhalla road class of the matched edges (the longest edge of each closure, from
`trace_attributes` on the local Valhalla):

| class | bw-incidents | bw-roadworks | gipod | hamburg | all |
|---|---|---|---|---|---|
| residential | 1 | 1 | 27 | 5 | 34 |
| tertiary |  | 9 | 14 | 2 | 25 |
| unclassified |  | 4 | 19 |  | 23 |
| secondary |  | 9 | 3 |  | 12 |
| service_other |  | 1 | 8 | 1 | 10 |
| primary |  | 1 | 1 | 1 | 3 |

The BW long closures are mostly **through roads**: 18 of 25 are L or K roads, secondary or
tertiary. A penalty that is too weak does real harm there. GIPOD's are mostly local streets.
Matched length: median 0.3 km, maximum 4.7 km (GIPOD, Knokke).

### Text, start and update age

| | bw-incidents | bw-roadworks | gipod | hamburg | all |
|---|---|---|---|---|---|
| detour named (Umleitung / omleiding) | – | 19 | 9 | – | 28 |
| started > 1 y ago | 1 | 7 | 26 | 4 | 38 |
| updatedAt > 1 y ago |  | 1 | 24 | – | 25 |
| updatedAt < 1 month |  | 5 | 4 | 9 | 18 |

Hamburg's LMS reports carry no version time (`updatedAt` is always "now"), so Hamburg is
left out of the update-age row.

GIPOD text flags on its 72 long zones:

| flag | zones |
|---|---|
| started > 1 y ago and not updated for > 6 months | 24 |
| matched zone > 1 km | 17 |
| "fase" / "gefaseerd" (phased works) | 10 |
| worksite or parking zone | 8 |
| "tijdens de werkuren" (only during working hours) | 3 |
| "effectieve duur … korter" (actual duration shorter) | 2 |

## 2. Sample check

There are 34 records: 19 bw-roadworks sites (every distinct long site; duplicates by
direction counted once), 4 hamburg, 1 bw-incidents and 10 gipod. Each was checked against:

- its own text;
- **Panoramax** pictures within about 50 m, newest first;
- **OSM** via Overpass (`highway=construction`, `*:conditional`, `access`, notes);
- web search: news, municipal pages, road authority press releases.

[Mapillary](https://www.mapillary.com/developer/api-documentation) needs an access token, so
it was not used. news.de and verkehrslage.de mirror the same Straßenverkehrszentrale feed,
so they confirm the record exists, not that the road is closed. OSM `access:conditional`
tags whose dates match the feed exactly were probably copied from it and are not counted as
evidence.

Classes: **real** = full closure now (for the record's direction); **partial** = real works
but passable (one direction, alternating one lane, local access only, or a phase smaller
than the zone); **stale** = road open or record clearly overstated; **unclear** = no
decisive evidence.

| # | record | where | period | class | evidence |
|---|---|---|---|---|---|
| 1 | bw-roadworks L1214 Hindenburgstraße | Gingen an der Fils | 2026-07-13 → 2027-09-30 | **real** | Land press release on the full closure at the northern town entrance ([baden-wuerttemberg.de](https://www.baden-wuerttemberg.de/de/service/presse/pressemitteilung/pid/ortseingang-von-gingen-an-der-fils-wird-sicherer-und-moderner)); detour in the record |
| 2 | bw-roadworks L1201 Hindenburgstraße | Weinstadt-Strümpfelbach | 2026-02-09 → 2028-02-06 | **real** | OSM `vehicle:conditional=no @ (2026 Feb 16 - 2028 Feb 06)` with its own note "Straßenumbau mit Kanalisation, Strom, Gas" ([way 4986196](https://www.openstreetmap.org/way/4986196)) |
| 3 | bw-roadworks L533 Hauptstraße | Sinsheim | 2026-05-04 → 2027-08-31 | **real** | OSM note: closed May 2026 – Aug 2027, with a link to the city's notice ([way 31725144](https://www.openstreetmap.org/way/31725144)) |
| 4 | bw-roadworks L618 Württemberger Straße | Bruchsal-Heidelsheim | 2025-06-30 → 2027-03-20 | **real**, end extended | railway bridge replacement with L618 fully closed, announced until end of Nov 2026 ([bruchsal.de](https://www.bruchsal.de/gestalten/bruchsalmorgen/brueckenbau-l618)); OSM closure tag ran to 2026-11-30; the record was updated on 2026-12-01 to March 2027 |
| 5 | bw-roadworks B10 Bismarckring | Ulm | 2026-09-01 → 2028-05-28 | unclear (probably partial) | "Sonstiges", no detour; part of the Wallstraßenbrücke rebuild, which keeps traffic flowing on fewer lanes until 2029 ([city traffic study](https://www.ulm.de/-/media/ulm/zoea/downloads/2023/20230328-ersatzneubau-wallstraenbruecke-bauzeitliche-verkehrsfuehrung-gevas-untersuchung.pdf)); Panoramax only from before the start |
| 6 | bw-roadworks K1014 | Weil der Stadt-Merklingen | 2025-05-26 → 2026-12-31 | **real** (one direction) | Ortsdurchfahrt closed towards Malmsheim ([Stuttgarter Zeitung](https://www.stuttgarter-zeitung.de/lokales/boeblingen/baustellen-in-weil-der-stadt-polizei-kontrolliert-auf-beliebten-schleichwegen-durch-wohngebiete-78943646.html), [2026 article](https://www.stuttgarter-zeitung.de/lokales/boeblingen/strassenbau-im-kreis-boeblingen-auf-vielen-strecken-wird-gebaut-und-saniert-79390758.html)); the record was last updated in May 2025 and is still right |
| 7 | bw-roadworks K7359 + K7413 (the user's case) | near Ehingen (Donau) | 2026-03-30 → 2027-06-30 | **real** | user drove into it; the record names local and long-distance detours and was updated 2026-12-15; Panoramax has pictures from 2026-09-06, but their host (panoramax-ulm.jjbaur.de) was unreachable |
| 8 | bw-roadworks L1192 | Esslingen, Adenauerbrücke | 2026-08-07 → 2030-12-31 | **real** | bridge closed to cars since 2026-08-07 until a new one is built (cables corroded) ([Stuttgarter Zeitung](https://www.stuttgarter-zeitung.de/lokales/esslingen/esslingen-gesperrte-adenauerbruecke-spd-will-neubau-beschleunigen-79518946.html), [ADAC](https://www.adac.de/der-adac/regionalclubs/wuerttemberg/brueckensperrung/)) |
| 9 | bw-roadworks L339 Dobler Straße | Straubenhardt-Schwann | 2026-09-01 → 2027-09-30 | **real** | OSM note "Sperrung wegen Straßenbauarbeiten bis Mitte/Ende 2027" with its own dates ([way 28556643](https://www.openstreetmap.org/way/28556643)) |
| 10 | bw-roadworks Rheinstraße | Grenzach-Wyhlen | 2026-08-03 → 2037-12-31 | **real** (permanent) | "Dauerhafte Sperrung … durch Neubau B34 Ortsumfahrung"; the B34 bypass cuts the street and only an underpass for walking and cycling is planned ([RP Freiburg plan](https://rp.baden-wuerttemberg.de/rpf/abt2/ref24/planfeststellung/b34-neubau-ortsumfahrung-grenzach-wyhlen/api/pdf)); OSM B34 under construction, opening 2027-12-31 ([way 1342463871](https://www.openstreetmap.org/way/1342463871)) |
| 11 | bw-roadworks K7588 Donautalstraße | Riedlingen-Daugendorf | 2026-07-20 → 2027-11-01 | **real** | Danube bridge replacement, full closure, temporary bridge for walking and cycling only ([Schwäbische](https://www.schwaebische.de/regional/biberach/riedlingen/autofahrer-muessen-grossraeumige-umleitung-in-kauf-nehmen-4647447)) |
| 12 | bw-roadworks K5749 | Bad Dürrheim-Oberbaldingen | 2026-03-13 → 2027-07-31 | **real** | Autobahn GmbH is repairing the K5749 bridge over the A81 from March 2026 into 2027 ([ms-aktuell](https://ms-aktuell.de/welt/a81-sperrung-duerrheim-05-11-2026/)) |
| 13 | bw-roadworks L347 Teinachstraße | Neuweiler-Oberkollwangen | 2026-06-08 → 2027-10-31 | unclear | "Bauabschnitt 3", detour named; nothing found independently |
| 14 | bw-roadworks IBM-Straße (3 records) | Böblingen | 2024-11 / 2026-04 / 2026-10 → 2027-12 | unclear (plausible) | new street in the former IBM site's housing development ([Stuttgarter Zeitung](https://www.stuttgarter-zeitung.de/lokales/boeblingen/staedteplanung-in-boeblingen-am-ibm-labor-gibt-s-mal-wohnraum-fuer-2300-menschen-78916996.html)); one record matched only 1 m |
| 15 | bw-roadworks Tilsiter Straße | Sindelfingen | 2025-09-25 → 2027-12-31 | unclear | "Straßenneubau", 23 m matched; latest picture is from before the start |
| 16 | bw-roadworks L1073 Hauptstraße | Adelmannsfelden | 2026-10-26 → 2027-12-31 | unclear | utility works, detour named; nothing found |
| 17 | bw-roadworks K7533 / K7588 (3 records) | Unlingen | 2025-09-01 → 2026-12-18 | unclear | road rebuild; ends today; nothing current found |
| 18 | bw-roadworks K5755 | Blumberg-Riedöschingen | 2026-07-29 → 2027-08-27 | unclear | OSM `access:conditional` has exactly the feed's dates (probably copied) |
| 19 | bw-roadworks Wangener Straße | Leutkirch | 2026-08-24 → 2027-12-31 | unclear | 23 m service road; OSM tag copies the feed's dates |
| 20 | hamburg Überseering | Hamburg-Winterhude | 2023-05-30 → 2033-06-30 | **real** | U5 City Nord station built in the road; Panoramax 2026-11-14 shows the station's shell ([picture](https://api.panoramax.xyz/#focus=pic&pic=c4e5a623-280b-4d50-98b8-f48f3b5f1df1)); OSM already tags it `highway=planned` ([way 40123700](https://www.openstreetmap.org/way/40123700)) |
| 21 | hamburg B5 Lerchenfeld → Wartenau | Hamburg-Uhlenhorst | 2025-07-30 → 2027-03-31 | **partial** (one direction) | Wartenaubrücke renovation until May 2027 ([hamburg.de](https://www.hamburg.de/politik-und-verwaltung/behoerden/bvm/aktuelles/pressemeldungen/arbeiten-an-der-wartenaubruecke-und-im-strassenzug-lerchenfeld-1181604)); Panoramax 2026-07-28 shows barriers and a no-entry sign, open the other way ([picture](https://api.panoramax.xyz/#focus=pic&pic=d9de0590-5f87-4448-9680-35bca37f2ed6)) |
| 22 | hamburg Lohbrügger Landstraße | Hamburg-Bergedorf | 2026-03-30 → 2027-03-31 | **partial** | its own text: "halbseitig gesperrt, Blockabfertigung, … provisorische Ampelanlagen … Mo – Fr" (one lane, traffic lights, weekdays) |
| 23 | hamburg Claudiusstraße | Hamburg-Marienthal | 2026-12-11 → 2027-12-31 | unclear (likely real) | "in beiden Richtungen gesperrt, Brückenarbeiten", a week old; nothing independent found |
| 24 | bw-incidents Hallstraße | Stuttgart-Bad Cannstatt | 2025-05-21 → 2027-02-28 | **real** | closed both ways; end extended several times ([verkehrslage.de](https://www.verkehrslage.de/Stuttgart+Aachener+Stra%C3%9Fe/a15767422)) |
| 25 | gipod Leernsesteenweg (N466) | Deinze | 2025-11-16 → 2027-04-30 | **partial** (phased) | "Gefaseerde werken – volledige afsluiting"; AWV rebuild, buses Sint-Martens-Leerne – Deinze suspended ([De Lijn](https://www.delijn.be/en/nieuws/deinze-werken-leernsesteenweg/)); the 2.3 km zone is longer than one phase |
| 26 | gipod Hoge Wei / Mercuriusstraat | Zaventem | 2025-04-30 → 2027-03-01 | **partial** | its own text: "afgesloten voor doorgaand verkeer" (closed to through traffic, open for access); 2.4 km zone in an industrial area |
| 27 | gipod Zoutelaan | Knokke-Heist | 2024-10-01 → 2029-02-28 | **stale** for most of the zone | 4.7 km sewer job over 4½ years, last updated 2025-01; Panoramax 2025-04-25 shows traffic on Zoutelaan inside the zone ([picture](https://api.panoramax.xyz/#focus=pic&pic=f945572e-5ea2-4b7e-a2a2-21a6d2df3dd7)) |
| 28 | gipod Oosterring | Genk | 2024-04-08 → 2026-12-31 | **stale** | its own text: "fase 1 vanaf 08-04-2024 t/m 31-12-2024"; record from 2024-03; Panoramax 2025-12-02 shows the road open with a van driving ([picture](https://api.panoramax.xyz/#focus=pic&pic=cf5e2f6d-dce3-4d45-87e5-032aaf1cc94d)) |
| 29 | gipod Groeneweg | Ronse | 2026-06-17 → 2028-06-26 | **stale / overstated** | its own text: "Effectieve duur van de hinder zal veel korter liggen dan onze gevraagde termijn" (the actual hindrance will be much shorter than the requested period) |
| 30 | gipod Grote Weide | Halle | 2026-09-18 → 2036-01-21 | unclear | 9.3-year permit for utility works; OSM has the street as `motor_vehicle=private` anyway ([way 201439129](https://www.openstreetmap.org/way/201439129)) |
| 31 | gipod N8 Leupegem | Oudenaarde | 2026-08-08 → 2027-08-31 | unclear | text: "Doorgang op de N8 … afgesloten"; works for a cycle tunnel under the N8 until end 2027 ([VRT](https://www.vrt.be/vrtnws/nl/2026/03/05/fietstunnel-n8-leupegem-oudenaarde/)); Panoramax 2026-11-24 nearby shows an open side street ([picture](https://api.panoramax.xyz/#focus=pic&pic=eb339ce1-081e-4e93-912f-3cf5c25f5948)) |
| 32 | gipod Humbeeksesteenweg | Grimbergen | 2025-09-30 → 2027-04-30 | unclear | 1.2 km secondary road, no description, nothing found |
| 33 | gipod Neerstraat (3 overlapping zones) | Waasmunster / Lokeren | 2025-07 → 2027-07 | unclear (probably phased) | road and sewer works; three overlapping zones of 0.9–2.1 km |
| 34 | gipod Predikherenlei | Gent | 2026-01-20 → 2028-10-31 | unclear | OSM: a `living_street` with `vehicle=private` already ([way 20554791](https://www.openstreetmap.org/way/20554791)); Panoramax 2026-08-08 about 90 m away shows a cycle street with no works ([picture](https://api.panoramax.xyz/#focus=pic&pic=caa0adcc-731d-4f61-b843-64cc1579bc1c)) |

### Tally

| source | real | partial | stale | unclear |
|---|---|---|---|---|
| bw-roadworks (19) | 11 | – | – | 8 |
| bw-incidents (1) | 1 | – | – | – |
| hamburg (4) | 1 | 2 | – | 1 |
| gipod (10) | – | 2 | 3 | 5 |
| **all (34)** | **13** | **4** | **3** | **14** |

- **Decidable German records: 15 of 15 were real works, 13 of them full closures.**
- **Decidable GIPOD records: 3 of 5 were stale or overstated.** The other two were real
  but passable: phased, or closed only to through traffic.

## 3. What predicts "real"

- **The source decides most of it.**
  - The BW records come from the road authorities through the Straßenverkehrszentrale.
    The Hamburg ones are police/LSBG reports. Both are curated and extended when works
    run late: L618 was moved to March 2027 the day after its old end; Hallstraße was
    extended four times.
  - GIPOD long periods are permits. Municipalities request generous windows ("much shorter
    than our requested term") and enter whole multi-phase zones as one record.
- **Bridge works were always real:** L618, L1192, K7588, K5749 and Hamburg Claudiusstraße
  (likely). So were rebuilt town through-roads (L1214, L1201, L533, K1014).
- **A named detour doesn't separate BW records.** 19 of 25 have one; the confirmed real
  closures without one were Esslingen (bridge closed for years) and the Rheinstraße
  (permanent). In GIPOD only 9 of 72 have one.
- **Update age doesn't separate BW records.** BW records are only re-versioned when
  something changes. The two oldest (K1014, not updated for 19 months; L1201, 11 months)
  are both real. In GIPOD, old and un-updated zones were the stale ones (Genk, Knokke), but
  the sample is small.
- **Long duration doesn't make a BW record less likely to be real.** The ≥ 5-year BW and
  Hamburg records (Überseering 10 y, Rheinstraße 11 y) are real. They are permanent changes
  that OSM will absorb later.
- **Zone length and phase words in GIPOD** ("fase", "gefaseerd", "tijdens de werkuren",
  zones over 1 km) point to records where at most a part is closed at a time.
- **`publicEvent` and markets:** none in any feed today. The NDW municipal records that
  motivated the 7-day and 1-year rules have left the NDW feed. The feed now has 131 RWS
  records plus 14 bridge openings: 169 RWS, 8 NLRWS, 9 MOS, 3 ODS and 2 BMS records in the
  raw file.

## 4. What the 5 km/h penalty does in practice

Ehingen case, production router, Ringingen → Öpfingen:

| request | length | time | result |
|---|---|---|---|
| without live traffic | 6.97 km | 11.1 min | goes through K7359 |
| with live traffic (`current`) | 6.97 km | 12.8 min | **still goes through** |
| avoiding the closure (`exclude_polygons`) | 8.38 km | 12.6 min | – |

The penalty adds 1.7 min (about 150 m at 5 km/h instead of 50). The detour is only 1.5 min
longer, but Valhalla compares cost, not time, and the detour's smaller roads and turns cost
more. So even a short detour loses.

Limits of a speed penalty:

- `encodeSpeed` (`packages/valhalla-traffic/src/traffic-speed.ts`) stores speeds in steps
  of 2 km/h and never writes less than 1 step. **2 km/h is the strongest penalty possible
  short of closing the edge**, 2.5× today's 5 km/h.
- At 2 km/h a 300 m closure (the median) costs about 9 min instead of 3.6. That fixes this
  trip (4.4 min more instead of 1.7), but not a closure whose detour is 10 minutes longer.
  A rural K-road detour via the next village often is.
- Valhalla's traffic archive only holds speeds, so there is no cost factor to use instead.
  A penalty cannot mean "only if there's no other way". Only a closure can.

Our Valhalla (3.9.3) has the tools for "closed, unless there is no other way". I tested the
options against the local Valhalla; the behaviour described is from Valhalla's
documentation:

- `search_filter.exclude_closures` is true by default. A start or destination on a closed
  edge snaps to the nearest open edge, so "destination behind a closure" gets a route to the
  nearest reachable point.
- `costing_options.<costing>.closure_factor` (default 9) lets a route start or end through
  closed edges at a higher cost when `exclude_closures` is false.
- `costing_options.<costing>.ignore_closures: true` routes as if nothing were closed. A
  request may not combine it with `exclude_closures` (error 143).

## Recommendation

Replace "≥ 365 days → soft" with rules by source.

1. **Hard-block regardless of duration:** bw-roadworks, bw-incidents and hamburg closures
   that are mandatory, active, and `roadClosed`/`carriagewayClosures`. In the sample that
   is 15 of 15 decidable records real and no stale one. That covers 35 of the 107 today
   (25 + 1 + 9), minus the Hamburg text exceptions below. Keep the existing LMS text rules
   (part-time, unclear Einbahnstraßenregelung → soft).
   - **First:** stop treating "halbseitig gesperrt … Blockabfertigung" as a closure. Make
     it roadworks, or a slowdown of about 10–15 km/h. Otherwise Gustav-Adolf-Straße becomes
     a hard block, as 9 short half-side closures already are.
2. **GIPOD ≥ 1 year: keep soft, two strengths:**
   - **2 km/h** (the floor) for zones that are ≤ 1 km, updated within the last 6 months,
     and have no phase or working-hours words. They are probably real in places, and the
     floor makes the router avoid them when the detour is shorter than about 9 min per
     300 m.
   - **5 km/h as now** for the rest: zones > 1 km, started over a year ago and not updated
     for 6 months, or text with "fase", "werkuren" or "korter". In the sample these were
     the stale ones, and they are mostly residential streets where a wrong hard block would
     cut off addresses.
3. **Keep `publicEvent` ≥ 7 days soft** (no instances today; cheap insurance if municipal
   NDW records come back). Keep RWS hard.
4. **"Unless there is really no other way"** belongs in routing, not in the speed:
   - When a request with live traffic returns no route (Valhalla 442, or the
     isolated-location error), the clients retry once with `ignore_closures: true` (and
     without `exclude_closures`). They show the route with a warning ("passes a closure").
   - Destinations on a closed street already snap off it through the default
     `exclude_closures`. Check what the web app and Android app show when they do.
   - Not verified: whether the clients handle a no-route answer gracefully today.

### Side effects

- **A stale hard record makes detours that aren't needed.** BW and Hamburg had no stale
  record in the sample, but the sample is small (15 decidable). Bound the risk by:
  - keeping the "not placed → no closure" rule (`state.ts`);
  - watching `/v1/sources` for user reports of a road that is open. There is no feedback
    channel today; one would be the real safety net.
- **Permanent closures** (Rheinstraße, Überseering) are real, but they are better fixed in
  OSM. Hard-blocking them is right until OSM's map catches up, and harmless after.
- **Destination behind a closure:** with a hard block, a village whose only road is closed
  may become unreachable. The retry with `ignore_closures` covers that. Without it, users
  get "no route" where they get a slow route today.
- **Direction:** BW records give each closed direction as its own line. Several "long"
  closures close one direction only (K1014, the B5 in Hamburg). Hard-blocking them is
  correct for that direction only, and that is how the data is already modelled.

## Method notes and limits

- Sample size: 34 checked, 20 decidable. The BW result (12 of 12) is strong for that
  source. "GIPOD is mostly stale" rests on only 5 decidable records.
- Panoramax covered 13 of 34 sites, 7 with pictures taken after the closure started. One
  host (panoramax-ulm.jjbaur.de) was unreachable, including for the Ehingen site.
- Overpass (overpass-api.de) was at capacity on the first tries and the mirrors returned
  errors; it worked after a few minutes.
- Requests sent: 12 event tiles, 1 `/v1/sources`, 1 NDW feed download, 1 Overpass query,
  about 120 Panoramax calls, 3 production routes.
- Road classes and the routing check used the local Valhalla. Its graph is not
  production's build, but road classes match.
