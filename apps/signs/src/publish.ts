import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { SignAnswer, SignAnswers, SignCheck, SignChecks } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { answerTo, photoSignId, type SignPlace } from "@openwebmap/shared/signs";
import type { feature as photoFeature } from "./main.ts";
import type { feature as registerFeature } from "./register.ts";
import { LICENSE } from "./sources.ts";

/**
 * Joins findings into the list the web app shows ("Speed limits to check"):
 *   node src/publish.ts speed-signs.json findings.geojson… [--answers sign-answers.json]…
 * `--answers`: what people said about them, saved from the web app. One person's answer is an
 * opinion, and the sign stays a question. When a second person agrees and nobody disagrees, a
 * right sign is shown to everybody as checked, and a wrong one is left out.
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
export function verdict(sign: SignPlace, files: SignAnswers[]): "right" | "wrong" | undefined {
  // the files of one person are one opinion: the last word counts
  const people = new Map<string, SignAnswers["answers"]>();
  for (const { person, answers } of files) {
    people.set(person, [...(people.get(person) ?? []), ...answers]);
  }
  const said = [...people.values()].map((answers) => {
    const inOrder = answers.toSorted((a, b) => a.on.localeCompare(b.on));
    return answerTo(sign, inOrder)?.answer;
  });
  const count = (answer: SignAnswer) => said.filter((s) => s === answer).length;
  const [right, wrong] = [count("right"), count("wrong")];
  if (right >= AGREE && !wrong) return "right";
  if (wrong >= AGREE && !right) return "wrong";
  return undefined;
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

export function publish(lists: Findings[], files: SignAnswers[], made: string): SignChecks {
  const signs = new Map<string, SignCheck>();
  for (const finding of lists.flatMap((l) => l.features)) {
    const check = signCheck(finding);
    // one question per road and limit. Lists of neighbouring areas overlap: the first one's
    // stays, unless only the other has a photo
    const road = `${check.way} ${check.sign}`;
    const said = verdict(check, files);
    if (said === "wrong" || (signs.has(road) && (signs.get(road)?.photo || !check.photo))) continue;
    signs.set(road, said === "right" ? { ...check, confirmed: true } : check);
  }
  const all = (of: (l: Findings) => string[] | undefined) =>
    [...new Set(lists.flatMap((l) => of(l) ?? []))].sort();
  return {
    made,
    license: LICENSE,
    sources: all((l) => l.sources),
    photographers: all((l) => l.photographers),
    signs: [...signs.values()],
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
  const files: SignAnswers[] = await Promise.all(values.answers.map(read));
  for (const [i, file] of files.entries()) {
    if (!file.person || !Array.isArray(file.answers)) {
      throw new Error(`${values.answers[i]} is no file of answers saved by the web app`);
    }
  }
  const list = publish(lists, files, new Date().toISOString().slice(0, 10));
  await writeFile(output, `${JSON.stringify(list)}\n`);
  const confirmed = list.signs.filter((s) => s.confirmed).length;
  console.log(`${list.signs.length} signs, ${confirmed} of them confirmed -> ${output}`);
}

if (import.meta.main) await main();
