//! Ported from protomaps/basemaps (BSD-3-Clause): locales/CartographicLocale.java, US.java and NL.java.
//! Which road number signs a road gets, and in what order, where it depends on the country.

/// The most signs one road gets.
pub const MAX_SHIELDS: usize = 6;

/// The rank of networks without a priority.
const DEFAULT_RANK: usize = 1000;

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Shield {
    pub text: String,
    pub network: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Locale {
    Us,
    Nl,
    Other,
}

impl Locale {
    pub fn of(country: Option<&str>) -> Locale {
        match country {
            Some("US") => Locale::Us,
            Some("NL") => Locale::Nl,
            _ => Locale::Other,
        }
    }

    /// The network whose sign a route has. Several networks share one.
    pub fn normalize_network(self, network: &str) -> &str {
        match self {
            // The local and express lanes of a road have the road's sign
            Locale::Us => {
                network.strip_suffix(":Local").or_else(|| network.strip_suffix(":Express")).unwrap_or(network)
            }
            // City routes: a network per city (NL:S:Amsterdam), one sign
            Locale::Nl if network.starts_with("NL:S:") => "NL:S-road",
            _ => network,
        }
    }

    /// Lower ranks come first.
    pub fn network_rank(self, network: &str) -> usize {
        let prefixes: &[&str] = match self {
            Locale::Us => &["US:I", "US:US", "US:"],
            Locale::Nl => &["NL:A", "NL:N", "NL:S-road"],
            Locale::Other => &[],
        };
        prefixes.iter().position(|prefix| network.starts_with(prefix)).unwrap_or(DEFAULT_RANK)
    }

    /// The signs of a road that is part of these routes (number and network): each once, the most
    /// important first. A route without a number has no sign.
    pub fn order_shields<'a>(
        self,
        routes: impl IntoIterator<Item = (Option<&'a str>, &'a str)>,
    ) -> Vec<Shield> {
        let mut shields: Vec<Shield> = Vec::new();
        for (text, network) in routes {
            let Some(text) = text else { continue };
            // Java's `\s`
            let text = text.replace([' ', '\t', '\n', '\u{b}', '\u{c}', '\r'], "");
            let shield = Shield { text, network: network.to_owned() };
            if !shields.contains(&shield) {
                shields.push(shield);
            }
        }
        shields.sort_by(|a, b| {
            let rank = |shield: &Shield| self.network_rank(&shield.network);
            rank(a).cmp(&rank(b)).then_with(|| a.text.cmp(&b.text))
        });
        shields.truncate(MAX_SHIELDS);
        shields
    }
}
