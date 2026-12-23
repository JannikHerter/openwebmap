//! MapLibre's filter expressions, those our styles use, with a third answer besides yes and
//! no: `None`, "this tool can't say", for `["maybe"]` (keep.json: what needs a country's
//! outline), an operator it doesn't know, or an expression that fails (which a map takes as
//! no). Whoever asks keeps what a filter may take.

use crate::convert::Result;
use crate::mvt::Value;
use serde_json::Value as Json;

#[derive(Debug)]
pub enum Expr {
    Maybe,
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    /// An attribute, by its index.
    Get(usize),
    Has(usize),
    Zoom,
    GeometryType,
    Not(Box<Expr>),
    All(Vec<Expr>),
    Any(Vec<Expr>),
    /// `true`: equal, `false`: `!=`.
    Equal(bool, Box<Expr>, Box<Expr>),
    Compare(Order, Box<Expr>, Box<Expr>),
    In(Box<Expr>, Vec<Expr>),
    /// The input, the labels with their results, the fallback.
    Match(Box<Expr>, Vec<(Vec<Expr>, Expr)>, Box<Expr>),
    Case(Vec<(Expr, Expr)>, Box<Expr>),
    Coalesce(Vec<Expr>),
    ToNumber(Vec<Expr>),
}

#[derive(Debug, Clone, Copy)]
pub enum Order {
    Less,
    LessEqual,
    Greater,
    GreaterEqual,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Val<'a> {
    Null,
    Bool(bool),
    Num(f64),
    Str(&'a str),
}

impl<'a> From<Value<'a>> for Val<'a> {
    fn from(v: Value<'a>) -> Self {
        match v {
            Value::Str(s) => Val::Str(s),
            Value::Num(n) => Val::Num(n),
            Value::Bool(b) => Val::Bool(b),
        }
    }
}

/// A feature as a filter sees it: `attrs` by the index `parse` was given for their names.
pub struct Subject<'a> {
    pub zoom: f64,
    pub kind: u64,
    pub attrs: &'a [Option<Value<'a>>],
}

/// Reads an expression. `attr` gives the index of an attribute's name.
pub fn parse(e: &Json, attr: &mut dyn FnMut(&str) -> usize) -> Result<Expr> {
    let list = match e {
        Json::Null => return Ok(Expr::Null),
        Json::Bool(b) => return Ok(Expr::Bool(*b)),
        Json::Number(n) => return Ok(Expr::Num(n.as_f64().ok_or("a number")?)),
        Json::String(s) => return Ok(Expr::Str(s.clone())),
        Json::Array(list) => list,
        Json::Object(_) => return Ok(Expr::Maybe),
    };
    let Some(Json::String(op)) = list.first() else {
        return Err(format!("not an expression: {e}").into());
    };
    let args = &list[1..];
    let name = |i: usize| args.get(i).and_then(Json::as_str).ok_or_else(|| format!("missing argument: {e}"));
    let mut sub = |i: usize| -> Result<Box<Expr>> {
        Ok(Box::new(parse(args.get(i).ok_or_else(|| format!("missing argument: {e}"))?, attr)?))
    };
    Ok(match (op.as_str(), args.len()) {
        ("get", 1) => Expr::Get(attr(name(0)?)),
        ("has", 1) => Expr::Has(attr(name(0)?)),
        ("zoom", 0) => Expr::Zoom,
        ("geometry-type", 0) => Expr::GeometryType,
        ("!", 1) => Expr::Not(sub(0)?),
        ("all", _) => Expr::All(each(args, attr)?),
        ("any", _) => Expr::Any(each(args, attr)?),
        ("coalesce", _) => Expr::Coalesce(each(args, attr)?),
        ("to-number", _) => Expr::ToNumber(each(args, attr)?),
        ("==", 2) => Expr::Equal(true, sub(0)?, sub(1)?),
        ("!=", 2) => Expr::Equal(false, sub(0)?, sub(1)?),
        ("<", 2) => Expr::Compare(Order::Less, sub(0)?, sub(1)?),
        ("<=", 2) => Expr::Compare(Order::LessEqual, sub(0)?, sub(1)?),
        (">", 2) => Expr::Compare(Order::Greater, sub(0)?, sub(1)?),
        (">=", 2) => Expr::Compare(Order::GreaterEqual, sub(0)?, sub(1)?),
        ("in", 2) => match args[1].as_array().map(Vec::as_slice) {
            Some([Json::String(l), Json::Array(items)]) if l == "literal" => {
                match items.iter().map(scalar).collect() {
                    Some(items) => Expr::In(sub(0)?, items),
                    None => Expr::Maybe,
                }
            }
            _ => Expr::Maybe,
        },
        ("match", n) if n >= 4 && n % 2 == 0 => {
            let mut arms = Vec::new();
            for pair in args[1..n - 1].chunks(2) {
                let labels = match &pair[0] {
                    Json::Array(l) => l.iter().map(scalar).collect(),
                    one => scalar(one).map(|l| vec![l]),
                };
                let labels = labels.ok_or_else(|| format!("a match's label: {}", pair[0]))?;
                arms.push((labels, parse(&pair[1], attr)?));
            }
            Expr::Match(Box::new(parse(&args[0], attr)?), arms, Box::new(parse(&args[n - 1], attr)?))
        }
        ("case", n) if n >= 3 && n % 2 == 1 => {
            let mut arms = Vec::new();
            for pair in args[..n - 1].chunks(2) {
                arms.push((parse(&pair[0], attr)?, parse(&pair[1], attr)?));
            }
            Expr::Case(arms, Box::new(parse(&args[n - 1], attr)?))
        }
        _ => Expr::Maybe,
    })
}

