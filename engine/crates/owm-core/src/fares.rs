//! What a connection by public transport costs, as far as open data lets us say
//! (docs/data-sources/transit.md, "Fares"). None of the timetables (DELFI, OpenOV, ATP) has fare
//! files, so this is worked out from published rules, never a quote:
//!
//! - Luxembourg: public transport is free in 2nd class (since 2020); cross-border trips aren't.
//! - Germany: local and regional transport is covered by the Deutschlandticket. Single fares of the
//!   transport associations aren't open data; for trips inside Berlin (and to Potsdam), Hamburg and
//!   Munich we know the ticket from the stops' district: its published price.
//! - Netherlands: an estimate of the full adult fare: NS' price table per fare unit for trains, base
//!   fare + a per-kilometre rate for buses, trams and metros (OV-chipkaart / OVpay).
//!
//! Anything else (long-distance trains, ferries, trips across a border, shared bikes): nothing.

use crate::calendar::{Day, day_of};
use crate::wire::{Reader, Writer};

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fare {
    Free,
    Deutschlandticket,
    /// Euro cents, rounded to 10 cents.
    Estimate(i32),
    /// A transport association's single ticket that covers the trip ("Berlin AB"), at its published
    /// full fare; the Deutschlandticket covers it too.
    Single(i32, &'static str),
    /// Can't be told without what the host left out to save time ([`UNASKED`], a `km` that is NaN).
    More,
}

/// The countries we know fares of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Country {
    De,
    Lu,
    Nl,
}

impl Country {
    fn of(code: &[u8]) -> Option<Self> {
        [(b"de", Self::De), (b"lu", Self::Lu), (b"nl", Self::Nl)]
            .into_iter()
            .find(|(country, _)| code.eq_ignore_ascii_case(*country))
            .map(|(_, country)| country)
    }
}

/// Nobody has looked where the stop is: most stops' ids say it, and the look at the borders takes
/// longer than all the rules here.
const UNASKED: &[u8] = b"?";

/// (Texts are UTF-8.)
pub struct Stop<'a> {
    /// MOTIS': the feed's tag, "_" and the stop's id in that feed. Empty: unknown.
    pub id: &'a [u8],
    /// Where it stands, "de". Empty: elsewhere, or the borders aren't loaded. Or [`UNASKED`].
    pub country: &'a [u8],
}

/// A stretch on a line.
pub struct Ride<'a> {
    /// MOTIS' class of the line, "REGIONAL_RAIL".
    pub mode: &'a [u8],
    pub agency: &'a [u8],
    pub line: &'a [u8],
    /// Milliseconds since 1970.
    pub start: f64,
    pub end: f64,
    /// NaN: not worked out. Only some countries' fares need it ([`Fare::More`]).
    pub km: f64,
    pub from: Stop<'a>,
    pub to: Stop<'a>,
}

const HOUR_MS: f64 = 3_600_000.0;

/// The day in Germany and the Netherlands in winter, when fares change.
fn winter_day(at: f64) -> Day {
    ((at + HOUR_MS) / (24.0 * HOUR_MS)).floor() as Day
}

/// The last row that applies on the day.
fn valid<T>(rows: &[(Day, T)], day: Day) -> Option<&T> {
    rows.iter().rfind(|(from, _)| *from <= day).map(|(_, value)| value)
}

// ---- Where a stop is -------------------------------------------------------------------------

fn digits(text: &[u8], count: usize) -> bool {
    text.len() >= count && text.iter().take(count).all(u8::is_ascii_digit)
}

/// So many digits, and then nothing more or one of these marks.
fn number(text: &[u8], count: usize, marks: &[u8]) -> bool {
    digits(text, count) && text.get(count).is_none_or(|next| marks.contains(next))
}

/// What is before and after the first `mark`.
fn split(text: &[u8], mark: u8) -> Option<(&[u8], &[u8])> {
    let at = text.iter().position(|b| *b == mark)?;
    Some((text.get(..at)?, text.get(at + 1..)?))
}

