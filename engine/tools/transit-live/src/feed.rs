//! GTFS-Realtime's trip updates out of protobuf: only the fields used here.

#[derive(Clone, Copy)]
enum Value<'a> {
    Int(u64),
    Bytes(&'a [u8]),
}

struct Fields<'a>(&'a [u8]);

impl Fields<'_> {
    fn varint(&mut self) -> Option<u64> {
        let mut v = 0;
        for shift in (0..64).step_by(7) {
            let (b, rest) = self.0.split_first()?;
            self.0 = rest;
            v |= ((b & 127) as u64) << shift;
            if b & 128 == 0 {
                return Some(v);
            }
        }
        None
    }
}

impl<'a> Iterator for Fields<'a> {
    type Item = (u64, Value<'a>);

    /// Ends at damage.
    fn next(&mut self) -> Option<Self::Item> {
        let key = self.varint()?;
        let len = match key & 7 {
            0 => return Some((key >> 3, Value::Int(self.varint()?))),
            1 => 8,
            2 => self.varint()? as usize,
            5 => 4,
            _ => return None,
        };
        let (bytes, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some((key >> 3, Value::Bytes(bytes)))
    }
}

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

/// Seconds late and/or the time in seconds since 1970.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Event {
    pub delay: Option<i32>,
    pub time: Option<i64>,
}

fn event(b: &[u8]) -> Event {
    let mut out = Event::default();
    for f in Fields(b) {
        match f {
            (1, Value::Int(v)) => out.delay = Some(v as i64 as i32),
            (2, Value::Int(v)) => out.time = Some(v as i64).filter(|t| *t > 0),
            _ => {}
        }
    }
    out
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum At {
    #[default]
    Planned,
    Skipped,
    /// no news from here on
    Silent,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct StopUpdate {
    pub sequence: Option<u32>,
    pub stop: String,
    pub arrival: Event,
    pub departure: Event,
    pub at: At,
    /// it stops there instead
    pub instead: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum State {
    #[default]
    Runs,
    Added,
    Cancelled,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TripUpdate {
    pub trip: String,
    pub route: String,
    /// `HH:MM:SS`, YYYYMMDD
    pub start_time: String,
    pub start_date: String,
    pub state: State,
    pub stops: Vec<StopUpdate>,
}

/// When the message is from (seconds since 1970), and its trips.
pub fn read(bytes: &[u8]) -> (u64, Vec<TripUpdate>) {
    let (mut made, mut out) = (0, Vec::new());
    for f in Fields(bytes) {
        match f {
            (1, Value::Bytes(header)) => {
                for f in Fields(header) {
                    if let (3, Value::Int(t)) = f {
                        made = t;
                    }
                }
            }
            (2, Value::Bytes(entity)) => {
                for f in Fields(entity) {
                    if let (3, Value::Bytes(update)) = f {
                        out.push(trip_update(update));
                    }
                }
            }
            _ => {}
        }
    }
    (made, out)
}

fn trip_update(b: &[u8]) -> TripUpdate {
    let mut out = TripUpdate::default();
    for f in Fields(b) {
        match f {
            (1, Value::Bytes(trip)) => {
                for f in Fields(trip) {
                    match f {
                        (1, Value::Bytes(t)) => out.trip = text(t),
                        (2, Value::Bytes(t)) => out.start_time = text(t),
                        (3, Value::Bytes(t)) => out.start_date = text(t),
                        (4, Value::Int(s)) => {
                            out.state = match s {
                                // added, unscheduled, new
                                1 | 2 | 8 => State::Added,
                                // cancelled, deleted
                                3 | 7 => State::Cancelled,
                                _ => State::Runs,
                            }
                        }
                        (5, Value::Bytes(t)) => out.route = text(t),
                        _ => {}
                    }
                }
            }
            (2, Value::Bytes(stop)) => {
                let mut s = StopUpdate::default();
                for f in Fields(stop) {
                    match f {
                        (1, Value::Int(v)) => s.sequence = Some(v as u32),
                        (2, Value::Bytes(e)) => s.arrival = event(e),
                        (3, Value::Bytes(e)) => s.departure = event(e),
                        (4, Value::Bytes(t)) => s.stop = text(t),
                        (5, Value::Int(1)) => s.at = At::Skipped,
                        (5, Value::Int(2)) => s.at = At::Silent,
                        (6, Value::Bytes(more)) => {
                            for f in Fields(more) {
                                if let (1, Value::Bytes(t)) = f {
                                    s.instead = text(t);
                                }
                            }
                        }
                        _ => {}
                    }
                }
                out.stops.push(s);
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn put(out: &mut Vec<u8>, field: u64, bytes: &[u8]) {
        owm_store::put_varint(out, field << 3 | 2);
        owm_store::put_varint(out, bytes.len() as u64);
        out.extend_from_slice(bytes);
    }

    fn int(out: &mut Vec<u8>, field: u64, v: i64) {
        owm_store::put_varint(out, field << 3);
        owm_store::put_varint(out, v as u64);
    }

    #[test]
    fn a_message_is_read_and_damage_only_ends_it() {
        let (mut late, mut stop, mut trip, mut update) = (vec![], vec![], vec![], vec![]);
        int(&mut late, 1, -90);
        int(&mut stop, 1, 7);
        put(&mut stop, 3, &late);
        put(&mut stop, 4, b"quay");
        put(&mut trip, 1, b"t1");
        put(&mut trip, 3, b"20261224");
        put(&mut update, 1, &trip);
        put(&mut update, 2, &stop);
        let (mut header, mut entity, mut message) = (vec![], vec![], vec![]);
        int(&mut header, 3, 1000);
        put(&mut entity, 3, &update);
        put(&mut message, 1, &header);
        put(&mut message, 2, &entity);
        let expected = TripUpdate {
            trip: "t1".into(),
            start_date: "20261224".into(),
            stops: vec![StopUpdate {
                sequence: Some(7),
                stop: "quay".into(),
                departure: Event { delay: Some(-90), time: None },
                ..Default::default()
            }],
            ..Default::default()
        };
        assert_eq!(read(&message), (1000, vec![expected]));
        (0..message.len()).for_each(|i| drop(read(&message[..i])));
    }
}
