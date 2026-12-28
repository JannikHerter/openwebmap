// scripts/data/import-geocoder.sh, the swap and its rollback: the script runs in a temporary
// checkout (its data/ is a temporary folder) against a stub `docker`, a stub `docker compose`
// and a stub geocoder. Like the real one (Engine::open), the stub geocoder only answers when
// the index's format is the one its image reads.
import { execFile } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "..");

let root = "";
const G = () => join(root, "data/geocoder");
const read = (path: string) =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8").trim() : undefined;
/** Which build an index directory holds ("old", "new"), or undefined if it doesn't exist. */
const build = (dir: string) => {
  const meta = read(`data/geocoder/${dir}/meta.json`);
  return meta ? (JSON.parse(meta) as { build: string }).build : undefined;
};
/** The image the stub geocoder container runs (an image id: sha256:v<index format>). */
const running = () => read("state/container");
const tagged = (tag: string) => read(`state/tags/${tag.replace(/[/:]/g, "_")}`);

/** The stub geocoder rejects the new index even when it can read it (e.g. out of memory). */
let rejectNew = false;
let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((_req, res) => {
    const image = running();
    const meta = read("data/geocoder/index/meta.json");
    const index = meta ? (JSON.parse(meta) as { version: number; build: string }) : undefined;
    const ok =
      image !== undefined &&
      index !== undefined &&
      image === `sha256:v${index.version}` &&
      !(rejectNew && index.build === "new");
    if (ok) res.end('{"type":"FeatureCollection","features":[{"type":"Feature"}]}');
    else res.writeHead(502).end("bad gateway");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const candidate = {
  build: "new",
  docs: 100,
  housenumbers: 100,
  country_codes: ["de", "ch", "li"],
  country_docs: [80, 10, 10],
  country_housenumbers: [80, 10, 10],
};

const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}`);
  chmodSync(path, 0o755);
};

beforeEach(() => {
  rejectNew = false;
  root = mkdtempSync(join(tmpdir(), "owm-import-geocoder-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  for (const f of ["import-geocoder.sh", "check-search-index.py"]) {
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  }
  // Two files cover three countries. A successful download can still miss Liechtenstein.
  writeFileSync(
    join(root, "scripts/data/regions.sh"),
    "PHOTON_COUNTRIES=(europe/germany europe/switzerland-liechtenstein)\nOVERTURE_COUNTRIES=(DE CH LI)\n",
  );
  mkdirSync(join(root, "data/photon"), { recursive: true });
  for (const c of ["germany", "switzerland-liechtenstein"])
    writeFileSync(join(root, `data/photon/${c}.jsonl.zst`), "");
  // the live index: format 1, served by the image that reads format 1
  mkdirSync(join(G(), "index"), { recursive: true });
  writeFileSync(
    join(G(), "index/meta.json"),
    '{\n  "version": 1,\n  "docs": 100,\n  "build": "old"\n}\n',
  );
  mkdirSync(join(root, "state/tags"), { recursive: true });
  writeFileSync(join(root, "state/tags/openwebmap_geocoder_local"), "sha256:v1");
  writeFileSync(join(root, "state/container"), "sha256:v1");
  const S = join(root, "state");
  mkdirSync(join(root, "bin"));
  // docker: images are ids "sha256:v<format>" behind tags (state/tags/<name>); a build
  // writes an index of its image's format
  stub(
    join(root, "bin/docker"),
    `S="${S}"
resolve() { case "$1" in sha256:*) echo "$1" ;; *) cat "$S/tags/$(echo "$1" | tr '/:' '__')" ;; esac; }
echo "docker $*" >>"$S/calls.log"
case "$1" in
  rm) exit 0 ;;
  inspect)
    case "$3" in
      # started from infra/compose.images.yml, while the import builds with the default file
      *Config.Image*) echo ghcr.io/example/openwebmap/geocoder:0123abc ;;
      *) cat "$S/container" ;;
    esac ;;
  tag) resolve "$2" >"$S/tags/$(echo "$3" | tr '/:' '__')" ;;
  image) [ "$2" = inspect ] && resolve "$5" ;;
  run)
    case "$*" in
      # like the real one: the usage text, exit code 2
      *--help*) [ -n "$STUB_NO_FACILITIES" ] || echo "usage: --facilities"; [ -n "$STUB_CONFLATE" ] && echo "  geocoder conflate --index DIR"; exit 2 ;;
      *"geocoder build"*)
        geo=$(echo "$*" | sed -n 's/.* -v \\([^ ]*\\):\\/data .*/\\1/p')
        format=$(resolve "\${STUB_IMAGE:-openwebmap/geocoder:local}" | sed 's/sha256:v//')
        mkdir -p "$geo/new"
        # Insert the version just after the opening brace.
        printf '{"version": %s, %s\\n' "$format" "\${STUB_META#?}" >"$geo/new/meta.json" ;;
      *) echo '{"features":[{"type":"Feature"}]}' ;;
    esac ;;
