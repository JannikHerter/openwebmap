//! When the sun rises and sets, to about a minute (the low-precision formulas of the
//! Astronomical Almanac). `opening_hours` values such as "sunrise-sunset" need no more.

use super::parse::Sun;
use crate::calendar::{Day, day_of};

/// Minutes after midnight on the place's clock, `offset` minutes ahead of UTC. None where the
/// sun doesn't rise or set that day.
pub fn minute(sun: Sun, day: Day, lon: f64, lat: f64, offset: i32) -> Option<i32> {
    let (altitude, side) = match sun {
        Sun::Rise => (-0.833, -1.0),
        Sun::Set => (-0.833, 1.0),
        Sun::Dawn => (-6.0, -1.0),
        Sun::Dusk => (-6.0, 1.0),
    };
    // days since noon UTC on 1 January 2000, at noon of the place
    let noon = f64::from(day - day_of(2000, 1, 1)) - lon / 360.0;
    let mut at = noon;
    // the sun moves on between noon and the event: look again where it was found
    for _ in 0..2 {
        let anomaly = 357.529 + 0.985_600_28 * at;
        let centre = 1.915 * sine(anomaly) + 0.020 * sine(2.0 * anomaly);
        let longitude = 280.459 + 0.985_647_36 * at + centre;
        let declination = sine(23.439) * sine(longitude);
        // the equation of time, in degrees
        let ahead = 2.466 * sine(2.0 * longitude) - 0.053 * sine(4.0 * longitude) - centre;
        let hour = (sine(altitude) - sine(lat) * declination)
            / (sine(lat + 90.0) * (1.0 - declination * declination).sqrt());
        if !(-1.0..=1.0).contains(&hour) {
            return None;
        }
        at = noon - ahead / 360.0 + side * (90.0 - arcsine(hour)) / 360.0;
    }
    let midnight = f64::from(day - day_of(2000, 1, 1)) - 0.5;
    Some(((at - midnight) * 1440.0 + 0.5).floor() as i32 + offset)
}

/// Of an angle in degrees, to six digits. WASM has no sine, and the exact ones of Rust's library
/// would be a seventh of the browser's module.
fn sine(degrees: f64) -> f64 {
    let turns = degrees / 360.0;
    let turns = turns - (turns + 0.5).floor();
    // the quarters beyond 90° mirror those before
    let turns = if turns.abs() > 0.25 { 0.5f64.copysign(turns) - turns } else { turns };
    let x = turns * std::f64::consts::TAU;
    let square = x * x;
    // the Taylor series up to x¹¹
    let mut sum = 1.0;
    for n in [110.0, 72.0, 42.0, 20.0, 6.0] {
        sum = 1.0 - sum * square / n;
    }
    x * sum
}

/// In degrees, by halving the range that holds it.
fn arcsine(value: f64) -> f64 {
    let (mut angle, mut step) = (0.0, 45.0);
    for _ in 0..24 {
        angle += if sine(angle) < value { step } else { -step };
        step /= 2.0;
    }
    angle
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cologne() {
        // timeanddate.com: 24 December 2026 8:35 to 16:30, 21 June 5:18 to 21:50 (summer time)
        let day = day_of(2026, 12, 24);
        let near = |sun, day, offset, hours: i32, minutes: i32| {
            let found = minute(sun, day, 6.96, 50.94, offset).unwrap();
            assert!((found - (hours * 60 + minutes)).abs() <= 2, "{sun:?}: {}:{}", found / 60, found % 60);
        };
        near(Sun::Rise, day, 60, 8, 34);
        near(Sun::Set, day, 60, 16, 29);
        near(Sun::Rise, day_of(2026, 6, 21), 120, 5, 18);
        near(Sun::Set, day_of(2026, 6, 21), 120, 21, 50);
    }

    #[test]
    fn midnight_sun() {
        assert_eq!(minute(Sun::Set, day_of(2026, 6, 21), 18.95, 69.65, 120), None);
    }
}
