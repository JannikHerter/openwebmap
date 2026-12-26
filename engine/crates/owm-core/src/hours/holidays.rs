//! Public and school holidays (PH, SH) of the countries the apps can name. The table is written
//! by scripts/data/holidays.ts, which also explains its format.

use crate::calendar::{Day, date_of, day_of, easter, on_or_after, orthodox_easter, weekday};

const TABLE: &str = include_str!("holidays.txt");

/// The holidays around a date in one country.
#[derive(Default)]
pub struct Holidays {
    public: Vec<Day>,
    /// from, to (exclusive)
    school: Vec<(Day, Day)>,
}

impl Holidays {
    /// `country` as ISO code in lower case; `state` as the geocoder names it, in any language.
    /// An unknown country has no holidays: its "PH off" then never applies, which is right on
    /// all other days.
    pub fn around(country: &str, state: &str, today: Day) -> Holidays {
        let state = if country == "de" { german_state(state) } else { "" };
        let mut found = Holidays::default();
        // the days asked about are few, but New Year may lie between them
        let (from, to) = (date_of(today - 3).0, date_of(today + 12).0);
        for line in TABLE.lines() {
            let Some((area, rest)) = line.split_once(' ') else { continue };
            let Some((kind, days)) = rest.split_once(' ') else { continue };
            let (area, of_state) = area.split_once('-').unwrap_or((area, ""));
            if area != country {
                continue;
            }
            if kind == "PH" {
                for year in from..=to {
                    found.add_public(days, state, year);
                }
            } else if of_state.is_empty() || of_state == state {
                found.school.extend(days.split(' ').filter_map(school));
            }
        }
        found
    }

    fn add_public(&mut self, days: &str, state: &str, year: i32) {
        let mut moving = Vec::new();
        for holiday in days.split(' ').filter_map(|text| Holiday::read(text, state, year)) {
            match holiday.moved_to {
                None => self.public.push(holiday.day),
                Some(to) if holiday.also => self.public.extend([holiday.day, to]),
                Some(to) => moving.push((holiday.day, to)),
            }
        }
        // a day off that would move onto another holiday stays where it is
        for (day, to) in moving {
            self.public.push(if self.public.contains(&to) { day } else { to });
        }
    }

    pub fn is_public(&self, day: Day) -> bool {
        self.public.contains(&day)
    }

    pub fn is_school(&self, day: Day) -> bool {
        self.school.iter().any(|&(from, to)| from <= day && day < to)
    }
}

struct Holiday {
    day: Day,
    /// by the weekday it falls on
    moved_to: Option<Day>,
    /// and stays a holiday itself
    also: bool,
}

impl Holiday {
    /// "E+39", "9.1/6+14", "10.31:bb,hb": this year's, if there is one in this state.
    fn read(text: &str, state: &str, year: i32) -> Option<Holiday> {
        let (text, states) = text.split_once(':').unwrap_or((text, ""));
        if !states.is_empty() && !states.split(',').any(|s| s == state) {
            return None;
        }
        let also = text.contains('&');
        let (text, moves) = text.split_once(['>', '&']).unwrap_or((text, ""));
        let (text, only) = text.split_once('@').unwrap_or((text, ""));
        let applies = match only {
            "" => true,
            "even" => year % 2 == 0,
            "odd" => year % 2 != 0,
            y => y.parse() == Ok(year),
        };
        if !applies {
            return None;
        }
        let (base, plus) = match text.find(['+', '-']).and_then(|at| text.split_at_checked(at)) {
            Some((base, plus)) => (base, plus.parse().ok()?),
            None => (text, 0),
        };
        let day = plus
            + match base {
                "E" => easter(year),
                "O" => orthodox_easter(year),
                _ => {
                    let (date, wanted) = base.split_once('/').unwrap_or((base, ""));
                    let (month, day) = date.split_once('.')?;
                    let day = day_of(year, month.parse().ok()?, day.parse().ok()?);
                    if wanted.is_empty() { day } else { on_or_after(day, wanted.parse().ok()?) }
                }
            };
        let by = match moves.as_bytes().get(weekday(day) as usize) {
            None | Some(b'0') => 0,
            Some(&c) if c < b'n' => i32::from(c - b'a') + 1,
            Some(&c) => i32::from(c) - i32::from(b'z') - 1,
        };
        Some(Holiday { day, moved_to: (by != 0).then_some(day + by), also })
    }
}

