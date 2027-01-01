//! The numbers the ranking is tuned with.

/// Scoring weights. The server reads other ones from `GEOCODER_WEIGHTS="text=0.2,short=0.4"`
/// (for tuning).
#[derive(Clone, Copy, Debug)]
pub struct Weights {
    /// text match in the candidate selection (Photon: BM25 with small boosts)
    pub sel_text: f64,
    /// Photon's function-score factor for importance and location (IMPORTANCE_FACTOR)
    pub sel_factor: f64,
    /// short queries: non-"other" objects first (Photon's demotePoi weight)
    pub short: f64,
    /// candidates reranked per requested result (Photon: 1.5)
    pub ext: f64,
    /// reranker in the candidate selection
    pub sel_rerank: f64,
    /// final score: normalized text match
    pub text: f64,
    /// final score: normalized BM25-like text score (Photon's normalized OpenSearch score)
    pub text_idf: f64,
    /// final score: an exact house number on a matched street
    pub addr: f64,
    /// importance of a house relative to its street's
    pub hn_imp: f64,
    /// final score: penalty of a typo match
    pub fuzzy: f64,
    /// final score: penalty of a street typed as one word and found written apart (the same
    /// name as typed comes first)
    pub split: f64,
    /// … and of each letter to correct for a house's street (see `slips`)
    pub slip: f64,
    /// a postcode document whose postcode is in the query
    pub postcode: f64,
    /// pre-selection by the query that found a candidate (see Found.rank)
    pub pre: [f64; 4],
    /// candidates kept by the pre-selection per requested result
    pub pre_n: usize,
    /// matches read per candidate query, globally and per cell level
    pub k_global: usize,
    pub k_local: usize,
    /// no typo search when a candidate matched every word and the name this well, wherever it
    /// is ("near" the map grows with the zoom, zoom 8: 265 km, so a weaker match near it, such
    /// as the "Berliner Hütte" in Dommershausen for "berliner domm", is no reason to skip it)
    pub strong: f64,
    /// … near the location bias: the written-apart street search abbreviates by what is near
    pub strong_near: f64,
    /// selection bonus when a name starts with the query (Photon's name.prefix match)
    pub sel_start: f64,
    /// candidates reranked per requested result for queries up to `short_len` characters
    pub ext_short: f64,
    pub short_len: usize,
    /// the name is exactly the query: selection bonus and final text bonus
    pub sel_exact: f64,
    pub text_exact: f64,
    /// final score bonus of non-"other" objects in short queries
    pub short_final: f64,
    /// 1: segments of one feature share the highest importance among them
    pub group_imp: f64,
    /// the query names the result's city: final and selection bonus
    pub city: f64,
    pub sel_city: f64,
    /// … only the municipality around its village: of two houses alike, the one in the town of that
    /// name comes first
    pub city_around: f64,
    pub sel_city_around: f64,
    /// 1: results of the same name and sort (`sort_of`) in the named city share their highest importance
    pub city_group: f64,
    /// streets whose name is exactly the query share their highest importance where the
    /// location score is at least this (0 = off)
    pub street_group: f64,
    /// importance factor in the final score for queries up to `prefix_len` characters still
    /// being typed
    pub imp_prefix: f64,
    pub prefix_len: usize,
    /// reserve candidates per requested result (filled in after duplicates)
    pub reserve: usize,
    /// same-name segments of one feature: km within which they count as one (0 = off)
    pub dupes: f64,
    /// of duplicate segments the one nearest to the location bias is shown, if within this many
    /// bias radii (0 = off)
    pub dupes_nearest: f64,
    /// typo search: 0 off, 1 global only, 2 + bias cells, 3 + finest cells (for measurements)
    pub fuzzy_on: f64,
    /// reranker score of a query that is the default name (the one on the map) where the
    /// request language names the place otherwise (other languages' names: 0.95): as exact,
    /// only a tie goes to the name in the request language (Tournai the city before its
    /// district, which is "Dornick" in German and would hide the city as its duplicate; from
    /// nearby the district's nearer centre outweighs it, 600 m ≈ 0.003)
    pub local_exact: f64,
    /// reranker score of a query that is a former name (old_name): as a current name that
    /// starts with it, below 0.95, so without the bonuses of an exact name (sel_exact,
    /// text_exact, the full importance for a prefix). The Tübingen theatre once called "Löwen"
    /// (importance 0.35, 70 km away) came before the hotel "Löwen" at the map's centre.
    pub old_exact: f64,
    /// reranker score of a query that is a short name of a few letters (short_name) typed in small
    /// letters: as a name that starts with it, or "ber" and "ham" would find what is abbreviated so
    /// before Berlin and Hamburg. In capitals, and longer ("kadewe"): as an exact name (0.95).
    pub short_start: f64,
    /// a place in another country than the map's centre loses this much of its location score,
    /// in full from 100 km on: zoomed out, "Saint-Denis" 200 km away counts as near as the one
    /// 20 km away, and there is one in every country around
    pub abroad: f64,
    /// … and this much when the map's position only says the country (zoom ≤ 4)
    pub abroad_weak: f64,
    /// a village of just that name ("Ton" in Italy), or beginning so when only `short_len` letters
    /// are typed, loses this much when it is `far_km` away: more likely the start of something
    /// near ("Tongasse")
    pub far_typed: f64,
    pub far_km: f64,
    /// … or this far for what is in every town (`geographic`): "HNO" typed in the country is the
    /// next doctor, not the one called just that in Berlin
    pub far_spot_km: f64,
    /// … and this far, too, for a village or a sight whose name only begins with the word, when a
    /// shop, a doctor or the like no farther than `called_km` is called so: Hnojné isn't meant with
    /// an "HNO" in the next towns
    pub called_km: f64,
    /// the word for a kind of place ("kino", "hastane"), typed alone, asks for one around the map:
    /// whatever is called so loses this much each time its distance grows e-fold (0 = off), from
    /// `kind_km` on, on a wide map from the edge of the view on: the next castle is 8 or 20 km away,
    /// not the best known one 115 km away, and with none near, one 100 km away, not 1,400
    pub far_kind: f64,
    pub kind_km: f64,
    /// a town that the word begins ("Kirchen (Sieg)") loses up to 1, in full this far beyond
    /// `far_spot_km`
    pub kind_by: f64,
    /// what is in every town (`kinds::everyday`) has this part of its importance then: the bakery
    /// around the corner, not the one with an article in Wikipedia
    pub kind_imp: f64,
    /// … and what isn't tagged as one of the kind loses this much, wherever it is: "airport" is not the
    /// "Airport Tavern". Not well-known places (but a village), nor a town of just that name up to 50 km away. A mere
    /// building=yes can be one and loses `some_building`
    pub other_kind: f64,
    pub some_building: f64,
    /// … and where the word is in the name of one of the kind says nothing (1; 0 = it does): the next
    /// hospital, not the one whose name begins with "Krankenhaus"
    pub kind_name: f64,
    /// neither this nor the distance for a town of exactly that name in the map's own country, from this
    /// importance on, when the map's position only says the country (zoom ≤ 4): Çeşme ("fountain") in Turkey.
    /// That is how the apps ask for what is meant anywhere, and they show it second. Around the map it is the
    /// fountain, the "radnice" (town hall) in Praha, the castle ("burg"): towns called so are as important
    pub kind_town: f64,
    /// none of these for places as important as this (Kraków, Lisbon; after the word for a kind of
    /// place only for towns), in part from `known` to `known_by` above it
    pub known: f64,
    pub known_by: f64,
    /// so many places of exactly that name are always ranked, the best known ones, from this
    /// importance on: streets and stops called "Krakau" around the map would crowd out the city
    pub best_known: usize,
    pub known_from: f64,
    /// a town comes before the county or state around it that has its name if it is at most this much less
    /// important, a village half as much (`town_first`)
    pub town_first: f64,
    /// matches around the map to find before the search stops widening the area
    pub near_wanted: usize,
}

