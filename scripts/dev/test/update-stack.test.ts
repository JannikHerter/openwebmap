// scripts/dev/update-stack.sh against a stand-in main checkout (a git clone of a local
// origin, OWM_STACK_MAIN), a stub `docker` (first on PATH) that keeps the stack's state in
// files, and a local HTTP server as the gateway that wait-stack.sh asks. The stack runs two of
// our services, places and the gateway, at commit A; origin/main is at B.
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../update-stack.sh");
const IMAGES = "ghcr.example/owner/openwebmap";
const unsupportedManifest =
  "unsupported manifest format: &{{{2 application/vnd.oci.image.manifest.v1+json} ...}";

let tmp = "";
let main = "";
let dev = "";
let commitA = "";
let commitB = "";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.org",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.org",
    },
  }).trim();

function write(path: string, body: string) {
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

/** The stub docker. State: running (service <tab> revision), images (local image names),
 * registry (pushed image names), config_files (the containers' compose files label), calls
 * (one line per call). Flags: index-bad (the geocoder
 * can't read the index). `compose up` sets the running revision to infra/.env's OWM_VERSION,
 * or back to A with the rollback file. */
const DOCKER = `#!/usr/bin/env bash
T="${"$"}{STUB_DIR:?}"
printf '%s\\n' "$*" >>"$T/calls"
args="$*"
case $1 in
  ps)
    case $args in
      *'{{.Names}}'*) while IFS=$'\\t' read -r s r; do printf '%s\\topenwebmap-%s-1\\trunning\\tUp 1 minute\\n' "$s" "$s"; done <"$T/running" ;;
      *config_files*) cat "$T/config_files" 2>/dev/null || echo "/elsewhere/infra/docker-compose.yml,/elsewhere/infra/compose.16gb.yml" ;;
      *'{{.ID}}'*) echo cid ;;
      *image.revision*) cat "$T/running" ;;
      *) cut -f 1 "$T/running" ;;
    esac ;;
  inspect) echo sha256:old ;;
  image) grep -qxF "$3" "$T/images" 2>/dev/null; exit ;;
  manifest)
    grep -qxF "$3" "$T/registry" 2>/dev/null || { echo "manifest unknown" >&2; exit 1; }
    if [[ $3 == */valhalla:* && -n $STUB_MANIFEST_ERROR ]]; then echo "$STUB_MANIFEST_ERROR" >&2; exit 1; fi ;;
  pull)
    if [[ $3 == */valhalla:* && -n $STUB_PULL_ERROR ]]; then echo "$STUB_PULL_ERROR" >&2; exit 1; fi
    echo "$3" >>"$T/images" ;;
  run) [[ -e $T/index-bad ]] && { echo "error: index version 9 (expected 3): rebuild the index" >&2; exit 1; }
       echo '{"features":[{"type":"Feature"}]}' ;;
  compose)
    case $args in
      *"config --images"*) echo "$IMAGES_PREFIX/places:x" ;;
      *"config --services"*) printf '%s\n' geocoder traffic places transit archive valhalla gateway motis photon ;;
      *" up "*)
        if [[ $args == *rollback.yml* ]]; then v=@COMMIT_A@; touch "$T/rolled-back"
        else v=$(sed -n 's/^OWM_VERSION=//p' "@MAIN@/infra/.env"); fi
        awk -F'\\t' -v v="$v" '{ print $1 "\\t" v }' "$T/running" >"$T/running.new" && mv "$T/running.new" "$T/running" ;;
    esac ;;
esac
exit 0
`;

let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url?.split("?")[0];
    // places answers unless the new version is "broken" and wasn't rolled back
    if (path === "/api/places/health") {
      const broken = existsSync(join(tmp, "stub", "new-broken"));
      const back = existsSync(join(tmp, "stub", "rolled-back"));
      res.writeHead(broken && !back ? 502 : 200).end(broken && !back ? "bad" : '{"ok":true}');
      return;
    }
    res.writeHead(200).end("<title>OpenWebMap</title>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "owm-update-stack-"));
  const origin = join(tmp, "origin.git");
  dev = join(tmp, "dev");
  main = join(tmp, "main");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "init", "-q", "-b", "main", dev);
  git(dev, "remote", "add", "origin", origin);
  write(join(dev, "infra/docker-compose.yml"), "services: {}\n");
  for (const f of ["compose.8gb.yml", "compose.12gb.yml", "compose.16gb.yml", "compose.images.yml"])
    write(join(dev, "infra", f), "services: {}\n");
  write(join(dev, ".gitignore"), "/data/\ninfra/.env\n");
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "A");
  git(dev, "push", "-q", "origin", "HEAD:main");
  commitA = git(dev, "rev-parse", "HEAD");
  git(tmp, "clone", "-q", origin, main);
  write(join(dev, "apps/places/x.ts"), "export {};\n");
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "B");
  git(dev, "push", "-q", "origin", "HEAD:main");
  commitB = git(dev, "rev-parse", "HEAD");
  // the data a stack needs
  for (const f of ["valhalla/valhalla_tiles.tar", "valhalla/traffic.tar", "tiles/basemap.pmtiles"])
    write(join(main, "data", f), "x");
  mkdirSync(join(main, "data/transit/live"), { recursive: true });
  write(join(main, "data/geocoder/index/meta.json"), "{}");
  write(join(main, "infra/.env"), "TRAFFIC_UPSTREAM=traffic:8090\n");

  const stub = join(tmp, "stub");
  mkdirSync(join(stub, "bin"), { recursive: true });
  writeFileSync(
    join(stub, "bin/docker"),
    DOCKER.replace("@COMMIT_A@", commitA).replace("@MAIN@", main),
  );
  chmodSync(join(stub, "bin/docker"), 0o755);
  writeFileSync(join(stub, "running"), `places\t${commitA}\ngateway\t${commitA}\n`);
  writeFileSync(
    join(stub, "registry"),
    ["geocoder", "traffic", "places", "transit", "archive", "valhalla", "gateway"]
      .map((s) => `${IMAGES}/${s}:${commitB}`)
      .join("\n"),
  );
  return () => rmSync(tmp, { recursive: true, force: true });
});

