// Takes addresses out of an OSM extract, to see how well they are found again without them.
//
//   osmium cat in.osm.pbf -f opl | node hide.ts <changed.tsv> | osmium cat -F opl -o out.osm.pbf -
//
// Every tenth object with an address loses everything but its number ("one"), and every twentieth street loses the
// addresses of all its houses ("street"): then no neighbour can tell. A street is its name in small letters without
// spaces and signs, wherever it is: neighbours that write another town or spell it a little differently lose theirs too.
// Which ones depends only on the seed, so the same extract always gives the same file. Nothing else changes; the list has what was taken from each object.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { createInterface } from "node:readline";

const SEED = "owm-hide-1";
const NUMBERS = new Set(["addr:housenumber", "addr:conscriptionnumber", "addr:streetnumber"]);

/** True for one in `n` texts. */
const chosen = (text: string, n: number) =>
  createHash("sha256").update(`${SEED}|${text}`).digest().readUInt32BE(0) % n === 0;

// "ü" is "ue": what `names::key` of the rules takes for one letter, so that a neighbour the rules listen to isn't left
const LETTERS: [RegExp, string][] = [
  [/[äæ]/g, "ae"],
  [/å/g, "aa"],
  [/[öøœ]/g, "oe"],
  [/ü/g, "ue"],
  [/ß/g, "ss"],
  [/ł/g, "l"],
  [/ı/g, "i"],
  [/ħ/g, "h"],
  [/[đð]/g, "d"],
  [/þ/g, "th"],
];

/** The name of a street as OPL writes it (" " is %20%, "é" itself), reduced to letters and digits. */
export function plain(tag: string): string {
  const text = tag
    .slice(tag.indexOf("=") + 1)
    .replaceAll(/%([0-9a-f]+)%/g, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .toLowerCase();
  return LETTERS.reduce((name, [from, to]) => name.replaceAll(from, to), text)
    .normalize("NFKD")
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .replaceAll("strasse", "str");
}

/** What a line of OPL (https://osmcode.org/opl-file-format/) becomes, and why. */
export function hide(line: string): { line: string; why: string; taken: string[] } | undefined {
  const fields = line.split(" ");
  const at = fields.findIndex((f) => f.startsWith("T"));
  const tags = (fields[at] ?? "T").slice(1).split(",");
  // OPL writes ":" as it is and "=" "," and " " in a tag as %xx%
  const address = tags.filter((t) => t.startsWith("addr:"));
  if (address.length === 0) return;
  const named = (key: string) => address.find((t) => t.startsWith(`${key}=`));
  // the place only where there is no street, whatever the order
  const street = named("addr:street") ?? named("addr:place");
  const why =
    street && chosen(plain(street), 20)
      ? "street"
      : chosen(fields[0] ?? "", 10)
        ? "one"
        : undefined;
  if (!why) return;
  const taken = address.filter((t) => !NUMBERS.has(t.slice(0, t.indexOf("="))));
  if (taken.length === 0) return;
  fields[at] = `T${tags.filter((t) => !taken.includes(t)).join(",")}`;
  return { line: fields.join(" "), why, taken };
}

if (import.meta.main) {
  const list = createWriteStream(process.argv[2] ?? "changed.tsv");
  let out: string[] = [];
  for await (const line of createInterface({ input: process.stdin })) {
    const changed = hide(line);
    if (changed)
      list.write(
        `${line.slice(0, line.indexOf(" "))}\t${changed.why}\t${changed.taken.join(",")}\n`,
      );
    out.push(changed?.line ?? line);
    if (out.length < 4096) continue;
    if (!process.stdout.write(`${out.join("\n")}\n`))
      await new Promise((go) => process.stdout.once("drain", go));
    out = [];
  }
  process.stdout.write(out.map((l) => `${l}\n`).join(""));
  list.end();
}