/// The country a stop is in. DELFI's stop ids are IFOPT ids and start with the country
/// ("de:05315:11201", "pl:…"; MOTIS puts the feed's tag in front: "de_de:…"). OpenOV's station ids are
/// too ("nl_DE:S:…" is Aachen Hbf). ATP's ids start with a country number: 0001, 0002 and 0009 Luxembourg,
/// 0003 Belgium, 0004 France, 0005 Germany (only Luxembourg's are of use: the Moselle villages are too
/// close to the border). The Swiss feed's stations abroad have UIC numbers: 80 Germany, 84 Netherlands,
/// 82 Luxembourg ("ch_8014586" is Konstanz: MOTIS shows the Swiss copy of a German S-Bahn), its
/// German bus stops SLOIDs with the DiDok country 11 ("ch_ch:1:sloid:1100018", Schönau; a platform also
/// "…:1102158_gen:missingSLOID_pf:10", Überlingen). Otherwise where it stands, but a stop of another feed in
/// Germany (Emmerich in the Dutch one) is left unknown: the Deutschlandticket may not be valid on that line.
fn country(stop: &Stop) -> Option<Country> {
    of_id(stop.id).unwrap_or_else(|| {
        Country::of(stop.country).filter(|country| *country != Country::De || stop.id.is_empty())
    })
}

/// What the id alone says; the outer `None`: nothing.
fn of_id(id: &[u8]) -> Option<Option<Country>> {
    use Country::*;
    let swiss = id.strip_prefix(b"ch_").map(|id| id.strip_prefix(b"Parent").unwrap_or(id));
    if let Some(rest) = swiss.and_then(|id| id.strip_prefix(b"ch:1:sloid:11"))
        && number(rest, 5, b":_")
    {
        return Some(Some(De));
    }
    if let Some((code, _)) = ifopt(id) {
        return Some(Country::of(code));
    }
    if let Some([number @ b'0'..=b'9', ..]) = id.strip_prefix(b"lu_000") {
        return Some(matches!(number, b'1' | b'2' | b'9').then_some(Lu));
    }
    if let Some(uic @ [b'8', second, ..]) = swiss
        && number(uic, 7, b"_")
    {
        return Some(match second {
            b'0' => Some(De),
            b'4' => Some(Nl),
            b'2' => Some(Lu),
            _ => None,
        });
    }
    None
}

/// "de" and what follows, from "de_de:11000:900003201".
fn ifopt(id: &[u8]) -> Option<(&[u8], &[u8])> {
    let (feed, id) = split(id, b'_')?;
    let (code, rest) = split(id, b':')?;
    let tag = !feed.is_empty() && feed.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-');
    (tag && code.len() == 2 && code.iter().all(u8::is_ascii_alphabetic)).then_some((code, rest))
}

/// "11000" from "de_de:11000:900003201": the district (Kreis) a DELFI stop is in.
fn district<'a>(stop: &Stop<'a>) -> Option<&'a [u8]> {
    let (code, rest) = ifopt(stop.id)?;
    let (district, _) = split(rest, b':')?;
    (Country::of(code) == Some(Country::De) && district.len() == 5 && digits(district, 5)).then_some(district)
}

// ---- Netherlands -----------------------------------------------------------------------------

/// NS' 2026 table holds until 2027-06-01 (the 2027 rise was put off to June): no estimate after.
/// (In summer time.)
const NL_FARES_UNTIL: f64 = day_of(2027, 6, 1) as f64 * 24.0 * HOUR_MS - 2.0 * HOUR_MS;

struct Rates {
    base_cents: f64,
    km_cents: f64,
}

/// Buses, trams and metros (OV-chipkaart / OVpay), each from its date: the national base fare,
/// charged once per journey when changing within 35 minutes, and a per-kilometre rate (17.8 ct at
/// RET to 21.5 ct at EBS/Meerplus in 2026, about 20 in most; +4.43 % in 2027).
const NL_RATES: [(Day, Rates); 2] = [
    (day_of(2026, 1, 1), Rates { base_cents: 116.0, km_cents: 20.0 }),
    (day_of(2027, 1, 1), Rates { base_cents: 121.0, km_cents: 21.0 }),
];
const NL_TRANSFER_MS: f64 = 35.0 * 60_000.0;

