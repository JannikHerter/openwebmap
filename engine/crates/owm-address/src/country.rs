//! What differs from country to country, with one source for each column.

/// What a border, or a settlement's name, is in an address. From large to small.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub enum Role {
    Country,
    State,
    County,
    Municipality,
    /// A part of a municipality that has a border of its own: a former municipality, a city's borough.
    Section,
    Suburb,
    Neighbourhood,
}

/// Which `admin_level` has which role: "4S 6C 8M" is state, county, municipality. From the OSM wiki's table of
/// levels (https://wiki.openstreetmap.org/wiki/Template:Admin_level); the municipality is the level it marks as the
/// EU's "local administrative unit". Levels it calls statistical, judicial or unions of municipalities are left out:
/// nobody writes them in an address. Slovakia's 5 is Bratislava and Košice, municipalities without a border of level 8. So is Luxembourg's 9, communes that were merged away: `docs/address-rules.md`.
const LEVELS: [(&str, &str); 46] = [
    ("ad", "7M"),
    ("al", "4C 7M 8X 9N"),
    ("at", "4S 6C 8M 9X 10N"),
    ("ba", "4S 5C 7M 9X"),
    ("be", "4S 6C 8M 9X 10N"),
    ("bg", "4C 5M 8X 9N"),
    ("ch", "4S 6C 8M 9X 10N"),
    ("cy", "5C 6M 8X"),
    ("cz", "4S 5C 8M 9X 10N"),
    ("de", "4S 6C 8M 9X 10N 11N"),
    ("dk", "4S 7M"),
    ("ee", "6C 7M 9X 10N"),
    ("es", "4S 6C 8M 9X 10N"),
    ("fi", "4C 8M 9X 10N"),
    ("fr", "4S 6C 8M 9X 10N"),
    ("gb", "4S 6C 8M 10X"),
    ("gr", "5S 6C 7M 8X"),
    ("hr", "4C 7M 8X 9N"),
    ("hu", "6C 8M 9X 10N"),
    ("ie", "5S 6C 8M 10X"),
    ("is", "5S 6M 9X 10N"),
    ("it", "4S 6C 8M 10X"),
    ("li", "8M"),
    ("lt", "4C 5M 8X 10N"),
    ("lu", "6C 8M"),
    ("lv", "5M 7X 8X 9X 10N"),
    ("mc", "8M 10X"),
    ("md", "4C 8M 9X 10N"),
    ("me", "6M 8X"),
    ("mk", "4S 7M 8X 9N"),
    ("mt", "6S 8M"),
    ("nl", "4S 8M 10X"),
    ("no", "4C 7M 9X"),
    ("pl", "4S 6C 7M 8X 9N"),
    ("pt", "6C 7M 8X"),
    ("ro", "4C 6C 8M 9X 10N"),
    ("rs", "4S 6C 8M 9X"),
    ("se", "4C 7M 9X 10N"),
    ("si", "7C 8M 10X"),
    ("sk", "4S 5M 6C 8M 9X"),
    ("sm", "8M"),
    ("tr", "4S 6M 8X"),
    ("ua", "4S 6C 7M 9X"),
    ("us", "4S 6C 8M 10X"),
    ("va", ""),
    ("xk", "4C 6M 8X"),
];

/// The role of a border in a country, `None` for one that isn't part of an address. For a country without a row: the
/// levels most rows have.
pub fn role(country: &str, level: u8) -> Option<Role> {
    if level == 2 {
        return Some(Role::Country);
    }
    let row = LEVELS.iter().find(|l| l.0 == country).map_or("4S 6C 8M 9X 10N", |l| l.1);
    row.split(' ').find_map(|part| {
        let (at, role) = part.split_at_checked(part.len().checked_sub(1)?)?;
        (at.parse() == Ok(level)).then_some(match role {
            "S" => Role::State,
            "C" => Role::County,
            "M" => Role::Municipality,
            "X" => Role::Section,
            _ => Role::Neighbourhood,
        })
    })
}

/// Whether a border is a municipality or something in it, one that nobody writes in an address included. (Not Slovakia's
/// districts, though two cities have a larger level than they.)
pub fn is_local(country: &str, level: u8) -> bool {
    if role(country, level).is_some_and(|r| r < Role::Municipality) {
        return false;
    }
    (3..=level).any(|l| role(country, l) == Some(Role::Municipality))
}

