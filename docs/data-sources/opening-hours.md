# Opening hours

From OpenStreetMap's [`opening_hours`](https://wiki.openstreetmap.org/wiki/Key:opening_hours) tag,
on the clock of the place ([time zones](time-zones.md)).

- **Web**: simple values are read by `place/simpleHours.ts`, everything else (holidays, nights,
  seasons, comments …) by the [`opening_hours`](https://github.com/opening-hours/opening_hours.js)
  library, which is loaded only when a place needs it, and `place/nights.ts`.
- **Android**: `core/text/SimpleHours.kt`, a port of the simple reader with nights and seasons.
  Other values are shown as they are written.

## Nights past midnight

`Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00`: is the bar open on Friday at 00:30? **We say yes. The
specification says no**, and so does the library: a rule after a `;` replaces its whole calendar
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
- Without an end (`20:00+`) the web app says "unknown" for as long as the library guesses.