/// NS, 2nd class, full fare in 10-cent steps for 8 (and fewer) to 200 (and more) fare units
/// ("tariefeenheden"), valid 2026-01-01 until 2027-06-01 (NS Tarieven Consumenten 2026).
#[rustfmt::skip]
const NS_DIMES: [u16; 193] = [
    30, 33, 35, 37, 40, 42, 44, 46, 49, 51, 53, 55, 58, 60, 62, 64, 66, 69, 71, 73,
    75, 78, 80, 82, 84, 87, 89, 91, 93, 96, 98, 100, 102, 105, 107, 109, 111, 113, 116, 118,
    120, 122, 124, 127, 129, 131, 133, 136, 138, 140, 142, 144, 147, 149, 151, 153, 157, 159, 162, 164,
    166, 168, 169, 171, 173, 175, 178, 180, 182, 184, 187, 189, 191, 193, 195, 197, 198, 200, 202, 204,
    206, 208, 210, 211, 213, 215, 216, 218, 220, 221, 223, 225, 227, 228, 230, 231, 233, 234, 236, 238,
    239, 241, 242, 244, 245, 247, 248, 250, 252, 253, 255, 256, 258, 259, 260, 261, 262, 263, 264, 265,
    266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285,
    286, 287, 288, 289, 290, 291, 292, 293, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302, 302, 303,
    304, 305, 306, 307, 308, 309, 310, 310, 311, 312, 313, 314, 315, 316, 317, 318, 319, 319, 320, 321,
    322, 323, 324, 325, 326, 327, 328, 328, 329, 330, 331, 332, 333,
];

/// NS' fare for a train journey of `km` along the tracks. Fare units are about the distance by
/// rail: on MOTIS' shapes, units = km + 1.5 matched Schiphol to Amsterdam C (19), Leiden (29), Den Haag C
/// (44) and Utrecht C (46) exactly.
fn ns_cents(km: f64) -> f64 {
    let units = (km + 2.0) as usize;
    let dimes = NS_DIMES[units.saturating_sub(8).min(NS_DIMES.len() - 1)];
    f64::from(dimes) * 10.0
}

/// Ferries and the rest have fares of their own.
const DUTCH_OWN_MODES: [&[u8]; 5] = [b"FERRY", b"FUNICULAR", b"AERIAL_LIFT", b"AREAL_LIFT", b"CABLE_CAR"];

/// Full adult fare of rides in the Netherlands: one NS journey per run of trains (one fare for the
/// whole run: the table gets cheaper per unit), base fare + kilometres for each bus, tram or metro (the
/// base fare once while changing within 35 minutes). None of them has a [`DUTCH_OWN_MODES`].
fn dutch_cents(rides: &[Ride], at: f64) -> Option<i32> {
    let rates = valid(&NL_RATES, winter_day(at))?;
    let (mut cents, mut rail_km) = (0.0, 0.0);
    let mut local_end = f64::NEG_INFINITY;
    for ride in rides {
        // (no number, or more than twice round the earth)
        if !(0.0..100_000.0).contains(&ride.km) {
            return None;
        }
        match ride.mode {
            b"BUS" | b"TRAM" | b"SUBWAY" | b"METRO" | b"ODM" | b"RIDE_SHARING" | b"FLEX" => {
                if rail_km > 0.0 {
                    cents += ns_cents(rail_km);
                }
                rail_km = 0.0;
                if ride.start - local_end > NL_TRANSFER_MS {
                    cents += rates.base_cents;
                }
                cents += ride.km * rates.km_cents;
                local_end = ride.end;
            }
            _ => {
                rail_km += ride.km;
                local_end = f64::NEG_INFINITY;
            }
        }
    }
    if rail_km > 0.0 {
        cents += ns_cents(rail_km);
    }
    Some(((cents / 10.0 + 0.5).floor() * 10.0) as i32)
}

// ---- Germany ---------------------------------------------------------------------------------

