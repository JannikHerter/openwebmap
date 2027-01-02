//! What `opening_hours` values mean. The cases come from the two implementations this replaced:
//! the Android app's SimpleHoursTest.kt and the web app's openingHours.test.ts. The npm package
//! `opening_hours`, which gave the web app its answers, is compared in
//! apps/web/src/place/openingHours.library.test.ts.

use owm_core::calendar::{DAY, day_of, weekday};
use owm_core::hours::{At, Clock, Hours, State, answer};

const COLOGNE: At = At { country: "de", state: "North Rhine-Westphalia", lon: 6.96, lat: 50.94 };

/// "2026-11-23 08:30", at UTC+1.
fn clock(time: &str) -> Clock {
    let n: Vec<i32> = time.split(['-', ' ', ':']).map(|n| n.parse().unwrap()).collect();
    Clock { day: day_of(n[0], n[1], n[2]), minute: n[3] * 60 + n[4], offsets: [60; 9] }
}

fn at<'a>(value: &str, place: At<'a>, time: &str) -> Hours<'a> {
    Hours::read(value, place, clock(time)).unwrap_or_else(|| panic!("can't read {value}"))
}

/// Open, and when that changes: "1 10:30" is tomorrow at half past ten.
fn now(value: &str, time: &str) -> (State, String) {
    let (state, next) = at(value, COLOGNE, time).now();
    let next = next.map_or("-".into(), |m| format!("{} {:02}:{:02}", m / DAY, m % DAY / 60, m % 60));
    (state, next)
}

fn is_open(value: &str, time: &str) -> bool {
    now(value, time).0 == State::Open
}

/// A day's open stretches: "08:00-12:00,13:00-17:30". "?": perhaps.
fn day(hours: &Hours, ahead: usize) -> String {
    let day = hours.day(ahead);
    let ends = day.iter().skip(1).map(|s| s.from).chain([DAY]);
    let open: Vec<String> = day
        .iter()
        .zip(ends)
        .filter(|(s, _)| s.state != State::Closed)
        .map(|(s, to)| {
            let sure = if s.state == State::Open { "" } else { "?" };
            format!("{:02}:{:02}-{:02}:{:02}{sure}", s.from / 60, s.from % 60, to / 60, to % 60)
        })
        .collect();
    if open.is_empty() { "-".into() } else { open.join(",") }
}

/// Monday 23 to Sunday 29 November 2026.
fn week(value: &str) -> String {
    let hours = at(value, COLOGNE, "2026-11-23 00:00");
    assert_eq!(weekday(day_of(2026, 11, 23)), 0);
    (0..7).map(|d| day(&hours, d)).collect::<Vec<_>>().join(" | ")
}

fn on(value: &str, date: &str) -> String {
    day(&at(value, COLOGNE, &format!("{date} 12:00")), 0)
}

#[test]
fn open_or_not() {
    let shop = "Mo-Fr 08:00-12:00,13:00-17:30; Sa 09:00-14:00";
    for (time, open) in [
        ("23 08:00", true),
        ("23 07:59", false),
        ("23 12:00", false),
        ("23 17:29", true),
        ("23 17:30", false),
        ("28 13:59", true),
        ("29 10:00", false),
    ] {
        assert_eq!(is_open(shop, &format!("2026-11-{time}")), open, "{time}");
    }
    assert!(is_open("24/7", "2026-11-29 03:00"));
    // a later rule replaces the earlier one for its day
    assert!(!is_open("Mo-Fr 07:00-19:00; We 07:00-13:00", "2026-11-25 15:00"));
    assert!(is_open("Mo-Fr 07:00-19:00; We 07:00-13:00", "2026-11-26 15:00"));
    // over the weekend
    assert!(is_open("Fr-Mo 09:00-17:00", "2026-11-29 10:00"));
    assert!(!is_open("Fr-Mo 09:00-17:00", "2026-11-24 10:00"));
}

