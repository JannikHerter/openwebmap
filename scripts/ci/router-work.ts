// How many road pieces does the router look at for a trip whose destination can't be reached?
//
//   node scripts/ci/router-work.ts <Valhalla's URL> <lat,lon> <lat,lon>
//
// A ring of closed roads around the destination stands for whatever closes one off (a private road,
// a live closure). A car trip that leaves now is searched one way, and looked at every road of the
// graph, twice, before it said so: 20 s on openwebmap.org for a trip of 14 km. Now it gives up and
// searches from both ends (infra/valhalla/lower-bounds). Counted, so the machine's speed doesn't
// matter. CI runs it on Luxembourg (.github/workflows/dev-routing.yml).
const [url, ...ends] = process.argv.slice(2);
const [from, to] = ends.map((s) => s.split(",").map(Number) as [number, number]);
if (!url || !from || !to) throw new Error("usage: router-work.ts <url> <lat,lon> <lat,lon>");

/** A closed band around `to`, 400 to 600 m away, as one line that goes round twice. */
function ring([lat, lon]: [number, number]): number[][] {
  const at = (km: number, turn: number) => [
    lon + (km * Math.sin(turn * 2 * Math.PI)) / 111.2 / Math.cos((lat * Math.PI) / 180),
    lat + (km * Math.cos(turn * 2 * Math.PI)) / 111.2,
  ];
  const turns = [...Array.from({ length: 24 }, (_, i) => i / 24), 0.999];
  return [
    ...turns.map((t) => at(0.6, t)),
    ...turns.toReversed().map((t) => at(0.4, t)),
    at(0.6, 0),
  ];
}

async function ask(path: string, extra: object): Promise<Response> {
  const body = {
    locations: [from, to].map(([lat, lon]) => ({ lat, lon })),
    costing: "auto",
    date_time: { type: 0 },
    ...extra,
  };
  return fetch(`${url}${path}`, { method: "POST", body: JSON.stringify(body) });
}

const closed = { exclude_polygons: [ring(to)] };
const open = await ask("/route", {});
const answer = await (await ask("/route", closed)).text();
// (error 442: no path. Any other error would mean the ring hit something else)
if (open.status !== 200 || !answer.includes('"error_code":442'))
  throw new Error(`not the trip for this test: ${open.status}, ${answer.slice(0, 200)}`);

/** The pieces in Valhalla's drawing of the search: a gigabyte of text if it looks at everything. */
async function lookedAt(extra: object): Promise<number> {
  const answer = await ask("/expansion", { action: "route", ...extra });
  const piece = '"LineString"';
  let [count, rest] = [0, ""];
  for await (const chunk of (answer.body as ReadableStream<Uint8Array>).pipeThrough(
    new TextDecoderStream(),
  )) {
    const parts = (rest + chunk).split(piece);
    count += parts.length - 1;
    rest = parts.at(-1)?.slice(1 - piece.length) ?? "";
  }
  if (!answer.ok || count === 0) throw new Error(`nothing drawn: ${answer.status}`);
  return count;
}
const [usual, work] = [await lookedAt({}), await lookedAt(closed)];
console.log(`road pieces looked at: ${usual} with a way, ${work} without one`);
const most = 300_000;
if (work > most) throw new Error(`more than ${most}: does the one-way search give up?`);
