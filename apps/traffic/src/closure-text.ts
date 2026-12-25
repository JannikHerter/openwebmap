/**
 * What the free text of a German road authority's "Vollsperrung" record says about how closed the
 * road is. The category alone is not enough: a record keeps it while only a footpath is closed,
 * after the closed phase is over, or for a crane that comes on some days. A road wrongly closed is
 * worse than a closure missed, so anything of the kind counts against closing.
 *
 * "hard": nothing speaks against it. "soft": through traffic can't pass, or probably can't, but
 * some traffic may, or the closed part moves along the site. "none": the road is, or may be, open.
 */
export type Closing = "hard" | "soft" | "none";

/** The road can be driven on, or one direction of it. */
const OPEN =
  /\bbefahrbar\b|\bAmpel|Lichtsignal|halbseitig|wechselseitig|einspurig|\b(Zufahrt|Durchfahrt|Richtung)\b[^.!]*\bfrei\b(?! für)|Teilfreigabe|(provisorische|örtliche) Umfahrung|Behelfsfahrbahn|\bunberührt\b/i;

/** Not all the time, or not yet, or not any more. */
const AT_TIMES =
  /temporär|zeitweise|zeitweilig|kurzzeitig|kurzfristig|stundenweise|tageweise|(nach|bei) Bedarf|\bjeweils\b|\bnachts\b|tagsüber|täglich|werktags|Stunden\b|\(\d+ Tage?\)|\d{1,2}(:\d{2})?( Uhr)? ?(-|–|bis|und) ?\d{1,2}(:\d{2})? Uhr|Winterpause|\bim Anschluss\b|anschließend|\bKran(einsatz|stellung)?\b|Betonpumpe|Anlieferung/i;

/** Something beside the road, or no public road. */
const NOT_THE_ROAD =
  /Vollsperrung (des|der) (Rad|Geh|Fuß|Park|Stadtpark|Privat)|(Rad|Geh|Fuß)weg|Privatstraße|Parkplatz|Parkfläche/i;

/** … unless it names the road as well. */
const THE_ROAD =
  /(sperrung|sperrt)[^.]{0,12} (der|von) (Fahrbahn|Straße)|Fahrbahn\b|Straßenausbau/i;

/** The closed part moves, or is one of several. */
const IN_PARTS =
  /Wanderbaustelle|abschnitt(s)?weise|Abschnitten\b|in \d+ (Bauabschnitten|Bauphasen)|mehreren (Bauabschnitten|Bauphasen)|verschied\w* Bauabschnitte/i;

/** Residents and the like may pass, or a building site needs the space. */
const LOCAL =
  /(Anlieger|Anwohner|Verkehr)[^.!]{0,20} frei\b|Baustelleneinrichtung|Baustellenreinrichtung|Sondernutzung|\bBE-Fläche|Baustellen(zufahrt|ausfahrt)/i;

/** `signedDetour`: over other classified roads, so the road itself is what is closed. */
export function closingOf(text: string, signedDetour = false): Closing {
  if (OPEN.test(text) || AT_TIMES.test(text)) return "none";
  if (NOT_THE_ROAD.test(text) && !THE_ROAD.test(text) && !signedDetour) return "none";
  if (/Privatstraße/i.test(text)) return "none";
  return IN_PARTS.test(text) || LOCAL.test(text) ? "soft" : "hard";
}
