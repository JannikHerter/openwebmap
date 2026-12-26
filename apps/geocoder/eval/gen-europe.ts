/**
 * Query set for the countries beyond gen.ts's four: addresses, postcodes and names from the
 * Photon dumps, typed the way people of each country write them (`WRITTEN` below and the
 * address orders of owm-search's countries.json). Written for run.ts, one JSON query per line.
 *
 *   node apps/geocoder/eval/gen-europe.ts --dumps <dir> --files czech-republic,denmark,greece \
 *     --out data/geocoder-eval/europe.jsonl [--n 40] [--seed 42] [--jobs 3]
 *
 * --n: queries per country and variant. Deterministic for a seed and the same dumps, one pass
 * over each dump. The Latin spellings of Greek and Cyrillic streets are ICU's (`uconv`, the BGN
 * systems; Georgian and Armenian without the apostrophes, which nobody types), not the geocoder's
 * own (owm-search's translit.rs), so that the eval doesn't check it with itself; without `uconv`
 * they are left out.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import {
  type Category,
  hashUnit,
  mulberry32,
  normalizeName,
  offsetPoint,
  parseArgs,
  type Query,
} from "./common.ts";
import { type DumpPlace, numField, parseHead, streamLines, strField } from "./dump.ts";
import { expectedOf, TopK, typeableName } from "./gen.ts";

interface Rules {
  postcodes: string[];
  address?: string;
  omit?: string[];
  kinds?: string[];
  same?: string[];
  glued?: string[];
  two_numbers?: boolean;
}
const RULES = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../engine/crates/owm-search/src/countries.json"),
    "utf8",
  ),
) as Record<string, Rules>;

/** What people there add to an address: the street word OSM leaves out, a flat, the script. */
const WRITTEN: Record<
  string,
  { street?: string; flat?: string; icu?: string; languages?: string[] }
> = {
  al: { street: "Rr. {s}" },
  am: { icu: "Armenian-Latin/BGN", languages: ["en", "ru"] },
  at: { flat: "{n}/2/5" },
  ba: { street: "ul. {s}" },
  bg: { street: "ул. {s}", flat: "{n}, ет. 2, ап. 5", icu: "Bulgarian-Latin/BGN" },
  by: { street: "ул. {s}", icu: "Russian-Latin/BGN" },
  cy: { icu: "Greek-Latin/UNGEGN" },
  cz: { street: "ul. {s}" },
  dk: { flat: "{n}, 2. tv" },
  ee: { street: "{s} tn" },
  es: { flat: "{n}, 3º B" },
  gb: { flat: "Flat 3, {n}" },
  ge: { icu: "Georgian-Latin/BGN", languages: ["en", "ru"] },
  gr: { street: "Οδός {s}", icu: "Greek-Latin/UNGEGN" },
  hr: { street: "Ul. {s}" },
  hu: { flat: "{n}. 2/5" },
  it: { flat: "{n}, int. 4" },
  lt: { street: "{s} g.", flat: "{n}-12" },
  lv: { street: "{s} iela", flat: "{n}-12" },
  md: { flat: "{n}, ap. 5" },
  me: { street: "ul. {s}" },
  mk: { street: "ул. {s}", icu: "Macedonian-Latin/BGN" },
  no: { flat: "{n}, H0201" },
  pl: { street: "ul. {s}", flat: "{n} m. 5" },
  pt: { flat: "{n}, 1º Esq." },
  ro: { street: "Str. {s}", flat: "{n}, ap. 5" },
  rs: { street: "ul. {s}", flat: "{n}/3", icu: "Serbian-Latin/BGN" },
  si: { street: "ul. {s}" },
  sk: { street: "ul. {s}" },
  tr: { flat: "{n}/3" },
  ua: { street: "вул. {s}", flat: "{n}, кв. 5", icu: "Ukrainian-Latin/BGN" },
  xk: { street: "Rr. {s}" },
};

/** Greek, Cyrillic, Armenian, Georgian. */
const OTHER_SCRIPT = /[\u0370-\u058f\u10a0-\u10ff]/;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const street = (d: DumpPlace) => str(d.address?.street) ?? "";
const city = (d: DumpPlace) => str(d.address?.city) ?? "";
const hasDiacritics = (s: string) => !OTHER_SCRIPT.test(s) && normalizeName(s) !== s.toLowerCase();

/** Without its diacritics, as typed on a keyboard that lacks them. */
export function plainLatin(s: string): string {
  const letters: Record<string, string> = {
    ł: "l",
    Ł: "L",
    ø: "o",
    Ø: "O",
    đ: "d",
    Đ: "D",
    ı: "i",
    ß: "ss",
    æ: "ae",
    Æ: "Ae",
    ð: "d",
    þ: "th",
    Þ: "Th",
    ħ: "h",
    Ħ: "H",
  };
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\0-\x7f]/g, (c) => letters[c] ?? c);
}

