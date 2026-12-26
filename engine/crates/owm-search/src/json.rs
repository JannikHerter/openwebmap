//! JSON in and out, as little of it as a search needs. serde's reader and writer and Rust's own
//! number parser can do more, and bring 20 kB of tables that don't compress to the browser.

use serde_json::{Map, Value};

/// Decimals of a number in an answer: those of a coordinate (`model::COORD_SCALE`).
const DECIMALS: u32 = 7;
/// Lists in lists, at most.
const DEPTH: usize = 16;

/// (On a server serde writes: its index has coordinates with more decimals than `DECIMALS`.)
pub fn write(v: &Value) -> String {
    if cfg!(target_arch = "wasm32") { own(v) } else { v.to_string() }
}

fn own(v: &Value) -> String {
    let mut out = String::new();
    put(&mut out, v);
    out
}

fn put(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => match (n.as_u64(), n.as_i64(), n.as_f64()) {
            (Some(n), _, _) => out.push_str(&n.to_string()),
            (_, Some(n), _) => out.push_str(&n.to_string()),
            (_, _, Some(n)) => put_decimal(out, n),
            _ => out.push_str("null"),
        },
        Value::String(s) => put_text(out, s),
        Value::Array(list) => {
            out.push('[');
            for (i, v) in list.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                put(out, v);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (i, (name, v)) in map.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                put_text(out, name);
                out.push(':');
                put(out, v);
            }
            out.push('}');
        }
    }
}

fn put_decimal(out: &mut String, v: f64) {
    let scale = 10u64.pow(DECIMALS);
    let n = (v.abs() * scale as f64).round() as u64;
    if v.is_sign_negative() {
        out.push('-');
    }
    out.push_str(&(n / scale).to_string());
    out.push('.');
    // (the 1 keeps the zeros in front)
    let decimals = (scale + n % scale).to_string();
    let decimals = decimals[1..].trim_end_matches('0');
    out.push_str(if decimals.is_empty() { "0" } else { decimals });
}

fn put_text(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if c < ' ' => {
                let hex = |n: u32| char::from_digit(n, 16).unwrap_or('0');
                out.push_str("\\u00");
                out.extend([hex(c as u32 >> 4), hex(c as u32 & 15)]);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// None if it isn't JSON.
pub fn read(json: &str) -> Option<Value> {
    let mut r = Reader { rest: json };
    let v = r.value(DEPTH)?;
    r.space();
    r.rest.is_empty().then_some(v)
}

struct Reader<'a> {
    rest: &'a str,
}

impl Reader<'_> {
    fn space(&mut self) {
        self.rest = self.rest.trim_start_matches([' ', '\n', '\r', '\t']);
    }

    /// Whether this comes next, after spaces; then it is taken.
    fn next(&mut self, what: &str) -> bool {
        self.space();
        let rest = self.rest.strip_prefix(what);
        self.rest = rest.unwrap_or(self.rest);
        rest.is_some()
    }

    fn value(&mut self, depth: usize) -> Option<Value> {
        let deeper = depth.checked_sub(1)?;
        if self.next("{") {
            let mut map = Map::new();
            if self.next("}") {
                return Some(Value::Object(map));
            }
            loop {
                let name = self.next("\"").then(|| self.text())??;
                if !self.next(":") {
                    return None;
                }
                map.insert(name, self.value(deeper)?);
                if !self.next(",") {
                    return self.next("}").then_some(Value::Object(map));
                }
            }
        }
        if self.next("[") {
            let mut list = Vec::new();
            if self.next("]") {
                return Some(Value::Array(list));
            }
            loop {
                list.push(self.value(deeper)?);
                if !self.next(",") {
                    return self.next("]").then_some(Value::Array(list));
                }
            }
        }
        if self.next("\"") {
            return Some(Value::String(self.text()?));
        }
        for (word, v) in [("null", Value::Null), ("true", Value::Bool(true)), ("false", Value::Bool(false))] {
            if self.next(word) {
                return Some(v);
            }
        }
        let end = self.rest.find([',', ']', '}', ' ', '\n', '\r', '\t']).unwrap_or(self.rest.len());
        let (n, rest) = self.rest.split_at(end);
        self.rest = rest;
        let whole = n.parse::<u64>().map(Value::from).or_else(|_| n.parse::<i64>().map(Value::from));
        whole.ok().or_else(|| Some(Value::from(own_number(n)?)))
    }

    /// The rest of a text whose first quote is taken.
    fn text(&mut self) -> Option<String> {
        let mut out = String::new();
        loop {
            let (plain, rest) = self.rest.split_at(self.rest.find(['"', '\\'])?);
            out.push_str(plain);
            if let Some(rest) = rest.strip_prefix('"') {
                self.rest = rest;
                return Some(out);
            }
            let c = rest[1..].chars().next()?;
            self.rest = &rest[1 + c.len_utf8()..];
            out.push(match c {
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                'b' => '\u{8}',
                'f' => '\u{c}',
                '"' | '\\' | '/' => c,
                'u' => {
                    let hex = self.rest.get(..4)?;
                    self.rest = &self.rest[4..];
                    // (half a pair is no char)
                    char::from_u32(u32::from_str_radix(hex, 16).ok()?)?
                }
                _ => return None,
            });
        }
    }
}

