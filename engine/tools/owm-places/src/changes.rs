//! What an update changed: which objects have other records than before.

use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hasher};

use serde_json::{Value, json};

use crate::dump;

/// The records of each object as one number, in the order of the ids.
#[derive(Default)]
pub struct Sums(BTreeMap<String, u64>);

impl Sums {
    pub fn add(&mut self, line: &Value) {
        for record in dump::records(line) {
            let mut hash = DefaultHasher::new();
            let sum = self.0.entry(dump::id(record)).or_default();
            // (an object can have several records: the order counts too)
            hash.write_u64(*sum);
            hash.write(record.to_string().as_bytes());
            *sum = hash.finish();
        }
    }

    /// One line for each object that isn't as before.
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

    fn sums(all: &[(i64, &str)]) -> Sums {
        let mut sums = Sums::default();
        for (id, number) in all {
            let one = json!({"object_type": "N", "object_id": id, "housenumber": number});
            sums.add(&json!({"type": "Place", "content": [one]}));
        }
        sums
    }

    #[test]
    fn only_what_differs_is_listed() {
        let before = sums(&[(1, "1"), (2, "1"), (2, "2"), (3, "1")]);
        let after = sums(&[(1, "1"), (2, "1"), (2, "3"), (4, "1")]);
        let expected = [("N2", "changed"), ("N3", "removed"), ("N4", "added")];
        assert_eq!(after.since(&before), expected.map(|(id, is)| json!({"id": id, "is": is})));
        assert_eq!(after.since(&after), Vec::<Value>::new());
    }
}
