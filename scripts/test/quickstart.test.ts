// scripts/quickstart.sh in a small checkout of its own: the data scripts, docker and the network
// are stand-ins that write down their calls. The real thing runs in .github/workflows/quickstart.yml.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = join(import.meta.dirname, "..");
let tmp: string;
let root: string;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o755 });
};
const calls = () => readFileSync(join(tmp, "calls"), "utf8");
const note = (name: string) => `#!/bin/bash\necho "${name} $*" >>"${tmp}/calls"\n`;

const town = (name: string, importance: number, lon: number, lat: number, country = "lu") =>
  JSON.stringify({
    type: "Place",
    content: [
      {
        osm_key: "place",
        osm_value: "town",
        importance,
        name: { name },
        country_code: country,
        centroid: [lon, lat],
      },
    ],
  });
const DUMP = [
  town("Esch & Alzette", 0.5, 5.98, 49.49),
  town("Luxembourg", 0.7, 6.13, 49.61),
  town("Paris", 0.9, 2.35, 48.85, "fr"),
].join("\n");

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "owm-quickstart-")));
  root = join(tmp, "checkout");
  const bin = join(tmp, "bin");
  for (const file of [
    "quickstart.sh",
    "data/regions.sh",
    "data/health-places.py",
    "dev/lib/stack.sh",
  ]) {
    mkdirSync(dirname(join(root, "scripts", file)), { recursive: true });
    copyFileSync(join(SCRIPTS, file), join(root, "scripts", file));
  }
  const data = (name: string, body: string) =>
    write(join(root, "scripts", name), `${note(name)}cd "${root}/data" || exit 1\n${body}`);
  data(
    "data/download.sh",
    `[[ $OWM_COUNTRIES == @(lu|am) ]] || exit 9
case $1 in
  pmtiles) mkdir -p bin; printf '#!/bin/bash\\necho "for an archive size of 100 MB"\\n' >bin/pmtiles; chmod +x bin/pmtiles ;;
  basemap-build) echo 20261225.pmtiles ;;
  assets) mkdir -p assets/fonts ;;
  osm) echo roads >valhalla/region.osm.pbf; echo luxembourg-latest.osm.pbf >valhalla/region.inputs ;;
  photon) echo dump >photon/luxemburg.jsonl.zst ;;
  tiles) echo '{"format":1,"countries":["lu"]}' >tiles/region.json ;;
  lez) exit 1 ;;
esac`,
  );
  data("data/build-facilities.sh", "mkdir -p facilities; echo places >facilities/places.jsonl");
  data("data/download-terrain.sh", "echo terrain >tiles/terrain.pmtiles");
  data(
    "data/import-geocoder.sh",
    `echo "search checks $HEALTH_QUERY $HEALTH_REVERSE" >>"${tmp}/calls"; mkdir -p geocoder/index`,
  );
  data(
    "data/build-routing.sh",
    `[[ ! -e "${tmp}/no-graph" ]] || { echo "no graph today"; exit 3; }; echo graph >valhalla/valhalla_tiles.tar`,
  );
  data("data/convert-tiles.sh", "");
  data("dev/wait-http.sh", "");
  data("dev/wait-stack.sh", `echo "stack checks $HEALTH_FROM $HEALTH_TO" >>"${tmp}/calls"`);
  write(join(root, "infra/docker-compose.yml"), "services: {}\n");
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, ".gitignore"), "/data/\n.env\n");

  write(
    join(bin, "docker"),
    `${note("docker")}case "$*" in
  info*) echo "\${DOCKER_ROOT:-$HOME}" ;;
  "ps -a"*) cat "${tmp}/stacks" 2>/dev/null ;;
  "image inspect"*) [[ -e "${tmp}/images" && "$*" != *--format* ]] ;;
  "manifest inspect"*) [[ -e "${tmp}/registry" ]] || { cat "${tmp}/registry-error" 2>/dev/null || echo "manifest unknown"; exit 1; } >&2 ;;
  "run --rm"*zstd*) [[ "$*" == *"--log-driver none"* ]] && cat "${tmp}/dump" ;;
  *"config --services") printf '%s\\n' motis transit valhalla geocoder limits traffic places gateway ;;
esac`,
  );
  // sizes, a route, and what the gateway answers
  write(
    join(bin, "curl"),
    `#!/bin/bash
case "$*" in
  *-fsSIL*) echo "content-length: \${SIZE:-1000}" ;;
  *8002/route*) echo '{"trip":{}}' ;;
  *region.json*) cat "${root}/data/tiles/region.json" ;;
  *pmtiles*) echo PMTiles ;;
  *) echo '<title>OpenWebMap</title>' ;;
esac`,
  );
  write(join(bin, "pnpm"), note("pnpm"));
  write(join(tmp, "dump"), DUMP);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  commit();
});
function commit() {
  const author = ["-c", "user.name=t", "-c", "user.email=t@example.org"];
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", [...author, "commit", "-qm", "a"], { cwd: root });
}
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function quickstart(args = ["lu"], env: Record<string, string> = {}) {
  const run = spawnSync("bash", [join(root, "scripts/quickstart.sh"), ...args], {
    encoding: "utf8",
    env: { HOME: tmp, PATH: `${tmp}/bin:${process.env.PATH}`, QUICKSTART_RETRY_S: "0", ...env },
  });
  return { code: run.status, text: run.stdout + run.stderr };
}
// (what listens on this machine's ports and its free memory are not the test's)
const alone = () => write(join(tmp, "stacks"), `${root}/infra\n`);
const FORCE = ["lu", "--yes", "--force"];

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("quickstart.sh", () => {
  it("sets up a country, with CI's images, and checks it with its own towns", () => {
    alone();
    write(join(tmp, "registry"), "");
    const { code, text } = quickstart(FORCE);
    expect(text).toContain(
      "OpenWebMap for LU runs:  http://localhost:8080/#map=12/49.61000/6.13000",
    );
    expect(code).toBe(0);
    expect(calls()).toMatch(/docker tag \S+\/geocoder:[0-9a-f]{40} openwebmap\/geocoder:local/);
    expect(calls()).toContain("search checks Luxembourg lat=49.61000&lon=6.13000");
    expect(calls()).toContain("stack checks 49.61000,6.13000 49.49000,5.98000");
    // every service but public transport's, also one the script doesn't know (#912's limits)
    expect(calls()).toMatch(/ up -d valhalla geocoder limits traffic places gateway\n/);
    expect(text).toContain("WARNING: no low-emission zones");
    const env = readFileSync(join(root, "infra/.env"), "utf8");
    expect(env).toContain(`\nUID=${process.getuid?.()}\n`);
    expect(env).toContain("\nTRAFFIC_UPSTREAM=traffic:8090\n");
  });

  it("builds the images when a service was changed here, or with --build", () => {
    alone();
    write(join(tmp, "registry"), "");
    expect(quickstart([...FORCE, "--dry-run"]).text).toMatch(/disk for .*programs.* [34]\.0 GB/);
    write(join(root, "infra/docker-compose.yml"), "services: { mine: {} }\n");
    // (which takes more disk, and has to be known before the check)
    expect(quickstart(FORCE).text).toMatch(/built here[\s\S]*disk for .*programs.* [89]\.0 GB/);
    expect(calls()).toMatch(/docker compose .* build geocoder\n/);
    expect(calls()).not.toContain("docker pull");
  });

  it("knows how much a country takes whose files aren't in the servers' europe/ folder", () => {
    alone();
    write(join(tmp, "registry"), "");
    const { text } = quickstart(["am", "--yes", "--force", "--dry-run"]);
    expect(text).toMatch(/heights for the router\s+0\.2 GB/);
  });

  it("pulls CI's images when Docker can fetch the OCI manifest but can't inspect it", () => {
    alone();
    write(
      join(tmp, "registry-error"),
      "unsupported manifest format: &{{{2 application/vnd.oci.image.manifest.v1+json} ...\n",
    );
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    const tiles = `ghcr.io/jannikherter/openwebmap/tiles:${commit}`;
    const dry = quickstart([...FORCE, "--dry-run"]);
    expect(dry.code, dry.text).toBe(0);
    expect(dry.text).toMatch(/disk for .*programs.* [34]\.0 GB/);
    expect(calls()).not.toContain("docker pull");

    const { code, text } = quickstart(FORCE);
    expect(code, text).toBe(0);
    expect(calls()).toContain(`docker manifest inspect ${tiles}`);
    expect(calls()).toContain(`docker pull -q ${tiles}`);
    expect(calls()).not.toContain(" build geocoder");
  });

  it("doesn't compile them because the registry is down", () => {
    alone();
    write(join(tmp, "registry-error"), "503 Service Unavailable\n");
    const { code, text } = quickstart(FORCE);
    expect(code).toBe(1);
    expect(text).toContain("can't ask for CI's images: 503 Service Unavailable");
    expect(calls()).not.toContain("docker pull");
    expect(calls()).not.toContain("build geocoder");
  });

  it("goes on after an error, and then only starts and checks", () => {
    alone();
    write(join(tmp, "no-graph"), "");
    const failed = quickstart(FORCE);
    expect(failed.code).toBe(1);
    expect(failed.text).toContain("no graph today");
    expect(failed.text).toContain("Run the same command again");
    // (tried twice)
    expect(calls().match(/data\/build-routing\.sh/g)).toHaveLength(2);
    rmSync(join(tmp, "no-graph"));
    // a setting of the user's stays
    const env = join(root, "infra/.env");
    writeFileSync(env, readFileSync(env, "utf8").replace("traffic:8090", "mine:1"));
    write(join(tmp, "calls"), "");
    expect(quickstart(FORCE).code).toBe(0);
    expect(calls()).toContain("data/build-routing.sh");
    expect(calls()).not.toMatch(/download\.sh (osm|photon|tiles)|import-geocoder/);
    expect(readFileSync(env, "utf8").match(/TRAFFIC_UPSTREAM=.*/g)).toEqual([
      "TRAFFIC_UPSTREAM=mine:1",
    ]);
    write(join(tmp, "calls"), "");
    // without asking for sizes
    const again = quickstart(FORCE).text;
    expect(again.match(/done already/g)).toHaveLength(9);
    expect(again).not.toContain("to download");
    // nor compiling what was changed since
    write(join(tmp, "images"), "");
    write(join(root, "infra/valhalla/Dockerfile"), "FROM newer\n");
    commit();
    write(join(tmp, "calls"), "");
    expect(quickstart(FORCE).text).toContain("programs: kept");
    expect(calls()).not.toContain(" build geocoder");
    expect(calls()).not.toContain("data/build-routing.sh");
    // the new router gets a graph of its own when CI has built it
    write(join(tmp, "registry"), "");
    expect(quickstart(FORCE).code).toBe(0);
    expect(calls()).toContain("data/build-routing.sh");
  });

  it("gets what an island needs that has come to the country since", () => {
    alone();
    expect(quickstart(FORCE).code).toBe(0);
    const regions = join(root, "scripts/data/regions.sh");
    const before = readFileSync(regions, "utf8");
    const after = before.replace(
      /^(lu +\S+ +\S+)( +\S+ +\S+)$/m,
      "$1,africa/island$2;-20,20,-19,21",
    );
    expect(after).not.toBe(before);
    writeFileSync(regions, after);
    commit();
    write(join(tmp, "calls"), "");
    const { code, text } = quickstart(FORCE);
    expect(code, text).toBe(0);
    for (const again of ["download.sh osm", "download.sh tiles", "download-terrain.sh"])
      expect(calls()).toContain(again);
    write(join(tmp, "calls"), "");
    expect(quickstart(FORCE).text.match(/done already/g)).toHaveLength(9);
  });

  it("--dry-run shows the sizes and changes nothing", () => {
    alone();
    const { code, text } = quickstart(["lu", "--dry-run", "--force"], {
      DOCKER_ROOT: "/in/a/virtual/machine",
    });
    expect(code).toBe(0);
    expect(text).toMatch(/to download +\d/);
    expect(existsSync(join(root, "infra/.env"))).toBe(false);
    expect(calls()).not.toMatch(/download\.sh osm|docker pull| up -d/);
  });

  it("stops before it starts when the disk is too small", () => {
    alone();
    const { code, text } = quickstart(["lu", "--yes"], { SIZE: "900000000000000" });
    expect(code).toBe(1);
    expect(text).toContain("not enough disk");
    expect(calls()).not.toMatch(/download\.sh osm|docker pull/);
  });

  describe("doesn't touch what isn't its own, not even with --force", () => {
    const refuses = (reason: string) => {
      const { code, text } = quickstart(FORCE);
      expect(text).toContain(reason);
      expect(code).toBe(1);
      expect(calls()).not.toMatch(/download\.sh osm|docker pull| up -d/);
    };

    it("a worktree's links to another checkout's data", () => {
      alone();
      mkdirSync(join(tmp, "tiles"));
      symlinkSync(join(tmp, "tiles"), join(root, "data/tiles"));
      refuses("data/tiles is a link");
    });

    it("another region's data", () => {
      alone();
      write(join(root, "data/tiles/region.json"), '{"format":1,"countries":["de","nl"]}');
      refuses("data/ holds the map of other countries (de,nl)");
    });

    it("another region's roads", () => {
      alone();
      write(join(root, "data/valhalla/region.inputs"), "belgium-latest.osm.pbf");
      refuses("data/ holds the roads of other countries (belgium-latest.osm.pbf)");
    });

    it("another checkout's stack", () => {
      // Include our own containers too, so the script doesn't probe the host's real ports.
      write(join(tmp, "stacks"), `${root}/infra\n/elsewhere/infra\n`);
      refuses("another checkout's stack is on this machine (/elsewhere/infra)");
    });
  });

  it("says what is wrong with the country", () => {
    expect(quickstart(["luxembourg"]).text).toContain("isn't a country code");
    expect(quickstart(["zz"]).text).toContain("not in EUROPE_TABLE: zz");
    expect(quickstart([]).code).toBe(64);
  });
});
