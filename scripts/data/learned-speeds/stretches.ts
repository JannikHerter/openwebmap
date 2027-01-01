/**
 * The archive's measured stretches as a table for learn.py: id, road (its pieces), and how often each speed was
 * measured on it between two times, "<km/h>:<rounds>,…". A stretch whose road changed is a row per road.
 *   node scripts/data/learned-speeds/stretches.ts <archive folder> <from> <to> >stretches.tsv
 */
// Not a static import: apps/archive comes with its own pull request (#791).
const archive = new URL("../../../apps/archive/src/", import.meta.url);
const { filesOf, linesOf } = await import(new URL("reader.ts", archive).href);
const { speedsOf } = await import(new URL("flow.ts", archive).href);

const [folder, ...period] = process.argv.slice(2);
const [from = Number.NaN, to = Number.NaN] = period.map((time) => Date.parse(time) / 1000);
if (!folder || !(from < to)) throw new Error("usage: stretches.ts <archive folder> <from> <to>");

for (const source of ["ndw-traveltime", "ndw-speed"]) {
  /** Oldest first: each counts from its time on. */
  const roads = new Map<
    string,
    Array<{ t: number; pieces: unknown; rounds: Map<number, number> }>
  >();
  for (const file of await filesOf(`${folder}/shapes/${source}`))
    for await (const { t, shapes } of linesOf(file))
      for (const [id, pieces] of shapes) {
        const road = { t, pieces, rounds: new Map() };
        const known = roads.get(id);
        if (known) known.push(road);
        else roads.set(id, [road]);
      }
  for (const file of await filesOf(`${folder}/flow/${source}`))
    for await (const { t, ids, kph } of speedsOf(linesOf(file))) {
      if (t < from || t >= to) continue;
      ids.forEach((id: string, row: number) => {
        const speed = kph[row];
        const rounds = speed >= 0 && roads.get(id)?.findLast((road) => road.t <= t)?.rounds;
        if (rounds) rounds.set(speed, (rounds.get(speed) ?? 0) + 1);
      });
    }
  for (const [id, known] of roads)
    for (const { pieces, rounds } of known)
      if (rounds.size)
        process.stdout.write(
          `${id}\t${JSON.stringify(pieces)}\t${[...rounds].map((r) => r.join(":")).join(",")}\n`,
        );
}
