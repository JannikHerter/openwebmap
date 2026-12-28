// Timetable files our server fetched and passes on: some publishers' servers don't answer GitHub's
// runners, where the timetables are imported, but they answer ours. Only the files on the list that
// scripts/data/transit-feeds.py `serve` writes (files.json) are given out, each with its source and
// licence beside it: /api/v1/timetables/<id>.zip and <id>.json
// (docs/data-sources/transit.md#feeds).
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

export interface ServedFile {
  id: string;
  sha256: string;
  bytes: number;
  publisher: string;
  /** The publisher's own address of the file, and its page about it. */
  source: string;
  sourcePage: string;
  licence: string;
  licenceUrl: string;
  licenceReadAt: string;
  changes: string;
  /** The day of the publisher's file (YYYY-MM-DD). */
  fileOf: string;
  /** When the publisher's server last had this file (ISO time). */
  confirmed: string;
  /** What somebody should look at in it: for the import's report. */
  notes?: string[];
}

/**
 * A file the publisher hasn't confirmed for this long isn't given out: the import then says that the
 * feed failed, and takes its own last good file. Three daily tries may fail before that.
 */
const MAX_AGE_MS = 3 * 86_400_000;

/** The file on the list with this id, if it was confirmed lately. */
async function find(dir: string, id: string, now: number): Promise<ServedFile | undefined> {
  let list: ServedFile[];
  try {
    list = JSON.parse(await readFile(join(dir, "files.json"), "utf8")) as ServedFile[];
    if (!Array.isArray(list)) return undefined;
  } catch {
    return undefined; // (no file yet)
  }
  const file = list.find((f) => f.id === id);
  return file && now - Date.parse(file.confirmed) < MAX_AGE_MS ? file : undefined;
}

/** The answer to a request for `name` ("<id>.zip" or "<id>.json"). */
export async function servedTimetable(
  dir: string,
  name: string,
  request: Request,
  now = Date.now(),
): Promise<Response> {
  const [, id = "", kind] = /^([a-z0-9-]+)\.(zip|json)$/.exec(name) ?? [];
  const file = id ? await find(dir, id, now) : undefined;
  if (!file) return Response.json({ error: "no such file" }, { status: 404 });
  const cache = { "cache-control": "public, max-age=600" };
  if (kind === "json") {
    const { sha256, bytes, ...about } = file;
    return Response.json({ ...about, bytes, sha256 }, { headers: cache });
  }
  const etag = `"${file.sha256}"`;
  const headers = {
    ...cache,
    etag,
    // (the import keeps the day, and the credits page shows it)
    "last-modified": new Date(file.fileOf).toUTCString(),
    // (the import counts a feed's age from here)
    "x-confirmed": file.confirmed,
    // (and takes it only if this is still the address on its list)
    "x-source": file.source,
    ...(file.notes?.length && { "x-notes": encodeURIComponent(JSON.stringify(file.notes)) }),
    link: `<${encodeURI(file.licenceUrl)}>; rel="license", <${file.id}.json>; rel="describedby"`,
  };
  if (request.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers });
  // (the path is made of the list's id and hash, not of the request's text)
  const handle = await open(join(dir, `${file.id}.${file.sha256}.zip`)).catch(() => undefined);
  // (a new list and file came just now: the next request has both)
  if (!handle)
    return Response.json({ error: "try again" }, { status: 503, headers: { "retry-after": "10" } });
  const { size } = await handle.stat();
  if (request.method === "HEAD") await handle.close();
  const body =
    request.method === "HEAD"
      ? null
      : (Readable.toWeb(handle.createReadStream()) as ReadableStream);
  return new Response(body, {
    headers: { ...headers, "content-type": "application/zip", "content-length": String(size) },
  });
}
