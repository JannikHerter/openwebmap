# Opening hours

From OpenStreetMap's [`opening_hours`](https://wiki.openstreetmap.org/wiki/Key:opening_hours) tag,
on the clock of the place ([time zones](time-zones.md)).

Both apps read it with the same Rust code, `engine/crates/owm-core/src/hours`
([shared logic](../development.md#shared-logic-engine), [ADR 0025](../decisions/0025-shared-logic-in-rust.md)).
A value it can't read is shown as it is written. The tests compare it with the
[`opening_hours`](https://github.com/opening-hours/opening_hours.js) library
(`apps/web/src/place/openingHours.library.test.ts`).

## Nights past midnight

`Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00`: is the bar open on Friday at 00:30? **We say yes. The
specification says no**, and so does the `opening_hours` library: a rule after a `;` replaces its whole calendar
day, also the hours left from the evening before. The
[specification](https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification) itself says
of `Sa 16:00-03:00; Su 16:00-23:00` that closing early on Sunday "was probably not intended", and
asks mappers to write a comma instead. Many don't: in the search data of December 2026, about
half of the values with a night and a rule after it lost or gained one that way (787 of 1,527 in
Switzerland, 625 of 1,220 in Austria, 387 of 866 in Belgium).

So in both apps a night belongs to the day it begins on:

- A rule replaces the hours that **begin** on its days. Thursday's night lasts until one.
- `Mo-Su 18:00-02:00; Tu off` closes for Tuesday's night: Monday's still lasts until two, and
  nobody is there on Wednesday at one. The same for `PH off`.
- Hours that name the time after midnight keep their meaning: `Fr 00:00-02:00 off` does end
  Thursday's night at midnight.
- Closed late in the evening (`Fr 22:00-24:00 off`) is closed after midnight too.
- Without an end (`20:00+`) both apps say "unknown" after midnight, except where the new day has
  hours of its own.
