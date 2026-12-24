//! How well known a place is, from 0 to 1.

/// By its kind alone. The numbers are what most places of a kind have in the dumps, so that ours can stand beside them.
pub fn of(kind: &str) -> f64 {
    match kind {
        "country" => 0.35,
        "state" => 0.29,
        "county" => 0.24,
        "city" => 0.15,
        "district" => 0.13,
        "other" => 0.11,
        "locality" => 0.07,
        "street" => 0.05,
        _ => 0.0,
    }
}
