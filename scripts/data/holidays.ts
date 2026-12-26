#!/usr/bin/env node
/**
 * Writes the holiday calendars of the opening hours (engine/crates/owm-core/src/hours/holidays.txt)
 * from those of the npm package `opening_hours` (LGPL-3.0-only, a dev dependency of the web app).
 * Run it after an update of the package, and once a year: school holidays are lists of dates.
 *
 * One line per country, or state of a country, and kind ("de PH …", "de SH nw …"). Public holidays:
 *
 *   10.3          3 October                      E-2      two days before Easter (O: Orthodox)
 *   9.1/0+14      the first Monday (0) from 1 September on, and 14 days
 *   10.31:bb,hb   only in these states           6.17@2028   only that year (@even, @odd)
 *   4.27>000000z  moved by its weekday, Monday first: a is a day later, z a day earlier
 *   1.1&00000ba   as `>`, but the day itself is a holiday too
 *
 * School holidays: first day and length ("260330+13").
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { BORDERS } from "../../packages/shared/src/borders.ts";

interface Holiday {
  name: string;
  fixed_date?: [number, number];
  variable_date?: string;
  offset?: number;
  year?: number;
  years?: "even" | "odd";
  shift_rule?: string;
  substitute_rule?: string;
  only_states?: string[];
}
type School = { name: string } & Record<number, number[]>;
interface Area {
  PH?: Holiday[];
  SH?: School[];
  _state_code?: string;
}
type Country = Area & Record<string, Area>;

/** Past school holidays are of no use. */
const FROM = 2026;
/** Whose states the hosts can name (`state_code` in holidays.rs). */
const WITH_STATES = ["de"];

/** Nationwide holidays that the package only has for some regions. */
const NATIONWIDE: Record<string, string[]> = {
  es: ["5.1", "8.15", "11.1", "12.6"],
  fr: ["1.1"],
};

