//! Ported from EarthTest.java.

use super::*;
use crate::feature::Geom;

cases! {
    cliff: zoom 15, a_line(), ["natural" = "cliff"] => ["kind" = "cliff"];
    island: zoom 6, triangle(), ["place" = "island"] => ["kind" = "island", "_minzoom" = 6];
}

/// The Java sets a minimum size on the island's point instead.
#[test]
fn small_islands_come_later() {
    let zoom_of = |degrees| {
        let features = process(&square(degrees), &[("place", "island")]);
        assert_eq!(features[0].geom, Geom::InnermostPoint);
        features[0].min_zoom
    };
    // At zoom z, one degree is 2^z * 256 / 360 pixels. 20 of them are needed.
    assert_eq!(zoom_of(0.5), 6);
    assert_eq!(zoom_of(0.05), 10);
    assert_eq!(zoom_of(0.0001), 15);
}
