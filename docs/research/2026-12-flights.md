# Flights (2026-12-10)

See the [28 December licence review](2026-12-licences-other.md#aircraft-positions-and-airport-schedules) for updated publisher terms.

Google Maps has "Flight" as a travel mode in directions, next to driving, transit, walking
and cycling ([help page](https://support.google.com/maps/answer/144339)). It lists flight
options with times and prices from Google Flights, which gets its offers from 300+ airline
and travel-agency partners ([Google Flights help](https://support.google.com/travel/answer/2475306)).
Maps also shows booked flights under "Your places → Reservations", read from Gmail, and
airports have indoor maps. This note looks at what open data could give OpenWebMap something
similar.

**Short answer:** we can't build "flight options with prices" the way Google does. No open
timetables exist for flights, and prices only come through booking partnerships that track
users. What we *can* do honestly: (1) treat airports well as places (search by code, a
better airport card, the way there by train or car); (2) optionally show **live aircraft on
the map** from ADS-B data, if the project's licence situation fits (see §3); (3) put the
**train next to the plane** for trips inside our region, which is closer to our open-data
strengths than to Google's.

Facts marked _(verify)_ come from secondary sources and need a check before we build on them.

## 1. What kinds of flight data exist

Checked 2026-12-10 (docs and terms pages; no feed was polled):

| Kind | Source | Licence / terms | Usable? |
|---|---|---|---|
| Airports worldwide (IATA/ICAO codes, position, runways) | [OurAirports](https://ourairports.com/data/), daily CSV | Public domain, attribution requested, not required | ✅ |
| Airports, terminals, gates, aprons in our region | OSM (`aeroway=*`), already in our tiles and search | ODbL | ✅ already used |
| Live aircraft positions | [adsb.lol](https://api.adsb.lol/docs): `GET /v2/point/{lat}/{lon}/{radius ≤ 250 nm}` | Data under ODbL. Keyless 500 req/day per IP; free keys (adhoc 1,000/day; feeder 7,200/day) are for **personal, non-commercial use**; "commercial use needs a sponsorship" (€20–999/month) | ⚠️ depends on §3 |
| Live aircraft positions | [OpenSky Network](https://openskynetwork.github.io/opensky-api/) | Research and non-commercial use; commercial use on request | ⚠️ weaker than adsb.lol for us |
| Live aircraft positions | adsb.fi, airplanes.live | Own terms, mostly non-commercial _(verify)_ | not checked in depth |
| Route of a flight (callsign → origin/destination) | adsb.lol `POST /api/0/routeset` ("plausible routes"); VRS standing data (from ACARS logs and user entries) | adsb.lol: ODbL, source of the routes not documented. VRS data CC0 according to a third party only _(verify)_. adsbdb's routes may **not** be copied | ⚠️ guesses, not timetables |
| Routes between airports | [OpenFlights](https://openflights.org/data.php) | ODbL, but last updated 2014 | ❌ stale |
| Flight timetables (airline) | Lufthansa Open API | Free "open plan" (6 calls/s, 1,000/hour); listing all schedules is restricted; GTC from 2018 lets Lufthansa audit the app | ❌ one airline group, no bulk data |
| Flight timetables (airport) | [Schiphol Flight API](https://developer.schiphol.nl/apis/flight-api/conditions) | Free with an account; only to help actual passengers; **store at most 24 h**; no IP rights transferred; Schiphol may audit the source code; portal moves to a new system in 2026 | ⚠️ one airport, on their terms |
| Flight timetables (airport) | Münster/Osnabrück (FMO) XML on open.nrw | "Andere geschlossene Lizenz" | ❌ |
| Flight timetables (airport) | Frankfurt, Düsseldorf, Munich, Brussels, Luxembourg | Nothing open found. Only monthly passenger statistics (Munich, Dortmund) | ❌ |
| Timetables worldwide | OAG, Cirium, FlightAware AeroAPI, AeroDataBox | Commercial, per-request pricing | ❌ (cost, terms) |
| Prices / booking | Google Flights, Skyscanner/Kiwi affiliate APIs, Duffel | Partnership or booking contract; affiliate links carry tracking ids | ❌ (ADR 0004) |
| CO₂ per flight | Google [Travel Impact Model](https://developers.google.com/travel/impact-model) | Free API with a key; data CC BY-SA 4.0; methodology on GitHub | ⚠️ possible, see §4 |

There is no "GTFS for flights". Transit feeds like DELFI and OpenOV are open because public
transport authorities have to publish them. Airlines are under no such obligation, and
schedule data is a business for OAG and Cirium. Transitous, whose feeds we use, has no
flights either.

## 2. Airports as places (do this)

**Status (2026-12-10):** codes in search (geocoder, web, Android, offline search) and the
terminals on the airport card are built; the codes count once the search index is rebuilt
(`scripts/data/import-geocoder.sh`), and on the phone offline once the regions are built again
(`scripts/data/build-offline.sh`) and updated in the app. A code counts typed in capitals
("BER") or in the apps' airport lookup: in small letters "ber" is the start of "Berlin". Worldwide airports from OurAirports are not: the desktop
map can't be moved outside the region (`CAMERA_BOUNDS`), so such a result would have nowhere
to show, and nothing to route to.

This is cheap and helps everyone who flies, without any flight data:

- **Search by airport code.** "FRA" and "BRU" find Frankfurt am Main and Brussels, but not
  their airports (checked on openwebmap.org on 2026-12-10). "AMS" and "DUS" find the airport
  as the 2nd–3rd result, probably by name and not by code. OSM aerodromes carry `iata=*` and
  `icao=*`: index them in the geocoder (and the Android offline search, ADR 0014), and rank an
  exact 3-letter code match high for aerodromes.
- **Airport card.** Show the code, the terminals (OSM `aeroway=terminal`), the link to the
  airport's own departures page (OSM `website=*`, the user opens it themselves), and the way
  there: the transit plan already handles airport stations like "Köln/Bonn Flughafen".
- **Destinations outside the region.** Our search only covers DE/NL/BE/LU. Someone flying to
  Barcelona can't even find their destination. OurAirports (public domain) is a small list
  (~80k rows, of which only the airports with an IATA code matter) that could serve as worldwide airport search
  results without importing the countries themselves.

## 3. Live aircraft on the map (a decision for the maintainer)

This is the "flight radar" layer: planes moving over the map, tap one to see callsign,
altitude, speed and a plausible route. With adsb.lol it fits our architecture: the places
service polls one set of circles for the region (≈ 4 circles of 250 nm cover DE/NL/BE/LU),
and serves its last sweep to every client. Browsers never call adsb.lol directly (ADR 0005).
The feeder key's quota is 7,200 requests a day, one every 12 s: one sweep of the 4 circles
every 48 s (a sweep every 12 s would take 28,800). Planes would jump about 10 km between
sweeps; smooth movement needs a bigger quota or extrapolation from speed and heading.

What blocks it:

- **Licence of use.** Free keys are for personal, non-commercial use. A public website for
  everyone is probably not "personal", even though OpenWebMap earns nothing. Ask adsb.lol
  (info@adsb.lol) whether an open-source, non-commercial public map counts, or budget a
  sponsorship (€50/month "tower" ≈ 7,200 req/day). The ODbL on the data itself is no problem:
  we already attribute OSM the same way.
- **Privacy.** ADS-B shows private planes too, and a registration can identify the owner.
  Commercial trackers hide aircraft on the FAA's LADD/PIA lists _(verify)_; adsb.lol shows them
  (it has `/v2/ladd` and `/v2/pia` endpoints for exactly these). We should filter them out
  and show only aircraft with an airline callsign. That also cuts the data to what people
  care about.
- **Value.** A nice toy. It doesn't help anyone get from A to B, which is what the rest of
  the app is about.

## 4. "Flight" in directions (don't, for now)

Without timetables, a "Flight" tab could only show an estimate ("about 1 h 20 min in the
air, from DUS") from distance and the route list. As with popular times, an estimate in a
slot where Google shows real data reads as real data. It would be wrong exactly when it
matters: no direct flight that day, the last one already left, a strike.

What would be honest and useful:

- **Train vs plane inside the region.** For a trip like Cologne → Berlin or Amsterdam →
  Munich, show the train plan (MOTIS already has DB long-distance and international trains)
  with door-to-door time, next to the note that a flight exists, plus CO₂ for both (Travel
  Impact Model for the flight, a fixed factor per km for the train). That is the
  "sustainable" framing Google advertises itself, and we can do it with data we have.
- **A link out**, not a booking: "Search flights from DUS to BCN" opening a site the user
  picks, without affiliate ids. Only a link the user clicks, so nothing reaches a third party
  on its own (ADR 0004).

## 5. Recommendation

1. **Now:** IATA/ICAO codes in search (web, geocoder, Android offline search) and an airport
   card with terminals, website and the way there. Small, no new data source, no licence
   questions.
2. **Ask first:** live aircraft layer via adsb.lol. Settle the licence question (email or
   €50/month) and the privacy filter before writing code.
3. **Later, if the region grows:** worldwide airport search from OurAirports; train-vs-plane
   with CO₂.
4. **Not at all:** prices, booking, flight timetables from commercial providers.

## Open questions

- Does adsb.lol treat a public, non-commercial open-source map as "commercial"?
- Where do adsb.lol's "plausible routes" come from, and how often are they wrong? Compare a
  few hundred callsigns with Schiphol's Flight API (allowed for passenger-facing use).
- Is the VRS standing data really CC0? The repository says nothing about it in what we read.
- Travel Impact Model: does CC BY-SA allow caching the per-route values server-side for a
  year, or must each request go to Google's API (which would be a third-party request from
  our server, not from the browser, so that would be fine)?
