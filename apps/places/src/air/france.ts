import { readFileSync } from "node:fs";
import { CsvRows } from "../charging/parse.ts";
import { POLL_MS } from "./hourly.ts";
import { type Add, concentration } from "./observations.ts";

const points = new Map<string, { lon: number; lat: number; from: number }>();
for (const line of readFileSync(new URL("./france.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")) {
  const [id, code, lon, lat, from] = JSON.parse(line);
  points.set(id + code, { lon, lat, from: Date.parse(from) });
}

/** Mainland times are UTC. Overseas networks use local hours and aren't in the extract. */
function utc(t: string | undefined) {
  return t && /^\d{4}\/\d\d\/\d\d \d\d:00:00$/.test(t)
    ? Date.parse(`${t.replaceAll("/", "-").replace(" ", "T")}Z`)
    : NaN;
}

export async function france(response: Response, add: Add) {
  const lastModified = Date.parse(response.headers.get("last-modified") ?? "");
  if (!Number.isFinite(lastModified)) {
    await response.body?.cancel();
    throw new Error("unknown LCSQA update date");
  }
  const updated = new Date(lastModified).toISOString().slice(0, 10);
  // The daily CSV grows past 10 MB. Discard each row as we go.
  let header = true;
  const csv = new CsvRows((row) => {
    if (header) {
      if (
        row[5] !== "code site" ||
        row[8] !== "Polluant" ||
        row[16] !== "valeur brute" ||
        row[22] !== "validité"
      )
        throw new Error("unknown Geod'air format");
      header = false;
      return;
    }
    const id = row[5],
      name = row[6],
      code = row[8];
    if (
      !id ||
      !name ||
      !code ||
      row[12] !== "mesures fixes" ||
      row[14] !== "moyenne horaire brute" ||
      (row[17] !== "µg-m3" && row[17] !== "µg/m3") ||
      row[21] !== "A" ||
      !(row[22] === "1" || (row[22] === "4" && code === "O3"))
    )
      return;
    const point = points.get(id + code);
    if (!point) return;
    const start = utc(row[0]),
      end = utc(row[1]);
    if (start >= point.from && end - start === POLL_MS)
      add({ id, name, updated, lon: point.lon, lat: point.lat }, end, code, concentration(row[16]));
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty Geod'air file");
  let size = 0;
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16 * 1024 * 1024) throw new Error("Geod'air file too large");
      csv.push(decoder.decode(value, { stream: true }));
    }
    csv.push(decoder.decode());
    csv.end();
  } finally {
    await reader.cancel();
  }
}
