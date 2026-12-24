/**
 * The archive's measured stretches as a table for learn.py: id, pieces, then time:km/h of every round.
 *   node scripts/data/learned-speeds/stretches.ts <archive folder> >stretches.tsv
 */
// Not a static import: apps/archive comes with its own pull request (#791).
const archive = new URL("../../../apps/archive/src/", import.meta.url);
const { filesOf, linesOf } = await import(new URL("reader.ts", archive).href);
const { speedsOf } = await import(new URL("flow.ts", archive).href);

const [folder] = process.argv.slice(2);
if (!folder) throw new Error("usage: stretches.ts <archive folder>");
for (const source of ["ndw-traveltime", "ndw-speed"]) {
  const shapes = new Map<string, unknown>();
  for (const file of await filesOf(`${folder}/shapes/${source}`))
    for await (const line of linesOf(file))
      for (const [id, pieces] of line.shapes) shapes.set(id, pieces);
  const rounds = new Map<string, string[]>();
  for (const file of await filesOf(`${folder}/flow/${source}`)) {
    const lines: unknown[] = [];
    for await (const line of linesOf(file)) lines.push(line);
    for (const { t, ids, kph } of speedsOf(lines))
      ids.forEach((id: string, i: number) => {
        if (kph[i] < 0) return;
        const speeds = rounds.get(id);
        if (speeds) speeds.push(`${t}:${kph[i]}`);
        else rounds.set(id, [`${t}:${kph[i]}`]);
      });
  }
  for (const [id, speeds] of rounds) {
    const pieces = shapes.get(id);
    if (pieces) process.stdout.write(`${id}\t${JSON.stringify(pieces)}\t${speeds.join(",")}\n`);
  }
}
