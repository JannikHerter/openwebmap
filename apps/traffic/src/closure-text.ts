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

/** Longer texts are cut before they are read, and never close a road. (The longest had 906.) */
export const MAX_TEXT = 2000;

/** The road can be driven on, or one direction of it. */
const OPEN = new RegExp(
  [
    /\bbefahrbar\b|\bpassierbar\b|(?<!tr)ampel(n|\b|anlage|regel|schalt)|Lichtsignal/,
    /\b(ein(e[rsn]?)?|linke[rsn]?|rechte[rsn]?|mittlere[rsn]?) (Fahrstreifens?|(Fahr|Fahrbahn)?spur|Fahrbahn(seite|hälfte)?|Straßenseite)\b/,
    /spur(en)?\b[^.!]{0,20}\b(frei|offen|befahrbar)\b/,
    /einseitig[^.!,;]{0,20}sperr|sperr[^.!,;]{0,20}einseitig|\beine[rn]? Seite\b/,
    /(stadt|land|orts)(ein|aus)wärt|(?<!\bFRi?\b[\s\S]*)\bFRi?\b(?![\s\S]*\bFRi?\b)|\bFahrbahn (in )?Richtung\b/,
    /halbseitig|wechselseitig|einspurig|einstreifig|\bver?engt|\beingeengt|Einbahn(straße|regel)/,
    /\b(Durchfahrt|Richtung)\b[^.!]*\bfrei\b(?! für)/,
    // ("Zufahrt bis Baustelle frei" stands at a road that is closed)
    /\bZufahrt\b(?![^.!]*\bbis\b)[^.!]*\bfrei\b(?! für)/,
    /Durchfahrt\b[^.!]{0,20}\bmöglich|Teilfreigabe|(provisorische|örtliche) Umfahrung|Behelfsfahrbahn/,
    /\bunberührt\b|sperr[^.!]{0,30}\b(in|der|einer) (Fahrt)?richtung(sfahrbahn)?\b/,
    /\b(Fahrt)?richtung\b[^.!,]{0,40}\bgesperrt/,
  ]
    .map((r) => r.source)
    .join("|"),
  "i",
);

/** Closed to lorries only. */
const LORRIES =
  /sperr[^.!;,]{0,40}\bfür\b[^.!;,]{0,20}(Lkw|Lastkraft|Schwer(last)?verkehr)|(Lkw|Schwer(last)?verkehr)\b[^.!;,]{0,20}\bgesperrt|(?<![a-zäöüß])(über|ab) \d+([.,]\d+)? ?(t|to|Tonnen)\b/i;

/** Over: "aufgehoben", "seit dem 18.12.2026 wieder frei", "nicht mehr gesperrt". */
const OVER =
  /\bnicht mehr (voll )?gesperrt|\baufgehoben\b|\bbeendet\b|\bwieder\b[^.!]{0,30}(\bfrei|\boffen\b|geöffnet)|(?<![a-zäöüß-])Verkehr freigegeben|\b(Straße|Fahrbahn|Brücke) (ist |wurde )?freigegeben/i;

/** Not all the time, or not yet, or not any more. */
const AT_TIMES =
  /temporär|zeitweise|zeitweilig|kurzzeitig|kurzfristig|stundenweise|tageweise|(nach|bei) Bedarf|\bjeweils\b|\bnachts\b|nächtlich|\bNacht(sperr|arbeit)|\bin (der Nacht|den Nächten)\b|Wochenend|tagsüber|täglich|werktags|\b(Mon|Diens|Donners|Frei|Sams|Sonn|Feier)tag(s|en?)?\b|\bMittwochs?\b|\bSonnabends?\b|\bMo\.? ?(-|–|bis) ?(Do|Fr|Sa)\b|ferien\b|Stunden\b|\(\d+ Tage?\)|\d{1,2}(:\d{2})?( Uhr)? ?(-|–|bis|und) ?\d{1,2}(:\d{2})? Uhr|Winterpause|\bim Anschluss\b|anschließend|\bKran(einsatz|stellung)?\b|Betonpumpe|Anlieferung/i;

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
  if (text.length > MAX_TEXT)
    return closingOf(text.slice(0, MAX_TEXT), signedDetour) === "none" ? "none" : "soft";
  if ([OPEN, LORRIES, OVER, AT_TIMES].some((says) => says.test(text))) return "none";
  if (NOT_THE_ROAD.test(text) && !THE_ROAD.test(text) && !signedDetour) return "none";
  if (/Privatstraße/i.test(text)) return "none";
  return IN_PARTS.test(text) || LOCAL.test(text) ? "soft" : "hard";
}
