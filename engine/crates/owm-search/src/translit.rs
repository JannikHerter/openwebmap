//! Greek, Cyrillic, Georgian and Armenian names in Latin letters, so that "Ermou" finds "Ερμού" and
//! "Vitosha" finds "Витоша". The build adds the Latin spelling to a place's names as `latn`
//! (each country has its own way to write its letters), and a query in these scripts that
//! matched nothing is tried in Latin letters.
//!
//! The spellings are the ones on the countries' road signs: ELOT 743 (Greek), the national
//! systems of Bulgaria, Ukraine, North Macedonia, Georgia and Armenia, Serbian Latin (without its
//! diacritics, which `text::fold` drops anyway).

/// Letters whose spelling is the same in all Cyrillic countries here, or their usual one.
fn cyrillic(c: char, cc: &str) -> Option<&'static str> {
    // Serbian, Bosnian and Montenegrin: one Latin letter per letter
    let serbian = matches!(cc, "rs" | "me" | "ba" | "xk" | "hr");
    Some(match (c, cc) {
        ('х', "bg" | "mk") => "h",
        ('щ', "bg") => "sht",
        ('ъ', "bg") => "a",
        ('ь', "bg") => "y",
        ('ц', "mk") => "c",
        ('г', "ua" | "by") => "h",
        ('и', "ua") => "y",
        ('й', "ua" | "by") => "i",
        ('ю', "ua" | "by") => "iu",
        ('я', "ua" | "by") => "ia",
        ('ё', "by") => "io",
        ('ж', _) if serbian => "z",
        ('ч' | 'ц' | 'ћ', _) if serbian => "c",
        ('ш', _) if serbian => "s",
        ('х', _) if serbian => "h",
        ('а', _) => "a",
        ('б', _) => "b",
        ('в', _) => "v",
        ('г' | 'ґ', _) => "g",
        ('д', _) => "d",
        ('е' | 'э' | 'ё', _) => "e",
        ('є', _) => "ie",
        ('ж', _) => "zh",
        ('з', _) => "z",
        ('и' | 'і' | 'ї', _) => "i",
        ('й' | 'ы', _) => "y",
        ('к', _) => "k",
        ('л', _) => "l",
        ('м', _) => "m",
        ('н', _) => "n",
        ('о', _) => "o",
        ('п', _) => "p",
        ('р', _) => "r",
        ('с', _) => "s",
        ('т', _) => "t",
        ('у' | 'ў', _) => "u",
        ('ф', _) => "f",
        ('х', _) => "kh",
        ('ц', _) => "ts",
        ('ч', _) => "ch",
        ('ш', _) => "sh",
        ('щ', _) => "shch",
        ('ъ' | 'ь', _) => "",
        ('ю', _) => "yu",
        ('я', _) => "ya",
        ('ђ', _) => "d",
        ('ј', _) => "j",
        ('љ', _) => "lj",
        ('њ', _) => "nj",
        ('ћ', _) => "c",
        ('џ', "mk") => "dzh",
        ('џ', _) => "dz",
        ('ѓ', _) => "gj",
        ('ќ', _) => "kj",
        ('ѕ', _) => "dz",
        _ => return None,
    })
}

fn georgian(c: char) -> Option<&'static str> {
    const LETTERS: [&str; 33] = [
        "a", "b", "g", "d", "e", "v", "z", "t", "i", "k", "l", "m", "n", "o", "p", "zh", "r", "s", "t", "u",
        "p", "k", "gh", "q", "sh", "ch", "ts", "dz", "ts", "ch", "kh", "j", "h",
    ];
    LETTERS.get((c as usize).checked_sub(0x10D0)?).copied()
}

/// The Armenian letters from `i` on: their Latin letters and how many they are.
fn armenian(chars: &[char], i: usize) -> Option<(&'static str, usize)> {
    const LETTERS: [&str; 39] = [
        "a", "b", "g", "d", "e", "z", "e", "y", "t", "zh", "i", "l", "kh", "ts", "k", "h", "dz", "gh", "ch",
        "m", "y", "n", "sh", "o", "ch", "p", "j", "r", "s", "v", "t", "r", "ts", "v", "p", "k", "o", "f",
        "ev",
    ];
    let one = *LETTERS.get((chars[i] as usize).checked_sub(0x561)?)?;
    let next = chars.get(i + 1).copied();
    // the letter of a house number starts no word: "3Ե" is "3e", as people type it
    let starts = i == 0 || !chars[i - 1].is_alphanumeric();
    Some(match (chars[i], next) {
        ('ո', Some('ւ')) => ("u", 2),
        // "Եղեգնաձոր" is Yeghegnadzor, "Ոսկեվազ" Voskevaz, but "Օվկիանոս" and "Ով" have no v
        ('ե', _) if starts => ("ye", 1),
        ('և', _) if starts => ("yev", 1),
        ('ո', n) if starts && n != Some('վ') => ("vo", 1),
        _ => (one, 1),
    })
}

/// A Greek letter without its accent, and whether it has a diaeresis (then it is no diphthong).
fn greek_base(c: char) -> (char, bool) {
    match c {
        'ά' => ('α', false),
        'έ' => ('ε', false),
        'ή' => ('η', false),
        'ί' => ('ι', false),
        'ϊ' | 'ΐ' => ('ι', true),
        'ό' => ('ο', false),
        'ύ' => ('υ', false),
        'ϋ' | 'ΰ' => ('υ', true),
        'ώ' => ('ω', false),
        'ς' => ('σ', false),
        c => (c, false),
    }
}

