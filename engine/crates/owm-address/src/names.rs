//! When two spellings are the same name.

/// The letters of a name without what people leave out or write differently: case, accents, spaces and signs.
/// Two names with the same key are the same name.
pub fn key(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars().flat_map(char::to_lowercase) {
        match plain_letter(c) {
            Some(letters) => out.push_str(letters),
            None if c.is_alphanumeric() => out.push(c),
            None => {}
        }
    }
    out
}

/// Latin letters with a sign, as the letters people type instead. Where a language has a spelling of its own for the
/// letter (German "ä" is "ae"), that one.
fn plain_letter(c: char) -> Option<&'static str> {
    Some(match c {
        'à' | 'á' | 'â' | 'ã' | 'ā' | 'ă' | 'ą' => "a",
        'ä' | 'æ' => "ae",
        'å' => "aa",
        'ç' | 'č' | 'ć' | 'ĉ' | 'ċ' => "c",
        'ď' | 'đ' | 'ð' => "d",
        'è' | 'é' | 'ê' | 'ë' | 'ě' | 'ę' | 'ē' | 'ė' => "e",
        'ğ' | 'ģ' | 'ĝ' | 'ġ' => "g",
        'ħ' | 'ĥ' => "h",
        'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' | 'ı' => "i",
        'ķ' => "k",
        'ł' | 'ľ' | 'ĺ' | 'ļ' => "l",
        'ñ' | 'ň' | 'ń' | 'ņ' => "n",
        'ò' | 'ó' | 'ô' | 'õ' | 'ő' | 'ō' => "o",
        'ö' | 'ø' | 'œ' => "oe",
        'ř' | 'ŕ' => "r",
        'š' | 'ś' | 'ş' | 'ș' => "s",
        'ß' => "ss",
        'ť' | 'ț' | 'ţ' => "t",
        'þ' => "th",
        'ù' | 'ú' | 'û' | 'ů' | 'ű' | 'ū' | 'ų' => "u",
        'ü' => "ue",
        'ý' | 'ÿ' => "y",
        'ž' | 'ź' | 'ż' => "z",
        // letters whose lower case is two signs: "İ" becomes "i" and a dot
        '\u{300}'..='\u{36f}' => "",
        _ => return None,
    })
}

/// Whether two streets **beside each other** are probably one, spelled differently: "St.Ulrichs-Weg" and "Sankt
/// Ulrichs-Weg", "Rue Capitaine Fernémont" and "Rue du Capitaine Fernémont". Only for names without the same [`key`].
pub fn alike(a: &str, b: &str) -> bool {
    let (a, b) = (words(a), words(b));
    let numbers = |words: &[(String, bool)]| {
        words.iter().filter(|w| is_number(&w.0)).map(|w| w.0.clone()).collect::<Vec<_>>()
    };
    if numbers(&a) != numbers(&b) {
        return false; // Souběžná II and III
    }
    if a.len() == b.len() && a.iter().zip(&b).all(same_word) {
        return true;
    }
    let (a, b) = (pairs(&a), pairs(&b));
    let both = a.iter().filter(|p| b.contains(p)).count();
    2.0 * both as f64 >= ALIKE * (a.len() + b.len()) as f64
}

fn same_word((a, b): (&(String, bool), &(String, bool))) -> bool {
    a.0 == b.0 || (a.1 && shortens(&a.0, &b.0)) || (b.1 && shortens(&b.0, &a.0))
}

/// Whether one name is the other with something added at the end: "Rennweg" and "Rennweg am Katschberg", "St. Jakob" and
/// "Sankt Jakob in Defereggen".
pub fn extends(a: &str, b: &str) -> bool {
    let (a, b) = (words(a), words(b));
    !a.is_empty() && !b.is_empty() && a.len() != b.len() && a.iter().zip(&b).all(same_word)
}

/// Whether one name is the other with one more word at its beginning or end: "Rizzijeva" and "Rizzijeva ulica".
pub fn one_word_more(a: &str, b: &str) -> bool {
    let (a, b) = (words(a), words(b));
    let (short, long) = if a.len() < b.len() { (a, b) } else { (b, a) };
    if short.is_empty() || short.len() + 1 != long.len() {
        return false;
    }
    let (first, last) = (&long[0], &long[long.len() - 1]);
    let same = |part: &[(String, bool)]| short.iter().zip(part).all(same_word);
    same(&long[1..]) && !is_number(&first.0) || same(&long[..short.len()]) && !is_number(&last.0)
}

/// Whether a name is another one with something before it: "Hansestadt Kyritz" and "Kyritz".
pub fn titled(name: &str, town: &str) -> bool {
    let keys = |name: &str| words(name).into_iter().map(|w| w.0).collect::<Vec<_>>();
    let (name, town) = (keys(name), keys(town));
    // (no word shortened: "Frankfurt a. M." isn't Maintal)
    !town.is_empty() && name.len() > town.len() && name.ends_with(&town)
}

/// Whether a name is another one with words shortened: "St. Jakob" for "Sankt Jakob", not the other way round.
pub fn abbreviates(short: &str, full: &str) -> bool {
    let (short, full) = (words(short), words(full));
    let same = |(s, f): (&(String, bool), &(String, bool))| s.0 == f.0 || (s.1 && shortens(&s.0, &f.0));
    let keys = |words: &[(String, bool)]| words.iter().map(|w| w.0.clone()).collect::<Vec<_>>();
    keys(&short) != keys(&full) && short.len() == full.len() && short.iter().zip(&full).all(same)
}