#[test]
fn the_next_change() {
    let shop = "Mo-Fr 08:00-12:00,13:00-17:30; Sa 09:00-14:00";
    assert_eq!(now(shop, "2026-11-23 09:00").1, "0 12:00");
    assert_eq!(now(shop, "2026-11-23 12:30").1, "0 13:00");
    // Saturday afternoon: Monday morning
    assert_eq!(now(shop, "2026-11-28 15:00").1, "2 08:00");
    assert_eq!(now("24/7", "2026-11-23 09:00").1, "-");
    assert_eq!(now("Mo-Su 00:00-24:00", "2026-11-23 09:00").1, "-");
    assert_eq!(now("Mo 10:00-24:00", "2026-11-23 11:00").1, "1 00:00");
    // not further ahead than eight days
    assert_eq!(now("Jan-Mar 09:00-18:00", "2026-12-24 09:00").1, "-");
    assert_eq!(now("Jan-Mar 09:00-18:00", "2026-12-24 09:01").1, "8 09:00");
}

#[test]
fn nights_count_on_the_next_day() {
    for (value, expected) in [
        ("Fr 18:00-02:00", "- | - | - | - | 18:00-24:00 | 00:00-02:00 | -"),
        ("Mo-Fr 22:00-00:00", "22:00-24:00 | 22:00-24:00 | 22:00-24:00 | 22:00-24:00 | 22:00-24:00 | - | -"),
        (
            "Mo-Fr 22:00-02:00",
            "22:00-24:00 | 00:00-02:00,22:00-24:00 | 00:00-02:00,22:00-24:00 | 00:00-02:00,22:00-24:00 | \
             00:00-02:00,22:00-24:00 | 00:00-02:00 | -",
        ),
        // from sunset on: 16:32 in Cologne on that Friday
        ("Fr sunset-02:00", "- | - | - | - | 16:32-24:00 | 00:00-02:00 | -"),
        ("Fr (sunset+01:00)-26:00", "- | - | - | - | 17:32-24:00 | 00:00-02:00 | -"),
        ("Sa 10:00-14:00; Fr 18:00-02:00", "- | - | - | - | 18:00-24:00 | 00:00-02:00,10:00-14:00 | -"),
        (
            "Mo-Th 10:00-22:00; Fr-Sa 10:00-02:00",
            "10:00-22:00 | 10:00-22:00 | 10:00-22:00 | 10:00-22:00 | 10:00-24:00 | 00:00-02:00,10:00-24:00 | \
             00:00-02:00",
        ),
        ("Su 20:00-03:00", "00:00-03:00 | - | - | - | - | - | 20:00-24:00"),
        ("Fr 18:00-26:00", "- | - | - | - | 18:00-24:00 | 00:00-02:00 | -"),
        ("Sa 22:00-30:00", "- | - | - | - | - | 22:00-24:00 | 00:00-06:00"),
        ("Fr 18:00-48:00", "- | - | - | - | 18:00-24:00 | 00:00-24:00 | -"),
        ("Tu 12:00-14:00,18:00-01:00", "- | 12:00-14:00,18:00-24:00 | 00:00-01:00 | - | - | - | -"),
    ] {
        assert_eq!(week(value), expected, "{value}");
    }
    assert_eq!(now("Fr 18:00-02:00", "2026-11-28 01:00"), (State::Open, "0 02:00".into()));
    assert_eq!(now("Fr 18:00-02:00", "2026-11-27 19:00").1, "1 02:00");
    assert!(!is_open("Fr 18:00-02:00", "2026-11-28 02:00"));
}

