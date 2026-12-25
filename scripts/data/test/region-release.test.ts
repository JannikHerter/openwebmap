// scripts/data/region-release.py: what the runners pack comes out the same on the serve host,
// also after a cut or a broken download, and the workflow is started and followed through
// GitHub's API. Against a small HTTP server that plays GitHub (API and release assets).
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../region-release.py");
const REPO = "owner/map";
const GENERATION = "data-20261223-1200";

let root = "";
let server: Server;
let url = "";
let answer: (req: IncomingMessage, res: ServerResponse, body: string) => void;
let requests: string[] = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "owm-release-"));
  requests = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      requests.push(`${req.method} ${req.url}${req.headers.range ? ` ${req.headers.range}` : ""}`);
      answer(req, res, body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(root, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}, script = SCRIPT) {
  return new Promise<{ code: number; out: string }>((done) => {
    execFile(
      "python3",
      ["-I", script, ...args],
      {
        env: {
          PATH: process.env.PATH ?? "",
          GITHUB_API: url,
          RELEASE_URL: url,
          POLL_S: "0.01",
          ...env,
        },
      },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code) : 0, out: stdout + stderr }),
    );
  });
}

/** Serves the release's files, with ranges as GitHub does. */
function serveAssets(req: IncomingMessage, res: ServerResponse) {
  const name = (req.url ?? "").split("/").at(-1) ?? "";
  const file = join(root, "release", name);
  if (!existsSync(file)) return res.writeHead(404).end();
  const all = readFileSync(file);
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
  if (from)
    res.writeHead(206, { "Content-Range": `bytes ${from}-${all.length - 1}/${all.length}` });
  res.end(all.subarray(from));
}

const data = (path = "") => join(root, "data", path);
const chunks = () => readdirSync(join(root, "release")).filter((f) => f.includes(".zst."));

/** A part "layers" of ~50 KB in chunks of 20 KB, described in generation.json. */
async function release() {
  mkdirSync(data("tiles/junctions"), { recursive: true });
  writeFileSync(data("tiles/overlays.pmtiles"), randomBytes(45_000));
  writeFileSync(data("tiles/junctions/cycling-1-2.json"), "[]");
  writeFileSync(data("tiles/lez.geojson.br"), "zones");
  const env = { CHUNK_BYTES: "20000" };
  const packed = await run(["pack", "layers", data(), join(root, "release"), "tiles"], env);
  expect(packed.code, packed.out).toBe(0);
  const sealed = await run([
    ...["seal", join(root, "release"), join(root, "release/generation.json"), "layers"],
    ...[`generation=${GENERATION}`, "osm_date=261222"],
  ]);
  expect(sealed.code, sealed.out).toBe(0);
  const described = JSON.parse(readFileSync(join(root, "release/generation.json"), "utf8"));
  writeFileSync(join(root, "generation.json"), JSON.stringify({ ...described, url }));
}
const fetchPart = (env = {}) =>
  run(["fetch", join(root, "generation.json"), "layers", join(root, "got")], env);
const same = () => execFileSync("diff", ["-r", data(), join(root, "got")], { encoding: "utf8" });

it("packs into chunks and gets the same files back, with their times", async () => {
  await release();
  answer = serveAssets;
  expect(chunks().length).toBeGreaterThan(1);
  const r = await fetchPart();
  expect(r.code, r.out).toBe(0);
  expect(same()).toBe("");
  expect(Math.floor(statSync(join(root, "got/tiles/overlays.pmtiles")).mtimeMs / 1000)).toBe(
    Math.floor(statSync(data("tiles/overlays.pmtiles")).mtimeMs / 1000),
  );
  // nothing left of the way there, and nothing to do the second time
  expect(readdirSync(root).sort()).toEqual(["data", "generation.json", "got", "release"]);
  requests = [];
  expect((await fetchPart()).code).toBe(0);
  expect(requests).toEqual([]);
});