fn each(args: &[Json], attr: &mut dyn FnMut(&str) -> usize) -> Result<Vec<Expr>> {
    args.iter().map(|a| parse(a, attr)).collect()
}

fn scalar(e: &Json) -> Option<Expr> {
    match e {
        Json::Null => Some(Expr::Null),
        Json::Bool(b) => Some(Expr::Bool(*b)),
        Json::Number(n) => n.as_f64().map(Expr::Num),
        Json::String(s) => Some(Expr::Str(s.clone())),
        _ => None,
    }
}

impl Expr {
    /// Whether the filter takes the feature; `None`: can't say.
    pub fn takes(&self, f: &Subject) -> Option<bool> {
        match self.eval(f) {
            Some(Val::Bool(b)) => Some(b),
            _ => None,
        }
    }

    fn eval<'a>(&'a self, f: &Subject<'a>) -> Option<Val<'a>> {
        Some(match self {
            Expr::Maybe => return None,
            Expr::Null => Val::Null,
            Expr::Bool(b) => Val::Bool(*b),
            Expr::Num(n) => Val::Num(*n),
            Expr::Str(s) => Val::Str(s),
            Expr::Get(i) => f.attrs[*i].map_or(Val::Null, Val::from),
            Expr::Has(i) => Val::Bool(f.attrs[*i].is_some()),
            Expr::Zoom => Val::Num(f.zoom),
            Expr::GeometryType => match f.kind {
                1 => Val::Str("Point"),
                2 => Val::Str("LineString"),
                3 => Val::Str("Polygon"),
                _ => return None,
            },
            Expr::Not(e) => Val::Bool(!e.takes(f)?),
            Expr::All(list) => Val::Bool(decided(list, f, false)?),
            Expr::Any(list) => Val::Bool(decided(list, f, true)?),
            Expr::Equal(want, a, b) => Val::Bool((a.eval(f)? == b.eval(f)?) == *want),
            Expr::Compare(order, a, b) => {
                let o = match (a.eval(f)?, b.eval(f)?) {
                    (Val::Num(a), Val::Num(b)) => a.partial_cmp(&b)?,
                    // (texts compare by UTF-16 units there; none of our styles does that)
                    _ => return None,
                };
                Val::Bool(match order {
                    Order::Less => o.is_lt(),
                    Order::LessEqual => o.is_le(),
                    Order::Greater => o.is_gt(),
                    Order::GreaterEqual => o.is_ge(),
                })
            }
            Expr::In(e, items) => {
                let v = e.eval(f)?;
                Val::Bool(items.iter().any(|i| i.eval(f) == Some(v)))
            }
            Expr::Match(input, arms, other) => {
                let v = input.eval(f)?;
                let arm = arms.iter().find(|(labels, _)| labels.iter().any(|l| l.eval(f) == Some(v)));
                return arm.map_or(&**other, |(_, e)| e).eval(f);
            }
            Expr::Case(arms, other) => {
                for (test, e) in arms {
                    if test.takes(f)? {
                        return e.eval(f);
                    }
                }
                return other.eval(f);
            }
            Expr::Coalesce(list) => {
                for e in list {
                    let v = e.eval(f)?;
                    if v != Val::Null {
                        return Some(v);
                    }
                }
                Val::Null
            }
            Expr::ToNumber(list) => {
                for e in list {
                    match e.eval(f)? {
                        Val::Num(n) => return Some(Val::Num(n)),
                        Val::Null => return Some(Val::Num(0.0)),
                        Val::Bool(b) => return Some(Val::Num(f64::from(b))),
                        Val::Str(s) => {
                            // plain decimals; JavaScript reads more ("0x10", " 5 ", "")
                            let digit = |c: char| c == '.' || c == '-' || c.is_ascii_digit();
                            let word = |c: char| c == '_' || c.is_ascii_alphabetic();
                            if !s.is_empty() && s != "Infinity" && s.chars().all(word) {
                                continue;
                            }
                            if s.is_empty() || !s.chars().all(digit) {
                                return None;
                            }
                            return s.parse().ok().map(Val::Num);
                        }
                    }
                }
                return None;
            }
        })
    }
}