/// Unlike the specification, by which a later rule for a day also ends the night that runs into it:
/// docs/data-sources/opening-hours.md.
#[test]
fn a_night_belongs_to_the_day_it_begins_on() {
    for (value, expected) in [
        (
            "Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00",
            "- | 18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-01:00,18:00-24:00 | \
             00:00-02:00,18:00-24:00 | 00:00-02:00",
        ),
        // Monday's night lasts until two, and there is no Tuesday's
        (
            "Mo-Su 18:00-02:00; Tu off",
            "00:00-02:00,18:00-24:00 | 00:00-02:00 | 18:00-24:00 | 00:00-02:00,18:00-24:00 | \
             00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00",
        ),
        (
            "Mo-Su 18:00-02:00; Fr 10:00-12:00",
            "00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | \
             00:00-02:00,18:00-24:00 | 00:00-02:00,10:00-12:00 | 18:00-24:00 | 00:00-02:00,18:00-24:00",
        ),
        ("Fr 18:00-02:00; Sa 10:00-14:00", "- | - | - | - | 18:00-24:00 | 00:00-02:00,10:00-14:00 | -"),
        ("Su 20:00-27:00; Mo 10:00-12:00", "00:00-03:00,10:00-12:00 | - | - | - | - | - | 20:00-24:00"),
        // the shorter night counts, not the general rule's
        (
            "Fr-Sa 18:00-05:00; Fr 18:00-01:00",
            "- | - | - | - | 18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-05:00",
        ),
        ("Th 18:00-26:00; Fr 18:00-24:00", "- | - | - | 18:00-24:00 | 00:00-02:00,18:00-24:00 | - | -"),
        // days round the clock, and hours of their own after midnight
        (
            "Fr 00:00-24:00; Sa 10:00-02:00; Su 12:00-20:00",
            "- | - | - | - | 00:00-24:00 | 10:00-24:00 | 00:00-02:00,12:00-20:00",
        ),
        ("Th 18:00-02:00; Fr 00:00-24:00", "- | - | - | 18:00-24:00 | 00:00-24:00 | - | -"),
        (
            "Th 18:00-02:00; Fr 00:00-04:00,20:00-22:00",
            "- | - | - | 18:00-24:00 | 00:00-04:00,20:00-22:00 | - | -",
        ),
        // who names the hours after midnight means them
        ("Th-Fr 18:00-02:00; Fr 00:00-02:00 off", "- | - | - | 18:00-24:00 | 18:00-24:00 | 00:00-02:00 | -"),
        // closed late in the evening: also after midnight
        (
            "Th-Fr 18:00-02:00; Fr 22:00-24:00 off",
            "- | - | - | 18:00-24:00 | 00:00-02:00,18:00-22:00 | - | -",
        ),
        (
            "Th-Fr 18:00-02:00; Fr 22:00-01:00 off",
            "- | - | - | 18:00-24:00 | 00:00-02:00,18:00-22:00 | - | -",
        ),
        // who closes past midnight closes the next morning, but for what a later rule says
        (
            "open; Mo-We 23:00-06:00 off",
            "00:00-23:00 | 06:00-23:00 | 06:00-23:00 | 06:00-24:00 | 00:00-24:00 | 00:00-24:00 | 00:00-24:00",
        ),
        ("Mo-Th 22:00-06:00 off; Fr 00:00-20:00", "- | - | - | - | 00:00-20:00 | - | -"),
        ("Fr 00:00-20:00; Mo-Th 22:00-06:00 off", "- | - | - | - | 06:00-20:00 | - | -"),
        // the hours of the drive-in, while the restaurant's rule for the day is another
        (
            "We 07:00-24:00 \"Restaurant\" || We 07:00-01:00 open",
            "- | - | 07:00-24:00? | 00:00-01:00 | - | - | -",
        ),
        ("We 07:00-24:00 open || We 07:00-01:00 open", "- | - | 07:00-24:00 | 00:00-01:00 | - | - | -"),
        // perhaps: also after midnight, or only then
        (
            "We 20:00-02:00; \"ask\"",
            "00:00-24:00? | 00:00-24:00? | 00:00-24:00? | 00:00-24:00? | 00:00-24:00? | 00:00-24:00? | 00:00-24:00?",
        ),
        (
            "Fr 18:00-05:00, Sa 03:00-05:00 \"perhaps\"",
            "- | - | - | - | 18:00-24:00 | 00:00-03:00,03:00-05:00? | -",
        ),
        // nobody says when it closes: the day's own hours are surer
        (
            "Th 20:00+; Fr 02:00-03:00",
            "- | - | - | 20:00-24:00? | 00:00-02:00?,02:00-03:00,03:00-06:00? | - | -",
        ),
        (
            "Th 18:00-02:00; Fr \"by appointment\"",
            "- | - | - | 18:00-24:00 | 00:00-02:00,02:00-24:00? | - | -",
        ),
        (
            "Th 18:00-02:00 || Fr \"by appointment\"",
            "- | - | - | 18:00-24:00 | 00:00-02:00,02:00-24:00? | - | -",
        ),
    ] {
        assert_eq!(week(value), expected, "{value}");
    }
    let bar = "Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00";
    assert_eq!(now(bar, "2026-11-26 19:00"), (State::Open, "1 01:00".into()));
    assert_eq!(now(bar, "2026-11-27 00:30"), (State::Open, "0 01:00".into()));
    assert_eq!(now(bar, "2026-11-27 01:00"), (State::Closed, "0 18:00".into()));
    // Christmas Eve's night runs into the holiday, and there is none on the holiday
    let holidays = "Mo-Su 18:00-02:00; PH off";
    assert_eq!(now(holidays, "2026-12-25 01:00"), (State::Open, "0 02:00".into()));
    assert_eq!(now(holidays, "2026-12-27 01:00"), (State::Closed, "0 18:00".into()));
}

