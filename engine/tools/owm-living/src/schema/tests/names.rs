//! Ported from OsmNamesTest.java, and what the Java has no tests for.

use super::super::names::is_allowed;
use super::*;

#[test]
fn check_names() {
    for key in ["name:en", "name:nl", "name:zh-Hans", "name:zh-Hant"] {
        assert!(is_allowed(key), "{key}");
    }
    for key in ["name:zh", "name:dk", "name", "name:", "old_name:en"] {
        assert!(!is_allowed(key), "{key}");
    }
}

cases! {
    parts_by_script: zoom 15, point(1.0, 1.0),
        ["place" = "city", "name" = "Casablanca ⴰⵏⴼⴰ الدار البيضاء", "name:de" = "Casablanca", "name:xx" = "x"]
        => ["name" = "Casablanca", "script" = "<null>", "name2" = "ⴰⵏⴼⴰ", "script2" = "Tifinagh",
            "name3" = "الدار البيضاء", "script3" = "Arabic", "name:de" = "Casablanca", "name:xx" = "<null>"];
    chinese_for_both_written_forms: zoom 15, point(1.0, 1.0),
        ["place" = "city", "name" = "北京", "name:zh" = "北京", "name:zh-Hans" = "x"]
        => ["script" = "Han", "name:zh" = "<null>", "name:zh-Hant" = "北京", "name:zh-Hans" = "x"];
    short_codes_but_no_numbers: zoom 15, point(-100.0, 40.0),
        ["place" = "state", "name" = "California", "ref" = "CA", "ref:a" = "12", "ref:b" = "12345", "ref:c" = "1A"]
        => ["kind" = "region", "ref" = "CA", "ref:a" = "<null>", "ref:b" = "<null>", "ref:c" = "1A"];
}
