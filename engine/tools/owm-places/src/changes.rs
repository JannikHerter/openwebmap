//! What an update changed: which places have other records than before.

use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hasher};
use std::io;

use serde_json::{Value, json};

/// The records of each place as one number, in the order of the ids.
#[derive(Default)]
pub struct Sums(BTreeMap<String, u64>);

impl Sums {
    pub fn add(&mut self, record: &Value) -> io::Result<()> {
        let id = record["id"].as_str().ok_or_else(|| io::Error::other("a record without id"))?;
        let mut hash = DefaultHasher::new();
        // (a place can have several records: the order counts too)
        hash.write_u64(self.0.get(id).copied().unwrap_or(0));
        hash.write(record.to_string().as_bytes());
        self.0.insert(id.into(), hash.finish());
        Ok(())
    }

    /// One line for each place that isn't as before.
    pub fn since(&self, before: &Sums) -> Vec<Value> {
        let mut all: BTreeMap<&str, &str> = BTreeMap::new();
        for (id, sum) in &self.0 {
            match before.0.get(id) {
                None => drop(all.insert(id, "added")),
                Some(old) if old != sum => drop(all.insert(id, "changed")),
                Some(_) => {}
            }
        }
        all.extend(before.0.keys().filter(|id| !self.0.contains_key(*id)).map(|id| (&**id, "removed")));
        all.into_iter().map(|(id, what)| json!({"id": id, "is": what})).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sums(all: &[(&str, &str)]) -> Sums {
        let mut sums = Sums::default();
        all.iter().for_each(|(id, number)| sums.add(&json!({"id": id, "housenumber": number})).unwrap());
        sums
    }

    #[test]
    fn only_what_differs_is_listed() {
        let before = sums(&[("N1", "1"), ("N2", "1"), ("N2", "2"), ("N3", "1")]);
        let after = sums(&[("N1", "1"), ("N2", "1"), ("N2", "3"), ("N4", "1")]);
        let expected = [("N2", "changed"), ("N3", "removed"), ("N4", "added")];
        assert_eq!(after.since(&before), expected.map(|(id, is)| json!({"id": id, "is": is})));
        assert_eq!(after.since(&after), Vec::<Value>::new());
    }
}