function run(env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  const stub = join(tmp, "stub");
  return new Promise((done) => {
    execFile(
      SCRIPT,
      [],
      {
        cwd: main,
        timeout: 50_000,
        env: {
          ...process.env,
          PATH: `${join(stub, "bin")}:${process.env.PATH}`,
          STUB_DIR: stub,
          IMAGES_PREFIX: IMAGES,
          OWM_STACK_MAIN: main,
          OWM_IMAGES: IMAGES,
          OWM_GATEWAY_URL: base,
          // heavy-lock.sh runs the switch at once; its slots are this test's own
          OWM_HEAVY_LOCKED: "1",
          OWM_HEAVY_DIR: join(tmp, "heavy"),
          OWM_STACK_SIZE: "",
          ...env,
        },
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        done({ code, out: stdout + stderr });
      },
    );
  });
}

const calls = () => readFileSync(join(tmp, "stub/calls"), "utf8");
const running = () => readFileSync(join(tmp, "stub/running"), "utf8");
const envFile = () => readFileSync(join(main, "infra/.env"), "utf8");

describe("update-stack.sh", () => {
  it("fast-forwards main, pulls CI's images and switches the running services to them", async () => {
    const r = await run();
    expect(r.out).toContain("main checkout: ");
    expect(r.code, r.out).toBe(0);
    expect(git(main, "rev-parse", "HEAD")).toBe(commitB);
    expect(calls()).toContain(`pull -q ${IMAGES}/places:${commitB}`);
    // the size file the stack ran with, our images, only the services that ran
    expect(calls()).toMatch(
      /compose -p openwebmap -f \S+\/infra\/docker-compose.yml -f \S+\/compose.16gb.yml -f \S+\/compose.images.yml --profile traffic --profile apps up -d --no-build --no-deps gateway places/,
    );
    expect(running()).toBe(`places\t${commitB}\ngateway\t${commitB}\n`);
    expect(envFile()).toContain(`OWM_VERSION=${commitB}`);
    expect(envFile()).toContain(`OWM_IMAGES=${IMAGES}`);
    expect(envFile()).toContain("TRAFFIC_UPSTREAM=traffic:8090");
    // a development machine's notes go to OSM's dev API, not compose.images.yml's live one
    expect(envFile()).toContain("PLACES_OSM_API=https://master.apis.dev.openstreetmap.org");
    // data a feature needs: said, no failure
    expect(r.out).toContain("data: the road shields");
    expect(r.out).toContain("data: unnamed facilities for Nearby");
    expect(r.out).toContain("the stack runs origin/main");

    // the second run finds it current
    const again = await run();
    expect(again.code).toBe(0);
    expect(again.out).toContain("nothing to do");
    expect(calls().match(/ up -d/g)).toHaveLength(1);
  });

  it("pulls a published image even when manifest inspect can't display its OCI manifest", async () => {
    const r = await run({ STUB_MANIFEST_ERROR: unsupportedManifest });
    expect(r.code, r.out).toBe(0);
    expect(calls()).toContain(`pull -q ${IMAGES}/valhalla:${commitB}`);
    expect(r.out).not.toContain("building them here");
    expect(r.out).not.toContain(unsupportedManifest);
    expect(running()).toBe(`places\t${commitB}\ngateway\t${commitB}\n`);
  });

  it("stops before switching if the pull also fails after an unsupported manifest", async () => {
    const r = await run({
      STUB_MANIFEST_ERROR: `WARNING: Docker CLI warning\n${unsupportedManifest}`,
      STUB_PULL_ERROR: "denied",
    });
    expect(r.code).toBe(2);
    expect(r.out).toContain(`pulling ${IMAGES}/valhalla:${commitB} failed: denied`);
    expect(r.out).not.toContain("building them here");
    expect(calls()).not.toContain(" up -d");
    expect(running()).toContain(commitA);
  });

  it("still stops on a registry connection error during manifest inspection", async () => {
    const r = await run({ STUB_MANIFEST_ERROR: "connection refused" });
    expect(r.code).toBe(2);
    expect(r.out).toContain(
      `can't reach the registry for ${IMAGES}/valhalla:${commitB}: connection refused`,
    );
    expect(r.out).not.toContain("building them here");
    expect(calls()).not.toContain("pull -q");
    expect(calls()).not.toContain(" up -d");
  });

  it("takes the size file by RAM for a stack started without one, after an earlier rollback", async () => {
    // pnpm infra:up's files, and the rollback file an earlier failed update left in the label
    writeFileSync(
      join(tmp, "stub/config_files"),
      `/elsewhere/infra/docker-compose.yml,${main}/data/.update-stack/rollback.yml\n`,
    );
    const r = await run();
    expect(r.code, r.out).toBe(0);
    expect(calls()).toMatch(
      /-f \S+\/compose\.(8|12|16)gb\.yml -f \S+\/compose\.images\.yml --profile traffic/,
    );
    expect(readFileSync(join(main, "data/.update-stack/files.before"), "utf8")).not.toContain(
      "rollback.yml",
    );
  });

  it("refuses a main checkout with changes, and changes nothing", async () => {
    write(join(main, "infra/docker-compose.yml"), "services: {x: {}}\n");
    const r = await run();
    expect(r.code).toBe(2);
    expect(r.out).toContain("has uncommitted changes");
    expect(git(main, "rev-parse", "HEAD")).toBe(commitA);
    expect(existsSync(join(tmp, "stub/calls"))).toBe(false);
  });

  it.each(["relative", "absolute"])("refuses a running data script (%s path)", async (path) => {
    const script = "scripts/data/download.sh";
    write(join(main, script), "read -r line\n");
    const child =
      path === "relative"
        ? spawn("bash", [script], { cwd: main })
        : spawn("bash", [join(main, script)], { cwd: tmp });
    await once(child, "spawn");
    try {
      const r = await run();
      expect(r.code, r.out).toBe(2);
      expect(r.out).toContain(`a data script of the main checkout runs (pid ${child.pid}:`);
      expect(git(main, "rev-parse", "HEAD")).toBe(commitA);
    } finally {
      child.stdin.end("\n");
    }
  });

  it("keeps the old version when the new one can't read the data, and says what to run", async () => {
    writeFileSync(join(tmp, "stub/index-bad"), "");
    const r = await run();
    expect(r.code).toBe(3);
    expect(r.out).toContain("data (required): a search index the new geocoder can read");
    expect(r.out).toContain("index version 9");
    expect(r.out).toContain("→ scripts/data/import-geocoder.sh");
    expect(calls()).not.toContain(" up -d");
    expect(running()).toContain(commitA);
    expect(envFile()).not.toContain("OWM_VERSION");
  });

  it("says which map files don't cover the whole region, and updates anyway", async () => {
    // a PMTiles v3 header: its box as int32 degrees × 10^7 at byte 102
    const tiles = (file: string, ...box: number[]) => {
      const header = Buffer.alloc(127);
      header.write("PMTiles");
      header[7] = 3;
      box.forEach((deg, i) => {
        header.writeInt32LE(Math.trunc(deg * 1e7), 102 + 4 * i);
      });
      writeFileSync(join(main, "data/tiles", file), header);
    };
    write(join(dev, "scripts/data/regions.sh"), 'TILES_BBOX="-2.5,45.8,17.2,55.1"\n');
    git(dev, "add", "-A");
    git(dev, "commit", "-qm", "C");
    git(dev, "push", "-q", "origin", "HEAD:main");
    const images = ["geocoder", "traffic", "places", "transit", "archive", "valhalla", "gateway"];
    const head = git(dev, "rev-parse", "HEAD");
    writeFileSync(
      join(tmp, "stub/registry"),
      images.map((s) => `${IMAGES}/${s}:${head}`).join("\n"),
    );
    // from before a country was added in the south, and one that covers the region
    tiles("terrain.pmtiles", -2.5, 47.2, 17.2, 55.1);
    tiles("basemap.pmtiles", -2.5, 45.8, 17.2, 55.1);
    const r = await run();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(
      "data: the terrain of the whole region (data/tiles/terrain.pmtiles covers -2.5,47.2,17.2,55.1, the region is -2.5,45.8,17.2,55.1) → FORCE=1 scripts/data/download.sh terrain",
    );
    expect(r.out).not.toContain("the basemap of the whole region");
    expect(running()).toContain(head);
  });

  it("sees an area the maps lack inside the box around the region and its islands", async () => {
    const header = Buffer.alloc(127);
    header.write("PMTiles");
    header[7] = 3;
    [-30, 30, 20, 55].forEach((deg, i) => {
      header.writeInt32LE(deg * 1e7, 102 + 4 * i);
    });
    for (const f of ["basemap", "terrain"])
      writeFileSync(join(main, `data/tiles/${f}.pmtiles`), header);
    write(
      join(main, "data/tiles/region.json"),
      '{"bounds":[0,45,20,55],"islands":[[-30,30,-29,31]]}',
    );
    write(join(dev, "scripts/data/regions.sh"), 'TILES_BOXES="-2,45,20,55;-30,30,-29,31"\n');
    write(join(dev, "scripts/data/download-terrain.sh"), "exit 1\n");
    git(dev, "add", "-A");
    git(dev, "commit", "-qm", "C");
    git(dev, "push", "-q", "origin", "HEAD:main");
    const head = git(dev, "rev-parse", "HEAD");
    const images = ["geocoder", "traffic", "places", "transit", "archive", "valhalla", "gateway"];
    writeFileSync(
      join(tmp, "stub/registry"),
      images.map((s) => `${IMAGES}/${s}:${head}`).join("\n"),
    );
    const r = await run();
    expect(r.code, r.out).toBe(0);
    for (const map of ["the basemap", "the terrain"])
      expect(r.out).toContain(`${map} of the whole region`);
  });

  it("builds the images here when CI hasn't pushed them yet", async () => {
    writeFileSync(join(tmp, "stub/registry"), "");
    // main's build script, a stand-in that "builds" by listing the images
    const build = join(dev, "scripts/ci/build-images.sh");
    write(
      build,
      `#!/usr/bin/env bash\nfor s in geocoder traffic places transit archive valhalla gateway; do echo "$1/$s:$2" >>"$STUB_DIR/images"; done\n`,
    );
    chmodSync(build, 0o755);
    git(dev, "add", "-A");
    git(dev, "commit", "-qm", "C");
    git(dev, "push", "-q", "origin", "HEAD:main");
    const head = git(dev, "rev-parse", "HEAD");
    const r = await run();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("CI hasn't pushed images for");
    expect(r.out).toContain("building them here");
    expect(running()).toContain(head);
  });

  it("goes on with the newer main when a merge took the place of the commit's CI run", async () => {
    // C is merged while the script asks for B's run, which is cancelled: only C gets images
    git(dev, "commit", "-q", "--allow-empty", "-m", "C");
    const head = git(dev, "rev-parse", "HEAD");
    const images = ["geocoder", "traffic", "places", "transit", "archive", "valhalla", "gateway"];
    writeFileSync(
      join(tmp, "stub/registry"),
      images.map((s) => `${IMAGES}/${s}:${head}`).join("\n"),
    );
    const gh = join(tmp, "stub/bin/gh");
    writeFileSync(gh, `#!/usr/bin/env bash\ngit -C "${dev}" push -q origin HEAD:main\necho 0\n`);
    chmodSync(gh, 0o755);
    const r = await run();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("main has moved on: starting over with the newer main");
    expect(r.out).not.toContain("building them here");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    expect(running()).toBe(`places\t${head}\ngateway\t${head}\n`);
    // one run, one entry in the log
    const log = readFileSync(join(main, "data/logs/update-stack.log"), "utf8");
    expect(log.match(/^===/gm)).toHaveLength(1);
  });

  it("goes back to what ran before when the new version doesn't answer", async () => {
    writeFileSync(join(tmp, "stub/new-broken"), "");
    // the one test that waits for a stack that never answers
    const r = await run({ OWM_UPDATE_STACK_WAIT: "3" });
    expect(r.code).toBe(2);
    expect(r.out).toContain("going back to what ran before");
    expect(r.out).toContain("rolled back");
    expect(calls()).toMatch(
      /rollback\.yml --profile traffic --profile apps up -d --no-build --no-deps places/,
    );
    expect(running()).toBe(`places\t${commitA}\ngateway\t${commitA}\n`);
    expect(envFile()).toBe("TRAFFIC_UPSTREAM=traffic:8090\n");
  });
});