/** "Boulevard Ney" → "Bd Ney": the first word that has an abbreviation, abbreviated. */
export function abbreviated(name: string, rules: Rules): string | undefined {
  const words = name.split(" ");
  for (const group of [...(rules.kinds ?? []), ...(rules.same ?? [])]) {
    const [full = "", ...others] = group.split(" ");
    // ("carrer" is no abbreviation of "calle")
    const short = others.filter((o) => o[0] === full[0] && o.length * 1.5 < full.length + 1);
    const i = words.findIndex((w) => plainLatin(w).toLowerCase() === full);
    if (i < 0 || !short[0] || words.length < 2) continue;
    words[i] = `${short[0]}.`;
    return words.join(" ");
  }
  return undefined;
}

/** "Avinguda Diagonal" → "Avenida Diagonal", as Spain's register writes it. */
export function otherLanguage(name: string, rules: Rules): string | undefined {
  const [first = "", ...rest] = name.split(" ");
  const word = plainLatin(first).toLowerCase();
  const group = rules.kinds?.find((g) => g.split(" ").includes(word))?.split(" ");
  if (!group?.[0] || !rest.length || group[0] === word || word.length < 4) return undefined;
  return [group[0], ...rest].join(" ");
}

/** "Vesterbrogade" → "Vesterbro gade". */
export function apart(name: string, rules: Rules): string | undefined {
  const plain = plainLatin(name).toLowerCase();
  if (plain.length !== name.length || name.includes(" ")) return undefined;
  for (const g of rules.glued ?? [])
    if (plain.endsWith(g) && plain.length >= g.length + 4)
      return `${name.slice(0, -g.length)} ${name.slice(-g.length)}`;
  return undefined;
}

/** An address in the country's order ("s n, z c"). */
export function inOrder(order: string, parts: Record<"s" | "n" | "z" | "c", string>): string {
  return order
    .replace(/[snzc]/g, (k) => parts[k as "s"])
    .replace(/\s+/g, " ")
    .replace(/(, )+/g, ", ")
    .replace(/^[, ]+|[, ]+$/g, "");
}

/** The address as OSM has it in a language that visitors or neighbours type there. */
function translated(d: DumpPlace, cc: string, language: string): string | undefined {
  if (!WRITTEN[cc]?.languages?.includes(language)) return undefined;
  const [s, c] = [str(d.address?.[`street:${language}`]), str(d.address?.[`city:${language}`])];
  return s && c ? `${s} ${d.housenumber}, ${c}` : undefined;
}

/** How an address is typed: its variants, each only where it applies. */
const ADDRESSES: Record<string, (d: DumpPlace, r: Rules, cc: string) => string | undefined> = {
  local: (d, r) => {
    const parts = { s: street(d), n: d.housenumber ?? "", z: d.postcode ?? "", c: city(d) };
    return parts.z && parts.c ? inOrder(r.address ?? "s n, z c", parts) : undefined;
  },
  pc_glued: (d, r) => {
    const z = (d.postcode ?? "").replace(/[\s-]/g, "");
    if (!z || z === d.postcode || !city(d)) return undefined;
    return inOrder(r.address ?? "s n, z c", {
      s: street(d),
      n: d.housenumber ?? "",
      z,
      c: city(d),
    });
  },
  street_hn: (d) => `${street(d)} ${d.housenumber}`,
  street_hn_city: (d) => (city(d) ? `${street(d)} ${d.housenumber} ${city(d)}` : undefined),
  no_diacritics: (d) =>
    hasDiacritics(street(d)) && city(d)
      ? plainLatin(`${street(d)} ${d.housenumber}, ${city(d)}`)
      : undefined,
  abbreviated: (d, r) => {
    const s = abbreviated(street(d), r);
    return s && city(d) ? `${s} ${d.housenumber}, ${city(d)}` : undefined;
  },
  other_language: (d, r) => {
    const s = otherLanguage(street(d), r);
    return s && city(d) ? `${s} ${d.housenumber}, ${city(d)}` : undefined;
  },
  written_apart: (d, r) => {
    const s = apart(street(d), r);
    return s && city(d) ? `${s} ${d.housenumber}, ${city(d)}` : undefined;
  },
  street_word: (d, r, cc) => {
    const w = WRITTEN[cc]?.street;
    if (!w || !city(d)) return undefined;
    const words = street(d).toLowerCase().split(" ").map(plainLatin);
    if ([...(r.omit ?? []), "tn", "g."].some((o) => words.includes(plainLatin(o))))
      return undefined;
    return `${w.replace("{s}", street(d))} ${d.housenumber}, ${city(d)}`;
  },
  with_flat: (d, r, cc) => {
    const w = WRITTEN[cc]?.flat;
    if (!w || !city(d) || !/^\d+$/.test(d.housenumber ?? "")) return undefined;
    const n = w.replace("{n}", d.housenumber ?? "");
    const order = r.address?.startsWith("n s") ? "n s, c" : "s n, c";
    return inOrder(order, { s: street(d), n, z: "", c: city(d) });
  },
  // Vinohradská 1234/12: only the number on the street sign
  one_of_two: (d, r) => {
    const second = /^\d+\/(\d+[a-z]?)$/i.exec(d.housenumber ?? "")?.[1];
    return r.two_numbers && second && city(d) ? `${street(d)} ${second}, ${city(d)}` : undefined;
  },
  // "რუსთაველის 5" for "რუსთაველის ქუჩა 5"
  no_street_word: (d, r, cc) => {
    const words = street(d).split(" ");
    const rest = words.filter((w) => !r.omit?.includes(w.toLowerCase()));
    if (!WRITTEN[cc]?.languages || rest.length === words.length || !rest.length || !city(d))
      return undefined;
    return `${rest.join(" ")} ${d.housenumber}, ${city(d)}`;
  },
  english: (d, _r, cc) => translated(d, cc, "en"),
  russian: (d, _r, cc) => translated(d, cc, "ru"),
  // filled in by main (ICU)
  latin_letters: (d, _r, cc) =>
    WRITTEN[cc]?.icu && OTHER_SCRIPT.test(street(d)) && city(d)
      ? `${street(d)} ${d.housenumber}, ${city(d)}`
      : undefined,
};