/// `any` (or, with `stop` false, `all`): decided by the first one that says `stop`, open if
/// none does and one can't say.
fn decided(list: &[Expr], f: &Subject, stop: bool) -> Option<bool> {
    let mut open = false;
    for e in list {
        match e.takes(f) {
            Some(b) if b == stop => return Some(stop),
            Some(_) => {}
            None => open = true,
        }
    }
    if open { None } else { Some(!stop) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ask(filter: Json, attrs: &[(&str, Value<'static>)], kind: u64, zoom: f64) -> Option<bool> {
        let mut names: Vec<String> = Vec::new();
        let e = parse(&filter, &mut |n| {
            names.iter().position(|k| k == n).unwrap_or_else(|| {
                names.push(n.into());
                names.len() - 1
            })
        })
        .unwrap();
        let attrs: Vec<_> =
            names.iter().map(|n| attrs.iter().find(|(k, _)| k == n).map(|(_, v)| *v)).collect();
        e.takes(&Subject { zoom, kind, attrs: &attrs })
    }

    #[test]
    fn answers_as_maplibre_does() {
        let cafe = [("kind", Value::Str("cafe")), ("rank", Value::Num(3.0))];
        let yes = |f: Json| assert_eq!(ask(f.clone(), &cafe, 1, 14.0), Some(true), "{f}");
        let no = |f: Json| assert_eq!(ask(f.clone(), &cafe, 1, 14.0), Some(false), "{f}");
        yes(json!(["==", ["get", "kind"], "cafe"]));
        no(json!(["==", ["get", "rank"], "3"]));
        yes(json!(["==", ["get", "missing"], null]));
        yes(json!(["in", ["get", "kind"], ["literal", ["bar", "cafe"]]]));
        no(json!(["in", ["get", "missing"], ["literal", ["bar"]]]));
        yes(json!(["match", ["get", "kind"], ["bar", "cafe"], true, false]));
        yes(json!([">=", ["zoom"], ["case", ["has", "name"], 13, 14]]));
        no(json!([">=", ["zoom"], ["match", ["get", "kind"], "bar", 12, 99]]));
        yes(json!(["==", ["geometry-type"], "Point"]));
        yes(json!(["<=", ["coalesce", ["get", "missing"], ["get", "rank"]], 3]));
        no(json!(["any"]));
        yes(json!(["all"]));
        yes(json!(true));
    }

    #[test]
    fn turns_texts_into_numbers() {
        let level = |v| {
            let f = json!(["<=", ["to-number", ["coalesce", ["get", "l"], 99], 99], 2]);
            ask(f, &[("l", v)], 2, 5.0)
        };
        assert_eq!(level(Value::Str("2")), Some(true));
        assert_eq!(level(Value::Num(4.0)), Some(false));
        assert_eq!(level(Value::Str("state")), Some(false));
        assert_eq!(level(Value::Str("0x1")), None);
    }

    #[test]
    fn says_when_it_cannot_say() {
        let road = [("ref", Value::Str("A 3"))];
        let ask = |f| ask(f, &road, 2, 10.0);
        assert_eq!(ask(json!(["all", ["maybe"], ["has", "ref"]])), None);
        // what is no anyway stays no
        assert_eq!(ask(json!(["all", ["maybe"], ["has", "oneway"]])), Some(false));
        assert_eq!(ask(json!(["any", ["maybe"], ["has", "ref"]])), Some(true));
        assert_eq!(ask(json!(["!", ["maybe"]])), None);
        assert_eq!(ask(json!([">", ["length", ["get", "ref"]], 2])), None);
        assert_eq!(ask(json!(["<", ["get", "ref"], 2])), None);
    }
}
