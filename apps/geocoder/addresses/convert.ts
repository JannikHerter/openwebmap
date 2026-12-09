/**
 * Converts one address register file (stdin) into Address JSONL (stdout), see registers.ts.
 *
 *   unzip -p hk_bw.zip adressen-bw.txt | node addresses/convert.ts hk-de --src de-bw > de-bw.jsonl
 *   node addresses/convert.ts lu --src lu < addresses.csv > lu.jsonl
 *   unzip -p openaddress-bevlg.zip | node addresses/convert.ts best --src be-vlg > be-vlg.jsonl
 *
 * Options: --latin1 (files in ISO-8859-1), --zone N (UTM zone if the file has none),
 * --city NAME (city-states: the city instead of the borough, "Berlin").
 * The same street + number + city is written once (BeST has a line per letter box).
 */
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { type Address, bestParser, hkDeParser, luParser, type Parser } from "./registers.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const format = process.argv[2];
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
  default:
    console.error(
      "usage: convert.ts hk-de|lu|best --src ID [--latin1] [--zone N] [--city NAME] < in > out.jsonl",
    );
    process.exit(2);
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

const seen = new Set<string>();
let lines = 0;
let written = 0;
let dupes = 0;
let buf = "";
for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
  lines++;
  const a: Address | undefined = parser.line(line);
  if (!a) continue;
  const key = `${a.city.default}\u001f${a.loc ?? ""}\u001f${a.s.default}\u001f${a.n.toLowerCase().replace(/\s+/g, "")}`;
  if (seen.has(key)) {
    dupes++;
    continue;
  }
  seen.add(key);
  buf += `${JSON.stringify(a)}\n`;
  written++;
  if (buf.length > 1 << 16) {
    if (!process.stdout.write(buf)) await new Promise((r) => process.stdout.once("drain", r));
    buf = "";
  }
}
process.stdout.write(buf);
console.error(`${src}: ${lines} lines, ${written} addresses, ${dupes} duplicates`);
