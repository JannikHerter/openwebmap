//! Photon's requests: the query strings of `/api` and `/reverse`, answered as GeoJSON.

use crate::format;
use crate::index::{Answer, Index, Stop};
use crate::json;
use crate::model::KINDS;
use crate::search::{self, ExtraFilter, ReverseParams, SearchParams, TagFilter};

/// Why a request has no answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// what is wrong with the request (HTTP status 400)
    Request(String),
    Stop(Stop),
}

impl From<Stop> for Error {
    fn from(s: Stop) -> Error {
        Error::Stop(s)
    }
}

impl From<String> for Error {
    fn from(s: String) -> Error {
        Error::Request(s)
    }
}

impl From<&str> for Error {
    fn from(s: &str) -> Error {
        Error::Request(s.to_string())
    }
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() => {
                let hex = |c: u8| (c as char).to_digit(16).unwrap_or(0) as u8;
                out.push(hex(b[i + 1]) * 16 + hex(b[i + 2]));
                i += 2;
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Most values taken of a repeatable parameter (osm_tag, layer, countrycode).
const MAX_LIST: usize = 16;

/// A query string's parameters.
pub struct Params(Vec<(String, String)>);

impl Params {
    pub fn new(query: &str) -> Params {
        Params(
            query
                .split('&')
                .filter(|p| !p.is_empty())
                .map(|p| match p.split_once('=') {
                    Some((k, v)) => (decode(k), decode(v)),
                    None => (decode(p), String::new()),
                })
                .collect(),
        )
    }

    pub fn get(&self, k: &str) -> Option<&str> {
        self.0.iter().find(|(x, _)| x == k).map(|(_, v)| v.as_str()).filter(|v| !v.is_empty())
    }

    /// All values of a repeatable parameter, without repeats and at most MAX_LIST.
    fn all(&self, k: &str) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for v in self.0.iter().filter(|(x, _)| x == k).map(|(_, v)| v.as_str()).filter(|v| !v.is_empty()) {
            if !out.contains(&v) {
                out.push(v);
                if out.len() == MAX_LIST {
                    break;
                }
            }
        }
        out
    }

    pub fn num<T: std::str::FromStr>(&self, k: &str) -> Result<Option<T>, String> {
        match self.get(k) {
            None => Ok(None),
            Some(v) => {
                v.trim().parse::<T>().map(Some).map_err(|_| format!("Invalid value for '{k}' parameter."))
            }
        }
    }

    /// A finite number (Java's Double.parseDouble, as Photon uses, rejects "nan" and "inf").
    pub fn float(&self, k: &str) -> Result<Option<f64>, String> {
        let Some(v) = self.get(k) else { return Ok(None) };
        let v = json::number(v.trim()).filter(|v| v.is_finite());
        v.map(Some).ok_or_else(|| format!("Invalid value for '{k}' parameter."))
    }

    /// The language of the answer: one the index has names in, or "default".
    pub fn lang(&self, e: &dyn Index) -> String {
        self.get("lang").filter(|l| e.has_language(l)).unwrap_or("default").to_string()
    }

    pub fn lat_lon(&self) -> Result<Option<(f64, f64)>, String> {
        match (self.float("lon")?, self.float("lat")?) {
            (Some(lon), Some(lat)) if (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat) => {
                Ok(Some((lon, lat)))
            }
            (None, None) => Ok(None),
            _ => Err("Invalid or incomplete 'lat'/'lon' parameters.".into()),
        }
    }

    /// Photon's layers (AddressType names): unknown ones are a 400, as in Photon.
    fn layers(&self) -> Result<Vec<String>, String> {
        let mut out = Vec::new();
        for l in self.all("layer") {
            if !KINDS.contains(&l) {
                return Err(format!("Unknown layer type '{l}'. Available layers: {KINDS:?}"));
            }
            out.push(l.to_string());
        }
        Ok(out)
    }

    pub fn tags(&self) -> Result<Vec<TagFilter>, String> {
        self.all("osm_tag")
            .into_iter()
            .map(|t| TagFilter::parse(t).ok_or_else(|| "Invalid format for osm_tag parameter.".to_string()))
            .collect()
    }

    pub fn extra(&self) -> Result<Vec<ExtraFilter>, String> {
        self.all("osm_extra")
            .into_iter()
            .map(|t| {
                ExtraFilter::parse(t).ok_or_else(|| "Invalid format for osm_extra parameter.".to_string())
            })
            .collect()
    }
}

/// "minLon,minLat,maxLon,maxLat" (Photon's order), four finite numbers within the world.
fn parse_bbox(b: &str) -> Result<[f64; 4], String> {
    let v: Vec<f64> =
        b.split(',').map(|x| json::number(x.trim())).collect::<Option<_>>().ok_or("Invalid bbox")?;
    if v.len() != 4
        || v.iter().any(|x| !x.is_finite())
        || v[0].abs() > 180.0
        || v[2].abs() > 180.0
        || v[1].abs() > 90.0
        || v[3].abs() > 90.0
    {
        return Err("Invalid bbox".into());
    }
    Ok([v[0].min(v[2]), v[1].min(v[3]), v[0].max(v[2]), v[1].max(v[3])])
}

/// The point a request is about, if it names one.
pub fn center(query: &str) -> Option<(f64, f64)> {
    Params::new(query).lat_lon().ok().flatten()
}

/// What a `/api` request asks for.
pub fn search_params(e: &dyn Index, p: &Params) -> Result<SearchParams, String> {
    let q = p.get("q").unwrap_or("").to_string();
    if q.trim().is_empty() {
        return Err("q parameter is required".into());
    }
    Ok(SearchParams {
        q,
        bbox: p.get("bbox").map(parse_bbox).transpose()?,
        bias: p.lat_lon()?,
        zoom: p.float("zoom")?.map(|z| (z as i32).clamp(0, 18)).unwrap_or(12),
        scale: p.float("location_bias_scale")?.map(|s| s.clamp(0.0, 1.0)).unwrap_or(0.4),
        limit: p.num::<usize>("limit")?.unwrap_or(15).clamp(1, 50),
        lang: p.lang(e),
        tags: p.tags()?,
        countries: p
            .all("countrycode")
            .iter()
            .flat_map(|c| c.split(','))
            .map(|c| c.trim().to_lowercase())
            .collect(),
        layers: p.layers()?,
        dedupe: p.get("dedupe") != Some("false"),
        debug: matches!(p.get("debug"), Some("1" | "true")),
    })
}

/// `/api`
pub fn search(e: &dyn Index, query: &str) -> Result<String, Error> {
    let sp = search_params(e, &Params::new(query))?;
    let hits = search::search(e, &sp)?;
    let mut answer = format::collection_value(e, &hits, &sp.lang)?;
    if search::asks_for_kind(e, &sp)?.is_some() {
        answer["kind_word"] = true.into();
    }
    Ok(json::write(&answer))
}

/// `/reverse`
pub fn reverse(e: &dyn Index, query: &str) -> Result<String, Error> {
    let p = Params::new(query);
    let Some((lon, lat)) = p.lat_lon()? else {
        return Err("lat and lon are required".into());
    };
    let lang = p.lang(e);
    let tags = p.tags()?;
    let mut rp = ReverseParams {
        lon,
        lat,
        radius: p.float("radius")?.unwrap_or(1.0).clamp(0.0, search::MAX_RADIUS_KM),
        limit: p.num::<usize>("limit")?.unwrap_or(1).clamp(1, if tags.is_empty() { 50 } else { 100 }),
        tags,
        layers: p.layers()?,
        extra: p.extra()?,
    };
    if let Some(t) = search::unlisted(e, &rp) {
        let [k, v] = [&t.key, &t.value].map(|s| s.as_deref().unwrap_or_default());
        return Err(format!("This index has no list of places with osm_tag {k}:{v}").into());
    }
    let Some(steps) = p.get("radius_steps") else {
        return Ok(format::collection(e, &search::reverse(e, &rp)?, &lang)?);
    };
    let minimum = p.num::<usize>("min_results")?.unwrap_or(rp.limit);
    if rp.tags.is_empty() || !(1..=rp.limit).contains(&minimum) {
        return Err("radius_steps requires osm_tag and min_results between 1 and limit".into());
    }
    let mut radii = Vec::new();
    for step in steps.split(',') {
        let km = json::number(step).unwrap_or(f64::NAN);
        let previous = radii.last().copied().unwrap_or(rp.radius);
        if radii.len() == 3 || !(km > previous && km <= search::MAX_RADIUS_KM) {
            return Err("Expected up to three increasing radii after radius, in km".into());
        }
        radii.push(km);
    }

    // Raw hits are an upper bound on the rows after the client's filters. Only skip
    // answers that cannot be enough. Each radius needs its own cells and match cap.
    let mut hits = search::reverse(e, &rp)?;
    for km in radii {
        if hits.len() >= minimum || e.out_of_time() {
            break;
        }
        let previous = rp.radius;
        rp.radius = km;
        let wider = search::reverse(e, &rp)?;
        if e.out_of_time() {
            // The wider search may be partial. Let the client try it with a fresh deadline.
            rp.radius = previous;
            break;
        }
        hits = wider;
    }
    let mut answer = format::collection_value(e, &hits, &lang)?;
    answer["radius_km"] = rp.radius.into();
    Ok(json::write(&answer))
}

/// The HTTP status and body of a request that this crate answers, None for any other path.
<<<<<<< HEAD
=======
/// (The server's `/brand` and `/along` are none of them: a client without a server answers those
/// itself, or says that it goes online for them.)
>>>>>>> t3/search-small-tables
pub fn route(e: &dyn Index, path: &str, query: &str) -> Answer<Option<(u16, String)>> {
    let result = match path {
        "/api" | "/api/" => search(e, query),
        "/reverse" | "/reverse/" => reverse(e, query),
        _ => return Ok(None),
    };
    match result {
        Ok(body) => Ok(Some((200, body))),
        Err(Error::Request(message)) => {
            Ok(Some((400, json::write(&serde_json::json!({ "message": message })))))
        }
        Err(Error::Stop(stop)) => Err(stop),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parameter_parsing() {
        // "%+5" is no escape: a literal "%", "+" (space), "5"
        assert_eq!(decode("%+5"), "% 5");
        assert_eq!(decode("%41%4a"), "AJ");
        let p = Params::new("location_bias_scale=nan&radius=inf&zoom=12&layer=house&layer=house&layer=city");
        assert!(p.float("location_bias_scale").is_err());
        assert!(p.float("radius").is_err());
        assert_eq!(p.float("zoom").unwrap(), Some(12.0));
        assert_eq!(p.layers().unwrap(), vec!["house", "city"]);
        assert!(Params::new("layer=bogus").layers().is_err());
        let many = (0..1300).map(|_| "osm_tag=amenity:cafe").collect::<Vec<_>>().join("&");
        assert_eq!(Params::new(&many).all("osm_tag").len(), 1);
        assert!(
            parse_bbox("1,2,3").is_err()
                && parse_bbox("1,2,3,nan").is_err()
                && parse_bbox("0,0,200,1").is_err()
        );
        assert_eq!(parse_bbox("7,50,6,51").unwrap(), [6.0, 50.0, 7.0, 51.0]);
    }

    #[test]
    fn decodes_query_strings() {
        let p = Params::new("q=K%C3%B6ln+Hbf&osm_tag=amenity%3Acafe&osm_tag=shop:bakery&x").0;
        assert_eq!(p[0], ("q".to_string(), "Köln Hbf".to_string()));
        assert_eq!(p[1].1, "amenity:cafe");
        assert_eq!(p[2].1, "shop:bakery");
        assert_eq!(p[3], ("x".to_string(), String::new()));
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%zz"), "%zz");
    }
}