/// Which place people write into an address as the town.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Town {
    Municipality,
    /// The village, not the municipality it belongs to.
    Village,
    /// The town of the post office, which the postcode belongs to. It can be in another municipality, and the village isn't it.
    Post,
}

/// Belgium, Luxembourg: measured in OSM itself. Of the objects with `addr:city` that stand in a village of another name than the
/// municipality, how many name which (`address-lab towns`). Elsewhere the municipality leads, by 88 to 99.8 %. The
/// Netherlands: their borders of level 10 are the "woonplaatsen" of addresses
/// (https://wiki.openstreetmap.org/wiki/Template:Admin_level).
///
/// Croatia: about half name the municipality. Its ordinance on the register of spatial units has the settlement as a part of an address, and
/// not the municipality (https://narodne-novine.nn.hr/clanci/sluzbeni/2025_11_137_2058.html).
///
/// From how an address is written there, looked at for no map: Bulgaria, Lithuania, North Macedonia, Poland, Serbia (Universal Postal
/// Union, https://www.upu.int/UPU/media/upu/PostalEntitiesFiles/addressingUnit/polEn.pdf and so on), Estonia
/// (https://wiki.openstreetmap.org/wiki/Et:Key:addr:*), Latvia (https://likumi.lv/ta/id/324387, 37 to 41), Moldova (the state's guide,
/// https://asp.gov.md/sites/default/files/documents/servicii/bunuri-imobile/Address_System_Guide_RO_actualizat.pdf), Ukraine
/// (https://wiki.openstreetmap.org/wiki/Uk:Адреси).
///
/// Denmark: "By (Postdistrikt)" (https://wiki.openstreetmap.org/wiki/Da:Adresser). Slovenia: "postal area name"
/// (https://wiki.openstreetmap.org/wiki/Slovenia_Address_and_Building_Import). Switzerland and Liechtenstein: an "Ortschaft" is
/// the area of a postcode and no municipality (swisstopo, Empfehlung Gebäudeadressierung und Schreibweise von Strassennamen).
/// Finland, Ireland, Norway, Portugal, Sweden: the Universal Postal Union's sheets. The United Kingdom: "postal town"
/// (https://wiki.openstreetmap.org/wiki/Addresses_in_the_United_Kingdom). Iceland: each postcode has a name
/// (https://wiki.openstreetmap.org/wiki/Iceland_postal_code_database).
///
/// `docs/address-rules.md` has what each source says. The other countries: measured, or nothing found that says otherwise.
pub fn town(country: &str) -> Town {
    match country {
        "be" | "bg" | "ee" | "hr" | "lt" | "lu" | "lv" | "md" | "mk" | "nl" | "pl" | "rs" | "ua" => {
            Town::Village
        }
        "ch" | "dk" | "fi" | "gb" | "ie" | "is" | "li" | "no" | "pt" | "se" | "si" => Town::Post,
        _ => Town::Municipality,
    }
}

/// Whether a letter to a city's district has the district as its town, where the village is the town ([`Town::Village`]). Belgium:
/// "2610 Wilrijk" is "postcode + town", and Wilrijk is a district of Antwerp (the postal union's sheet,
/// https://www.upu.int/UPU/media/upu/PostalEntitiesFiles/addressingUnit/belEn.pdf).
pub fn district_is_town(country: &str) -> bool {
    country == "be"
}

/// Where a house's number is there only once, if it has one beside that on its street.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Counted {
    InPart,
    InMunicipality,
}

/// Whether houses have a number in their village or part of a town, beside one on their street, and an address with either is
/// right. Czechia: a number is there once in a part of a municipality (law 128/2000, § 31), and without a street the part and that
/// number are the address (decree 359/2011, § 6). Slovakia: https://wiki.openstreetmap.org/wiki/Key:addr:conscriptionnumber, and in
/// the register each is there once in a municipality, or in a district of Bratislava or Košice.
pub fn numbers_places(country: &str) -> Option<Counted> {
    match country {
        "cz" => Some(Counted::InPart),
        "sk" => Some(Counted::InMunicipality),
        _ => None,
    }
}

/// The part of a [`postcode`] that stands for the post office, where the rest is only a street or a single house: Ireland's "routing key",
/// Portugal's "mail delivery centre", the United Kingdom's "postal district" (the postal union's sheets, see [`town`]).
pub fn post_office<'a>(country: &str, postcode: &'a str) -> &'a str {
    match country {
        "gb" => postcode.split_once(' ').map_or(postcode, |p| p.0),
        "ie" => postcode.get(..3).unwrap_or(postcode),
        "pt" => postcode.get(..4).unwrap_or(postcode),
        _ => postcode,
    }
}