type Sampled = { variant: string; d: DumpPlace };

/** One pass over a dump: per country and variant the places with the highest random keys. */
async function sample(file: string, seed: number, n: number) {
  const pools = new Map<string, TopK<Sampled>>();
  const offer = (cc: string, variant: string, line: number, make: () => DumpPlace | undefined) => {
    const id = `${cc}/${variant}`;
    let pool = pools.get(id);
    if (!pool) {
      pool = new TopK(n);
      pools.set(id, pool);
    }
    const key = hashUnit(seed, [...id].reduce((h, c) => h * 31 + c.charCodeAt(0), 7) | 0, line);
    if (key <= pool.threshold()) return;
    const d = make();
    if (d) pool.push(key, { variant, d });
  };
  await streamLines(file, (line) => {
    const pre = line.pre;
    const house = pre.includes('"housenumber":"');
    const postcode = pre.includes('"osm_value":"postcode"');
    if (!house && !pre.includes('"name":{')) return;
    const cc = strField(line.tail, "country_code")?.toLowerCase() ?? "";
    const rules = RULES[cc];
    if (!rules) return;
    let parsed: DumpPlace | null | undefined;
    const place = () => {
      if (parsed === undefined) parsed = parseHead(line.head()) ?? null;
      return parsed?.centroid ? parsed : undefined;
    };
    if (house)
      for (const [variant, q] of Object.entries(ADDRESSES))
        offer(cc, variant, line.lineNo, () => {
          const d = place();
          const ok = d && street(d) && /^\d+[\d/ a-z-]*$/i.test(d.housenumber ?? "");
          return ok && q(d, rules, cc) ? d : undefined;
        });
    else if (postcode)
      for (const variant of ["pc", "pc_city", "pc_glued"])
        offer(cc, variant, line.lineNo, () => {
          const d = place();
          const name = d?.name?.name ?? "";
          if (!d || (variant === "pc_city" && !city(d))) return undefined;
          return variant === "pc_glued" && !/[\s-]/.test(name) ? undefined : d;
        });
    else {
      const named = () => {
        const d = place();
        return d && typeableName(d.name?.name) ? d : undefined;
      };
      offer(cc, "name", line.lineNo, named);
      const importance = numField(pre, "importance") ?? 0;
      const settlement = /"address_type":"(city|state|country)"/.test(pre);
      if (importance > 0.35 && (settlement || pre.includes('"osm_key":"tourism"')))
        offer(cc, "known", line.lineNo, named);
    }
  });
  return [...pools].map(([id, p]) => [id, p.sorted()] as const);
}

/** Languages people of Europe look up a foreign town in (the EU's, Turkish, Ukrainian …). */
const LANGUAGES =
  "bg ca cs da de el en es et eu fi fr ga hr hu is it lt lv mk nb nl no pl pt ro ru sk sl sq sr sv tr uk".split(
    " ",
  );