/// The Greek letters from `i` on: their Latin letters and how many they are.
fn greek(chars: &[char], i: usize) -> Option<(&'static str, usize)> {
    let (c, own) = greek_base(chars[i]);
    let next = chars.get(i + 1).map(|n| greek_base(*n));
    let starts = i == 0 || !chars[i - 1].is_alphabetic();
    if let (Some((n, false)), false) = (next, own) {
        // αυ, ευ, ηυ: "f" before a voiceless letter and at the end, else "v"
        if n == 'υ' && matches!(c, 'α' | 'ε' | 'η') && !matches!(chars[i], 'ά' | 'έ' | 'ή') {
            let soft = chars.get(i + 2).map(|x| greek_base(*x).0).is_none_or(|x| {
                !x.is_alphabetic() || matches!(x, 'θ' | 'κ' | 'ξ' | 'π' | 'σ' | 'τ' | 'φ' | 'χ' | 'ψ')
            });
            return Some((
                match (c, soft) {
                    ('α', true) => "af",
                    ('α', false) => "av",
                    ('ε', true) => "ef",
                    ('ε', false) => "ev",
                    (_, true) => "if",
                    (_, false) => "iv",
                },
                2,
            ));
        }
        let ends = chars.get(i + 2).is_none_or(|x| !x.is_alphabetic());
        match (c, n) {
            ('ο', 'υ') => return Some(("ou", 2)),
            ('γ', 'γ') => return Some(("ng", 2)),
            ('γ', 'ξ') => return Some(("nx", 2)),
            ('γ', 'χ') => return Some(("nch", 2)),
            ('μ', 'π') if starts || ends => return Some(("b", 2)),
            _ => {}
        }
    }
    let one = match c {
        'α' => "a",
        'β' => "v",
        'γ' => "g",
        'δ' => "d",
        'ε' => "e",
        'ζ' => "z",
        'η' | 'ι' => "i",
        'θ' => "th",
        'κ' => "k",
        'λ' => "l",
        'μ' => "m",
        'ν' => "n",
        'ξ' => "x",
        'ο' | 'ω' => "o",
        'π' => "p",
        'ρ' => "r",
        'σ' => "s",
        'τ' => "t",
        'υ' => "y",
        'φ' => "f",
        'χ' => "ch",
        'ψ' => "ps",
        _ => return None,
    };
    Some((one, 1))
}

/// `s` in Latin letters as written in the country (lower case code; "" if it isn't known), in
/// lower case, or None if it has no Greek, Cyrillic, Georgian or Armenian letters.
pub fn latin(s: &str, cc: &str) -> Option<String> {
    let foreign =
        |c: char| matches!(c as u32, 0x370..=0x3FF | 0x400..=0x52F | 0x531..=0x587 | 0x10D0..=0x10F0);
    if !s.chars().any(foreign) {
        return None;
    }
    // letters of Serbian and its neighbours only: written as there
    let cc = if cc.is_empty() && s.chars().flat_map(char::to_lowercase).any(|c| "ђјљњћџ".contains(c)) {
        "rs"
    } else {
        cc
    };
    let chars: Vec<char> = s.chars().flat_map(char::to_lowercase).collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some((l, n)) = greek(&chars, i).or_else(|| armenian(&chars, i)) {
            out.push_str(l);
            i += n;
            continue;
        }
        match cyrillic(c, cc).or_else(|| georgian(c)) {
            Some(l) => out.push_str(l),
            None => out.push(c),
        }
        i += 1;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latin_spellings_of_the_road_signs() {
        for (cc, name, want) in [
            ("gr", "Αθήνα", "athina"),
            ("gr", "Ερμού", "ermou"),
            ("gr", "Θεσσαλονίκη", "thessaloniki"),
            ("gr", "Ελευθερίου Βενιζέλου", "eleftheriou venizelou"),
            ("gr", "Αγίου Παύλου", "agiou pavlou"),
            ("gr", "Μπότσαρη", "botsari"),
            ("gr", "ΑΓΓΕΛΟΥ", "angelou"),
            ("gr", "Χανιά", "chania"),
            ("bg", "Христо Ботев", "hristo botev"),
            ("bg", "Търговище", "targovishte"),
            ("rs", "Његошева", "njegoseva"),
            ("rs", "Жарковачка", "zarkovacka"),
            ("mk", "Ѓорче Петров", "gjorche petrov"),
            ("ua", "Хрещатик", "khreshchatyk"),
            ("ua", "Харків", "kharkiv"),
            ("ge", "თბილისი", "tbilisi"),
            ("am", "Երևան", "yerevan"),
            ("am", "ԵՐԵՎԱՆ", "yerevan"),
            ("am", "Գյումրի", "gyumri"),
            ("am", "Ոսկեվազ", "voskevaz"),
            ("am", "Հրազդան", "hrazdan"),
            ("am", "Մաշտոցի պողոտա", "mashtotsi poghota"),
            ("am", "Թումանյան փողոց", "tumanyan poghots"),
            ("", "Բանգլադեշ", "bangladesh"),
            ("", "Бања Лука", "banja luka"),
            ("", "Берлин", "berlin"),
        ] {
            assert_eq!(latin(name, cc).as_deref(), Some(want), "{name}");
        }
        assert_eq!(latin("Łódź", "pl"), None);
        assert_eq!(latin("東京", ""), None);
    }
}
