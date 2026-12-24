//! Ported from ScriptTest.java and ScriptSegmenterTest.java.

use super::super::script::{
    char_script, clean_ends, has_length_one_segment, has_repeated_script, script_of, segment_by_script,
    should_segment,
};

fn strings(texts: &[&str]) -> Vec<String> {
    texts.iter().map(|text| text.to_string()).collect()
}

#[test]
fn single_script() {
    for (text, script) in [
        ("Berlin", "Latin"),
        ("دبي", "Arabic"),
        ("Скопје", "Cyrillic"),
        ("北京", "Han"),
        ("አዲስ አበባ", "Ethiopic"),
        ("Երևան", "Armenian"),
        ("서울", "Hangul"),
        ("თბილისი", "Georgian"),
        ("Αθήνα", "Greek"),
        ("ᠤᠯᠠᠭᠠᠨᠪᠠᠭᠠᠲᠤᠷ", "Mongolian"),
        ("काठमाडौँ", "Devanagari"),
        ("תל אביב", "Hebrew"),
        ("ಬೆಂಗಳೂರು", "Kannada"),
        ("ঢাকা", "Bengali"),
        ("ရန်ကုန်", "Myanmar"),
        ("ភ្នំពេញ", "Khmer"),
        ("ປາກເຊ", "Lao"),
        ("കൊല്ലം", "Malayalam"),
        ("ਜਲੰਧਰ", "Gurmukhi"),
        ("කොළඹ", "Sinhala"),
        ("கொழும்பு", "Tamil"),
        ("హైదరాబాద్", "Telugu"),
        ("กรุงเทพมหานคร", "Thai"),
        ("パリス", "Katakana"),
        ("さいたま", "Hiragana"),
    ] {
        assert_eq!(script_of(text), script, "{text}");
    }
}

#[test]
fn empty_string() {
    assert_eq!(script_of(""), "Generic");
}

#[test]
fn whitespace() {
    assert_eq!(script_of(" "), "Generic");
}

#[test]
fn numbers() {
    assert_eq!(script_of("123"), "Generic");
}

#[test]
fn punctuation() {
    assert_eq!(script_of("!?-.,"), "Generic");
}

#[test]
fn greek_number() {
    assert_eq!(script_of("Αθήνα 123"), "Greek");
}

#[test]
fn han_number() {
    assert_eq!(script_of("台北101"), "Han");
}

#[test]
fn latin_punctuation() {
    assert_eq!(script_of("Berlin!"), "Latin");
}

#[test]
fn non_ascii_latin() {
    assert_eq!(script_of("Zürich"), "Latin");
}

#[test]
fn latin_greek() {
    assert_eq!(script_of("Berlin Αθήνα"), "Mixed");
}

#[test]
fn devanagari_tamil() {
    assert_eq!(script_of("काठमाडौँ கொழும்பு"), "Mixed");
}

#[test]
fn mixed_japanese() {
    assert_eq!(script_of("つつじケ丘五丁目"), "Mixed-Japanese");
}

#[test]
fn get_char_script() {
    assert_eq!(char_script('1'), None);
    assert_eq!(char_script(' '), None);
    assert_eq!(char_script('-'), None);
    assert_eq!(char_script('A'), Some("Latin"));
}

#[test]
fn clean_ends_and_zero_width_spaces() {
    for (text, expected) in [
        ("  Zürich ", "Zürich"),
        ("Zürich/", "Zürich"),
        ("Zürich /", "Zürich"),
        ("Zürich-", "Zürich"),
        ("Zürich,", "Zürich"),
        ("Zürich;", "Zürich"),
        ("Zürich(", "Zürich"),
        ("Zürich)", "Zürich"),
        ("Zürich (ZH)", "Zürich (ZH)"),
        ("Zür\u{200b}ich", "Zürich"),
    ] {
        assert_eq!(clean_ends(text), expected, "{text}");
    }
}

#[test]
fn has_repeated_script_in_segments() {
    assert!(has_repeated_script(&strings(&["t", "t"])));
    assert!(has_repeated_script(&strings(&["_", "A", "_"])));
    assert!(has_repeated_script(&strings(&["t", "τ", "t"])));
    assert!(!has_repeated_script(&strings(&["t", "τ"])));
}

#[test]
fn has_length_one_segment_in_segments() {
    assert!(has_length_one_segment(&strings(&["Zür", "i", "ch"])));
    assert!(!has_length_one_segment(&strings(&["Zürich"])));
}

#[test]
fn which_names_to_split() {
    assert!(!should_segment("Дугинка I"));
    assert!(!should_segment("Дугинка-II"));
    assert!(!should_segment("Дугинка III"));
    assert!(!should_segment("さいたま市"));
    assert!(!should_segment("金冷シ"));
    assert!(!should_segment("つつじケ丘五丁目"));
    assert!(should_segment("Athens Αθήνα"));
}

#[test]
fn segments() {
    for (name, parts) in [
        ("つつじケ丘五丁目", &["つつじケ丘五丁目"][..]),
        ("Tazaγart", &["Tazaγart"][..]),
        ("Æлбортыхъæу", &["Æлбортыхъæу"][..]),
        ("第2D區 Area 2D", &["第2D區 Area 2D"][..]),
        ("Quartier 7 / حارة 7", &["Quartier 7", "حارة 7"][..]),
        ("긴계단 (Gingyedan)", &["긴계단", "Gingyedan"][..]),
        ("Casablanca ⴰⵏⴼⴰ الدار البيضاء", &["Casablanca", "ⴰⵏⴼⴰ", "الدار البيضاء"][..]),
    ] {
        assert_eq!(segment_by_script(name), parts, "{name}");
    }
    assert!(segment_by_script("").is_empty());
}
