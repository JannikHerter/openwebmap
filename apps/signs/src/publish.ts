import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { type SignAnswer, type SignCheck, type SignChecks, signId } from "@openwebmap/shared";
import type { feature as photoFeature } from "./main.ts";
import type { feature as registerFeature } from "./register.ts";

/**
 * Joins findings into the list the web app shows ("Check speed limits"):
 *   node src/publish.ts speed-signs.json findings.geojson… [--answers sign-answers.json]…
 * `--answers`: what people said about them, saved from the web app. A sign they call right is
 * shown to everybody as checked, one they call wrong is left out.
 */

type Finding = ReturnType<typeof photoFeature> | ReturnType<typeof registerFeature>;
export type Answers = Record<string, SignAnswer>;

/** One answer per sign. If two people disagree, nobody has confirmed it and it stays a question. */
export function joinAnswers(files: Answers[]): Map<string, SignAnswer> {
  const joined = new Map<string, SignAnswer>();
  for (const [id, answer] of files.flatMap((f) => Object.entries(f))) {
    if (answer !== "right" && answer !== "wrong") continue;
    const other = joined.get(id);
    joined.set(id, other && other !== answer ? "unclear" : answer);
  }
  return joined;
}

export function signCheck({ geometry, properties: p }: Finding): SignCheck {
  const check: SignCheck = {
    way: p.way,
    ...(p.name ? { name: p.name } : {}),
    map: p.map,
    sign: p.sign,
    ...(p.zone ? { zone: true } : {}),
    lngLat: geometry.coordinates as [number, number],
    heading: Math.round(p.facing + 180) % 360,
    last: p.last,
  };
  if (!("evidence" in p)) return check;
  check.photos = p.photos;
  const [nearest] = p.evidence;
  // lists made before the size was kept: the sign can't be found in the photo without it
  if (nearest?.size) {
    const { collection, picture, box, size } = nearest;
    check.photo = { collection, id: picture, box, size };
  }
  return check;
}

export function publish(findings: Finding[], answers: Map<string, SignAnswer>, made: string) {
  const signs = new Map<string, SignCheck>();
  for (const finding of findings) {
    const check = signCheck(finding);
    const id = signId(check);
    const answer = answers.get(id);
    // lists of neighbouring areas overlap: the first one's stays, unless only the other has a photo
    if (answer === "wrong" || (signs.has(id) && (signs.get(id)?.photo || !check.photo))) continue;
    signs.set(id, answer === "right" ? { ...check, confirmed: true } : check);
  }
  return { made, signs: [...signs.values()] } satisfies SignChecks;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { answers: { type: "string", multiple: true, default: [] } },
  });
  const [output, ...lists] = positionals;
  if (!output?.endsWith(".json") || !lists.length) {
    throw new Error("usage: publish.ts speed-signs.json findings.geojson… [--answers file]…");
  }
  const read = async (file: string) => JSON.parse(await readFile(file, "utf8"));
  const findings: Finding[] = [];
  for (const file of lists) findings.push(...(await read(file)).features);
  const answers = joinAnswers(await Promise.all(values.answers.map(read)));
  const list = publish(findings, answers, new Date().toISOString().slice(0, 10));
  await writeFile(output, `${JSON.stringify(list)}\n`);
  const confirmed = list.signs.filter((s) => s.confirmed).length;
  console.log(`${list.signs.length} signs, ${confirmed} of them confirmed -> ${output}`);
}

if (import.meta.main) await main();