const resolve = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const source = readFileSync(
  resolve.resolve("opening_hours").replace(/opening_hours\.js$/, "opening_hours.esm.mjs"),
  "utf8",
);
// the package doesn't export its calendars
const module = `${source.replace(/^import .*$/gm, "")}\nexport { holidayDefinitions };`;
const { holidayDefinitions } = (await import(
  `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
)) as { holidayDefinitions: Record<string, Country> };

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
const DAYS = "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");
const LENGTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** The rule of a movable day; a weekday range ("Mo-Sa") also moves by its weekday. */
function movable(name: string): { base: string; plus: number; shift?: string } {
  if (name === "easter") return { base: "E", plus: 0 };
  if (name === "orthodox easter") return { base: "O", plus: 0 };
  const nth = /^(first|last)([A-Z][a-z]+?)([A-Z][a-z]+day)$/.exec(name);
  if (nth) {
    const month = MONTHS.indexOf(nth[2] ?? "") + 1;
    const day = DAYS.indexOf(nth[3] ?? "");
    if (month && day >= 0) {
      if (nth[1] === "first") return { base: `${month}.1/${day}`, plus: 0 };
      if (month !== 2) return { base: `${month}.${(LENGTH[month - 1] ?? 0) - 6}/${day}`, plus: 0 };
    }
  }
  const next = /^next(Mo-Fr|Mo-Sa|Saturday|Wednesday)(\d\d)([A-Z][a-z]+)$/.exec(name);
  if (next) {
    const month = MONTHS.findIndex((m) => m.startsWith((next[3] ?? "").slice(0, 3))) + 1;
    const date = `${month}.${Number(next[2])}`;
    if (next[1] === "Mo-Fr") return { base: date, plus: 0, shift: "00000ba" };
    if (next[1] === "Mo-Sa") return { base: date, plus: 0, shift: "000000a" };
    return { base: `${date}/${DAYS.indexOf(next[1] ?? "")}`, plus: 0 };
  }
  if (name === "mondayBefore20Jun") return { base: "6.13/0", plus: 0 };
  throw new Error(`No rule for the movable day ${name}`);
}

/** "if sunday then next monday": by how much each weekday moves, Monday first. */
function shift(rule: string): string {
  const moves = DAYS.map((_, from) => {
    for (const [, days = "", direction, target = ""] of rule.matchAll(
      /if\s+([a-z,\s]+?)\s+then\s+(next|previous)\s+([a-z]+)/g,
    )) {
      const at = (day: string) => DAYS.findIndex((d) => d.toLowerCase() === day.trim());
      if (!days.split(",").map(at).includes(from)) continue;
      return direction === "next"
        ? (at(target) - from + 7) % 7 || 7
        : -((from - at(target) + 7) % 7 || 7);
    }
    return 0;
  });
  return moves.map((n) => (n === 0 ? "0" : String.fromCharCode(n > 0 ? 96 + n : 123 + n))).join("");
}

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? String(n) : "");

/** Nothing for a holiday only in states nobody can name. */
function publicHoliday(h: Holiday, codes: Map<string, string>): string[] {
  const {
    base,
    plus,
    shift: moved,
  } = h.fixed_date
    ? { base: h.fixed_date.join("."), plus: 0, shift: undefined }
    : movable(h.variable_date ?? "");
  if (moved && (h.offset || h.shift_rule || h.substitute_rule)) throw new Error(h.name);
  const states = h.only_states?.map((s) => codes.get(s)).filter((s) => s !== undefined);
  if (states?.length === 0) return [];
  const day = [
    base,
    signed(plus + (h.offset ?? 0)),
    h.year ? `@${h.year}` : h.years ? `@${h.years}` : "",
    moved ? `>${moved}` : h.shift_rule ? `>${shift(h.shift_rule)}` : "",
    h.substitute_rule ? `&${shift(h.substitute_rule)}` : "",
    states ? `:${states.join(",")}` : "",
  ];
  return [day.join("")];
}

const DAY = 86_400_000;

function schoolHolidays(lists: School[]): string {
  const ranges = lists
    .flatMap((list) =>
      Object.entries(list).flatMap(([year, days]) => {
        if (!Array.isArray(days)) return [];
        const y = Number(year);
        return Array.from({ length: days.length / 4 }, (_, i) => {
          const [m1 = 1, d1 = 1, m2 = 1, d2 = 1] = days.slice(i * 4, i * 4 + 4);
          const from = Date.UTC(y, m1 - 1, d1);
          const to = Date.UTC(m2 * 100 + d2 < m1 * 100 + d1 ? y + 1 : y, m2 - 1, d2);
          return { from, to };
        });
      }),
    )
    .filter(({ to }) => to >= Date.UTC(FROM, 0, 1))
    .sort((a, b) => a.from - b.from);
  return ranges
    .map(
      ({ from, to }) =>
        `${new Date(from).toISOString().slice(2, 10).replaceAll("-", "")}+${(to - from) / DAY + 1}`,
    )
    .join(" ");
}

const lines: string[] = [];
for (const country of Object.keys(BORDERS).sort()) {
  const own = holidayDefinitions[country];
  // Liechtenstein's public holidays aren't in the package. Austria's are the closest (15 August,
  // the Catholic feast days).
  const days = country === "li" ? holidayDefinitions.at : own;
  if (!own || !days) continue;
  const states = WITH_STATES.includes(country)
    ? Object.entries(own).filter(([, s]) => s && !Array.isArray(s) && typeof s === "object")
    : [];
  const codes = new Map(states.map(([name, s]) => [name, s._state_code ?? ""]));
  if (days.PH) {
    const own = days.PH.flatMap((h) => publicHoliday(h, codes));
    lines.push(`${country} PH ${[...own, ...(NATIONWIDE[country] ?? [])].join(" ")}`);
  }
  const school = own.SH && schoolHolidays(own.SH);
  if (school) lines.push(`${country} SH ${school}`);
  for (const [, state] of states) {
    // (Mecklenburg-Vorpommern's vocational schools have holidays of their own)
    const code = state._state_code?.replace(/-abs$/, "");
    const list = state.SH && !code?.endsWith("-bbs") && schoolHolidays(state.SH);
    if (list) lines.push(`${country}-${code} SH ${list}`);
  }
}
writeFileSync(
  new URL("../../engine/crates/owm-core/src/hours/holidays.txt", import.meta.url),
  `${lines.join("\n")}\n`,
);