it("resumes a chunk that was cut, and loads a broken one again", async () => {
  await release();
  answer = serveAssets;
  const [first = "", second = ""] = chunks();
  mkdirSync(join(root, "got.chunks"));
  const whole = readFileSync(join(root, "release", first));
  writeFileSync(join(root, "got.chunks", `${first}.part`), whole.subarray(0, 5000));
  // as long as the real one, with other bytes
  const size = statSync(join(root, "release", second)).size;
  writeFileSync(join(root, "got.chunks", `${second}.part`), randomBytes(size));
  const r = await fetchPart();
  expect(r.code, r.out).toBe(0);
  expect(requests).toContain(`GET /${first} bytes=5000-`);
  expect(requests).not.toContain(`GET /${first}`);
  expect(requests).toContain(`GET /${second}`);
  expect(r.out).toContain("wrong checksum");
  expect(same()).toBe("");
});

it("goes on where a connection dropped, and from the start with a server that can't", async () => {
  await release();
  const [first = ""] = chunks();
  const all = readFileSync(join(root, "release", first));
  for (const ranges of [true, false]) {
    requests = [];
    answer = (req, res) => {
      const mine = requests.filter((r) => r.startsWith(`GET /${first}`));
      if (req.url !== `/${first}` || (ranges && mine.length > 1)) return serveAssets(req, res);
      if (mine.length > 1) return res.end(all);
      // half of it, then the connection is gone
      res.writeHead(200, { "Content-Length": all.length });
      res.write(all.subarray(0, 8000), () => res.socket?.end());
    };
    const r = await fetchPart();
    expect(r.code, r.out).toBe(0);
    expect(requests.filter((q) => q.startsWith(`GET /${first}`))).toEqual([
      `GET /${first}`,
      `GET /${first} bytes=8000-`,
      ...(ranges ? [] : [`GET /${first}`]),
    ]);
    expect(same()).toBe("");
    rmSync(join(root, "got"), { recursive: true });
  }
});

it("leaves nothing that looks complete when a file isn't what the generation says", async () => {
  await release();
  answer = serveAssets;
  const path = join(root, "generation.json");
  const g = JSON.parse(readFileSync(path, "utf8"));
  g.parts.layers.files[0].sha256 = "0".repeat(64);
  writeFileSync(path, JSON.stringify(g));
  const r = await fetchPart();
  expect(r.code).toBe(1);
  expect(r.out).toContain("differs from its checksum");
  expect(existsSync(join(root, "got"))).toBe(false);
});

it("refuses paths that leave the folder", async () => {
  await release();
  answer = serveAssets;
  const path = join(root, "generation.json");
  for (const bad of ["../x", "/etc/x", "tiles/../../x", ".ssh/x"]) {
    const g = JSON.parse(readFileSync(path, "utf8"));
    g.parts.layers.files[0].path = bad;
    writeFileSync(path, JSON.stringify(g));
    const r = await fetchPart();
    expect(r.code, bad).toBe(1);
    expect(r.out).toContain("unexpected path");
  }
  // root mounts packed.erofs: one that comes with a release must not get there
  for (const image of ["tiles/packed.erofs", "tiles/packed.sha256", "tiles/packed/x"]) {
    const g = JSON.parse(readFileSync(path, "utf8"));
    g.parts.layers.files[0].path = image;
    writeFileSync(path, JSON.stringify(g));
    const r = await fetchPart();
    expect(r.code, image).toBe(1);
    expect(r.out).toContain("must not bring packed files");
  }
  // the times go into a list that is read line by line
  const timed = JSON.parse(readFileSync(path, "utf8"));
  timed.parts.layers.files[0].path = "tiles/x";
  timed.parts.layers.files[0].mtime = "1\nabc 1 ../../evil";
  writeFileSync(path, JSON.stringify(timed));
  expect((await fetchPart()).out).toContain("unexpected time of tiles/x");
  delete timed.parts.layers.files[0].mtime;
  writeFileSync(path, JSON.stringify(timed));
  const g = JSON.parse(readFileSync(path, "utf8"));
  g.parts.layers.files[0].path = "tiles/x";
  g.parts.layers.chunks[0].name = "../layers.tar.zst.000";
  writeFileSync(path, JSON.stringify(g));
  expect((await fetchPart()).out).toContain("unexpected chunk name");
});

