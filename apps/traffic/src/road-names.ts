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

/** Whether a street's name stands in the text, with one typo or initials ("E.-Thälmann-Str."). */
function named(name: readonly string[], text: readonly string[]): boolean {
  if (!name.length) return false;
  for (let at = 0; at + name.length <= text.length; at++) {
    let typos = 0;
    const same = name.every((word, i) => {
      const other = text[at + i] as string;
      if (word === other || (other.length === 1 && word.startsWith(other))) return true;
      return word.length >= 6 && oneTypo(word, other) && ++typos === 1;
    });
    if (same) return true;
  }
  return false;
}

/** `edges`: the names and numbers of each matched edge. */
export function contradicts(road: NamedRoad, edges: ReadonlyArray<readonly string[]>): boolean {
  const all = [...new Set(edges.flat())];
  const numbers = new Set(all.flatMap((name) => numberOf(name) ?? []));
  const wanted = road.number && numberOf(road.number);
  if (wanted && numbers.has(wanted)) return false;
  if (wanted && numbers.size) return true;
  if (road.letter && [...numbers].some((n) => n.replace(/\d+/, "") === road.letter)) return false;
  const streets = all.filter((name) => !numberOf(name));
  const text = words(road.text ?? "");
  if (!text.length || !streets.length) return false;
  return !streets.some((name) => named(words(name), text));
}