impl Default for Weights {
    fn default() -> Self {
        Weights {
            sel_text: 1.0,
            sel_rerank: 4.0,
            sel_factor: 30.0,
            short: 0.4,
            ext: 1.5,
            text: 0.2,
            text_idf: 0.6,
            addr: 0.25,
            hn_imp: 0.0,
            fuzzy: 0.5,
            split: 0.2,
            slip: 0.1,
            postcode: 0.35,
            pre: [0.0, 3.0, 6.0, 10.0],
            pre_n: 8,
            k_global: 60,
            k_local: 60,
            fuzzy_on: 3.0,
            sel_start: 6.0,
            reserve: 2,
            ext_short: 1.0,
            short_len: 4,
            sel_exact: 6.0,
            text_exact: 0.2,
            short_final: 0.0,
            group_imp: 0.0,
            city: 0.15,
            sel_city: 4.0,
            city_around: 0.05,
            sel_city_around: 3.0,
            city_group: 1.0,
            street_group: 0.4,
            imp_prefix: 0.25,
            prefix_len: 8,
            dupes: 1.0,
            dupes_nearest: 0.0,
            strong: 0.5,
            strong_near: 0.3,
            local_exact: 0.999,
            old_exact: 0.9,
            short_start: 0.8,
            abroad: 0.3,
            abroad_weak: 0.25,
            far_typed: 0.5,
            far_km: 600.0,
            far_spot_km: 30.0,
            called_km: 75.0,
            far_kind: 0.7,
            kind_km: 40.0,
            kind_by: 300.0,
            kind_imp: 0.3,
            other_kind: 1.2,
            some_building: 0.6,
            kind_name: 1.0,
            kind_town: 0.4,
            known: 0.45,
            known_by: 0.15,
            best_known: 2,
            known_from: 0.5,
            town_first: 0.2,
            near_wanted: 8,
        }
    }
}