it("starts the workflow, runs its failed jobs again and waits for the release", async () => {
  await release();
  const state = join(root, "state.json");
  let runs = 0;
  let sent = "";
  answer = (req, res, body) => {
    const json = (value: unknown, status = 200) => res.writeHead(status).end(JSON.stringify(value));
    if (req.url?.endsWith("/dispatches")) {
      sent = `${req.headers.authorization} ${body}`;
      return json({ workflow_run_id: 7, html_url: "https://example.org/7" });
    }
    if (req.url?.endsWith("/rerun-failed-jobs")) return json({}, 201);
    if (req.url?.includes("/releases/tags/")) {
      if (runs < 3) return json({ message: "Not Found" }, 404);
      const size = statSync(join(root, "release/generation.json")).size;
      return json({ assets: [{ name: "generation.json", size }] });
    }
    if (req.url?.endsWith("/actions/runs/7")) {
      runs += 1;
      const conclusion = runs === 1 ? "failure" : null;
      return json({ status: runs === 1 ? "completed" : "in_progress", conclusion, html_url: "" });
    }
    return serveAssets(req, res);
  };
  const env = { GITHUB_TOKEN: "secret" };
  const started = await run(["start", REPO, GENERATION, state, "countries=be lu"], env);
  expect(started.code, started.out).toBe(0);
  expect(sent).toBe(
    `Bearer secret {"ref": "main", "inputs": {"generation": "${GENERATION}", "countries": "be lu"}}`,
  );
  const waited = await run(["wait", REPO, GENERATION, state, join(root, "g.json")], env);
  expect(waited.code, waited.out).toBe(0);
  expect(requests.filter((r) => r.endsWith("/rerun-failed-jobs"))).toHaveLength(1);
  expect(started.out + waited.out).not.toContain("secret");
  expect(JSON.parse(readFileSync(join(root, "g.json"), "utf8"))).toMatchObject({
    generation: GENERATION,
    osm_date: "261222",
    url: `${url}/${GENERATION}`,
  });
});

it("asks nothing more until the time GitHub names when its rate limit is used up", async () => {
  const state = join(root, "state.json");
  answer = (_req, res) => {
    if (requests.length === 1) return res.writeHead(403, { "Retry-After": "1" }).end("{}");
    if (requests.length === 2) {
      const reset = String(Math.floor(Date.now() / 1000));
      const headers = { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": reset };
      return res.writeHead(403, headers).end("{}");
    }
    return res.end(JSON.stringify({ workflow_run_id: 7 }));
  };
  const r = await run(["start", REPO, GENERATION, state], { GITHUB_TOKEN: "secret" });
  expect(r.code, r.out).toBe(0);
  expect(requests).toHaveLength(3);
  expect(r.out.match(/rate limit is used up/g)).toHaveLength(2);
  expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ run: 7, reruns: 0 });
});

it("says at once that the token may not start the workflow, or is no longer valid", async () => {
  const state = join(root, "state.json");
  answer = (_req, res) => res.writeHead(403).end("Resource not accessible");
  const env = { GITHUB_TOKEN: "secret" };
  const started = await run(["start", REPO, GENERATION, state], env);
  expect(started.out).toContain("dispatch refused (HTTP 403): Resource not accessible");
  expect(requests).toHaveLength(1);

  writeFileSync(state, JSON.stringify({ run: 7, reruns: 0 }));
  answer = (_req, res) => res.writeHead(401).end("{}");
  const waited = await run(["wait", REPO, GENERATION, state, join(root, "g.json")], env);
  expect(waited.code).toBe(1);
  expect(waited.out).toContain("HTTP 401");
});

it("gives up when the jobs keep failing, and says which run", async () => {
  const state = join(root, "state.json");
  writeFileSync(state, JSON.stringify({ run: 7, reruns: 2 }));
  answer = (req, res) => {
    if (req.url?.includes("/releases/")) return res.writeHead(404).end("{}");
    const run = { status: "completed", conclusion: "failure", html_url: "https://example.org/7" };
    return res.end(JSON.stringify(run));
  };
  const args = ["wait", REPO, GENERATION, state, join(root, "g.json")];
  const r = await run(args, { GITHUB_TOKEN: "secret" });
  expect(r.code).toBe(3);
  expect(r.out).toContain("the run ended with failure: https://example.org/7");
});

