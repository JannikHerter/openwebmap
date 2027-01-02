/**
 * Whether the road a closure was matched to can be the one its publisher names. The lines lie on
 * the right road nearly always, but some are drawn over a side street: with a small error in the
 * line, or because the publisher closes it too without saying so. A street wrongly closed is worse
 * than a closure missed, so a name that contradicts keeps the closure from the router.
 */
export interface NamedRoad {
  /** The road's number, "L30". Another number contradicts, whatever the names say. */
  number?: string;
  /** Without the number, but known: its letter ("S" for Saxony's Staatsstraßen). */
  letter?: string;
  /** The text that names the street or streets, if it does. */
  text?: string;
}

/** "L 30" → "L30", "D 735E1" → "D735"; undefined for a street's name and a European route. */
function numberOf(name: string): string | undefined {
  const m = /^(?!E ?\d)(\p{Lu}{1,3})[ -]?0*(\d{1,5})\w*$/u.exec(name.trim());
  return m ? `${m[1]}${m[2]}` : undefined;
}

/** "Verlängerte Martin-Niemöller-Str." → ["martin", "niemoeller", "str"] */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/str(asse|\.)/g, "str ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !/^(verlaengerte|alte)[rs]?$/.test(w));
}

/** One letter more, less or another. */
function oneTypo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (s: string, skip: number) => s.slice(i + skip);
  return rest(a, 1) === rest(b, 1) || rest(a, 1) === rest(b, 0) || rest(a, 0) === rest(b, 1);
}

const SUFFIX = /(str|weg|platz|allee|gasse|ring|damm|ufer)$/;

/**
 * Whether a street's name stands in the text. However it is put together ("Bahnhof-Straße",
 * "Töpfer Weg"); or word by word with one typo and initials ("E.-Thälmann-Str."), of which none
 * alone makes a name.
 */
function named(name: readonly string[], text: readonly string[]): boolean {
  const whole = name.join("");
  if (!whole || whole === "str") return false;
  for (let at = 0; at < text.length; at++) {
    let joined = "";
    for (let i = at; i < text.length && joined.length < whole.length; i++) joined += text[i];
    if (joined === whole) return true;

    let typos = 0;
    let solid = false;
    const same = name.every((word, i) => {
      const other = text[at + i] ?? "";
      if (other.length === 1 && word.startsWith(other)) return true;
      const typo =
        word !== other &&
        word.replace(SUFFIX, "").length >= 6 &&
        oneTypo(word, other) &&
        ++typos === 1;
      if (word !== "str") solid ||= word === other || typo;
      return word === other || typo;
    });
    if (same && solid) return true;
  }
  return false;
}

/** "B 96", "S 46", "E 55" in a text. */
const ROAD_NUMBERS = /\b(OD )?[ABEKLS] ?\d+[a-z]?\b/g;

/** "div. Straßen": any street may be one of them. */
const SEVERAL = /\b(div(\.|erse)|versch(\.|iedene)|mehrere|alle)\s*\p{L}*stra(ß|ss)en\b/iu;

/** `edges`: the names and numbers of each matched edge. */
export function contradicts(road: NamedRoad, edges: ReadonlyArray<readonly string[]>): boolean {
  const all = [...new Set(edges.flat())];
  const numbers = new Set(all.flatMap((name) => numberOf(name) ?? []));
  const wanted = road.number && numberOf(road.number);
  if (wanted && numbers.has(wanted)) return false;
  if (wanted && numbers.size) return true;
  if (road.letter && [...numbers].some((n) => n.replace(/\d+/, "") === road.letter)) return false;
  const streets = all.filter((name) => !numberOf(name) && !/^E ?\d+$/.test(name));
  const text = SEVERAL.test(road.text ?? "")
    ? []
    : words((road.text ?? "").replace(ROAD_NUMBERS, ""));
  if (!text.length || !streets.length) return false;
  return !streets.some((name) => named(words(name), text));
}
