//! Numbers in tags, read as the Java original reads them (Planetiler's `Parse.java`): first strictly, then
//! with Java's `NumberFormat`, which takes the number at the start of a text ("12 m" is 12, "1,234" is
//! 1234). Numbers no map can use (NaN, infinite) count as none, unlike in Java.

/// A number as `NumberFormat` returns it: whole if it fits.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Number {
    Whole(i64),
    Decimal(f64),
}

/// The zeros of the scripts whose digits Java reads as numbers (below U+FFFF).
const ZEROS: [u32; 37] = [
    0x0030, 0x0660, 0x06F0, 0x07C0, 0x0966, 0x09E6, 0x0A66, 0x0AE6, 0x0B66, 0x0BE6, 0x0C66, 0x0CE6, 0x0D66,
    0x0DE6, 0x0E50, 0x0ED0, 0x0F20, 0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80, 0x1A90, 0x1B50,
    0x1BB0, 0x1C40, 0x1C50, 0xA620, 0xA8D0, 0xA900, 0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10,
];

/// The digit a character stands for, in any script.
fn digit(c: char) -> Option<char> {
    if c.is_ascii_digit() || c.is_ascii() {
        return c.is_ascii_digit().then_some(c);
    }
    let zero = ZEROS.iter().find(|&&zero| (zero..zero + 10).contains(&(c as u32)))?;
    char::from_digit(c as u32 - zero, 10)
}

/// The number at the start of a text and how many bytes it takes: `NumberFormat.parse`. "," separates
/// groups of digits, "." the decimals, "E" the exponent.
pub fn number_at_start(text: &str) -> Option<(Number, usize)> {
    if text.starts_with("NaN") {
        return Some((Number::Decimal(f64::NAN), 3));
    }
    let negative = text.starts_with('-');
    let start = usize::from(negative);
    if text[start..].starts_with('∞') {
        let infinity = if negative { f64::NEG_INFINITY } else { f64::INFINITY };
        return Some((Number::Decimal(infinity), start + '∞'.len_utf8()));
    }

    // The digits as Rust reads them, and where the number ends
    let mut digits = String::from(if negative { "-" } else { "" });
    let mut saw_digit = false;
    let mut decimals = false;
    let mut end = start;
    // A comma no digit has followed yet: the number would end before it
    let mut open_comma = None;
    for c in text[start..].chars() {
        if let Some(digit) = digit(c) {
            digits.push(digit);
            saw_digit = true;
            open_comma = None;
        } else if c == '.' && !decimals {
            digits.push('.');
            decimals = true;
        } else if c == ',' && !decimals {
            open_comma = Some(end);
        } else {
            if c == 'E'
                && let Some((exponent, length)) = exponent(&text[end + 1..])
            {
                digits.push_str(&format!("e{exponent}"));
                end += 1 + length;
            }
            break;
        }
        end += c.len_utf8();
    }
    let end = open_comma.unwrap_or(end);
    if !saw_digit {
        return None;
    }

    if let Ok(whole) = digits.trim_end_matches('.').parse::<i64>() {
        return Some((Number::Whole(whole), end));
    }
    let number: f64 = digits.parse().ok()?;
    let fits = number.fract() == 0.0 && number.abs() < i64::MAX as f64;
    Some((if fits { Number::Whole(number as i64) } else { Number::Decimal(number) }, end))
}

/// The whole number after an "E" and its length in bytes.
fn exponent(text: &str) -> Option<(i64, usize)> {
    let negative = text.starts_with('-');
    let mut end = usize::from(negative);
    let mut digits = String::new();
    for c in text[end..].chars() {
        let Some(digit) = digit(c) else { break };
        digits.push(digit);
        end += c.len_utf8();
    }
    let exponent: i64 = digits.parse().ok()?;
    Some((if negative { -exponent } else { exponent }, end))
}

/// `Parse.parseIntOrNull`
pub fn parse_int(text: &str) -> Option<i32> {
    if let Ok(number) = text.parse() {
        return Some(number);
    }
    match number_at_start(text)?.0 {
        // Java cuts off the upper half of a long, but takes the largest int for a huge double
        Number::Whole(number) => Some(number as i32),
        Number::Decimal(number) => number.is_finite().then_some(number as i32),
    }
}

/// `Parse.parseDoubleOrNull`
pub fn parse_double(text: &str) -> Option<f64> {
    let number = strict_double(text).or_else(|| match number_at_start(text)?.0 {
        Number::Whole(number) => Some(number as f64),
        Number::Decimal(number) => Some(number),
    })?;
    // not "-0", which equals 0 and is written differently
    number.is_finite().then_some(number + 0.0)
}

/// Java's `Double.parseDouble`, without its hexadecimal numbers.
fn strict_double(text: &str) -> Option<f64> {
    let text = text.trim_matches(|c| c <= ' ');
    let text = text.strip_suffix(['d', 'D', 'f', 'F']).unwrap_or(text);
    // Rust would also read "inf" and "nan"
    let looks_like_a_number = text.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b));
    if looks_like_a_number { text.parse().ok() } else { None }
}

/// A text's length as Java counts it, in UTF-16 units.
pub fn java_length(text: &str) -> usize {
    if text.is_ascii() { text.len() } else { text.encode_utf16().count() }
}