#[test]
fn whether_it_is_a_night_depends_on_the_sun_that_day() {
    let berlin = At { country: "de", state: "Berlin", lon: 13.4, lat: 52.52 };
    let on = |value, month, date, offset| {
        let clock = Clock { day: day_of(2026, month, date), minute: 720, offsets: [offset; 9] };
        let hours = Hours::read(value, berlin, clock).unwrap();
        // (the day after has what runs into it)
        format!("{} | {}", day(&hours, 0), day(&hours, 1))
    };
    for (value, june, december) in [
        // the sun sets at 21:33 and 15:54
        ("20:00-sunset", "20:00-21:33 | 20:00-21:33", "- | -"),
        ("20:00-dusk", "20:00-22:24 | 20:00-22:24", "- | -"),
        ("17:00-sunset", "17:00-21:33 | 17:00-21:33", "- | -"),
        ("10:00-sunset", "10:00-21:33 | 10:00-21:33", "10:00-15:54 | 10:00-15:54"),
        // … and rises at 4:43, after a dawn from 3:53 on
        ("dawn-05:00", "03:53-05:00 | 03:53-05:00", "00:00-05:00,07:33-24:00 | 00:00-05:00,07:34-24:00"),
        (
            "sunrise-02:00",
            "00:00-02:00,04:43-24:00 | 00:00-02:00,04:43-24:00",
            "00:00-02:00,08:15-24:00 | 00:00-02:00,08:15-24:00",
        ),
        (
            "sunset-sunrise",
            "00:00-04:43,21:33-24:00 | 00:00-04:43,21:33-24:00",
            "00:00-08:15,15:54-24:00 | 00:00-08:15,15:54-24:00",
        ),
    ] {
        assert_eq!(on(value, 6, 21, 120), june, "{value} in June");
        assert_eq!(on(value, 12, 21, 60), december, "{value} in December");
    }
}