it("finds the run by its name if the answer to the start didn't say it", async () => {
  const state = join(root, "state.json");
  writeFileSync(state, JSON.stringify({ run: null, reruns: 2 }));
  answer = (req, res) => {
    if (req.url?.includes("/releases/")) return res.writeHead(404).end("{}");
    if (req.url?.includes("/workflows/")) {
      const named = [
        { id: 8, display_title: `Region data ${GENERATION}-2` },
        { id: 7, display_title: `Region data ${GENERATION}` },
      ];
      return res.end(JSON.stringify({ workflow_runs: named }));
    }
    const run = { status: "completed", conclusion: "failure", html_url: req.url };
    return res.end(JSON.stringify(run));
  };
  const args = ["wait", REPO, GENERATION, state, join(root, "g.json")];
  const r = await run(args, { GITHUB_TOKEN: "secret" });
  expect(r.out).toContain(`/repos/${REPO}/actions/runs/7`);
});

it("packs no odd names", async () => {
  mkdirSync(data("tiles"), { recursive: true });
  writeFileSync(data("tiles/a b.json"), "x");
  const r = await run(["pack", "layers", data(), join(root, "release"), "tiles"]);
  expect(r.code).toBe(1);
  expect(r.out).toContain("unexpected path");
});

it("hands the files that are packed on arrival to pack-stream.py, not to the disk", async () => {
  mkdirSync(data("graph/bounds"), { recursive: true });
  const [bounds, tiles] = [randomBytes(1 << 20), randomBytes(3 << 20)];
  writeFileSync(data("graph/bounds/road.bounds"), bounds);
  writeFileSync(data("graph/bounds/small.bounds"), "small");
  writeFileSync(data("graph/config.json"), "{}");
  writeFileSync(data("graph/tiles.tar"), tiles);
  const out = join(root, "release");
  await run(["pack", "routing", data(), out, "graph"]);
  await run(["seal", out, join(out, "generation.json"), "routing", `generation=${GENERATION}`]);
  const described = JSON.parse(readFileSync(join(out, "generation.json"), "utf8"));
  writeFileSync(join(root, "generation.json"), JSON.stringify({ ...described, url }));
  answer = serveAssets;
  // the real one needs FUSE; this one writes down what it gets
  const script = join(root, "region-release.py");
  copyFileSync(SCRIPT, script);
  const stub = (exit: number) =>
    writeFileSync(
      join(root, "pack-stream.py"),
      `#!/bin/bash\ncat >"$1"; cp "$2" "${root}/list"; exit ${exit}\n`,
      { mode: 0o755 },
    );
  const part = [join(root, "generation.json"), "routing"];
  const packed = ["graph", "bounds/*.bounds", "tiles.tar"];

  // a failed packing leaves nothing that looks complete, nor a hanging download: 4, not 1
  for (const start of [
    () => rmSync(join(root, "pack-stream.py"), { force: true }),
    () => stub(1),
  ]) {
    start();
    const failed = await run(["fetch", ...part, join(root, "got"), ...packed], {}, script);
    expect(failed.code, failed.out).toBe(4);
    expect(failed.out).toContain("packing failed");
    expect(existsSync(join(root, "got"))).toBe(false);
  }

  stub(0);
  const r = await run(["fetch", ...part, join(root, "got"), ...packed], {}, script);
  expect(r.code, r.out).toBe(0);
  const got = join(root, "got/graph");
  expect(readdirSync(got, { recursive: true }).sort()).toEqual(
    ["bounds", "bounds/small.bounds", "config.json", "packed.erofs", "packed.sha256"].sort(),
  );
  expect(readFileSync(join(got, "packed.erofs")).equals(Buffer.concat([bounds, tiles]))).toBe(true);
  const time = (f: string) => Math.floor(statSync(data(`graph/${f}`)).mtimeMs / 1000);
  expect(JSON.parse(readFileSync(join(root, "list"), "utf8"))).toEqual([
    { name: "bounds.road.bounds", size: bounds.length, mtime: time("bounds/road.bounds") },
    { name: "tiles.tar", size: tiles.length, mtime: time("tiles.tar") },
  ]);
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  expect(readFileSync(join(got, "packed.sha256"), "utf8")).toBe(
    `${sha(bounds)} ${time("bounds/road.bounds")} bounds/road.bounds\n` +
      `${sha(tiles)} ${time("tiles.tar")} tiles.tar\n`,
  );
});

