//! Which script a text is written in, and splitting a name that is written in several ("Quartier 7 /
//! حارة 7") into its parts. Ported from protomaps/basemaps (BSD-3-Clause): names/Script.java and
//! names/ScriptSegmenter.java.

use super::number::java_length;
use super::script_table::SCRIPTS;

/// The script a character belongs to, `None` for digits, spaces, punctuation and the like.
/// `ScriptSegmenter.getCharScript`
pub fn char_script(c: char) -> Option<&'static str> {
    if c.is_ascii() {
        return c.is_ascii_alphabetic().then_some("Latin");
    }
    let c = u16::try_from(c as u32).ok()?;
    let after = SCRIPTS.partition_point(|&(first, ..)| first <= c);
    let (_, last, script) = SCRIPTS[after.checked_sub(1)?];
    (c <= last).then_some(script)
}

/// The script of a text: "Generic" without any, "Mixed" or "Mixed-Japanese" with several.
/// `Script.getScript`
pub fn script_of(text: &str) -> &'static str {
    let mut scripts = text.chars().filter_map(char_script);
    let Some(first) = scripts.next() else { return "Generic" };
    if scripts.all(|script| script == first) {
        first
    } else if text.chars().any(|c| matches!(char_script(c), Some("Katakana" | "Hiragana"))) {
        "Mixed-Japanese"
    } else {
        "Mixed"
    }
}

/// `Character.isWhitespace`: no no-break spaces, but some control characters.
fn is_java_whitespace(c: char) -> bool {
    match c {
        '\u{1c}'..='\u{1f}' => true,
        '\u{85}' | '\u{a0}' | '\u{2007}' | '\u{202f}' => false,
        _ => c.is_whitespace(),
    }
}

/// A part without what separated it from the next one, and without zero-width spaces.
pub fn clean_ends(input: &str) -> String {
    let mut result = input.trim_matches(is_java_whitespace);
    if let Some(shorter) = result.strip_suffix(['/', '-', ';', '(', ',']) {
        result = shorter.trim_matches(is_java_whitespace);
    }
    if let Some(shorter) = result.strip_suffix(')')
        && !result.contains('(')
    {
        result = shorter.trim_matches(is_java_whitespace);
    }
    result.replace('\u{200b}', "")
}

pub fn has_repeated_script(segments: &[String]) -> bool {
    let scripts: Vec<_> = segments.iter().map(|s| script_of(s)).collect();
    scripts.iter().enumerate().any(|(i, script)| scripts[..i].contains(script))
}

pub fn has_length_one_segment(segments: &[String]) -> bool {
    segments.iter().any(|s| java_length(s) == 1)
}

/// Whether a name has several scripts. Not counted: a roman number at the end, and Japanese, which
/// mixes three.
pub fn should_segment(line: &str) -> bool {
    let mut line = line;
    // One group after the other, as in Java: "V II" loses both
    for numerals in [&["I", "V"][..], &["II", "IV", "VI"], &["III"]] {
        for numeral in numerals {
            if let Some(name) = line.strip_suffix(numeral).and_then(|l| l.strip_suffix([' ', '-'])) {
                line = name;
                break;
            }
        }
    }
    let mut scripts: Vec<&str> = Vec::new();
    for script in line.chars().filter_map(char_script) {
        if !scripts.contains(&script) {
            scripts.push(script);
        }
    }
    let japanese =
        scripts.contains(&"Han") && scripts.iter().all(|s| matches!(*s, "Han" | "Hiragana" | "Katakana"));
    scripts.len() > 1 && !japanese
}

/// The parts of a name by script, or the whole name if it shouldn't be split.
pub fn segment_by_script(input: &str) -> Vec<String> {
    if input.is_empty() {
        return Vec::new();
    }
    if !should_segment(input) {
        return vec![input.to_owned()];
    }

    let mut segments = Vec::new();
    let mut finish = |segment: &str| {
        let segment = clean_ends(segment);
        if !segment.is_empty() {
            segments.push(segment);
        }
    };
    let mut start = 0;
    // `None` while the name has only had digits, punctuation, …
    let mut current = None;
    for (at, c) in input.char_indices() {
        let Some(script) = char_script(c) else { continue };
        if current.is_some_and(|current| current != script) {
            finish(&input[start..at]);
            start = at;
        }
        current = Some(script);
    }
    finish(&input[start..]);

    if has_repeated_script(&segments) || has_length_one_segment(&segments) {
        return vec![input.to_owned()];
    }
    segments
}
