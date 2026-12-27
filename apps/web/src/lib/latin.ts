/**
 * Names in Greek, Cyrillic, Georgian and Armenian letters for people who don't read them: with the
 * Latin spelling beside them on the screen, and only that for the voice, which would skip or spell
 * them. No language of the app is written in these letters; one that is keeps its own names alone.
 *
 * The spellings are the ones on the countries' road signs, as in the search (`translit.rs`): ELOT
 * 743 (Greek), the national systems of Bulgaria, North Macedonia, Georgia and Armenia, and Serbian
 * Latin, here with its diacritics. OSM's own Latin names wouldn't do: few streets of Athens and
 * Belgrade have one.
 */

const LETTERS = "\\u0370-\\u03ff\\u0400-\\u052f\\u0531-\\u0587\\u10d0-\\u10f0";
const FOREIGN = `[${LETTERS}]`;
/** These, Latin ones and digits: "Блок 4" isn't in "Блок 45". (`\p{L}` takes 0.2 ms to compile, too much for each instruction's names.) */
const LETTER = `[0-9a-zA-Z\\u00c0-\\u024f${LETTERS}]`;
export const foreign = new RegExp(FOREIGN);
/** More than the letters of a road number ("ΕΟ56", "Мо"). */
const foreignWord = new RegExp(`${FOREIGN}{3}`);

const table = (letters: string, latin: string) => {
  const spellings = latin.split(" ");
  return Object.fromEntries([...letters].map((c, i) => [c, spellings[i] as string]));
};

const CYRILLIC: Record<string, string> = {
  ...table(
    "абвгґдеэёєжзиіїйыклмнопрстуўфхцчшщюяђјљњћџѓќѕ",
    "a b v g g d e e e ie zh z i i i y y k l m n o p r s t u u f kh ts ch sh shch yu ya đ j lj nj ć dž gj kj dz",
  ),
  ъ: "",
  ь: "",
};
const SERBIAN = table("жчцшх", "ž č c š h");
const COUNTRIES: Record<string, Record<string, string> | undefined> = {
  bg: table("хщъь", "h sht a y"),
  mk: table("хцџ", "h c dzh"),
  rs: SERBIAN,
  me: SERBIAN,
  ba: SERBIAN,
  xk: SERBIAN,
  hr: SERBIAN,
};
const GEORGIAN = table(
  "აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ",
  "a b g d e v z t i k l m n o p zh r s t u p k gh q sh ch ts dz ts ch kh j h",
);
const ARMENIAN = table(
  "աբգդեզէըթժիլխծկհձղճմյնշոչպջռսվտրցւփքօֆև",
  "a b g d e z e y t zh i l kh ts k h dz gh ch m y n sh o ch p j r s v t r ts v p k o f ev",
);
const GREEK = table(
  "αβγδεζηιθκλμνξοωπρστυφχψ",
  "a v g d e z i i th k l m n x o o p r s t y f ch ps",
);
const DIPHTHONGS: Record<string, string | undefined> = {
  ου: "ou",
  γγ: "ng",
  γξ: "nx",
  γχ: "nch",
};

/** A Greek letter without its accent. */
const base = (c = "") => (c === "ς" ? "σ" : (c.normalize("NFD")[0] ?? ""));

/** The letters of a word from `i` on: their Latin letters and how many they are. */
function letters(
  w: string,
  i: number,
  country: Record<string, string>,
  afterDigit: boolean,
): [string, number] {
  const c = w[i] as string;
  const next = w[i + 1];
  if (c === "ո" && next === "ւ") return ["u", 2];
  // "Եղեգնաձոր" is Yeghegnadzor, "Ոսկեվազ" Voskevaz, but "Ով" has no v
  // (the letter of a house number starts no word: "3Ե" is "3e")
  if (i === 0 && !afterDigit) {
    if (c === "ե") return ["ye", 1];
    if (c === "և") return ["yev", 1];
    if (c === "ո" && next !== "վ") return ["vo", 1];
  }
  const greek = GREEK[base(c)];
  if (greek !== undefined) {
    // (a letter with a diaeresis is no part of a diphthong)
    if (next && !/[ϊΐϋΰ]/.test(c + next)) {
      const two = base(c) + base(next);
      // αυ, ευ, ηυ: "f" before a voiceless letter and at the end, else "v"
      if (/^[αεη]υ/.test(c + base(next)))
        return [greek + (/^[θκξπστφχψ]?$/.test(base(w[i + 2])) ? "f" : "v"), 2];
      const pair = two === "μπ" && (i === 0 || i + 2 === w.length) ? "b" : DIPHTHONGS[two];
      if (pair) return [pair, 2];
    }
    return [greek, 1];
  }
  return [country[c] ?? CYRILLIC[c] ?? GEORGIAN[c] ?? ARMENIAN[c] ?? c, 1];
}

