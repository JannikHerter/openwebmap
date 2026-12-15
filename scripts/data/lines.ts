/**
 * Reads the line-based exports of the data scripts (GeoJSONSeq from osmium and ogr2ogr, OPL)
 * line by line.
 *
 * Not with node:readline: it also ends a line at U+2028 and U+2029 (LINE and PARAGRAPH
 * SEPARATOR). JSON allows both unescaped inside strings, osmium and GDAL write them as they
 * are, and OSM tag values contain them (an `operator` with one between two names), so a
 * record with one came in two halves and JSON.parse threw, which stopped the whole build.
 */
import type { Readable } from "node:stream";

const RS = String.fromCharCode(0x1e);

/** The lines of a UTF-8 text stream: split at "\n" only, a "\r" before it dropped. */
export async function* lines(input: Readable): AsyncGenerator<string> {
  input.setEncoding("utf8");
  // the pieces of a line that runs over several chunks (a country's outline is megabytes)
  let pending: string[] = [];
  const line = (end: string) => {
    pending.push(end);
    const text = pending.join("");
    pending = [];
    return text.endsWith("\r") ? text.slice(0, -1) : text;
  };
  for await (const chunk of input as AsyncIterable<string>) {
    let start = 0;
    for (let nl = chunk.indexOf("\n"); nl !== -1; nl = chunk.indexOf("\n", start)) {
      yield line(chunk.slice(start, nl));
      start = nl + 1;
    }
    if (start < chunk.length) pending.push(chunk.slice(start));
  }
  if (pending.length) yield line("");
}

/** The records of a GeoJSONSeq stream, parsed; blank lines skipped. */
export async function* geoJsonSeq<T>(input: Readable): AsyncGenerator<T> {
  for await (const raw of lines(input)) {
    if (!raw.trim()) continue;
    // records may start with the RS character (RFC 8142)
    yield JSON.parse(raw.startsWith(RS) ? raw.slice(1) : raw) as T;
  }
}