/// How postcodes look: `9` is a digit, `A` a letter or, in Ireland, a digit, everything else itself. Each row agrees with
/// the country's entry in https://chromium-i18n.appspot.com/ssl-address (Google's open address data), and with the
/// registers where we have one.
const POSTCODES: [(&str, &str); 44] = [
    ("ad", "AA999"),
    ("al", "9999"),
    ("at", "9999"),
    ("ba", "99999"),
    ("be", "9999"),
    ("bg", "9999"),
    ("ch", "9999"),
    ("cy", "9999"),
    ("cz", "999 99"),
    ("de", "99999"),
    ("dk", "9999"),
    ("ee", "99999"),
    ("es", "99999"),
    ("fi", "99999"),
    ("fo", "999"),
    ("fr", "99999"),
    ("gr", "999 99"),
    ("hr", "99999"),
    ("hu", "9999"),
    ("ie", "AA9 AAAA"),
    ("is", "999"),
    ("it", "99999"),
    ("li", "9999"),
    ("lt", "99999"),
    ("lu", "9999"),
    ("lv", "LV-9999"),
    ("mc", "99999"),
    ("md", "9999"),
    ("me", "99999"),
    ("mk", "9999"),
    ("mt", "AAA 9999"),
    ("nl", "9999 AA"),
    ("no", "9999"),
    ("pl", "99-999"),
    ("pt", "9999-999"),
    ("ro", "999999"),
    ("rs", "99999"),
    ("se", "999 99"),
    ("si", "9999"),
    ("sk", "999 99"),
    ("sm", "99999"),
    ("tr", "99999"),
    ("ua", "99999"),
    ("xk", "99999"),
];

/// A postcode as its country writes it, or `None` for something that can't be one. A country's sign in front
/// ("L-1234") is not part of it, except in Latvia.
pub fn postcode(country: &str, written: &str) -> Option<String> {
    let mut signs: Vec<char> =
        written.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect();
    let Some((_, shape)) = POSTCODES.iter().find(|p| p.0 == country) else {
        let written = written.trim();
        return (!written.is_empty() && !written.contains(';')).then(|| written.to_string());
    };
    let wanted = shape.chars().filter(|c| matches!(c, '9' | 'A')).count();
    let letters_first = shape.starts_with('A');
    let sign = signs.iter().take_while(|c| c.is_ascii_alphabetic()).count();
    if !letters_first && sign > 0 && sign <= 2 && signs.len() == wanted + sign {
        signs.drain(..sign);
    }
    if signs.len() != wanted {
        return None;
    }
    let mut signs = signs.into_iter();
    let mut out = String::with_capacity(shape.len());
    for place in shape.chars() {
        match place {
            '9' => out.push(signs.next().filter(char::is_ascii_digit)?),
            'A' => out.push(signs.next()?),
            other => out.push(other),
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postcodes_as_written_in_the_country() {
        assert_eq!(postcode("lu", "L-1234").as_deref(), Some("1234"));
        assert_eq!(postcode("nl", "1012ab").as_deref(), Some("1012 AB"));
        assert_eq!(postcode("cz", "11000").as_deref(), Some("110 00"));
        assert_eq!(postcode("pl", "00-950").as_deref(), Some("00-950"));
        assert_eq!(postcode("lv", "LV-1050").as_deref(), Some("LV-1050"));
        assert_eq!(postcode("lv", "1050").as_deref(), Some("LV-1050"));
        assert_eq!(postcode("ie", "D02 X285").as_deref(), Some("D02 X285"));
        for wrong in ["", "123", "12345", "1234;1235", "12a4"] {
            assert_eq!(postcode("lu", wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_postcode_of_a_street_names_its_post_office() {
        assert_eq!(post_office("gb", "OX14 4PG"), "OX14");
        assert_eq!(post_office("ie", "T37 F8HK"), "T37");
        assert_eq!(post_office("pt", "2725-079"), "2725");
        assert_eq!(post_office("se", "123 45"), "123 45");
    }

    #[test]
    fn levels_differ_by_country() {
        assert_eq!(role("lu", 8), Some(Role::Municipality));
        assert_eq!(role("dk", 7), Some(Role::Municipality));
        assert_eq!((role("de", 5), role("de", 11)), (None, Some(Role::Neighbourhood)));
        assert_eq!(role("si", 10), Some(Role::Section));
    }
}
