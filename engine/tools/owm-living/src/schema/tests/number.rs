//! Numbers as Java reads them. The expected values were checked against Java 21.

use super::super::number::{Number, java_length, number_at_start, parse_double, parse_int};

#[test]
fn number_at_the_start_of_a_text() {
    use Number::{Decimal, Whole};
    for (text, expected) in [
        ("12 m", Some((Whole(12), 2))),
        ("1,234", Some((Whole(1234), 5))),
        ("1,,2", Some((Whole(12), 4))),
        ("1,", Some((Whole(1), 1))),
        ("1,2.5x", Some((Decimal(12.5), 5))),
        ("1.5.2", Some((Decimal(1.5), 3))),
        ("-3", Some((Whole(-3), 2))),
        ("5.", Some((Whole(5), 2))),
        (".5", Some((Decimal(0.5), 2))),
        ("1E3", Some((Whole(1000), 3))),
        ("1e3", Some((Whole(1), 1))),
        ("1E", Some((Whole(1), 1))),
        ("٣٤", Some((Whole(34), 4))),
        ("+5", None),
        ("", None),
        ("-", None),
        (".", None),
        (" 5", None),
        ("a5", None),
    ] {
        assert_eq!(number_at_start(text), expected, "{text}");
    }
}

#[test]
fn whole_and_decimal_numbers() {
    assert_eq!(parse_int("+5"), Some(5));
    assert_eq!(parse_int("2;4"), Some(2));
    assert_eq!(parse_int("2.9"), Some(2));
    assert_eq!(parse_int("x"), None);
    assert_eq!(parse_double(" 1e3 "), Some(1000.0));
    assert_eq!(parse_double("10.5 m"), Some(10.5));
    assert_eq!(parse_double("10d"), Some(10.0));
    for text in ["", "NaN", "∞", "-∞", "Infinity", "1e999", "inf"] {
        assert_eq!(parse_double(text), None, "{text}");
    }
}

#[test]
fn length_in_utf16() {
    assert_eq!(java_length("Zürich"), 6);
    assert_eq!(java_length("😀"), 2);
}
