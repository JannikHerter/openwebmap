//! Ported from CartographicLocaleTest.java, USTest.java and NLTest.java.

use super::super::locale::Locale::{Nl, Other, Us};
use super::super::locale::{Locale, MAX_SHIELDS};

/// The signs as (text, network), from routes given the same way.
fn order(locale: Locale, routes: &[(&str, &str)]) -> Vec<(String, String)> {
    let routes = routes.iter().map(|&(text, network)| (Some(text), network));
    locale.order_shields(routes).into_iter().map(|shield| (shield.text, shield.network)).collect()
}

fn owned(shields: &[(&str, &str)]) -> Vec<(String, String)> {
    shields.iter().map(|&(text, network)| (text.to_owned(), network.to_owned())).collect()
}

#[test]
fn order_shields_dedupes_and_strips_and_tiebreaks_on_text() {
    // Two directions of a road give the same sign twice
    let shields = order(Other, &[("B 5", "de:BAB"), ("A 3", "de:BAB"), ("A3", "de:BAB")]);
    assert_eq!(shields, owned(&[("A3", "de:BAB"), ("B5", "de:BAB")]));
}

#[test]
fn order_shields_drops_null_text() {
    let shields = Other.order_shields([(None, "de:BAB"), (Some("A3"), "de:BAB")]);
    assert_eq!(shields.len(), 1);
    assert_eq!(shields[0].text, "A3");
}

#[test]
fn order_shields_caps_at_max_shields() {
    let texts: Vec<String> = (0..MAX_SHIELDS + 3).map(|i| format!("A{i}")).collect();
    let shields = Other.order_shields(texts.iter().map(|text| (Some(text.as_str()), text.as_str())));
    assert_eq!(shields.len(), MAX_SHIELDS);
}

#[test]
fn nl_municipal_stadsroute_networks_collapse() {
    for city in ["Amsterdam", "Rotterdam", "Den Haag", "Nijmegen", "Zaanstad", "Parkstad"] {
        assert_eq!(Nl.normalize_network(&format!("NL:S:{city}")), "NL:S-road");
    }
}

#[test]
fn nl_unrelated_networks_are_passed_through() {
    for network in ["NL:A", "NL:N", "NL:ring:Amsterdam"] {
        assert_eq!(Nl.normalize_network(network), network);
    }
}

#[test]
fn nl_network_priority() {
    assert!(Nl.network_rank("NL:A") < Nl.network_rank("NL:N"));
    assert!(Nl.network_rank("NL:N") < Nl.network_rank("NL:S-road"));
    assert!(Nl.network_rank("NL:S-road") < Nl.network_rank("e-road"));
}

#[test]
fn nl_order_shields() {
    let shields = order(Nl, &[("S100", "NL:S-road"), ("2", "NL:A")]);
    assert_eq!(shields, owned(&[("2", "NL:A"), ("S100", "NL:S-road")]));
}

#[test]
fn us_network_priority() {
    assert!(Us.network_rank("US:I") < Us.network_rank("US:US"));
    assert!(Us.network_rank("US:US") < Us.network_rank("US:CO"));
    assert_eq!(Us.network_rank("US:CO"), Us.network_rank("US:CO:Denver"));
    assert!(Us.network_rank("US:CO") < Us.network_rank("e-road"));
}

#[test]
fn us_normalize_carriageway_networks() {
    for (network, expected) in [
        ("US:I:Local", "US:I"),
        ("US:I:Express", "US:I"),
        ("US:US:Express", "US:US"),
        ("US:I", "US:I"),
        ("US:CO:Denver", "US:CO:Denver"),
    ] {
        assert_eq!(Us.normalize_network(network), expected);
    }
}

#[test]
fn us_order_shields() {
    let shields = order(Us, &[("91", "US:CO"), ("6", "US:US"), ("70", "US:I")]);
    assert_eq!(shields, owned(&[("70", "US:I"), ("6", "US:US"), ("91", "US:CO")]));
}