/// A number as people and programs write it: "52.5", "-.5", "1e-7". (On a server Rust's own parser
/// reads it, "inf" and "nan" too.)
pub fn number(text: &str) -> Option<f64> {
    if cfg!(target_arch = "wasm32") { own_number(text) } else { text.parse().ok() }
}

/// Up to 15 digits it is the closest f64, like Rust's own parser; after that the last bit may
/// differ.
fn own_number(text: &str) -> Option<f64> {
    let (negative, rest) = match text.as_bytes().first()? {
        b'-' => (true, &text[1..]),
        b'+' => (false, &text[1..]),
        _ => (false, text),
    };
    let (digits, mut exponent) = match rest.split_once(['e', 'E']) {
        Some((digits, e)) => (digits, e.parse::<i32>().ok()?.clamp(-400, 400)),
        None => (rest, 0),
    };
    let (whole, decimals) = digits.split_once('.').unwrap_or((digits, ""));
    if whole.is_empty() && decimals.is_empty() {
        return None;
    }
    let mut n = 0u64;
    for (c, decimal) in whole.bytes().map(|c| (c, false)).chain(decimals.bytes().map(|c| (c, true))) {
        if !c.is_ascii_digit() {
            return None;
        }
        // digits that don't fit any more only move the point
        if n < u64::MAX / 10 - 1 {
            n = n * 10 + (c - b'0') as u64;
            exponent -= decimal as i32;
        } else {
            exponent = exponent.saturating_add(!decimal as i32);
        }
    }
    let mut v = n as f64;
    while exponent != 0 && v != 0.0 && v.is_finite() {
        // powers of ten up to 22 are exact
        let step = exponent.unsigned_abs().min(22);
        let power = (0..step).fold(1.0, |p, _| p * 10.0);
        if exponent > 0 {
            v *= power;
            exponent -= step as i32;
        } else {
            v /= power;
            exponent += step as i32;
        }
    }
    Some(if negative { -v } else { v })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn as_serde_writes_it() {
        let v = json!({
            "name": "Zum \"Löwen\" \\ \n\r\t\u{8}\u{c}\u{1}\u{1f}\u{7f} 東京", "none": null, "yes": [true, false],
            "empty": [{}, []], "id": 13_000_000_000u64, "less": -3,
            "at": [13.404954, -0.1278, 0.0, 180.0, -180.0, 7.0, 0.00001, 47.0000001],
        });
        assert_eq!(own(&v), v.to_string());
        assert_eq!(read(&v.to_string()), Some(v.clone()));
        assert_eq!(read(&serde_json::to_string_pretty(&v).unwrap()), Some(v));
        // every coordinate comes back as it was
        for n in (-1_800_000_000i32..1_800_000_000).step_by(1_234_567) {
            let v = json!(crate::model::dec_coord(n));
            if n.unsigned_abs() > 100 {
                assert_eq!(own(&v), v.to_string());
            }
            assert_eq!(own_number(&own(&v)), v.as_f64());
        }
    }

    #[test]
    fn no_json() {
        for s in [
            "",
            "{",
            "[1,]",
            "{\"a\"}",
            "{\"a\":1,}",
            "\"a",
            "\"\\x\"",
            "\"\\ud800\"",
            "nul",
            "[1 2]",
            "1 2",
            "-",
        ] {
            assert_eq!(read(s), None, "{s}");
        }
        assert_eq!(read(&"[".repeat(100_000)), None);
        assert_eq!(read("\"\\u00e4\\/\""), Some(json!("ä/")));
    }

    #[test]
    fn numbers() {
        for s in [
            "0",
            "-0",
            "52.5",
            "+7",
            ".5",
            "5.",
            "-.25",
            "13.404954",
            "1e3",
            "1E-7",
            "2.5e+2",
            "0.000001",
            "123456789012345",
            "9007199254740991",
            "1e22",
            "1e999",
            "-1e999",
            "1e-999",
            "00012.50",
        ] {
            assert_eq!(own_number(s), s.parse().ok(), "{s}");
        }
        // as JavaScript writes 13.1 + 0.3
        for s in ["13.399999999999999", "6.129600000000000001234567890", "123456789012345678901234567890"] {
            let (own, exact) = (own_number(s).unwrap(), s.parse::<f64>().unwrap());
            assert!((own / exact - 1.0).abs() < 1e-15, "{s}: {own}");
        }
        for s in ["", "-", ".", "e5", "1e", "1,5", "nan", "inf", "1.2.3", "0x10", " 1", "--1", "ä", "1e5.5"]
        {
            assert_eq!(own_number(s), None, "{s}");
        }
    }
}