impl Weights {
    /// The usual weights with some changed: "text=0.2,short=0.4".
    pub fn with(changes: &str) -> Weights {
        let mut w = Weights::default();
        for kv in changes.split(',') {
            if let Some((k, v)) = kv.split_once('=') {
                let Ok(v) = v.trim().parse::<f64>() else { continue };
                match k.trim() {
                    "sel_text" => w.sel_text = v,
                    "sel_factor" => w.sel_factor = v,
                    "sel_rerank" => w.sel_rerank = v,
                    "short" => w.short = v,
                    "ext" => w.ext = v,
                    "text" => w.text = v,
                    "text_idf" => w.text_idf = v,
                    "addr" => w.addr = v,
                    "hn_imp" => w.hn_imp = v,
                    "fuzzy" => w.fuzzy = v,
                    "split" => w.split = v,
                    "slip" => w.slip = v,
                    "postcode" => w.postcode = v,
                    "pre_n" => w.pre_n = v as usize,
                    "k_global" => w.k_global = v as usize,
                    "k_local" => w.k_local = v as usize,
                    "fuzzy_on" => w.fuzzy_on = v,
                    "sel_start" => w.sel_start = v,
                    "reserve" => w.reserve = v as usize,
                    "ext_short" => w.ext_short = v,
                    "short_len" => w.short_len = v as usize,
                    "sel_exact" => w.sel_exact = v,
                    "text_exact" => w.text_exact = v,
                    "short_final" => w.short_final = v,
                    "group_imp" => w.group_imp = v,
                    "city" => w.city = v,
                    "city_around" => w.city_around = v,
                    "sel_city" => w.sel_city = v,
                    "sel_city_around" => w.sel_city_around = v,
                    "city_group" => w.city_group = v,
                    "street_group" => w.street_group = v,
                    "imp_prefix" => w.imp_prefix = v,
                    "prefix_len" => w.prefix_len = v as usize,
                    "dupes" => w.dupes = v,
                    "dupes_nearest" => w.dupes_nearest = v,
                    "strong" | "strong_far" => w.strong = v,
                    "strong_near" => w.strong_near = v,
                    "local_exact" => w.local_exact = v,
                    "old_exact" => w.old_exact = v,
                    "short_start" => w.short_start = v,
                    "abroad" => w.abroad = v,
                    "abroad_weak" => w.abroad_weak = v,
                    "far_typed" => w.far_typed = v,
                    "far_km" => w.far_km = v,
                    "far_spot_km" => w.far_spot_km = v,
                    "called_km" => w.called_km = v,
                    "far_kind" => w.far_kind = v,
                    "kind_km" => w.kind_km = v,
                    "kind_by" => w.kind_by = v,
                    "kind_imp" => w.kind_imp = v,
                    "other_kind" => w.other_kind = v,
                    "some_building" => w.some_building = v,
                    "kind_name" => w.kind_name = v,
                    "kind_town" => w.kind_town = v,
                    "known" => w.known = v,
                    "known_by" => w.known_by = v,
                    "known_from" => w.known_from = v,
                    "town_first" => w.town_first = v,
                    "near_wanted" => w.near_wanted = v as usize,
                    "best_known" => w.best_known = v as usize,
                    "pre1" => w.pre[1] = v,
                    "pre2" => w.pre[2] = v,
                    "pre3" => w.pre[3] = v,
                    _ => {}
                }
            }
        }
        w
    }
}
