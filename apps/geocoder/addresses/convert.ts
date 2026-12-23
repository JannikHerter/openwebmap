/**
 * Converts one address register file (stdin) into Address JSONL (stdout), see registers.ts.
 *
 *   unzip -p hk_bw.zip adressen-bw.txt | node addresses/convert.ts hk-de --src de-bw > de-bw.jsonl
 *   node addresses/convert.ts lu --src lu < addresses.csv > lu.jsonl
 *   unzip -p openaddress-bevlg.zip | node addresses/convert.ts best --src be-vlg > be-vlg.jsonl
 *   unzip -p ch.csv.zip | node addresses/convert.ts swiss --src ch [--country li] > ch.jsonl
 *   unzip -p bev.zip ADRESSE.csv | node addresses/convert.ts bev --src at --tables DIR > at.jsonl
 *     (DIR: the zip's STRASSE.csv, GEMEINDE.csv and ORTSCHAFT.csv, unpacked)
 *   duckdb … < overture-addresses.sql | node addresses/convert.ts overture --country it > ov-it.jsonl
 *     (sorted by town and street, so repeated addresses are found without the key index below;
 *     --zstd: compressed, Italy's are 5 GB; `overture --countries` lists the countries,
 *     `overture --states de` those of its states we take)
 *
 * Options: --latin1 (files in ISO-8859-1), --zone N (UTM zone if the file has none),
 * --city NAME (city-states: the city instead of the borough, "Berlin").
 * The same street + number + city is written once (BeST has a line per letter box).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress } from "node:zlib";
import {
  cleanStreet,
  emptyStats,
  OVERTURE_COUNTRIES,
  OVERTURE_STATES,
  type OvertureCountry,
  type OvertureRow,
  parseRow,
  sameStreet,
} from "./overture.ts";
import {
  type Address,
  bestParser,
  bevParser,
  bevTable,
  hkDeParser,
  luParser,
  type Parser,
  swissParser,
} from "./registers.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const format = process.argv[2];
if (format === "overture") {
  if (process.argv.includes("--countries")) {
    console.log(OVERTURE_COUNTRIES.join(" "));
    process.exit(0);
  }
  const states = arg("--states");
  if (states) {
    // as a list in SQL
    const list = OVERTURE_STATES[states as OvertureCountry] ?? [];
    console.log(`[${list.map((s) => `'${s}'`).join(", ")}]`);
    process.exit(0);
  }
  await convertOverture(arg("--country") ?? "");
  process.exit(0);
}
const src = arg("--src") ?? format ?? "";
const zone = arg("--zone");
const city = arg("--city");
let parser: Parser;
switch (format) {
  case "hk-de":
    parser = hkDeParser(src, {
      ...(zone ? { zone: Number(zone) } : {}),
      ...(city ? { cityFromState: city } : {}),
    });
    break;
  case "lu":
    parser = luParser(src);
    break;
  case "best":
    parser = bestParser(src);
    break;
  case "swiss":
    parser = swissParser(src, arg("--country") === "li" ? "li" : "ch");
    break;
  case "bev": {
    const dir = arg("--tables");
    if (!dir) {
      console.error("bev needs --tables DIR (STRASSE.csv, GEMEINDE.csv, ORTSCHAFT.csv)");
      process.exit(2);
    }
    const read = (name: string) => readFileSync(join(dir, name), "utf8");
    parser = bevParser(src, {
      streets: bevTable(read("STRASSE.csv"), (r) => r.SKZ ?? "", "STRASSENNAME"),
      municipalities: bevTable(read("GEMEINDE.csv"), (r) => r.GKZ ?? "", "GEMEINDENAME"),
      localities: bevTable(read("ORTSCHAFT.csv"), (r) => `${r.GKZ}:${r.OKZ}`, "ORTSNAME"),
      qualifiers: bevTable(
        read("STRASSE.csv"),
        (r) => (r.SZUSADRBEST === "1" ? (r.SKZ ?? "") : ""),
        "STRASSENNAMENZUSATZ",
      ),
    });
    break;
  }
  default:
    console.error(
      "usage: convert.ts hk-de|lu|best|swiss|bev|overture --src ID [--latin1] [--zone N] [--city NAME] [--country li] [--tables DIR] < in > out.jsonl",
    );
    process.exit(2);
}

/** Overture's rows of one country (overture-addresses.sql), a street at a time. */
async function convertOverture(name: string): Promise<void> {
  const country = OVERTURE_COUNTRIES.find((c) => c === name);
  if (!country) {
    console.error(`overture needs --country, one of ${OVERTURE_COUNTRIES.join(" ")}`);
    process.exit(2);
  }
  const stats = emptyStats();
  let street: OvertureRow[] = [];
  let buf = "";
  const zstd = process.argv.includes("--zstd") ? createZstdCompress() : undefined;
  const written = zstd ? pipeline(zstd, process.stdout) : undefined;
  const out = zstd ?? process.stdout;
  const write = async (min: number) => {
    if (buf.length <= min) return;
    if (!out.write(buf)) await new Promise((r) => out.once("drain", r));
    buf = "";
  };
  const flush = () => {
    for (const a of cleanStreet(street, country, stats)) buf += `${JSON.stringify(a)}\n`;
  };
  const lines = createInterface({
    input: process.stdin.setEncoding("utf8"),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of lines) {
    const row = parseRow(line);
    if (street[0] && !sameStreet(street[0], row)) {
      flush();
      street = [];
      await write(1 << 16);
    }
    street.push(row);
  }
  flush();
  await write(0);
  // (process.exit doesn't wait for a pipe)
  if (zstd) {
    zstd.end();
    await written;
  } else await new Promise((r) => process.stdout.write("", r));
  console.error(`ov-${country}: ${JSON.stringify(stats)}`);
}

const input = process.argv.includes("--latin1")
  ? Readable.from(
      (async function* () {
        const dec = new TextDecoder("latin1");
        for await (const chunk of process.stdin)
          yield dec.decode(chunk as Uint8Array, { stream: true });
      })(),
    )
  : process.stdin.setEncoding("utf8");

// One key per house can exceed both the JS heap and the size limit of Set.
// SQLite's empty filename gives this conversion a private temporary database.
// Keep about 32 MiB of pages, spilling the rest beside the inputs (SQLITE_TMPDIR).
// The keys are disposable. A new process always starts with an empty index.
const seen = new DatabaseSync("");
seen.exec(`
  PRAGMA cache_size = -32768;
  PRAGMA journal_mode = OFF;
  CREATE TABLE seen (key TEXT PRIMARY KEY) WITHOUT ROWID;
  BEGIN;
`);
const remember = seen.prepare("INSERT INTO seen VALUES (?) ON CONFLICT DO NOTHING");
let lines = 0;
let written = 0;
let dupes = 0;
let buf = "";
for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
  lines++;
  const a: Address | undefined = parser.line(line);
  if (!a) continue;
  const key = `${a.pc ?? ""}\u001f${a.city.default}\u001f${a.loc ?? ""}\u001f${a.s.default}\u001f${a.n.toLowerCase().replace(/\s+/g, "")}`;
  if (remember.run(key).changes === 0) {
    dupes++;
    continue;
  }
  buf += `${JSON.stringify(a)}\n`;
  written++;
  if (buf.length > 1 << 16) {
    if (!process.stdout.write(buf)) await new Promise((r) => process.stdout.once("drain", r));
    buf = "";
  }
}
seen.close();
process.stdout.write(buf);
console.error(`${src}: ${lines} lines, ${written} addresses, ${dupes} duplicates`);