function icu(transform: string, lines: string[]): string[] | undefined {
  try {
    const out = execFileSync("uconv", ["-x", `${transform}; Latin-ASCII`], {
      input: lines.join("\n"),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    });
    // (nobody types these apostrophes, and behind one ICU takes a letter for a word's first)
    const plain = /Georgian|Armenian/.test(transform)
      ? out.replace(/'vo/g, "'o").replace(/['`]/g, "")
      : out;
    return plain.split("\n");
  } catch {
    return undefined;
  }
}

function toQueries(id: string, list: readonly Sampled[], seed: number, n: number): Query[] {
  const [cc = "", variant = ""] = id.split("/");
  const rules = RULES[cc] as Rules;
  const rng = mulberry32(seed ^ [...id].reduce((h, c) => h * 33 + c.charCodeAt(0), 5));
  const out: Query[] = [];
  const add = (
    category: Category,
    v: string,
    q: string,
    d: DumpPlace,
    km: number,
    zoom: number,
  ) => {
    const [lon, lat] = offsetPoint(
      d.centroid[0],
      d.centroid[1],
      rng() * km * 1000,
      rng() * 2 * Math.PI,
    );
    const query: Query = {
      id: `${cc}-${variant}-${v}-${out.length + 1}`,
      category,
      country: cc,
      variant: v,
      path: "/api",
      params: {
        q,
        limit: "8",
        lang: "default",
        lon: lon.toFixed(5),
        lat: lat.toFixed(5),
        zoom: String(zoom),
        location_bias_scale: "0.3",
      },
      expect: { kind: "item", place: expectedOf(d) },
    };
    if (category === "address" && query.expect.kind === "item") query.expect.address = true;
    if (category === "postcode")
      query.expect = {
        kind: "postcode",
        postcode: d.name?.name ?? "",
        lon: d.centroid[0],
        lat: d.centroid[1],
      };
    out.push(query);
  };
  const address = ADDRESSES[variant];
  if (address) {
    let texts = list.map(({ d }) => address(d, rules, cc) ?? "");
    if (variant === "latin_letters")
      texts = icu(WRITTEN[cc]?.icu ?? "", texts)?.slice(0, list.length) ?? [];
    // near the map without a town, else from up to 60 km away
    const near = variant === "street_hn";
    texts.forEach((q, i) => {
      const d = list[i]?.d;
      if (d && q) add("address", variant, q, d, near ? 10 : 60, near ? 12 : 8);
    });
  } else if (variant.startsWith("pc"))
    for (const { d } of list) {
      const pc = d.name?.name ?? "";
      const q = variant === "pc_glued" ? pc.replace(/[\s-]/g, "") : pc;
      add("postcode", variant, variant === "pc_city" ? `${pc} ${city(d)}` : q, d, 15, 11);
    }
  else if (variant === "name")
    for (const { d } of list) add("full_name", "random", d.name?.name ?? "", d, 15, 12);
  else
    for (const { d } of list) {
      // a foreign name each, from far away: how many are found depends on the indexed languages
      const own = normalizeName(d.name?.name ?? "");
      const names = LANGUAGES.map((l) => ({ l, name: d.name?.[`name:${l}`] })).filter(
        (x) => typeableName(x.name) && normalizeName(x.name) !== own,
      );
      for (let k = 0; k < 3 && names.length; k++) {
        const [x] = names.splice(Math.floor(rng() * names.length), 1);
        if (x?.name) add("multilingual", x.l, x.name, d, 1500, 6);
      }
    }
  return out.slice(0, variant === "known" ? 3 * n : n);
}

const MARK = "owm-geocoder-eval-europe";
type Job = { mark: string; file: string; seed: number; n: number };

function run(job: Omit<Job, "mark">): Promise<Awaited<ReturnType<typeof sample>>> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { mark: MARK, ...job } });
    w.once("message", (m) => {
      resolve(m);
      void w.terminate();
    });
    w.once("error", reject);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const one = (k: string, dflt: string) => args.get(k)?.[0] ?? dflt;
  const dumps = one("dumps", "data/photon");
  const files = one("files", "").split(",").filter(Boolean);
  const out = one("out", "data/geocoder-eval/europe.jsonl");
  const seed = Number(one("seed", "42"));
  const n = Number(one("n", "40"));
  const queries: Query[] = [];
  const results: Awaited<ReturnType<typeof sample>>[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Number(one("jobs", "3")) }, async () => {
      for (;;) {
        const i = next++;
        const name = files[i];
        if (!name) return;
        const t0 = performance.now();
        results[i] = await run({ file: join(dumps, `${name}.jsonl.zst`), seed, n });
        console.error(`${name}: ${((performance.now() - t0) / 1000).toFixed(0)} s`);
      }
    }),
  );
  for (const r of results)
    for (const [id, list] of r) queries.push(...toQueries(id, list, seed, n));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${queries.map((q) => JSON.stringify(q)).join("\n")}\n`);
  console.log(`${queries.length} queries → ${out}`);
}

const job = workerData as Job | null;
if (!isMainThread && parentPort && job?.mark === MARK) {
  const port = parentPort;
  void sample(job.file, job.seed, job.n).then((r) => port.postMessage(r));
} else if (isMainThread && import.meta.main) await main();