esac
`,
  );
  // docker compose: build tags the new binary (format 2), up recreates the container on the
  // tagged image (STUB_UP=fail-first: the first up fails, after removing the old container)
  stub(
    join(root, "compose"),
    `S="${S}"
echo "compose $*" >>"$S/calls.log"
case "$1" in
  build) echo sha256:v2 >"$S/tags/openwebmap_geocoder_local" ;;
  config) [ "$2" = --images ] && echo openwebmap/geocoder:local ;;
  ps) [ -e "$S/container" ] && echo 0123abcd ;;
  up)
    if [ "$STUB_UP" = fail-first ] && [ ! -e "$S/up-failed" ]; then
      touch "$S/up-failed"; rm "$S/container"; exit 1
    fi
    cp "$S/tags/openwebmap_geocoder_local" "$S/container" ;;
esac
exit 0
`,
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function importGeocoder(env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      "bash",
      [join(root, "scripts/data/import-geocoder.sh")],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          COMPOSE: join(root, "compose"),
          GEOCODER_URL: `http://127.0.0.1:${port}`,
          HEALTH_TIMEOUT: "0",
          STUB_META: JSON.stringify(candidate),
          ...env,
        },
        timeout: 30_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("import-geocoder.sh", () => {
  it("requires every country even with a growing total and shrink allowed", async () => {
    const r = await importGeocoder({
      GEOCODER_ALLOW_SHRINK: "1",
      STUB_META: JSON.stringify({ docs: 110, country_codes: ["de", "ch"] }),
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("no documents for li");
    expect(build("index")).toBe("old");
  });

  it("builds from our own records only when it is told to", async () => {
    const dumps = () => read("state/calls.log")?.match(/\/dumps\/\S+/g);
    const missing = await importGeocoder({ GEOCODER_RECORDS: "own" });
    expect(missing.code).not.toBe(0);
    expect(missing.out).toContain("run scripts/data/build-search-records.sh");
    expect(build("index")).toBe("old");

    mkdirSync(join(root, "data/records"));
    writeFileSync(join(root, "data/records/region.jsonl.zst"), "");
    const own = await importGeocoder({ GEOCODER_RECORDS: "own", GEOCODER_STAGE: "1" });
    expect(own.code, own.out).toBe(0);
    expect(dumps()).toEqual(["/dumps/region.jsonl.zst"]);

    rmSync(join(root, "state/calls.log"));
    await importGeocoder({ GEOCODER_STAGE: "1" });
    expect(dumps()).toEqual([
      "/dumps/germany.jsonl.zst",
      "/dumps/switzerland-liechtenstein.jsonl.zst",
    ]);
  });

  it("checks each country's documents and houses by code before staging", async () => {
    // The builder assigns codes in document order, which can change between builds.
    const live = {
      ...candidate,
      build: "old",
      country_codes: ["li", "de", "ch"],
      country_docs: [10, 80, 10],
      country_housenumbers: [10, 80, 10],
    };
    writeFileSync(join(G(), "index/meta.json"), JSON.stringify(live));
    const stage = (changes: Partial<typeof candidate>) =>
      importGeocoder({
        GEOCODER_STAGE: "1",
        STUB_META: JSON.stringify({ ...candidate, ...changes }),
      });
    const failures: [Partial<typeof candidate>, string][] = [
      [{ country_docs: [82, 10, 8] }, "li has 8 documents"],
      [{ country_housenumbers: [82, 10, 8] }, "li has 8 house numbers"],
    ];
    for (const [changes, error] of failures) {
      const r = await stage(changes);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain(error);
      expect(build("index.next")).toBeUndefined();
    }
    const ok = await stage({ country_docs: [81, 10, 9], country_housenumbers: [81, 10, 9] });
    expect(ok.code, ok.out).toBe(0);
    expect(build("index.next")).toBe("new");
  });

  it("swaps the new index in and recreates the geocoder on the new image", async () => {
    const r = await importGeocoder();
    expect(r.code, r.out).toBe(0);
    expect([build("index"), build("index.old"), build("index.failed")]).toEqual([
      "new",
      "old",
      undefined,
    ]);
    expect(running()).toBe("sha256:v2");
  });

  it("rolls back to the previous index and the previous image when the new one isn't healthy", async () => {
    // the new image reads only format 2: on the old (format 1) index it wouldn't start
    rejectNew = true;
    const r = await importGeocoder();
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("new index kept in data/geocoder/index.failed");
    expect(r.out).not.toContain("unhealthy after the rollback");
    expect([build("index"), build("index.old"), build("index.failed")]).toEqual([
      "old",
      undefined,
      "new",
    ]);
    expect(running()).toBe("sha256:v1");
    // a later `up` (a reboot, pnpm infra:up) also starts the binary that reads the index
    expect(tagged("openwebmap/geocoder:local")).toBe("sha256:v1");
  });

  it("rolls back when the geocoder can't be recreated on the new index", async () => {
    const r = await importGeocoder({ STUB_UP: "fail-first" });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("new index kept in data/geocoder/index.failed");
    expect([build("index"), build("index.old"), build("index.failed")]).toEqual([
      "old",
      undefined,
      "new",
    ]);
    expect(running()).toBe("sha256:v1");
  });

  it("stages the checked index as index.next without touching the live one or compose", async () => {
    const r = await importGeocoder({
      GEOCODER_STAGE: "1",
      GEOCODER_NICE: "1",
      GEOCODER_IMAGE: "ghcr.io/example/openwebmap/geocoder:0123abc",
      STUB_IMAGE: "openwebmap/geocoder:local",
    });
    expect(r.code, r.out).toBe(0);
    expect([build("index"), build("index.next"), build("index.old"), build("new")]).toEqual([
      "old",
      "new",
      undefined,
      undefined,
    ]);
    const calls = read("state/calls.log") ?? "";
    expect(calls).not.toContain("compose");
    expect(running()).toBe("sha256:v1");
    // low priority: a CPU weight for the container, the idle I/O class inside
    expect(calls).toMatch(
      /docker run --rm --name \S+ --memory 6g --cpu-shares 128 .*ionice -c 3 geocoder build/s,
    );
  });

  it("replaces an older staged index.next", async () => {
    mkdirSync(join(G(), "index.next"), { recursive: true });
    writeFileSync(
      join(G(), "index.next/meta.json"),
      '{"version": 1, "docs": 100, "build": "stale"}',
    );
    const r = await importGeocoder({ GEOCODER_STAGE: "1", GEOCODER_IMAGE: "x" });
    expect(r.code, r.out).toBe(0);
    expect(build("index.next")).toBe("new");
  });

  it("adds the Overture places to the index when build-overture.sh made them", async () => {
    mkdirSync(join(root, "data/overture/search"), { recursive: true });
    const places = join(root, "data/overture/search/places.jsonl");
    writeFileSync(places, '{"type":"Place","content":[]}\n');
    const r = await importGeocoder({ GEOCODER_STAGE: "1", GEOCODER_IMAGE: "x" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("with 1 Overture places");
    const calls = read("state/calls.log") ?? "";
    expect(calls).toContain(`-v ${places}:/overture.jsonl:ro`);
    expect(calls).toMatch(
      /zstd -dc [^\n]*cat \/overture\.jsonl \|\| exit 1; \}\s*\|\s*geocoder build/,
    );
    // none asked for: the dumps alone
    rmSync(join(root, "state/calls.log"));
    const none = await importGeocoder({
      GEOCODER_STAGE: "1",
      GEOCODER_IMAGE: "x",
      GEOCODER_OVERTURE: "",
    });
    expect(none.code, none.out).toBe(0);
    expect(read("state/calls.log")).not.toContain("overture.jsonl");
  });

  it("refuses an older image that would silently ignore the facilities", async () => {
    mkdirSync(join(root, "data/facilities"));
    writeFileSync(join(root, "data/facilities/places.jsonl"), '{"osm":"N1"}\n');
    const r = await importGeocoder({
      GEOCODER_STAGE: "1",
      GEOCODER_IMAGE: "x",
      STUB_NO_FACILITIES: "1",
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("lacks geocoder build --facilities");
    expect(build("index")).toBe("old");
  });

  it("passes the OSM facilities to the final build", async () => {
    mkdirSync(join(root, "data/facilities"));
    const path = join(root, "data/facilities/places.jsonl");
    writeFileSync(path, '{"osm":"N1"}\n');
    const r = await importGeocoder({ GEOCODER_STAGE: "1", GEOCODER_IMAGE: "x" });
    expect(r.code, r.out).toBe(0);
    const calls = read("state/calls.log") ?? "";
    expect(calls).toContain(`-v ${path}:/facilities.jsonl:ro`);
    expect(calls).toMatch(/geocoder build [^|]*--facilities \/facilities\.jsonl/);
  });

  it("gives the build the church names when build-worship-names.sh made them", async () => {
    mkdirSync(join(root, "data/worship/names"), { recursive: true });
    const names = join(root, "data/worship/names/names.jsonl");
    writeFileSync(names, '{"osm":"W1","name":"Kapelle","lon":9,"lat":48}\n');
    const r = await importGeocoder({ GEOCODER_STAGE: "1", GEOCODER_IMAGE: "x" });
    expect(r.code, r.out).toBe(0);
    const calls = read("state/calls.log") ?? "";
    expect(calls).toContain(`-v ${names}:/names.jsonl:ro`);
    expect(calls).toMatch(/geocoder build [^|]*--names \/names\.jsonl/);
  });

  it("stops before the build when the image can't compare the address registers", async () => {
    mkdirSync(join(root, "data/addresses/jsonl"), { recursive: true });
    writeFileSync(join(root, "data/addresses/jsonl/lu.jsonl"), '{"name":"x"}\n');
    const r = await importGeocoder({ GEOCODER_STAGE: "1", GEOCODER_IMAGE: "x" });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("has no `geocoder conflate`");
    expect(read("state/calls.log")).not.toContain("geocoder build");
    expect(build("index.next")).toBeUndefined();
  });

  it("compares the registers when the image can", async () => {
    mkdirSync(join(root, "data/addresses/jsonl"), { recursive: true });
    writeFileSync(join(root, "data/addresses/jsonl/lu.jsonl"), '{"name":"x"}\n');
    const r = await importGeocoder({
      GEOCODER_STAGE: "1",
      GEOCODER_IMAGE: "x",
      STUB_CONFLATE: "1",
    });
    expect(r.code, r.out).toBe(0);
    expect(read("state/calls.log")).toContain("conflate --index /data/index");
    expect(build("index.next")).toBe("new");
  });

  it("takes Overture's addresses of the region's countries only", async () => {
    const dir = join(root, "data/addresses/jsonl");
    mkdirSync(dir, { recursive: true });
    // Italy: of an earlier import with more countries
    for (const f of ["lu.jsonl", "ov-ch.jsonl.zst", "ov-it.jsonl.zst"])
      writeFileSync(join(dir, f), "x");
    const r = await importGeocoder({
      GEOCODER_STAGE: "1",
      GEOCODER_IMAGE: "x",
      STUB_CONFLATE: "1",
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("conflating 2 address registers");
    expect(read("state/calls.log")).toContain(" geocoder lu.jsonl ov-ch.jsonl.zst\n");
  });
});
