//! A sight named with its town. In English the town may follow "of" where the map has
//! just the name, or the name may translate a common noun that the map has only locally.

use crate::model::Info;
use crate::text::norm_phrase;

pub(crate) struct Sight<'a> {
    pub name: &'a str,
    pub town: &'a str,
}

impl<'a> Sight<'a> {
    /// Only read a town out of a whole phrase. "of" in a title is still a word in the normal
    /// search. Without "of" only the nouns we can translate tell us where the town ends.
    pub fn read(norm: &'a str) -> Option<Self> {
        let of = norm.as_bytes().windows(4).rposition(|w| w == b" of ");
        let (name, town) = of.map(|at| (&norm[..at], &norm[at + 4..])).or_else(|| {
            ["castle", "tv tower", "television tower"].into_iter().find_map(|name| {
                let town = norm
                    .strip_suffix(name)
                    .and_then(|s| s.strip_suffix(' '))
                    .or_else(|| norm.strip_prefix(name)?.strip_prefix(' '))?;
                Some((name, town))
            })
        })?;
        (name.chars().count() >= 3 && town.chars().count() >= 3).then_some(Self { name, town })
    }

    /// A word to look for in the name, in any of these spellings. Never accept just that
    /// word: even in the right town a different castle might have it too.
    pub fn translations(&self) -> &'static [&'static str] {
        match self.name {
            "castle" => &["burg", "schloss", "chateau", "kasteel"],
            "tv tower" | "television tower" => &["fernsehturm", "televisietoren"],
            _ => &[],
        }
    }

    pub fn called(&self, info: &Info) -> bool {
        match (info.k.as_str(), info.v.as_str()) {
            ("historic", _)
            | ("tourism", "attraction" | "museum" | "gallery" | "artwork")
            | ("man_made", "tower" | "communications_tower")
            | ("building", "castle" | "tower" | "church" | "cathedral")
            | ("amenity", "townhall" | "place_of_worship") => {}
            _ => return false,
        }
        info.n.iter().any(|(lang, name)| {
            // A name on the map in one language, never a mix of names or an old name.
            if lang != "default" && lang.len() != 2 {
                return false;
            }
            let name = norm_phrase(name);
            let noun = name
                .strip_prefix(self.town)
                .and_then(|s| s.strip_prefix(' '))
                .or_else(|| name.strip_suffix(self.town)?.strip_suffix(' '));
            name == self.name
                || noun.is_some_and(|n| {
                    n == self.name
                        || self.translations().contains(&n)
                        || self.name == "castle" && matches!(n, "chateau de" | "chateau d" | "kasteel van")
                })
        })
    }
}