#[test]
fn seasons() {
    // Berlin Zoo, way 9393789
    let zoo = "Oct 28-Feb 25 Mo-Su,PH 09:00-16:30; Feb 26-Mar 24 Mo-Su,PH 09:00-18:00; \
               Mar 26-Sep 22 Mo-Su,PH 09:00-18:30; Sep 23-Oct 27 Mo-Su,PH 09:00-18:00";
    for (time, state, next) in [
        ("2026-12-20 10:35", State::Open, "0 16:30"),
        ("2026-12-20 16:30", State::Closed, "1 09:00"),
        ("2027-01-01 10:00", State::Open, "0 16:30"),
        ("2027-02-25 10:00", State::Open, "0 16:30"),
        ("2027-02-26 10:00", State::Open, "0 18:00"),
        // the value skips 25 March
        ("2027-03-24 18:00", State::Closed, "2 09:00"),
    ] {
        assert_eq!(now(zoo, time), (state, next.into()), "{time}");
    }
    // a winter night runs into the first day of the next season
    assert_eq!(now("Oct-Mar Mo-We 18:00-02:00", "2027-03-31 22:00").1, "1 02:00");
    assert_eq!(on("Apr-Oct 09:00-20:00; Nov-Mar 10:00-16:00", "2027-04-01"), "09:00-20:00");
    assert_eq!(on("2027 Mar-Oct 09:00-20:00", "2026-04-01"), "-");
    assert_eq!(on("Mo-Su 09:00-18:00; Dec 24,31 09:00-12:00", "2026-12-31"), "09:00-12:00");
    assert_eq!(on("Mo-Su 09:00-18:00; Jan 01,Dec 24: off", "2026-12-24"), "-");
    assert_eq!(on("Mo-Su 09:00-18:00; May 10: 10:00-21:00", "2027-05-10"), "10:00-21:00");
    assert_eq!(on("easter -2 days off; Mar-Oct 09:00-18:00; easter +1 day off", "2027-03-29"), "-");
    assert_eq!(on("Su[-1] 11:00-17:00", "2026-11-29"), "11:00-17:00");
    assert_eq!(on("Su[1,3] 11:00-17:00", "2026-11-29"), "-");
    assert_eq!(on("week 1-53/2 10:00-12:00", "2026-12-31"), "10:00-12:00");
}

#[test]
fn holidays_of_the_country() {
    let value = "Mo-Su 09:00-18:00; PH off";
    let open = |country, state, date| {
        let place = At { country, state, ..COLOGNE };
        at(value, place, &format!("{date} 12:00")).now().0 == State::Open
    };
    // King's Day, German Unity Day
    assert!(!open("nl", "", "2027-04-27"));
    assert!(open("de", "", "2027-04-27"));
    assert!(open("nl", "", "2028-10-03"));
    assert!(!open("de", "", "2028-10-03"));
    // Corpus Christi
    assert!(!open("de", "Nordrhein-Westfalen", "2027-05-27"));
    assert!(open("de", "Berlin", "2027-05-27"));
    // over New Year, seen from the old one
    assert_eq!(day(&at(value, COLOGNE, "2026-12-30 12:00"), 2), "-");
    // at sea: right on all other days
    assert!(open("", "", "2027-01-01"));
    assert_eq!(on("Mo-Fr 10:00-18:00; SH Mo-Fr 09:00-20:00", "2026-12-28"), "09:00-20:00");
    assert_eq!(on("Mo-Fr 10:00-18:00; PH -1 day 10:00-14:00", "2026-12-24"), "10:00-14:00");
}

#[test]
fn perhaps() {
    assert_eq!(on("18:00+", "2026-11-23"), "00:00-04:00?,18:00-24:00?");
    assert_eq!(on("Mo 10:00-18:00+", "2026-11-23"), "10:00-18:00,18:00-24:00?");
    // open until the next hours begin at most
    assert_eq!(on("Mo 11:30-14:30+,17:00-22:00", "2026-11-23"), "11:30-14:30,14:30-17:00?,17:00-22:00");
    // … also when another rule has them, and then not again after them or in the night
    let two_rules = "Mo,Tu,Th 07:30-11:00+, Mo,Tu 15:00-17:00";
    assert_eq!(on(two_rules, "2026-11-23"), "07:30-11:00,11:00-15:00?,15:00-17:00");
    assert_eq!(on(two_rules, "2026-11-26"), "07:30-11:00,11:00-24:00?");
    let evening = "Mo 18:00-20:00+, Mo 21:00-22:00";
    assert_eq!(on(evening, "2026-11-23"), "18:00-20:00,20:00-21:00?,21:00-22:00");
    assert_eq!(on(evening, "2026-11-24"), "-");
    // closed from then on, whatever would begin later
    assert_eq!(on("Mo 12:00-14:00,18:30-20:00; Mo 18:00+ off", "2026-11-23"), "12:00-14:00");
    assert_eq!(on("Mo-Su 00:00+", "2026-11-23"), "00:00-24:00");
    assert_eq!(on("\"by appointment\"", "2026-11-23"), "00:00-24:00?");
    assert_eq!(
        on("Mo 08:00-12:00 || \"by appointment\"", "2026-11-23"),
        "00:00-08:00?,08:00-12:00,12:00-24:00?"
    );
    assert_eq!(on("Mo 08:00-12:00 \"only 'members'\"", "2026-11-23"), "08:00-12:00?");
}

