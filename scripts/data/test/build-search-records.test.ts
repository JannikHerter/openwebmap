// scripts/data/build-search-records.sh, the page views it fetches: with the real curl against a server here, and a
// stub `docker` that writes what the container would.
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../build-search-records.sh");
const VIEWS = "qrank.csv.gz";

let root = "";
/** What the server has: the file and its ETag. "broken": half a file and no more. "down": it only says no. */
let views = { etag: '"a"', text: "Q1,10\n", broken: false, down: false };
/** The answers it gave: status and the ETag it was asked with. */
let answers: string[] = [];
let server: Server;
beforeAll(async () => {
  server = createServer((req, res) => {
    const known = req.headers["if-none-match"];
    const status = views.down ? 404 : views.broken ? 200 : known === views.etag ? 304 : 200;
    answers.push(`${status} ${known ?? "-"}`);
    const file = gzipSync(views.text);
    res.writeHead(status, { etag: views.etag });
    res.end(status === 304 ? undefined : views.broken ? file.subarray(0, 12) : file);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-records-"));
  views = { etag: '"a"', text: "Q1,10\n", broken: false, down: false };
  answers = [];
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "in.osm.pbf"), "x");
  const port = (server.address() as AddressInfo).port;
  const stub = (name: string, body: string) => {
    writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}`);
    chmodSync(join(root, "bin", name), 0o755);
  };
  stub(
    "curl",
    `PATH="\${PATH#*:}" exec curl "\${@/#https:\\/\\/qrank.toolforge.org/http:\\/\\/127.0.0.1:${port}}"\n`,
  );
  stub(
    "docker",
    `[ "$1" != run ] || printf '%s\\n' "$@" >"$OWM_DATA/asked"; [ "$1" != run ] || echo records >"$OWM_DATA/records/region.jsonl.zst.part"\n`,
  );
  return () => rmSync(root, { recursive: true });
});

const run = (args = [join(root, "in.osm.pbf")], more = {}) =>
  new Promise<{ code: number; stderr: string }>((done) => {
    const env = {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      OWM_DATA: join(root, "data"),
      ...more,
    };
    execFile("bash", [SCRIPT, ...args], { env }, (error, _stdout, stderr) =>
      done({ code: error ? Number(error.code) : 0, stderr }),
    );
  });
const file = (name: string) => join(root, "data/records", name);
const text = () => gunzipSync(readFileSync(file(VIEWS))).toString();
const older = () => {
  const then = new Date(Date.now() - 40 * 86_400_000);
  utimesSync(file(VIEWS), then, then);
};

it("downloads the page views once, and again only when there are others", async () => {
  expect((await run()).code).toBe(0);
  expect([answers, text()]).toEqual([["200 -"], "Q1,10\n"]);

  // less than a month old: nobody is asked
  expect((await run()).code).toBe(0);
  expect(answers).toHaveLength(1);

  // a month later the server has the same: nothing is sent, and it isn't asked again for a month
  older();
  expect((await run()).code).toBe(0);
  expect(answers[1]).toBe('304 "a"');
  expect([text(), Date.now() - statSync(file(VIEWS)).mtimeMs < 86_400_000]).toEqual([
    "Q1,10\n",
    true,
  ]);

  older();
  views = { etag: '"b"', text: "Q1,20\n", broken: false, down: false };
  expect((await run()).code).toBe(0);
  expect([answers[2], text()]).toEqual(['200 "a"', "Q1,20\n"]);
  older();
  await run();
  expect(answers[3]).toBe('304 "b"');
  expect(readdirSync(join(root, "data/records")).sort()).toEqual([
    "qrank.csv.gz",
    "qrank.etag",
    "region.jsonl.zst",
  ]);
});

it("keeps the page views it has when half a file comes, and asks for the whole one again", async () => {
  await run();
  older();
  views = { etag: '"b"', text: "Q1,20\n", broken: true, down: false };
  const half = await run();
  expect([half.code, text()]).toEqual([0, "Q1,10\n"]);
  expect(half.stderr).toContain("using those of");
  views.broken = false;
  await run();
  expect([answers.at(-1), text()]).toEqual(['200 "a"', "Q1,20\n"]);
});

it("doesn't take the rest of an earlier run for the new page views when the server says no", async () => {
  await run();
  older();
  writeFileSync(file(`${VIEWS}.part`), gzipSync("Q1,5\n"));
  writeFileSync(file("qrank.etag.part"), '"old"');
  views.down = true;
  expect([(await run()).code, text()]).toEqual([0, "Q1,10\n"]);
  expect(readFileSync(file("qrank.etag"), "utf8")).toContain('"a"');
});

it("without any page views it stops instead of making records without them", async () => {
  views.broken = true;
  expect((await run()).code).toBe(1);
  expect(existsSync(file("region.jsonl.zst"))).toBe(false);
});

it("takes the overseas areas with the region, but not with a file of its own", async () => {
  const asked = () => readFileSync(join(root, "data/asked"), "utf8").trim().split("\n");
  const overseas = () => asked().filter((a) => a.startsWith("/overseas/"));
  await run();
  expect(overseas()).toEqual([]);

  // (all there already: nothing to download)
  const dir = join(root, "data/osm/overseas");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "data/valhalla"));
  writeFileSync(join(root, "data/valhalla/region.osm.pbf"), "x");
  const print = `source "$1"; printf '%s\\n' "\${SEARCH_FILES[@]}"; echo "\${SEARCH_EXTRACTS[0]#* }"`;
  const regions = resolve(import.meta.dirname, "../regions.sh");
  const env = { ...process.env, OWM_COUNTRIES: "nl" };
  const out = execFileSync("bash", ["-euc", print, "bash", regions], { encoding: "utf8", env });
  const files = out.trim().split("\n");
  const boxes = files.pop() as string;
  for (const f of files) writeFileSync(join(dir, f), "x");
  writeFileSync(join(dir, "central-america.boxes"), `${boxes.replaceAll(";", " ")}\n`);
  expect(await run([], { OWM_COUNTRIES: "nl" })).toMatchObject({ code: 0 });
  expect(overseas()).toEqual(files.map((f) => `/overseas/${f}`));
  expect(asked()).toContain(`${dir}:/overseas:ro`);

  const none = { OWM_COUNTRIES: "nl", RECORDS_OVERSEAS: "none" };
  expect(await run([], none)).toMatchObject({ code: 0 });
  expect(overseas()).toEqual([]);
  expect(await run([], { OWM_COUNTRIES: "de" })).toMatchObject({ code: 0 });
  expect(overseas()).toEqual([]);
});