it("keeps little of a large file in the page cache, read or written, and all of it on the disk", () => {
  const path = join(root, "large");
  const out = execFileSync(
    "python3",
    [
      "-I",
      "-c",
      `
import hashlib, importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location("release", sys.argv[1])
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
release.DROP = 3 * release.BLOCK
data = os.urandom(10 * release.BLOCK + 5)
calls = []
release.os.fsync = lambda fd: calls.append(["disk", os.fstat(fd).st_size])
release.os.posix_fadvise = lambda fd, start, length, advice: calls.append(
    ["drop", start, length, advice == os.POSIX_FADV_DONTNEED])
with open(sys.argv[2], "xb") as f:
    blocks = (data[i : i + release.BLOCK] for i in range(0, len(data), release.BLOCK))
    for block in release.passing(f, blocks):
        f.write(block)
written, calls[:] = list(calls), []
assert release.sha256(sys.argv[2]) == hashlib.sha256(data).hexdigest()
print(json.dumps([written, len(calls)]))
`,
      SCRIPT,
      path,
    ],
    { encoding: "utf8" },
  );
  const [written, read] = JSON.parse(out);
  const mib = 1 << 20;
  // what was written so far is on the disk each time before it is dropped
  expect(written).toEqual(
    [3 * mib, 6 * mib, 9 * mib, 10 * mib + 5].flatMap((size) => [
      ["disk", size],
      ["drop", 0, 0, true],
    ]),
  );
  expect(read).toBe(8);
});

it("has every file on the disk before the folder gets its name, and out of the page cache", async () => {
  await release();
  answer = serveAssets;
  // the script as it is, and what it asks the system for
  const watched = join(root, "watched.py");
  writeFileSync(
    watched,
    `
import importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location("release", ${JSON.stringify(SCRIPT)})
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
calls = [["limit", "", release.DROP]]
path = lambda fd: os.path.relpath(os.readlink(f"/proc/self/fd/{fd}"), ${JSON.stringify(root)})
fsync, rename, replace = os.fsync, os.rename, os.replace
def synced(fd):
    calls.append(["disk", path(fd), os.fstat(fd).st_size])
    fsync(fd)
def renamed(old, new):
    calls.append(["name", os.path.relpath(new, ${JSON.stringify(root)}), 0])
    rename(old, new)
os.fsync = synced
os.rename = os.replace = renamed
os.posix_fadvise = lambda fd, *_: calls.append(["drop", path(fd), os.fstat(fd).st_size])
release.main(*sys.argv[1:])
json.dump(calls, open(${JSON.stringify(join(root, "calls.json"))}, "w"))
`,
  );
  const r = await run(
    ["fetch", join(root, "generation.json"), "layers", join(root, "got")],
    {},
    watched,
  );
  expect(r.code, r.out).toBe(0);
  expect(same()).toBe("");
  const calls = JSON.parse(readFileSync(join(root, "calls.json"), "utf8")) as [
    string,
    string,
    number,
  ][];
  expect(calls[0]?.[2]).toBeLessThanOrEqual(64 << 20);
  const before = (what: string, name: string) =>
    calls
      .slice(
        0,
        calls.findIndex(([call, path]) => call === "name" && path === name),
      )
      .filter(([call]) => call === what)
      .map(([, path, size]) => `${path} ${size}`);
  const files = [
    "tiles/overlays.pmtiles",
    "tiles/junctions/cycling-1-2.json",
    "tiles/lez.geojson.br",
  ];
  for (const file of files) {
    const whole = `got.partial/${file} ${statSync(data(file)).size}`;
    expect(before("disk", "got")).toContain(whole);
    expect(before("drop", "got")).toContain(whole);
  }
  for (const chunk of chunks()) {
    const size = statSync(join(root, "release", chunk)).size;
    // as it arrives and when it is checked; then when it is unpacked
    const arrived = `got.chunks/${chunk}.part ${size}`;
    expect(before("disk", `got.chunks/${chunk}`).filter((c) => c === arrived)).toHaveLength(2);
    expect(before("drop", `got.chunks/${chunk}`).filter((c) => c === arrived)).toHaveLength(2);
    expect(before("drop", "got")).toContain(`got.chunks/${chunk} ${size}`);
  }
});
