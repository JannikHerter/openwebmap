//! Reads the lines of a dump, somebody else's or ours.

use serde_json::Value;

/// The records in a line. The lines about the dump itself and about countries have none.
pub fn records(line: &Value) -> impl Iterator<Item = &Value> {
    let content = (line["type"] == "Place").then(|| &line["content"]);
    content.and_then(Value::as_array).into_iter().flatten()
}

/// "N1", or "lu 1234" for a postcode, which is no object.
pub fn id(record: &Value) -> String {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    match record["object_id"].as_i64() {
        Some(n) => format!("{}{n}", text(&record["object_type"])),
        None => format!("{} {}", text(&record["country_code"]), text(&record["name"]["name"])),
    }
}
