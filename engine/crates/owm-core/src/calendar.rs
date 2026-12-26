//! Dates without a clock or a time zone: a day is its number since 1 January 1970.

/// Days since 1970-01-01, on any place's calendar.
pub type Day = i32;

/// Minutes of a day.
pub const DAY: i32 = 24 * 60;

/// Howard Hinnant's days_from_civil. `month` 1..=12; a `day` past the month's end runs on.
pub const fn day_of(year: i32, month: i32, day: i32) -> Day {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let of_era = y.rem_euclid(400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
}

/// Year, month (1..=12), day of the month.
pub fn date_of(day: Day) -> (i32, i32, i32) {
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let of_era = z.rem_euclid(146_097);
    let y = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * y + y / 4 - y / 100);
    let m = (5 * of_year + 2) / 153;
    let month = if m < 10 { m + 3 } else { m - 9 };
    (y + era * 400 + i32::from(month <= 2), month, of_year - (153 * m + 2) / 5 + 1)
}

/// Monday 0 … Sunday 6.
pub fn weekday(day: Day) -> i32 {
    (day + 3).rem_euclid(7)
}

/// The first `weekday` on or after `day`.
pub fn on_or_after(day: Day, wanted: i32) -> Day {
    day + (wanted - weekday(day)).rem_euclid(7)
}

/// The nth `weekday` of a month (-1: the last). A fifth that a month doesn't have is in the next.
pub fn nth_weekday(year: i32, month: i32, wanted: i32, n: i32) -> Day {
    if n > 0 {
        on_or_after(day_of(year, month, 1), wanted) + 7 * (n - 1)
    } else {
        let next = if month == 12 { day_of(year + 1, 1, 1) } else { day_of(year, month + 1, 1) };
        on_or_after(next, wanted) + 7 * n
    }
}

pub fn iso_week(day: Day) -> i32 {
    // the week belongs to the year its Thursday is in
    let thursday = day - weekday(day) + 3;
    (thursday - day_of(date_of(thursday).0, 1, 1)) / 7 + 1
}

/// Easter Sunday (Gregorian; Meeus, Jones and Butcher).
pub fn easter(year: i32) -> Day {
    let (a, b, c) = (year % 19, year / 100, year % 100);
    let h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30;
    let l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7;
    let m = (a + 11 * h + 22 * l) / 451;
    let n = h + l - 7 * m + 114;
    day_of(year, n / 31, n % 31 + 1)
}

/// Easter Sunday of the Orthodox churches, on the Gregorian calendar (1900 to 2099).
pub fn orthodox_easter(year: i32) -> Day {
    let d = (19 * (year % 19) + 15) % 30;
    let e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7;
    // the Julian calendar is 13 days behind
    day_of(year, 3, 22 + d + e) + 13
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_and_back() {
        assert_eq!(day_of(1970, 1, 1), 0);
        assert_eq!(day_of(2026, 12, 24), 20811);
        assert_eq!(day_of(2028, 2, 30), day_of(2028, 3, 1));
        for day in day_of(1999, 12, 1)..day_of(2101, 2, 1) {
            let (y, m, d) = date_of(day);
            assert_eq!(day_of(y, m, d), day);
        }
        assert_eq!(weekday(day_of(2026, 12, 24)), 3);
    }

    #[test]
    fn weeks() {
        for ((y, m, d), week) in [
            ((2026, 12, 31), 53),
            ((2027, 1, 3), 53),
            ((2027, 1, 4), 1),
            ((2025, 12, 29), 1),
            ((2024, 12, 30), 1),
        ] {
            assert_eq!(iso_week(day_of(y, m, d)), week, "{y}-{m}-{d}");
        }
    }

    #[test]
    fn easters() {
        for (y, m, d, om, od) in
            [(2025, 4, 20, 4, 20), (2026, 4, 5, 4, 12), (2027, 3, 28, 5, 2), (2038, 4, 25, 4, 25)]
        {
            assert_eq!(date_of(easter(y)), (y, m, d));
            assert_eq!(date_of(orthodox_easter(y)), (y, om, od));
        }
    }

    #[test]
    fn nth_weekdays() {
        assert_eq!(date_of(nth_weekday(2027, 3, 6, -1)), (2027, 3, 28));
        assert_eq!(date_of(nth_weekday(2026, 12, 0, 1)), (2026, 12, 7));
        assert_eq!(date_of(nth_weekday(2026, 12, 3, -1)), (2026, 12, 31));
    }
}
