// Timetable files our server fetched and passes on: some publishers' servers don't answer GitHub's
// runners, where the timetables are imported, but they answer ours. Only the files on the list that
// scripts/data/transit-feeds.py `serve` writes (files.json) are given out, each with its source and
// licence beside it: /api/v1/timetables/<id>.zip and <id>.json
// (docs/data-sources/transit.md#feeds).
//
// And the transfers.txt of some feeds with the times to change that our timetable has, whose
// publisher's portal asks for them: <id>-transfers.txt, from a list of the same kind that the import
// writes (docs/data-sources/transit-timetable.md#the-times-to-change-we-use-as-files).
import { type FileHandle, open } from "node:fs/promises";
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
/** A list has under 1 KB per file. A longer one isn't read: the import's was uploaded. */
const MAX_LIST_BYTES = 1_000_000;

/** The file on the folder's list with this id. */
async function find(dir: string, id: string): Promise<ServedFile | undefined> {
  let list: ServedFile[];
  let handle: FileHandle | undefined;
  try {
    handle = await open(join(dir, "files.json"));
    if ((await handle.stat()).size > MAX_LIST_BYTES) return undefined;
    list = JSON.parse(await handle.readFile("utf8")) as ServedFile[];
    if (!Array.isArray(list)) return undefined;
  } catch {
    return undefined; // (no file yet)
  } finally {
    await handle?.close();
  }
  // (the hash becomes part of a path, and the import's list was uploaded: a plain word only)
  return list.find((f) => f?.id === id && /^[\w-]+$/.test(f.sha256));
}

/**
 * The answer to a request for `name`: "<id>.zip" from the folder of the publishers' files,
 * "<id>-transfers.txt" from that of the import, or the "….json" of either. The import's folder can be an
 * upload, so nothing in it passes for a publisher's file: the next import would believe it.
 */
export async function servedTimetable(
  dirs: { publishers?: string | undefined; transferTimes?: string | undefined },
  name: string,
  request: Request,
  now = Date.now(),
): Promise<Response> {
  const [, id = "", kind] = /^([a-z0-9-]+)\.(zip|txt|json)$/.exec(name) ?? [];
  const ours = id.endsWith("-transfers");
  const dir = ours ? dirs.transferTimes : dirs.publishers;
  const known = kind === "json" || kind === (ours ? "txt" : "zip");
  const file = dir && known ? await find(dir, id) : undefined;
  // (ours goes with the timetable in use, however old that is)
  if (!dir || !file || !(ours || now - Date.parse(file.confirmed) < MAX_AGE_MS))
    return Response.json({ error: "no such file" }, { status: 404 });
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
  const handle = await open(join(dir, `${file.id}.${file.sha256}.${kind}`)).catch(() => undefined);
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
    headers: {
      ...headers,
      "content-type": ours ? "text/plain; charset=utf-8" : "application/zip",
      "content-length": String(size),
    },
  });
}
