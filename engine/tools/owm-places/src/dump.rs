//! The lines of a dump, somebody else's or ours.

use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::Path;

use serde_json::Value;

/// Writes a line. Its type comes first, as Photon writes it: the geocoder looks only there for it.
pub fn write(line: &Value, mut out: impl Write) -> io::Result<()> {
    match (line.get("type"), line.get("content")) {
        (Some(kind), Some(content)) => writeln!(out, "{{\"type\":{kind},\"content\":{content}}}"),
        _ => writeln!(out, "{line}"),
    }
}

/// Writes a file of lines that is there whole or not at all, also after the power was cut.
pub fn whole(
    file: &Path,
    fill: impl FnOnce(&mut dyn FnMut(Value) -> io::Result<()>) -> io::Result<()>,
) -> io::Result<()> {
    whole_from(file, |out| fill(&mut |v| write(&v, &mut *out)))
}

/// The same with any content.
pub fn whole_from(
    file: &Path,
    fill: impl FnOnce(&mut BufWriter<File>) -> io::Result<()>,
) -> io::Result<()> {
    let mut part = file.as_os_str().to_owned();
    part.push(".part");
    let mut out = BufWriter::with_capacity(1 << 20, File::create(&part)?);
    fill(&mut out)?;
    out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
    fs::rename(part, file)?;
    let dir = file.parent().filter(|dir| !dir.as_os_str().is_empty()).unwrap_or(Path::new("."));
    File::open(dir)?.sync_all()
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_starts_with_its_type() {
        let mut out = vec![];
        write(&serde_json::json!({"content": [{"a": "\""}], "type": "Place"}), &mut out).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), "{\"type\":\"Place\",\"content\":[{\"a\":\"\\\"\"}]}\n");
    }
}
