// A temporary checkout and a local timetable server for each test.
import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach } from "vitest";

export const SCRIPTS = resolve(import.meta.dirname, "..");
export const TODAY = "2026-12-23";

export interface Feed {
  id: string;
  country: string;
  url: string;
  fetch?: "server";
  licence?: string;
  licence_at?: string;
  credit?: string;
  credit_url?: string;
  credit_times?: true;
  notice?: string;
  required?: boolean;
  max_age_days?: number;
  drop_agencies?: string[];
  only_agencies?: string[];
  replaces?: Record<string, string[]>;
  replaces_lines?: Record<string, string[]>;
  rail_class?: string;
  rail_name?: string;
  rail_lines?: string;
  not_in?: string;
  not_in_m?: number;
  trip_transfers?: "drop";
  filler_transfer?: number;
  share_transfers?: true;
  bus_class?: string;
  bus_lines?: string;
  headsigns?: string;
  rt?: string[];
  rt_licence?: string;
  rt_trips?: false;
  rt_adapter?: string | (string | null)[];
  rt_licence_at?: string;
  off?: string;
  waits_for?: string;
  positions?: { credit: string; credit_url: string; licence: string }[];
}

export const python = (code: string, ...args: string[]) =>
  execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8" });

/** A GTFS zip: `trips` trips on every day of `from` to `to` (YYYYMMDD). */
export function gtfs(
  trips: number,
  from = "20261201",
  to = "20270301",
  files = {},
  written = "1980-01-01",
  prefix = "",
): Buffer {
  const all: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nA,A,https://a,Europe/Berlin\n",
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\ns1,A,50,8\ns2,B,50.1,8\n",
    "routes.txt": "route_id,agency_id,route_short_name,route_type\nr,A,1,3\n",
    "calendar.txt":
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
      `d,1,1,1,1,1,1,1,${from},${to}\n`,
    "trips.txt": `route_id,service_id,trip_id\n${Array.from({ length: trips }, (_, i) => `r,d,t${i}\n`).join("")}`,
    "stop_times.txt":
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt0,8:00:00,8:00:00,s1,1\nt0,8:10:00,8:10:00,s2,2\n",
    ...files,
  };
  return execFileSync(
    "python3",
    [
      "-I",
      "-c",
      "import json, sys, zipfile\n" +
        "with zipfile.ZipFile(sys.stdout.buffer, 'w', zipfile.ZIP_DEFLATED) as z:\n" +
        "    for n, t in json.load(sys.stdin).items():\n" +
        "        if t is not None: z.writestr(zipfile.ZipInfo(sys.argv[2]+n, (*map(int, sys.argv[1].split('-')), 0, 0, 0)), t)",
      written,
      prefix,
    ],
    { input: JSON.stringify(all) },
  );
}

export let root = "";
let server: Server;
export let host = "";
/** What the server has: path → file, its date and tag. No entry: 404. */
export let files: Record<
  string,
  {
    body: Buffer;
    date?: string;
    etag?: string;
    confirmed?: string;
    source?: string;
    status?: number;
    slow?: boolean;
    notes?: unknown;
    /** It never answers. */
    silent?: boolean;
  }
> = {};
export let asked: { path: string; ims?: string; etag?: string }[] = [];
/** Set: requests wait for it. */
let gate: Promise<void> | undefined;
export function holdRequests() {
  const { promise, resolve } = Promise.withResolvers<void>();
  gate = promise;
  return resolve;
}
export let open = 0;
export let mostOpen = 0;

export const feedDir = () => join(root, "data/transit/feeds");
export const zipPath = (id: string) => join(feedDir(), `${id}.gtfs.zip`);
export const state = () => JSON.parse(readFileSync(join(feedDir(), "state.json"), "utf8"));

export function list(...feeds: Partial<Feed>[]) {
  const lines = feeds.map((f) =>
    JSON.stringify({
      country: "de",
      url: `${host}/${f.id}.zip`,
      credit: `${f.id} & Co`,
      licence: "CC-BY-4.0",
      ...f,
    }),
  );
  writeFileSync(join(root, "scripts/data/transit-feeds.jsonl"), `${lines.join("\n")}\n`);
}

/** scripts/data of main as a trial has it: its list (now this test's) and its transit-store.py. */
export function mainsCopy(store = "") {
  const folder = mkdtempSync(join(root, "main-"));
  copyFileSync(join(root, "scripts/data/transit-feeds.jsonl"), join(folder, "transit-feeds.jsonl"));
  writeFileSync(join(folder, "transit-store.py"), store);
  return folder;
}

/** The config.yml of an import with these feeds, as import-transit.sh writes it. */
export function imports(...paths: string[]) {
  mkdirSync(join(root, "data/transit/build"), { recursive: true });
  const feeds = paths.map(
    (p) => `    ${/([\w-]+)(\.gtfs\.zip)?$/.exec(p)?.[1]}:\n      path: ${p}\n`,
  );
  writeFileSync(
    join(root, "data/transit/build/config.yml"),
    `timetable:\n  datasets:\n${feeds.join("")}`,
  );
}

export function run(args: string[], env: Record<string, string> = {}, script = "transit-feeds.py") {
  return new Promise<{ code: number; out: string }>((done) =>
    execFile(
      "python3",
      ["-I", join(root, "scripts/data", script), ...args],
      { env: { PATH: process.env.PATH ?? "", OWM_TODAY: TODAY, TRANSIT_COUNTRIES: "de", ...env } },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    ),
  );
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "owm-transit-feeds-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  for (const f of [
    "transit-feeds.py",
    "transit-join-days.py",
    "transit-prepare-feed.py",
    "transit-store.py",
    "transit-hosts.json",
    "transit-transfer-times.py",
  ]) {
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  }
  files = {};
  asked = [];
  gate = undefined;
  open = mostOpen = 0;
  server = createServer(async (req, res) => {
    const path = req.url ?? "";
    asked.push({
      path,
      ims: req.headers["if-modified-since"],
      etag: req.headers["if-none-match"] as string | undefined,
    });
    mostOpen = Math.max(mostOpen, ++open);
    await gate;
    const f = files[path];
    // (slower than the tests' time for a connection)
    if (f?.slow) await new Promise((done) => setTimeout(done, 1500));
    open--;
    if (!f) return res.writeHead(404).end();
    if (f.status) return res.writeHead(f.status).end();
    if (f.silent) return;
    const confirmed = {
      ...(f.confirmed && { "x-confirmed": f.confirmed }),
      ...(f.notes !== undefined && { "x-notes": encodeURIComponent(JSON.stringify(f.notes)) }),
      // (as our server: the publisher's address)
      ...(path.startsWith("/served/") && {
        "x-source": f.source ?? `${host}${path.slice("/served".length)}`,
      }),
    };
    if (f.etag && req.headers["if-none-match"] === f.etag)
      return res.writeHead(304, { ...confirmed }).end();
    // curl's -z drops an answer that is not newer than the file, whatever the server says
    res.writeHead(200, {
      ...confirmed,
      "content-length": f.body.length,
      ...(f.date && { "last-modified": new Date(f.date).toUTCString() }),
      ...(f.etag && { etag: f.etag }),
    });
    res.end(f.body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
});