#[test]
fn as_mappers_write_it() {
    for (value, proper) in [
        ("mo-fr 9-18 Uhr", "Mo-Fr 09:00-18:00"),
        ("Mo. – Fr.: 9.00 – 18.30", "Mo-Fr 09:00-18:30"),
        ("Montag bis Freitag 9h30-18h", "Mo-Fr 09:30-18:00"),
        ("Di und Do 10:00-12:00", "Tu,Th 10:00-12:00"),
        ("täglich 10:00-12:00, So geschlossen", "10:00-12:00; Su off"),
        ("Mo-Fr 08:00-12:00;", "Mo-Fr 08:00-12:00"),
        ("Mo-Sa 09:00-20:00, PH off", "Mo-Sa 09:00-20:00; PH off"),
        // Monday in Dutch, Tuesday in French
        ("ma-vr 9:30-17:00, za 10:00-16:00", "Mo-Fr 09:30-17:00; Sa 10:00-16:00"),
        ("ma-sa 9:30-17:00", "Tu-Sa 09:30-17:00"),
    ] {
        assert_eq!(week(value), week(proper), "{value}");
    }
}

#[test]
fn unreadable() {
    for value in [
        "",
        " ",
        ";",
        "ask us",
        "Mo 10:00",
        "Mo-Fr 08:00-",
        "Fr 18:00-49:00",
        "Oct 28-Feb 30 09:00-16:30",
        "Mo 08:00-12:00 \"open",
        "week 0-60 Mo",
        "Mo[6] 10:00-12:00",
        "99999999999",
        "10:00-12:00/0",
        "Jan 1-31/0",
        "🙂",
    ] {
        assert!(Hours::read(value, COLOGNE, clock("2026-11-23 10:00")).is_none(), "{value}");
    }
}

/// Whatever a mapper types: an answer or none, but no panic. Pieces of real values in any order.
#[test]
fn nonsense_does_no_harm() {
    let pieces = [
        "Mo",
        "Su",
        "-",
        ",",
        ";",
        "||",
        " ",
        "10:00",
        "24:00",
        "48:00",
        "00:00",
        "+",
        "off",
        "PH",
        "SH",
        "week",
        "53",
        "/",
        "2",
        "Jan",
        "Feb 29",
        "Dec 31",
        "2027",
        "easter",
        "[",
        "]",
        "-1",
        "sunset",
        "(",
        ")",
        "\"x\"",
        "24/7",
        "days",
        "ö",
        "2147483647",
        ":",
        "26:59",
        "sunrise",
    ];
    let mut seed = 1u64;
    let mut read = 0;
    for _ in 0..60_000 {
        let mut value = String::new();
        for _ in 0..2 + seed % 9 {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            value.push_str(pieces[(seed >> 33) as usize % pieces.len()]);
        }
        if let Some(hours) = Hours::read(&value, COLOGNE, clock("2026-12-29 10:00")) {
            hours.now();
            (0..7).for_each(|d| drop(hours.day(d)));
            read += 1;
        }
    }
    assert!(read > 500, "only {read} could be read");
}

#[test]
fn broken_requests() {
    let mut request = vec![];
    let mut i32 = |n: i32| request.extend(n.to_le_bytes());
    i32(1);
    i32(20_811);
    (0..10).for_each(|_| i32(60));
    for n in [1, 0, 2] {
        i32(n);
    }
    request.extend(b"de");
    request.extend(0i32.to_le_bytes());
    request.extend(7f64.to_le_bytes());
    request.extend(51f64.to_le_bytes());
    request.extend(4i32.to_le_bytes());
    request.extend(b"24/7\0");
    assert_eq!(answer(&request).unwrap(), [1, 255, 255, 255, 255]);
    for end in 0..request.len() {
        assert_eq!(answer(&request[..end]), None, "{end}");
    }
}
