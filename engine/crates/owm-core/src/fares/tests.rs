use super::*;

/// Milliseconds since 1970 of a time in winter.
fn at(year: i32, month: i32, day: i32, hour: f64) -> f64 {
    (f64::from(day_of(year, month, day)) * 24.0 + hour - 1.0) * HOUR_MS
}

/// A day the 2026 fares apply.
fn t0() -> f64 {
    at(2026, 12, 9, 8.0)
}
const MIN: f64 = 60_000.0;

fn stop(id: &'static str, country: &'static str) -> Stop<'static> {
    Stop { id: id.as_bytes(), country: country.as_bytes() }
}

// DELFI's stops, OpenOV's and ATP's
const BERLIN: &str = "de_de:11000:900003201";
const POTSDAM: &str = "de_de:12054:900230999";
const KOELN: &str = "de_de:05315:11201";
const SCHIPHOL: &str = "nl_2420001";
const AMSTERDAM: &str = "nl_2992190";
const LUXEMBOURG: &str = "lu_000200405060";

fn ride(mode: &'static str, from: &'static str, to: &'static str) -> Ride<'static> {
    // (OpenOV's ids don't say the country, its borders do)
    let country = |id: &str| if id.starts_with("nl_") { "nl" } else { "" };
    Ride {
        mode: mode.as_bytes(),
        agency: b"",
        line: b"",
        start: t0(),
        end: t0() + 10.0 * MIN,
        km: 12.2,
        from: stop(from, country(from)),
        to: stop(to, country(to)),
    }
}

/// On a line in the Netherlands or Germany.
fn on(mode: &'static str, country: &str, agency: &'static str, line: &'static str) -> Option<Fare> {
    let (from, to) = if country == "nl" { (SCHIPHOL, AMSTERDAM) } else { (KOELN, KOELN) };
    fare(&[Ride { agency: agency.as_bytes(), line: line.as_bytes(), ..ride(mode, from, to) }])
}

#[test]
fn the_country_is_in_the_ids_of_some_feeds() {
    for (id, stands_in, expected) in [
        (BERLIN, "de", Some(Country::De)),
        ("de_NL:12345", "nl", Some(Country::Nl)),
        ("nl_DE:S:8000001", "de", Some(Country::De)),
        ("de_pl:02:123", "pl", None),
        // the Swiss feed's stations abroad (UIC numbers) and German bus stops (SLOIDs)
        ("ch_8014586", "de", Some(Country::De)),
        ("ch_Parent8014586", "de", Some(Country::De)),
        ("ch_8014558_gen:missingSLOID_pf:1", "de", Some(Country::De)),
        ("ch_ch:1:sloid:1100018", "de", Some(Country::De)),
        ("ch_Parentch:1:sloid:1100018", "de", Some(Country::De)),
        ("ch_ch:1:sloid:1100018:0:1", "de", Some(Country::De)),
        ("ch_ch:1:sloid:1102158_gen:missingSLOID_pf:10", "de", Some(Country::De)),
        ("ch_8400058", "", Some(Country::Nl)),
        ("ch_8200100", "", Some(Country::Lu)),
        ("ch_8800004", "nl", None),
        ("ch_8503000", "ch", None),
        ("ch_ch:1:sloid:7000:3:5", "ch", None),
        ("ch_ch:1:sloid:11000189", "de", None),
        // ATP's ids, not the outline
        (LUXEMBOURG, "", Some(Country::Lu)),
        ("lu_000100000001", "", Some(Country::Lu)),
        ("lu_000900000001", "", Some(Country::Lu)),
        ("lu_000500000053", "lu", None),
        ("lu_000400000098", "lu", None),
        // other feeds: where the stop stands, but no German fare from that
        (AMSTERDAM, "nl", Some(Country::Nl)),
        (AMSTERDAM, "", None),
        ("nl_9999", "de", None),
        ("lu_1", "fr", None),
        ("", "de", Some(Country::De)),
    ] {
        assert_eq!(country(&stop(id, stands_in)), expected, "{id} in {stands_in}");
    }
}

#[test]
fn ns_table_at_km_and_a_half_more() {
    for (km, cents) in [
        (2.0, 300.0), // the minimum (8 units and fewer)
        (17.1, 550.0),
        (27.2, 780.0),
        (42.4, 1110.0),
        (44.5, 1160.0),
        (198.5, 3330.0),
        (400.0, 3330.0),
    ] {
        assert_eq!(ns_cents(km), cents, "{km} km");
    }
}

#[test]
fn luxembourg_is_free_but_not_across_the_border() {
    assert_eq!(fare(&[ride("TRAM", LUXEMBOURG, "lu_000200403003")]), Some(Fare::Free));
    assert_eq!(fare(&[ride("REGIONAL_RAIL", LUXEMBOURG, "lu_000500000001")]), None);
    // a later ride that comes back from the other side
    let bus = |from| ride("BUS", from, LUXEMBOURG);
    assert_eq!(fare(&[bus(LUXEMBOURG), bus(LUXEMBOURG)]), Some(Fare::Free));
    assert_eq!(fare(&[bus(LUXEMBOURG), bus(KOELN)]), None);
}

#[test]
fn a_ride_without_a_mode_has_no_fare() {
    for (from, to) in [(LUXEMBOURG, LUXEMBOURG), (SCHIPHOL, AMSTERDAM), (KOELN, KOELN)] {
        assert_eq!(fare(&[ride("", from, to)]), None, "{from}");
    }
}

#[test]
fn germany_has_the_deutschlandticket() {
    let duesseldorf = "de_de:05111:18235";
    let train = || ride("REGIONAL_RAIL", KOELN, duesseldorf);
    assert_eq!(fare(&[train()]), Some(Fare::Deutschlandticket));
    assert_eq!(fare(&[train(), ride("BUS", duesseldorf, duesseldorf)]), Some(Fare::Deutschlandticket));
    for mode in ["TRAM", "SUBWAY", "METRO", "SUBURBAN", "REGIONAL_FAST_RAIL"] {
        assert_eq!(fare(&[ride(mode, duesseldorf, KOELN)]), Some(Fare::Deutschlandticket), "{mode}");
    }
    for mode in ["FERRY", "OTHER", "ODM", ""] {
        assert_eq!(fare(&[train(), ride(mode, duesseldorf, KOELN)]), None, "{mode}");
    }
    // their own fares everywhere, in Luxembourg too
    for mode in ["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "COACH", "AIRPLANE"] {
        assert_eq!(fare(&[ride(mode, LUXEMBOURG, LUXEMBOURG)]), None, "{mode}");
    }
    assert_eq!(fare(&[ride("REGIONAL_RAIL", KOELN, "de_NL:12345")]), None);
}

#[test]
fn single_tickets_at_that_days_price() {
    let on = |from, to, day: f64| fare(&[Ride { start: day, ..ride("SUBURBAN", from, to) }]);
    let zoo = "de_de:11000:900023201";
    let (d2026, d2027) = (t0(), at(2027, 6, 1, 12.0));
    assert_eq!(on(BERLIN, zoo, d2026), Some(Fare::Single(400, "Berlin AB")));
    assert_eq!(on(BERLIN, zoo, d2027), Some(Fare::Single(400, "Berlin AB")));
    assert_eq!(on(BERLIN, POTSDAM, d2026), Some(Fare::Single(500, "Berlin ABC")));
    // the price changes at midnight, German time
    assert_eq!(on(BERLIN, POTSDAM, at(2027, 1, 1, 0.0) - 1.0), Some(Fare::Single(500, "Berlin ABC")));
    assert_eq!(on(BERLIN, POTSDAM, at(2027, 1, 1, 0.0)), Some(Fare::Single(520, "Berlin ABC")));
    assert_eq!(on("de_de:02000:10950", "de_de:02000:10901", d2026), Some(Fare::Single(410, "Hamburg AB")));
    assert_eq!(on("de_de:09162:2", "de_de:09162:100", d2026), Some(Fare::Single(420, "München Zone M")));
    // the day the first ride leaves, not the last one
    let new_year = at(2027, 1, 1, 0.0);
    let night = [
        Ride { start: new_year - 10.0 * MIN, ..ride("SUBURBAN", BERLIN, zoo) },
        Ride { start: new_year + 10.0 * MIN, ..ride("SUBURBAN", zoo, POTSDAM) },
    ];
    assert_eq!(fare(&night), Some(Fare::Single(500, "Berlin ABC")));
    // within Potsdam (its own tickets), beyond the districts, outside the known prices
    for (from, to, day) in [
        (POTSDAM, "de_de:12054:900230", d2026),
        (BERLIN, KOELN, d2026),
        (BERLIN, zoo, at(2028, 1, 1, 0.0)),
        (BERLIN, zoo, at(2025, 12, 31, 12.0)),
        (BERLIN, POTSDAM, at(2025, 12, 31, 12.0)),
        ("de_de:02000:10950", "de_de:02000:10901", at(2025, 12, 31, 12.0)),
        ("de_de:09162:2", "de_de:09162:100", at(2025, 12, 31, 12.0)),
    ] {
        assert_eq!(on(from, to, day), Some(Fare::Deutschlandticket), "{from} {to} {day}");
    }
    let unknown = Ride { to: stop("", "de"), ..ride("BUS", BERLIN, zoo) };
    assert_eq!(fare(&[unknown]), Some(Fare::Deutschlandticket));
}

#[test]
fn a_run_of_dutch_trains_is_one_journey() {
    // 12.2 km: 14 units
    assert_eq!(on("REGIONAL_RAIL", "nl", "NS", ""), Some(Fare::Estimate(440)));
    let far = Ride { km: 35.1, ..ride("REGIONAL_RAIL", AMSTERDAM, SCHIPHOL) };
    let two = [ride("REGIONAL_RAIL", SCHIPHOL, AMSTERDAM), far];
    // 47.3 km: 49 units (two journeys would be €4.40 + €9.60)
    assert_eq!(fare(&two), Some(Fare::Estimate(1220)));
}

#[test]
fn dutch_buses_one_base_fare_while_changing() {
    let local = |mode, start: f64, end: f64| Ride {
        start: t0() + start * MIN,
        end: t0() + end * MIN,
        km: 1.11,
        ..ride(mode, SCHIPHOL, AMSTERDAM)
    };
    // 1.16 + 2.22 km × 0.20
    assert_eq!(fare(&[local("TRAM", 0.0, 5.0), local("BUS", 40.0, 45.0)]), Some(Fare::Estimate(160)));
    assert_eq!(fare(&[local("TRAM", 0.0, 5.0), local("BUS", 41.0, 45.0)]), Some(Fare::Estimate(280)));
    // a train between two trams: 1.16 + 0.222, NS' €4.40, 1.16 + 0.222
    let train = || ride("REGIONAL_RAIL", SCHIPHOL, AMSTERDAM);
    let both = [local("TRAM", 0.0, 5.0), train(), local("SUBWAY", 20.0, 25.0)];
    assert_eq!(fare(&both), Some(Fare::Estimate(720)));
    // 1.16 + 2.22 km × 0.20, from New Year's midnight 1.21 + 2.22 km × 0.21
    let tram = |start| fare(&[Ride { start, km: 2.22, ..ride("TRAM", SCHIPHOL, AMSTERDAM) }]);
    assert_eq!(tram(at(2026, 1, 1, 0.0) - 1.0), None);
    assert_eq!(tram(at(2026, 1, 1, 0.0)), Some(Fare::Estimate(160)));
    assert_eq!(tram(at(2027, 1, 1, 0.0) - 1.0), Some(Fare::Estimate(160)));
    assert_eq!(tram(at(2027, 1, 1, 0.0)), Some(Fare::Estimate(170)));
    // NS' next table, from midnight in summer time
    let june = at(2027, 5, 31, 23.0);
    let leaving = |start| fare(&[Ride { start, ..train() }]);
    assert_eq!(leaving(june - 1.0), Some(Fare::Estimate(440)));
    assert_eq!(leaving(june), None);
    for mode in ["FERRY", "FUNICULAR", "AERIAL_LIFT", "AREAL_LIFT", "CABLE_CAR"] {
        assert_eq!(fare(&[ride(mode, SCHIPHOL, AMSTERDAM)]), None, "{mode}");
    }
    // 1.16 + 12.2 km × 0.20
    for mode in ["METRO", "ODM", "RIDE_SHARING", "FLEX"] {
        assert_eq!(fare(&[ride(mode, SCHIPHOL, AMSTERDAM)]), Some(Fare::Estimate(360)), "{mode}");
    }
    // lengths that can't be
    for km in [f64::INFINITY, 1e9, -1.0] {
        for mode in ["BUS", "REGIONAL_RAIL"] {
            assert_eq!(fare(&[Ride { km, ..ride(mode, SCHIPHOL, AMSTERDAM) }]), None, "{km} km");
        }
    }
}

#[test]
fn lines_with_fares_of_their_own() {
    for (agency, line) in [
        ("GoVolta", ""),
        ("NS International", "ICE"),
        ("NS", "Intercity direct"),
        ("NS", "ICD7"),
        ("NS", "ICD"),
        ("GVB", "N 85"),
        ("GVB", "N85"),
        ("NS", "Snelbus ipv trein"),
        ("Miljoenenlijn", "MS1"),
        ("Electrische Museumtramlijn", "30"),
        ("Vias", ""),
        ("Bentheimer Eisenbahn", ""),
        ("FlixTrain", ""),
    ] {
        assert_eq!(on("REGIONAL_RAIL", "nl", agency, line), None, "{agency} {line}");
    }
    for line in ["ICDx", "NS 1", "n85", "Intercity"] {
        assert!(on("REGIONAL_RAIL", "nl", "NS", line).is_some(), "{line}");
    }
    for (agency, line) in [
        ("Bayerische Zugspitzbahn", "RB64"),
        ("SDG Sächsische Dampfeisenbahngesellschaft mbH", ""),
        ("DB-Nahverkehr", "Lößnitzgrundbahn"),
        ("DB-Nahverkehr", "Weißeritztalbahn"),
        ("DSW21", "AirportExpress"),
        ("DSW21", "AirportShuttle"),
        ("Private nicht im VRN", "140"),
        ("Harzer Schmalspurbahnen", ""),
        ("Chiemseebahn", ""),
        ("Autozug Sylt", ""),
        ("BahnTouristikExpress", ""),
        ("Traditionsverein", ""),
        ("Bergisches Straßenbahnmuseum", ""),
        ("Bäderbahn Molli", ""),
        ("Wendelsteinbahn", ""),
        ("Brohltalbahn", ""),
    ] {
        assert_eq!(on("REGIONAL_RAIL", "de", agency, line), None, "{agency} {line}");
    }
    // (the whole name)
    assert_eq!(on("BUS", "de", "DSW21", "AirportExpress 2"), Some(Fare::Deutschlandticket));
    // Eurobahn is excluded in the Netherlands only
    assert_eq!(on("REGIONAL_RAIL", "de", "eurobahn", "RE 13"), Some(Fare::Deutschlandticket));
    assert_eq!(on("REGIONAL_RAIL", "nl", "eurobahn", "RE 13"), None);
}

#[test]
fn asks_for_what_the_host_left_out_only_when_it_matters() {
    let unasked = |mode, from, to| {
        let whole = ride(mode, from, to);
        Ride { km: f64::NAN, from: stop(from, "?"), to: stop(to, "?"), ..whole }
    };
    // the ids say it, and no length counts
    assert_eq!(fare(&[unasked("BUS", KOELN, KOELN)]), Some(Fare::Deutschlandticket));
    assert_eq!(fare(&[unasked("BUS", LUXEMBOURG, LUXEMBOURG)]), Some(Fare::Free));
    assert_eq!(fare(&[unasked("HIGHSPEED_RAIL", SCHIPHOL, AMSTERDAM)]), None);
    // where a Dutch stop is, then how far the ride goes
    assert_eq!(fare(&[unasked("BUS", SCHIPHOL, AMSTERDAM)]), Some(Fare::More));
    let bus = |km| fare(&[Ride { km, ..ride("BUS", SCHIPHOL, AMSTERDAM) }]);
    assert_eq!(bus(f64::NAN), Some(Fare::More));
    assert_eq!(bus(12.2), Some(Fare::Estimate(360)));
    // no length changes these
    let without = |mode| fare(&[Ride { km: f64::NAN, ..ride(mode, SCHIPHOL, AMSTERDAM) }]);
    assert_eq!(without("FERRY"), None);
    let late = Ride { km: f64::NAN, start: at(2027, 6, 2, 8.0), ..ride("BUS", SCHIPHOL, AMSTERDAM) };
    assert_eq!(fare(&[late]), None);
    // one stop may be anywhere, but the others are already in two countries, or in one we don't know
    let to_amsterdam = |from| unasked("BUS", from, AMSTERDAM);
    assert_eq!(fare(&[to_amsterdam(KOELN)]), Some(Fare::More));
    assert_eq!(fare(&[to_amsterdam(KOELN), unasked("BUS", LUXEMBOURG, LUXEMBOURG)]), None);
    assert_eq!(fare(&[to_amsterdam("de_pl:02:123")]), None);
}

#[test]
fn nothing_for_a_connection_without_a_ride_or_a_broken_request() {
    assert_eq!(fare(&[]), None);
    assert_eq!(answer(&0_i32.to_le_bytes()), Some(vec![0; 9]));
    assert_eq!(answer(&1_i32.to_le_bytes()), None);
}