/** `text` with its Greek, Cyrillic, Georgian and Armenian words in Latin letters, as `country` writes them. */
export function latin(text: string, country = ""): string {
  if (!foreign.test(text)) return text;
  const own = COUNTRIES[country] ?? (!country && /[ђјљњћџ]/i.test(text) ? SERBIAN : {});
  return text.normalize("NFC").replace(/\p{L}+/gu, (word, at: number, all: string) => {
    if (!foreign.test(word)) return word;
    // (Bulgarian law: "София" is Sofia)
    const low = country === "bg" ? word.toLowerCase().replace(/ия$/, "иа") : word.toLowerCase();
    let out = "";
    for (let i = 0; i < low.length; ) {
      const [l, n] = letters(low, i, own, /\d/.test(all[at - 1] ?? ""));
      out += l;
      i += n;
    }
    // (Georgian has no capitals: every word of a name gets one, but not the end of "1-ლი")
    const georgian = /^[\u10d0-\u10f0]/.test(word);
    if (!georgian && word.length > 1 && word === word.toUpperCase()) return out.toUpperCase();
    const capital = georgian ? !/\d-$/.test(all.slice(0, at)) : word[0] !== low[0];
    return capital ? out.charAt(0).toUpperCase() + out.slice(1) : out;
  });
}

/** To compare spellings: "NIŠ" is "nis", "Блок 45" isn't "Blok 70". */
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]/gu, "");

/** The Latin spelling a name brings itself: "Sofija" of "Софија / Sofija". */
function ownLatin(name: string, country?: string): string | undefined {
  if (!foreignWord.test(name) || !/[a-z\u00c0-\u017f]/i.test(name)) return;
  const words = name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}.'-]*/gu) ?? [];
  for (let i = 1; i < words.length; i++) {
    const halves = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const own = halves.find((h) => !foreign.test(h));
    if (own && halves.every((h) => plain(latin(h, country)) === plain(own))) return own;
  }
}

/** Another of the names that is this one in Latin letters: a sign with "Ниш" and "Niš". */
function twin(name: string, names: string[], country?: string): string | undefined {
  if (!foreignWord.test(name)) return;
  const spelled = plain(latin(name, country));
  return names.find((n) => !foreign.test(n) && plain(n) === spelled);
}

/**
 * "Ερμού (Ermou)". Road numbers and names that have a Latin spelling already, in them or among the
 * `names` shown with them, stay as they are.
 */
export function bothScripts(name: string, country?: string, names: string[] = []): string {
  if (!foreignWord.test(name) || ownLatin(name, country) || twin(name, names, country)) return name;
  const spelled = latin(name, country);
  return name.includes("(") ? `${name} / ${spelled}` : `${name} (${spelled})`;
}

/** The names of a road or on a sign, one that is there in both scripts once: "Ниш (Niš)". */
export function listInBothScripts(names: string[], country?: string): string[] {
  // (where the first of the two is: some views show only the start of the list)
  const local = (n: string) => names.find((o) => twin(o, [n], country)) ?? n;
  return [...new Set(names.map((n) => bothScripts(local(n), country)))];
}

/** Words in these letters, "бул. Княгиня Мария Луиза", and what stands behind them: "Ниш", "/NIŠ". (A number's ending is one: "1η Κοινότητα".) */
const words = new RegExp(
  `((?:[0-9]+-?)?${FOREIGN}+(?:(?:\\.? |-)${FOREIGN}+)*)(?=((?:, | ?/ ?)[^,/.;]+)?)`,
  "g",
);

/**
 * Which of the names stand in `text`, and where. The longest first: "Αθήνα - Πάτρα" and "Αθήνα" may
 * both be names of the road, but one that is part of the other there is no name of its own. The router
 * doesn't list every name it uses: the others are known by their letters ("Ниш/NIŠ" is one then).
 */
function namesIn(text: string, names: string[], country?: string): { name: string; at: number }[] {
  const others = [...text.matchAll(words)].flatMap(([, word = "", behind = ""]) => {
    // (without the number too: that of "Е79-София" is the road's)
    const either = [word, word.replace(/^[0-9]+-?/, "")];
    const pair = either.map((n) => n + behind).find((n) => ownLatin(n, country));
    return pair ? [pair] : either;
  });
  const found = [...new Set([...names, ...others])]
    .filter((n) => n && text.includes(n))
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  if (!found.length) return [];
  const pattern = new RegExp(`(^|(?!${LETTER}).)(${found.join("|")})(?!${LETTER})`, "gu");
  return [...text.matchAll(pattern)].map(({ index, 1: before = "", 2: name = "" }) => ({
    name,
    at: index + before.length,
  }));
}

/** Valhalla's instruction with `bothScripts` for each of the names in it. */
export function namesInBothScripts(text: string, names: string[], country?: string): string {
  if (!foreign.test(text)) return text;
  const found = namesIn(text, names, country);
  const shown = found.map(({ name }) => name);
  let out = "";
  let end = 0;
  for (const { name, at } of found) {
    out += text.slice(end, at) + bothScripts(name, country, shown);
    end = at + name.length;
  }
  return out + text.slice(end);
}

/** What the voice says for it: Latin letters only, and a name in both scripts once. */
export function spokenNames(text: string, names: string[], country?: string): string {
  if (!foreign.test(text)) return text;
  const parts: string[] = [];
  let end = 0;
  let last = "";
  for (const { name, at } of namesIn(text, names, country)) {
    const between = text.slice(end, at);
    // "Ниш/Niš", "Niš, Ниш"
    const once = /^(, | ?\/ ?)$/.test(between)
      ? (twin(last, [name], country) ?? twin(name, [last], country))
      : undefined;
    if (once) parts[parts.length - 1] = once;
    else parts.push(between, ownLatin(name, country) ?? name);
    end = at + name.length;
    last = name;
  }
  return latin(parts.join("") + text.slice(end), country);
}