/// Lines the Deutschlandticket covers, by their class. Ferries, cable cars, on-demand buses and
/// "OTHER" are left out: whether it is valid on them differs from line to line.
const DEUTSCHLANDTICKET_MODES: [&[u8]; 7] =
    [b"BUS", b"TRAM", b"SUBWAY", b"METRO", b"SUBURBAN", b"REGIONAL_RAIL", b"REGIONAL_FAST_RAIL"];

struct Single {
    ticket: &'static str,
    /// The city's own first.
    districts: &'static [&'static [u8]],
    cents: &'static [(Day, i32)],
}

/// Single tickets, by the district part of DELFI's stop ids ("de:11000:…" is Berlin): the whole city is in
/// one fare zone (Berlin AB, Hamburg AB, Munich's zone M; Potsdam is in Berlin C), so a trip that only
/// stops there needs that ticket. Prices: the full adult fare, each from its date (VBB, hvv and MVV price
/// lists for 2026 and 2027); none after `DE_FARES_UNTIL`. Trips elsewhere, or reaching beyond these
/// districts: zones we don't have, no price.
const DE_SINGLES: [Single; 4] = [
    Single { ticket: "Berlin AB", districts: &[b"11000"], cents: &[(day_of(2026, 1, 1), 400)] },
    Single {
        ticket: "Berlin ABC",
        districts: &[b"11000", b"12054"],
        cents: &[(day_of(2026, 1, 1), 500), (day_of(2027, 1, 1), 520)],
    },
    Single { ticket: "Hamburg AB", districts: &[b"02000"], cents: &[(day_of(2026, 1, 1), 410)] },
    Single { ticket: "München Zone M", districts: &[b"09162"], cents: &[(day_of(2026, 1, 1), 420)] },
];
const DE_FARES_UNTIL: Day = day_of(2028, 1, 1);

fn german_single(rides: &[Ride], day: Day) -> Option<Fare> {
    if day >= DE_FARES_UNTIL {
        return None;
    }
    let mut stops = rides.iter().flat_map(|ride| [&ride.from, &ride.to]);
    // the first ticket whose districts hold every stop (Berlin AB before ABC)
    let single = DE_SINGLES.iter().find(|single| {
        stops.clone().all(|stop| district(stop).is_some_and(|d| single.districts.contains(&d)))
    })?;
    // a trip only within Potsdam has a Potsdam ticket of its own
    stops.find(|stop| district(stop) == Some(single.districts[0]))?;
    valid(single.cents, day).map(|cents| Fare::Single(*cents, single.ticket))
}

// ---- Exceptions ------------------------------------------------------------------------------

/// Lines with fares of their own, where the rules above are wrong: no fare at all for a trip with one.
/// The place to add a line that turns out wrong (MOTIS' mode can't tell these apart). Capitals
/// don't matter (but for Ä, Ö and Ü).
fn own_fare(ride: &Ride, country: Country) -> bool {
    let begins = |text: &[u8], start: &str| {
        text.get(..start.len()).is_some_and(|text| text.eq_ignore_ascii_case(start.as_bytes()))
    };
    let has = |text: &[u8], part: &str| {
        text.windows(part.len()).any(|text| text.eq_ignore_ascii_case(part.as_bytes()))
    };
    let by = |names: &[&str]| names.iter().any(|name| begins(ride.agency, name));
    let like = |names: &[&str]| names.iter().any(|name| has(ride.agency, name));
    match country {
        Country::Nl => {
            // international and open-access trains
            by(&["ns international", "govolta", "eurobahn", "vias", "bentheimer", "flix"])
                // a supplement between Schiphol and Rotterdam ("ICD7")
                || begins(ride.line, "intercity direct")
                || begins(ride.line, "icd") && !ride.line.get(3).is_some_and(u8::is_ascii_alphabetic)
                // night buses: flat fares (GVB: €5.70 in 2026)
                || matches!(ride.line, [b'N', b'0'..=b'9', ..] | [b'N', b' ', b'0'..=b'9', ..])
                // heritage railways and museum trams
                || like(&["miljoenenlijn", "museum"])
                // buses replacing trains ("Snelbus ipv trein"): NS charges the train fare
                || has(ride.line, "ipv trein")
        }
        Country::De => {
            // mountain, island and heritage railways and museum trams the Deutschlandticket doesn't cover,
            // private buses outside the transport association (airport buses in the VRN)
            by(&[
                "bayerische zugspitzbahn",
                "harzer schmalspurbahn",
                "chiemseebahn",
                "autozug sylt",
                "bahntouristikexpress",
                "traditionsverein",
                "private nicht im vrn",
            ]) || like(&["museum", "dampfeisenbahn", "molli", "wendelstein", "brohltal"])
                // SDG's steam railways that DELFI lists under "DB-Nahverkehr"; airport buses with
                // fares of their own (Dortmund)
                || ["weißeritztalbahn", "lößnitzgrundbahn", "airportexpress", "airportshuttle"]
                    .iter()
                    .any(|line| ride.line.eq_ignore_ascii_case(line.as_bytes()))
        }
        Country::Lu => false,
    }
}