/// "260330+13"
fn school(text: &str) -> Option<(Day, Day)> {
    let (date, days) = text.split_once('+')?;
    let date: i32 = date.parse().ok()?;
    let from = day_of(2000 + date / 10_000, date / 100 % 100, date % 100);
    Some((from, from + days.parse::<i32>().ok()?))
}

/// The German states by the names the search answers with (results come in the app's language):
/// German, then those that differ in English, Dutch, French, Spanish, Italian, Polish, Portuguese,
/// Czech, Danish and Swedish. Holidays depend on the state.
const GERMAN_STATES: &str = "\
bw|baden-württemberg|bade-wurtemberg|baden-wurtemberg|badenia-wirtembergia|bade-vurtemberga|bádensko-württembersko
by|bayern|bavaria|beieren|bavière|baviera|bawaria|bavorsko
be|berlin|berlijn|berlín|berlino|berlim
bb|brandenburg|brandebourg|brandeburgo|brandenburgia|brandemburgo|braniborsko
hb|bremen|brême|brema|brémy
hh|hamburg|hambourg|hamburgo|amburgo|hamburk
he|hessen|hesse|assia|hesja|hesensko
mv|mecklenburg-vorpommern|mecklenburg-western pomerania|mecklenburg-voor-pommeren|mecklembourg-poméranie-occidentale|mecklemburgo-pomerania occidental|meclemburgo-pomerania anteriore|meklemburgia-pomorze przednie|meclemburgo-pomerânia ocidental|meklenbursko-přední pomořansko
ni|niedersachsen|lower saxony|nedersaksen|basse-saxe|baja sajonia|bassa sassonia|dolna saksonia|baixa saxónia|dolní sasko
nw|nordrhein-westfalen|north rhine-westphalia|noordrijn-westfalen|rhénanie-du-nord-westphalie|renania del norte-westfalia|renania settentrionale-vestfalia|nadrenia północna-westfalia|renânia do norte-vestfália|severní porýní-vestfálsko
rp|rheinland-pfalz|rhineland-palatinate|rijnland-palts|rhénanie-palatinat|renania-palatinado|renania-palatinato|nadrenia-palatynat|renânia-palatinado|porýní-falc
sl|saarland|sarre|saara|sársko
sn|sachsen|saxony|saksen|saxe|sajonia|sassonia|saksonia|saxónia|sasko
st|sachsen-anhalt|saxony-anhalt|saksen-anhalt|saxe-anhalt|sajonia-anhalt|sassonia-anhalt|saksonia-anhalt|saxónia-anhalt|sasko-anhaltsko
sh|schleswig-holstein|sleeswijk-holstein|szlezwik-holsztyn|eslésvico-holsácia|šlesvicko-holštýnsko|slesvig-holsten
th|thüringen|thuringia|thuringe|turingia|turyngia|turíngia|durynsko";

fn german_state(name: &str) -> &'static str {
    let name = name.trim();
    if name.is_empty() {
        return "";
    }
    GERMAN_STATES
        .lines()
        .find(|line| line.split('|').any(|known| same_name(known, name)))
        .and_then(|line| line.get(..2))
        .unwrap_or("")
}

/// Without regard to upper case in ASCII letters and the few others the names start with.
fn same_name(lower: &str, name: &str) -> bool {
    lower.eq_ignore_ascii_case(name)
        || name
            .strip_prefix('Š')
            .zip(lower.strip_prefix('š'))
            .is_some_and(|(name, lower)| lower.eq_ignore_ascii_case(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_in_the_apps_languages() {
        for (name, code) in [
            ("North Rhine-Westphalia", "nw"),
            ("Nordrhein-Westfalen", "nw"),
            ("Thüringen", "th"),
            ("Šlesvicko-Holštýnsko", "sh"),
            ("Bavorsko", "by"),
            ("Utrecht", ""),
            ("", ""),
        ] {
            assert_eq!(german_state(name), code, "{name}");
        }
    }
}