/// Whether a name is another one and then a number: "Praha 4", "Praha 4 - Háje".
pub fn numbered(name: &str, town: &str) -> bool {
    let (name, town) = (words(name), words(town));
    let same = !town.is_empty() && name.iter().zip(&town).all(same_word);
    // (in digits: "Kostelec v Horách" isn't Kostelec the fifth)
    same && name.get(town.len()).is_some_and(|w| w.0.starts_with(|c: char| c.is_ascii_digit()))
}

/// As many of their pairs of letters have two spellings of one name in common.
const ALIKE: f64 = 0.85;

/// The words of a name, and whether a dot ends them.
fn words(name: &str) -> Vec<(String, bool)> {
    let split = name.split_inclusive(|c: char| !c.is_alphanumeric());
    split.map(|w| (key(w), w.ends_with('.'))).filter(|w| !w.0.is_empty()).collect()
}

/// Digits, or a Roman number in letters or in one sign ("Ⅱ").
fn is_number(word: &str) -> bool {
    let roman = |c| matches!(c, 'i' | 'v' | 'x' | 'ⅰ'..='ⅿ');
    word.starts_with(|c: char| c.is_ascii_digit()) || word.chars().all(roman)
}

/// Whether a short form has the first letter of a word, and all its other letters come in the word in the same order:
/// "Dr." is "Doktor" and "Docteur", "St." is "Sankt" and "Saint", "Str." is "Straße".
fn shortens(short: &str, word: &str) -> bool {
    let mut left = word.chars();
    short.len() < word.len()
        && short.chars().next() == word.chars().next()
        && short.chars().all(|c| left.any(|l| l == c))
}

fn pairs(words: &[(String, bool)]) -> Vec<(char, char)> {
    let letters: Vec<char> = words.iter().flat_map(|w| w.0.chars()).collect();
    let mut pairs: Vec<(char, char)> = letters.windows(2).map(|w| (w[0], w[1])).collect();
    pairs.sort_unstable();
    pairs.dedup();
    pairs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_name() {
        for (a, b) in [
            ("Straße des 17. Juni", "STRASSE DES 17 JUNI"),
            ("Rue Émile-Zola", "rue emile zola"),
            ("Møllegade", "Moellegade"),
        ] {
            assert_eq!(key(a), key(b));
        }
    }

    #[test]
    fn a_name_with_one_word_more() {
        for (a, b) in
            [("Rizzijeva", "Rizzijeva ulica"), ("ulica Długa", "Długa"), ("Dr. Karl", "Doktor Karl Straße")]
        {
            assert!(one_word_more(a, b) && one_word_more(b, a), "{a} and {b}");
        }
        for (a, b) in
            [("Souběžná", "Souběžná II"), ("Weg", "Weg"), ("Rue Neuve", "Rue de la Neuve"), ("", "Weg")]
        {
            assert!(!one_word_more(a, b) && !one_word_more(b, a), "{a} and {b}");
        }
    }

    #[test]
    fn a_name_with_an_addition() {
        for (a, b) in [("Rennweg", "Rennweg am Katschberg"), ("Sankt Jakob in Defereggen", "St. Jakob")] {
            assert!(extends(a, b) && extends(b, a), "{a} and {b}");
        }
        for (a, b) in
            [("Wien", "Wiener Neudorf"), ("Zell am See", "Zell am Ziller"), ("Zell", "Zell"), ("", "Zell")]
        {
            assert!(!extends(a, b), "{a} and {b}");
        }
        assert!(abbreviates("St. Jakob", "Sankt Jakob") && !abbreviates("Sankt Jakob", "St. Jakob"));
        assert!(!abbreviates("Zell", "Zell"));
        assert!(numbered("Praha 4 - Háje", "Praha") && !numbered("Praha", "Praha"));
        assert!(!numbered("Praha-Kunratice", "Praha") && !numbered("Lyon 3", "Praha"));
        assert!(!numbered("Kostelec v Horách", "Kostelec"));
        assert!(titled("Hansestadt Kyritz", "Kyritz") && !titled("Kyritz", "Kyritz"));
        assert!(!titled("Frankfurt a.M.", "Maintal"));
        assert!(!titled("Neuruppin", "Ruppin") && !titled("Kyritz an der Knatter", "Kyritz"));
    }

    #[test]
    fn alike_beside_each_other() {
        for (a, b) in [
            ("St.Ulrichs-Weg", "Sankt Ulrichs-Weg"),
            ("Franz-M.-Omasta-Weg", "Franz-Maria-Omasta-Weg"),
            ("Dr.-Marx-Straße", "Doktor-Marx-Straße"),
            ("Quinter Str.", "Quinter Straße"),
            ("Rue Capitaine Fernémont", "Rue du Capitaine Fernémont"),
            ("Jan De Keersmaeckerstraat", "Jan De Keersmaekerstraat"),
        ] {
            assert!(alike(a, b) && alike(b, a), "{a} and {b}");
        }
        for (a, b) in [
            ("Souběžná III", "Souběžná II"),
            ("Podnikatelská", "Podnikatelská Ⅱ"),
            ("Birkenstraße", "Rosenstraße"),
            ("Lindengasse", "Liniengasse"),
            ("Rue Amiral de Kerguélen", "Boulevard Amiral de Kerguélen"),
        ] {
            assert!(!alike(a, b) && !alike(b, a), "{a} and {b}");
        }
    }
}