// ---- Connections -----------------------------------------------------------------------------

/// Long-distance trains, coaches and planes: their own fares everywhere.
const LONG_DISTANCE_MODES: [&[u8]; 5] =
    [b"HIGHSPEED_RAIL", b"LONG_DISTANCE", b"NIGHT_RAIL", b"COACH", b"AIRPLANE"];

/// What the rides of a connection cost together.
pub fn fare(rides: &[Ride]) -> Option<Fare> {
    // the price of the day the first ride leaves (not of a walk before midnight)
    let first = rides.first()?;
    let at = first.start;
    if rides.iter().any(|ride| ride.mode.is_empty() || LONG_DISTANCE_MODES.contains(&ride.mode)) {
        return None;
    }
    let unasked = |stop: &&Stop| stop.country == UNASKED && of_id(stop.id).is_none();
    let stops = rides.iter().flat_map(|ride| [&ride.from, &ride.to]);
    if stops.clone().any(|stop| unasked(&stop)) {
        // what the other stops' ids say may be enough: a trip across a border or in another country
        let mut known = stops.filter(|stop| !unasked(stop)).map(country);
        let first = known.next();
        let nothing = first == Some(None) || known.any(|country| Some(country) != first);
        return (!nothing).then_some(Fare::More);
    }
    let here = country(&first.from)?;
    for ride in rides {
        if country(&ride.from) != Some(here) || country(&ride.to) != Some(here) || own_fare(ride, here) {
            return None;
        }
    }
    match here {
        Country::Lu => Some(Fare::Free),
        Country::De => rides
            .iter()
            .all(|ride| DEUTSCHLANDTICKET_MODES.contains(&ride.mode))
            .then(|| german_single(rides, winter_day(at)).unwrap_or(Fare::Deutschlandticket)),
        Country::Nl => {
            if at >= NL_FARES_UNTIL || rides.iter().any(|ride| DUTCH_OWN_MODES.contains(&ride.mode)) {
                None
            } else if rides.iter().any(|ride| ride.km.is_nan()) {
                Some(Fare::More)
            } else {
                dutch_cents(rides, at).map(Fare::Estimate)
            }
        }
    }
}

/// The rides of a connection; the answer: what it is (0: nothing to say), its cents, the ticket.
pub fn answer(request: &[u8]) -> Option<Vec<u8>> {
    let r = &mut Reader(request);
    let rides = r.list(|r| {
        Some(Ride {
            mode: r.bytes()?,
            agency: r.bytes()?,
            line: r.bytes()?,
            start: r.f64()?,
            end: r.f64()?,
            km: r.f64()?,
            from: Stop { id: r.bytes()?, country: r.bytes()? },
            to: Stop { id: r.bytes()?, country: r.bytes()? },
        })
    })?;
    let (kind, cents, ticket) = match fare(&rides) {
        None => (0, 0, ""),
        Some(Fare::Free) => (1, 0, ""),
        Some(Fare::Deutschlandticket) => (2, 0, ""),
        Some(Fare::Estimate(cents)) => (3, cents, ""),
        Some(Fare::Single(cents, ticket)) => (4, cents, ticket),
        Some(Fare::More) => (5, 0, ""),
    };
    let mut w = Writer::default();
    w.u8(kind);
    w.i32(cents);
    w.text(ticket);
    Some(w.0)
}
