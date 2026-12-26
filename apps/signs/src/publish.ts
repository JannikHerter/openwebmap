import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { SignAnswer, SignAnswersFile, SignCheck, SignChecks } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { answersTo, photoSignId } from "@openwebmap/shared/signs";
import type { feature as photoFeature } from "./main.ts";
import type { feature as registerFeature } from "./register.ts";
import { LICENSE } from "./sources.ts";

/**
 * Joins findings into the list the web app shows ("Speed limits to check"):
 *   node src/publish.ts speed-signs.json findings.geojson… [--answers sign-answers.json]…
 * `--answers`: what people said about them, saved from the web app. One person's answer is an
 * opinion, and the sign stays a question. When a second person agrees and nobody disagrees, a
 * right sign is shown to everybody as checked, and a wrong one isn't shown.
 */

type Finding = ReturnType<typeof photoFeature> | ReturnType<typeof registerFeature>;
/** A list as main.ts and register.ts write it. */
export interface Findings {
  sources: string[];
  photographers?: string[];
  features: Finding[];
}

const AGREE = 2;

/** What everybody together says about a sign; undefined = still a question. */
export function verdict(said: Array<SignAnswer | undefined>): "right" | "wrong" | undefined {
  const count = (answer: SignAnswer) => said.filter((s) => s === answer).length;
  const [right, wrong] = [count("right"), count("wrong")];
  if (right >= AGREE && !wrong) return "right";
  if (wrong >= AGREE && !right) return "wrong";
  return undefined;
}

/** Every person's newest file: it has all their answers, without those they took back. */
function newestFiles(files: SignAnswersFile[]): SignAnswersFile[] {
  const newest = new Map<string, SignAnswersFile>();
  for (const file of files) {
    const other = newest.get(file.person);
    if (!other || Date.parse(file.saved) > Date.parse(other.saved)) newest.set(file.person, file);
  }
  return [...newest.values()];
}

export function signCheck({ geometry, properties: p }: Finding): SignCheck {
  const place = {
    way: p.way,
    ...(p.name ? { name: p.name } : {}),
    sign: p.sign,
    lngLat: geometry.coordinates as [number, number],
    heading: Math.round(p.facing + 180) % 360,
  };
  const check: SignCheck = {
    id: "register" in p ? p.register : photoSignId(place),
    ...place,
    map: p.map,
    ...(p.zone ? { zone: true } : {}),
    road: encodePolyline(p.road, 5),
    last: p.last,
    ...(p.edited ? { edited: p.edited } : {}),
  };
  if (!("evidence" in p)) return check;
  check.photos = p.photos;
  const [best] = p.evidence;
  if (best) {
    const { collection, picture, box, size, taken } = best;
    check.photo = { collection, id: picture, box, size, taken };
  }
  return check;
}

export function publish(lists: Findings[], files: SignAnswersFile[], made: string): SignChecks {
  const roads = new Map<string, SignCheck>();
  for (const finding of lists.flatMap((l) => l.features)) {
    const check = signCheck(finding);
    // one question per road and limit. Lists of neighbouring areas overlap: the first one's
    // stays, unless only the other has a photo
    const road = `${check.way} ${check.sign}`;
    if (roads.has(road) && (roads.get(road)?.photo || !check.photo)) continue;
    roads.set(road, check);
  }
  // one sign can only speak for one road: lists that disagree about it ask once
  const listed = [
    ...new Map([...roads.values()].reverse().map((s) => [s.id, s])).values(),
  ].reverse();
  const people = newestFiles(files).map((file) => answersTo(listed, file.answers));
  const signs = listed.map((sign): SignCheck => {
    const said = verdict(people.map((answers) => answers.get(sign.id)?.answer));
    return said ? { ...sign, [said === "right" ? "confirmed" : "refused"]: true } : sign;
  });
  const all = (of: (l: Findings) => string[] | undefined) =>
    [...new Set(lists.flatMap((l) => of(l) ?? []))].sort();
  return {
    made,
    license: LICENSE,
    sources: all((l) => l.sources),
    photographers: all((l) => l.photographers),
    signs,
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { answers: { type: "string", multiple: true, default: [] } },
  });
  const [output, ...inputs] = positionals;
  if (!output?.endsWith(".json") || !inputs.length) {
    throw new Error("usage: publish.ts speed-signs.json findings.geojson… [--answers file]…");
  }
  const read = async (file: string) => JSON.parse(await readFile(file, "utf8"));
  const lists: Findings[] = await Promise.all(inputs.map(read));
  const files: SignAnswersFile[] = await Promise.all(values.answers.map(read));
  for (const [i, file] of files.entries()) {
    if (!file.person || !Array.isArray(file.answers) || Number.isNaN(Date.parse(file.saved))) {
      throw new Error(`${values.answers[i]} is no file of answers saved by the web app`);
    }
  }
  const list = publish(lists, files, new Date().toISOString().slice(0, 10));
  await writeFile(output, `${JSON.stringify(list)}\n`);
  const confirmed = list.signs.filter((s) => s.confirmed).length;
  const refused = list.signs.filter((s) => s.refused).length;
  console.log(
    `${list.signs.length} signs, ${confirmed} of them confirmed, ${refused} refused -> ${output}`,
  );
}

if (import.meta.main) await main();
