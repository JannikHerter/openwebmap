// scripts/data/packed-files.sh, with stand-ins for mkfs.erofs and the root helper that mounts
// (scripts/setup-packed-files.sh): the "image" is a tar, "mounting" unpacks it. What they
// stand in for was tried on a Debian 13 host (docs/research/2026-12-packed-data-files.md).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../packed-files.sh");
const GRAPH = Buffer.alloc(3 << 20, "graph ");
const TIMES = Buffer.alloc(2 << 20, "times ");

let root = "";
let dir = "";
const log = () => readFileSync(join(root, "calls"), "utf8").trim().split("\n");
function packed(args: string[], env: Record<string, string> = {}, script = SCRIPT) {
  const r = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      PACKED_FILES_HELPER: join(root, "bin/helper"),
      ...env,
    },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const pack = (env: Record<string, string> = {}) =>
  packed(["pack", dir, "graph.tar", "times.bin", "small.bin", "missing.bin"], env);
const isLink = (name: string) => lstatSync(join(dir, name)).isSymbolicLink();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-packed-files-"));
  dir = join(root, "live");
  mkdirSync(dir);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "calls"), "");
  writeFileSync(join(dir, "graph.tar"), GRAPH);
  utimesSync(join(dir, "graph.tar"), 1_796_000_000, 1_796_000_000);
  writeFileSync(join(dir, "times.bin"), TIMES);
  writeFileSync(join(dir, "small.bin"), "small");
  writeFileSync(
    join(root, "bin/mkfs.erofs"),
    `#!/bin/bash
echo "mkfs $*" >>"${root}/calls"
[[ $STUB_MKFS != fail ]] || { echo half >"\${@: -2:1}"; exit 1; }
[[ $STUB_MKFS != wrong ]] || { cp --preserve=timestamps "\${@: -1}/times.bin" "\${@: -1}/x"; rm "\${@: -1}/times.bin"
  { echo X; tail -c +3 "\${@: -1}/x"; } >"\${@: -1}/times.bin"; touch -r "\${@: -1}/x" "\${@: -1}/times.bin"; rm "\${@: -1}/x"; }
tar -cf "\${@: -2:1}" --format=posix -C "\${@: -1}" .
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "bin/helper"),
    `#!/bin/bash
echo "$*" >>"${root}/calls"
[[ $STUB_HELPER != "$1" ]] || exit 1
case $1 in
  mount) [[ -e $2/packed/graph.tar ]] || tar -xf "$2/packed.erofs" -C "$2/packed" ;;
  unmount) rm -rf "$2/packed"; mkdir "$2/packed" ;;
esac
`,
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("packed-files.sh", () => {
  it("replaces the large files with links to their packed copies, once", () => {
    const r = pack();
    expect(r.code, r.out).toBe(0);
    expect(readlinkSync(join(dir, "graph.tar"))).toBe("packed/graph.tar");
    expect(readFileSync(join(dir, "graph.tar")).equals(GRAPH)).toBe(true);
    expect(readFileSync(join(dir, "times.bin")).equals(TIMES)).toBe(true);
    // Valhalla names its graph after the file's time
    expect(statSync(join(dir, "graph.tar")).mtimeMs).toBe(1_796_000_000_000);
    expect(isLink("small.bin")).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(
      ["graph.tar", "packed", "packed.erofs", "small.bin", "times.bin"].sort(),
    );
    const calls = log().length;
    expect(pack().code).toBe(0);
    expect(log()).toHaveLength(calls);
  });

  it("leaves plain files on a host that isn't set up for it", () => {
    const r = pack({ PACKED_FILES_HELPER: "" });
    expect(r).toEqual({ code: 0, out: "" });
    expect(readdirSync(dir).sort()).toEqual(["graph.tar", "small.bin", "times.bin"]);
    expect(isLink("graph.tar")).toBe(false);
  });

  it.each<[string, Record<string, string>]>([
    ["the helper doesn't work", { STUB_HELPER: "check" }],
    ["packing fails", { STUB_MKFS: "fail" }],
    ["the image can't be mounted", { STUB_HELPER: "mount" }],
    ["a packed copy differs", { STUB_MKFS: "wrong" }],
  ])("keeps the plain files if %s", (_, env) => {
    const r = pack(env);
    expect(r.code, r.out).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(["graph.tar", "small.bin", "times.bin"]);
    expect(isLink("graph.tar") || isLink("times.bin")).toBe(false);
    expect(readFileSync(join(dir, "times.bin")).equals(TIMES)).toBe(true);
  });

  it("goes on where an interrupted run was", () => {
    // cut while it packed
    writeFileSync(join(dir, "packed.erofs.part"), "half");
    mkdirSync(join(dir, "packed.src"));
    expect(pack().code).toBe(0);
    // cut between the two links
    unlinkSync(join(dir, "times.bin"));
    writeFileSync(join(dir, "times.bin"), TIMES);
    sameTime(join(dir, "packed/times.bin"), join(dir, "times.bin"));
    expect(pack().code).toBe(0);
    expect(isLink("times.bin")).toBe(true);
    expect(log().filter((l) => l.startsWith("mkfs"))).toHaveLength(1);
    // another file under a name that isn't in the image: not lost, and the other link stays good
    unlinkSync(join(dir, "times.bin"));
    writeFileSync(join(dir, "times.bin"), Buffer.alloc(2 << 20, "other "));
    expect(pack().code).toBe(1);
    expect(readFileSync(join(dir, "times.bin")).subarray(0, 6).toString()).toBe("other ");
    expect(readFileSync(join(dir, "graph.tar")).equals(GRAPH)).toBe(true);
  });

  it("makes plain files of them again", () => {
    expect(pack().code).toBe(0);
    const r = packed(["unpack", dir]);
    expect(r.code, r.out).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["graph.tar", "small.bin", "times.bin"]);
    expect(isLink("graph.tar")).toBe(false);
    expect(readFileSync(join(dir, "graph.tar")).equals(GRAPH)).toBe(true);
    expect(statSync(join(dir, "graph.tar")).mtimeMs).toBe(1_796_000_000_000);
  });

  it("packs files in subfolders too, and makes plain ones of them again", () => {
    mkdirSync(join(dir, "bounds"));
    writeFileSync(join(dir, "bounds/road.bounds"), TIMES);
    const r = packed(["pack", dir, "graph.tar", "bounds/road.bounds"]);
    expect(r.code, r.out).toBe(0);
    expect(readlinkSync(join(dir, "bounds/road.bounds"))).toBe("../packed/bounds.road.bounds");
    expect(readFileSync(join(dir, "bounds/road.bounds")).equals(TIMES)).toBe(true);
    expect(packed(["unpack", dir]).code).toBe(0);
    expect(isLink("bounds/road.bounds") || isLink("graph.tar")).toBe(false);
    expect(readFileSync(join(dir, "bounds/road.bounds")).equals(TIMES)).toBe(true);
    expect(existsSync(join(dir, "packed.erofs"))).toBe(false);
  });

  // what region-release.py leaves when the files were packed while they were downloaded
  const downloaded = (times = TIMES) => {
    const files = { "bounds/road.bounds": times, "graph.tar": GRAPH };
    const source = join(root, "source");
    mkdirSync(source);
    let list = "";
    for (const [name, content] of Object.entries(files)) {
      const inside = join(source, name.replace("/", "."));
      writeFileSync(inside, content);
      utimesSync(inside, 1_796_000_000, 1_796_000_000);
      const sum = createHash("sha256").update(name === "graph.tar" ? GRAPH : TIMES);
      list += `${sum.digest("hex")} 1796000000 ${name}\n`;
    }
    unlinkSync(join(dir, "graph.tar"));
    expect(packed(["image", source, join(dir, "packed.erofs")]).code).toBe(0);
    writeFileSync(join(dir, "packed.sha256"), list);
  };

  it("puts the files of a downloaded image in their places once they are checked", () => {
    downloaded();
    // cut after the first link: once more
    for (const cut of [true, false]) {
      const list = readFileSync(join(dir, "packed.sha256"));
      const r = packed(["adopt", dir]);
      expect(r.code, r.out).toBe(0);
      if (cut) {
        writeFileSync(join(dir, "packed.sha256"), list);
        unlinkSync(join(dir, "graph.tar"));
      }
    }
    expect(readFileSync(join(dir, "graph.tar")).equals(GRAPH)).toBe(true);
    expect(readFileSync(join(dir, "bounds/road.bounds")).equals(TIMES)).toBe(true);
    expect(existsSync(join(dir, "packed.sha256"))).toBe(false);
    // the swap finds links, and packs nothing again
    const calls = log().length;
    expect(packed(["pack", dir, "graph.tar", "bounds/road.bounds"]).code).toBe(0);
    expect(log()).toHaveLength(calls);
    // done already: only mounted, if it isn't. And a plain download has nothing to adopt
    expect(packed(["adopt", dir]).code).toBe(0);
    mkdirSync(join(root, "plain"));
    expect(packed(["adopt", join(root, "plain")]).code).toBe(0);
    expect(log().slice(calls)).toEqual([`mount ${dir}`]);
  });

  it("links nothing if a file in the image isn't the released one, or it can't be mounted", () => {
    downloaded(Buffer.alloc(2 << 20, "tames "));
    expect(packed(["adopt", dir], { STUB_HELPER: "mount" }).code).not.toBe(0);
    const r = packed(["adopt", dir]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("isn't the release's bounds/road.bounds");
    expect(existsSync(join(dir, "graph.tar")) || existsSync(join(dir, "bounds"))).toBe(false);
    expect(existsSync(join(dir, "packed.sha256"))).toBe(true);
  });

  it("only packs a download on arrival where the host is set up and wants it", () => {
    const next = join(root, "valhalla-next");
    // (a copy next to a stand-in for pack-stream.py: not every machine has FUSE for Python)
    const scripts = join(root, "scripts/data");
    mkdirSync(scripts, { recursive: true });
    copyFileSync(SCRIPT, join(scripts, "packed-files.sh"));
    writeFileSync(
      join(scripts, "pack-stream.py"),
      "#!/bin/bash\n[[ $1 == --check && ! $NO_FUSE ]]",
      {
        mode: 0o755,
      },
    );
    const can = (env: Record<string, string>) =>
      packed(["can", next], env, join(scripts, "packed-files.sh"));
    expect(can({})).toEqual({ code: 0, out: "" });
    expect(can({ PACKED_FILES_HELPER: "" }).code).toBe(1);
    expect(can({ STUB_HELPER: "check" }).code).toBe(1);
    expect(can({ PACK_GRAPH: "0" }).code).toBe(1);
    expect(can({ NO_FUSE: "1" }).code).toBe(1);
  });

  it("unmounts a folder before it deletes it, and keeps it if that fails", () => {
    expect(pack().code).toBe(0);
    expect(packed(["drop", dir], { STUB_HELPER: "unmount" }).code).toBe(1);
    expect(existsSync(join(dir, "packed.erofs"))).toBe(true);
    // (no such folder, a plain one)
    mkdirSync(join(root, "plain"));
    expect(packed(["drop", join(root, "none"), join(root, "plain"), dir]).code).toBe(0);
    expect(existsSync(dir) || existsSync(join(root, "plain"))).toBe(false);
    expect(log().at(-1)).toBe(`unmount ${dir}`);
  });
});

// The timetables' swap in a disposable checkout: swap-staged.sh packs what was staged, the
// mounted folder moves with its renames, and is unmounted before it goes. (The graph's swap,
// build-routing.sh, calls the same script.)
describe("swap-staged.sh transit", () => {
  const live = () => join(root, "data/transit/live");
  let env: Record<string, string> = {};
  const swap = (more: Record<string, string> = {}) => {
    const r = spawnSync("bash", [resolve(SCRIPT, "../swap-staged.sh"), root, "transit"], {
      encoding: "utf8",
      env: { ...env, STAGED: ".upload", ...more },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  /** A timetable begins with the hash of its format. */
  const timetable = (text: string, format = "format 1") =>
    Buffer.concat([Buffer.from(format), Buffer.alloc(2 << 20, text)]);
  const stage = (text: string, format?: string) => {
    mkdirSync(`${live()}.upload`, { recursive: true });
    writeFileSync(join(`${live()}.upload`, "tt.bin"), timetable(text, format));
    writeFileSync(join(`${live()}.upload`, "config.yml"), text);
  };
  /** The daily upload (TRANSIT_REFRESH=upload), its manifest as upload-transit.sh writes it. */
  const upload = (
    name: string,
    day: number,
    extra: Record<string, string> = {},
    format?: string,
  ) => {
    const data = join(root, "data/transit/upload/data");
    mkdirSync(data, { recursive: true });
    const done = new Date(Date.UTC(2026, 11, day)).toISOString();
    const files = { "config.yml": "", "gbfs-feeds.json": "[]", "gtfsrt-feeds.json": "[]" };
    for (const [f, v] of Object.entries({ ...files, ".import-done": done, ...extra }))
      writeFileSync(join(data, f), v);
    writeFileSync(join(data, "tt.bin"), timetable(name, format));
    const manifest = spawnSync(
      "bash",
      ["-c", "find . -type f -print0 | LC_ALL=C sort -z | xargs -0r sha256sum"],
      { cwd: data },
    );
    writeFileSync(join(data, "../manifest.sha256"), manifest.stdout);
    const r = spawnSync("bash", [join(root, "scripts/data/refresh-transit.sh")], {
      encoding: "utf8",
      env: { ...env, TRANSIT_REFRESH: "upload" },
    });
    return { code: r.status, out: r.stdout + r.stderr, left: existsSync(data) };
  };
  const text = (folder = live()) => readFileSync(join(folder, "tt.bin")).subarray(8, 11).toString();

  beforeEach(() => {
    mkdirSync(join(root, "scripts/data"), { recursive: true });
    for (const f of [
      "packed-files.sh",
      "regions.sh",
      "swap-staged.sh",
      "refresh-transit.sh",
      "transit-feeds.sh",
      "sharing-feeds.py",
      "sharing-feeds.jsonl",
      "transit-feeds.py",
      "transit-feeds.jsonl",
      "transit-hosts.json",
      "transit-lock.sh",
    ])
      copyFileSync(resolve(SCRIPT, `../${f}`), join(root, `scripts/data/${f}`));
    env = {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      PACKED_FILES_HELPER: join(root, "bin/helper"),
      COMPOSE: "docker",
      HEALTH_TIMEOUT: "0",
      // Without it `bash -c` takes Node's pipe for a remote login and reads ~/.bashrc, which can put
      // the real docker before the one here.
      SHLVL: "1",
    };
    // both services run, and plans have itineraries unless STUB_SICK is set
    writeFileSync(join(root, "bin/docker"), "#!/bin/sh\necho id\n", { mode: 0o755 });
    writeFileSync(
      join(root, "bin/curl"),
      `#!/bin/sh\n[ -z "$STUB_SICK" ] && echo '"itineraries":[{'\n`,
      { mode: 0o755 },
    );
  });

  it("packs the staged data, and unmounts the previous one before it goes", () => {
    for (const name of ["one", "two"]) {
      stage(name);
      const r = swap();
      expect(r.code, r.out).toBe(0);
      expect(readlinkSync(join(live(), "tt.bin"))).toBe("packed/tt.bin");
      expect(text()).toBe(name);
    }
    expect(readdirSync(join(root, "data/transit")).sort()).toEqual([".lock", "live"]);
    expect(log().at(-1)).toBe(`unmount ${live()}.old`);
  });

  it("leaves the files plain when infra/.env says so", () => {
    mkdirSync(join(root, "infra"));
    writeFileSync(join(root, "infra/.env"), "PACK_GRAPH=1\nPACK_TIMETABLES=0\n");
    stage("one");
    const r = swap();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("PACK_TIMETABLES=0");
    expect(lstatSync(join(live(), "tt.bin")).isFile()).toBe(true);
  });

  it("goes back to the packed previous data if the new one fails its check", () => {
    stage("one");
    expect(swap().code).toBe(0);
    stage("two");
    expect(swap({ STUB_SICK: "1" }).code).toBe(1);
    expect(text()).toBe("one");
    expect(text(`${live()}.failed`)).toBe("two");
    // the next good one clears both away
    stage("new");
    expect(swap().code).toBe(0);
    expect(text()).toBe("new");
    expect(existsSync(`${live()}.failed`)).toBe(false);
    expect(log()).toContain(`unmount ${live()}.failed`);
  });

  it("takes the daily upload and deletes it once it is live, but never mounts one's image", () => {
    const first = upload("one", 1);
    expect(first.code, first.out).toBe(0);
    expect(text()).toBe("one");
    expect(readlinkSync(join(live(), "tt.bin"))).toBe("packed/tt.bin");
    expect(first.left).toBe(false);
    const image = upload("two", 2, { "packed.erofs": "not ours" });
    expect(image.code).toBe(1);
    expect(image.out).toContain("has a packed image: rejected");
    expect(text()).toBe("one");
    expect(existsSync(`${live()}.upload`)).toBe(false);
  });

  // docker says which image MOTIS' container got; plans only work if it is the one for the data
  const switching = (image: string, more: Record<string, string> = {}) =>
    swap({ TRANSIT_IMAGE: image, MOTIS_IMAGE: "from the shell", ...more });
  const imagesThatRead = (formats: Record<string, string>) => {
    writeFileSync(
      join(root, "bin/docker"),
      `#!/bin/bash
case "$*" in
  "up "*)
    rm -f "${root}/stopped"
    if [[ $MOTIS_IMAGE == broken || $STUB_CUT == up ]]; then touch "${root}/stopped"; fi
    [[ $STUB_CUT != up ]] || kill -9 "$(cat "${root}/swap.pid")"
    [[ $MOTIS_IMAGE != broken ]] || exit 1 
    if [[ $MOTIS_IMAGE == *:before-switch ]]; then cp "${root}/tagged" "${root}/image"
    else echo "\${MOTIS_IMAGE:-of infra/.env}" >"${root}/image"; fi ;;
  "image inspect gone") exit 1 ;;
  "ps -q motis") [[ ! -e "${root}/stopped" ]] || exit 0 ;;&
  "inspect -f {{.Image}} id") cat "${root}/image"; exit ;;
  "tag "*) cp "${root}/image" "${root}/tagged"; exit ;;
  "restart "*) ;;
  *) echo id; exit ;;
esac
echo "docker $*" >>"${root}/calls"
`,
    );
    const cases = Object.entries(formats).map(([i, f]) => `${i}) want="${f}" ;;`);
    writeFileSync(
      join(root, "bin/curl"),
      `#!/bin/bash
case $(cat "${root}/image") in ${cases.join(" ")} esac
[[ ! -e "${root}/stopped" ]] || exit 7
[[ $STUB_CUT != check ]] || kill -9 "$(cat "${root}/swap.pid")"
[[ $(head -c 8 "${live()}/tt.bin") == "$want" ]] && echo '"itineraries":[{'
`,
    );
    writeFileSync(join(root, "image"), "old\n");
  };
  const image = () => readFileSync(join(root, "image"), "utf8").trim();

  it("refuses a timetable in another format before it touches the service", () => {
    imagesThatRead({ old: "format 1" });
    expect(upload("one", 1).code).toBe(0);
    const before = log().length;
    const r = upload("two", 2, {}, "format 2");
    expect(r.code).toBe(1);
    expect(r.out).toContain("another file format");
    expect(text()).toBe("one");
    expect(log().slice(before)).toEqual([]);
    // it waits for the switch; the next upload in the live format replaces it
    expect(text(`${live()}.upload`)).toBe("two");
    expect(upload("new", 3).code).toBe(0);
    expect(text()).toBe("new");
    expect(existsSync(`${live()}.upload`)).toBe(false);
  });

  it("refuses a missing, empty or cut off timetable, also while MOTIS is stopped", () => {
    imagesThatRead({ old: "format 1" });
    stage("one");
    expect(swap().code).toBe(0);
    writeFileSync(join(root, "bin/docker"), "#!/bin/sh\n", { mode: 0o755 });
    stage("two");
    for (const broken of [null, "", "format"]) {
      const tt = join(`${live()}.upload`, "tt.bin");
      if (broken === null) rmSync(tt);
      else writeFileSync(tt, broken);
      const r = swap();
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("missing or cut off");
      expect(text()).toBe("one");
    }
  });

  it("switches to the image for another format, and back", () => {
    imagesThatRead({ old: "format 1", new: "format 2" });
    stage("one");
    expect(swap().code).toBe(0);
    stage("two", "format 2");
    const there = switching("new");
    expect(there.code, there.out).toBe(0);
    expect([image(), text(), text(`${live()}.before`)]).toEqual(["new", "two", "one"]);
    expect(log()).toContain("docker up -d --no-deps --no-build --force-recreate motis");
    expect(log()).toContain("docker restart transit");
    const back = switching("old", { STAGED: ".before" });
    expect(back.code, back.out).toBe(0);
    expect([image(), text(), text(`${live()}.before`)]).toEqual(["old", "one", "two"]);
  });

  it("puts the previous image back with its data when the switch fails", () => {
    imagesThatRead({ old: "format 1", new: "format 3" });
    stage("one");
    expect(swap().code).toBe(0);
    stage("two", "format 2");
    const r = switching("new");
    expect(r.code).toBe(1);
    expect([image(), text(), text(`${live()}.failed`)]).toEqual(["old", "one", "two"]);
    expect(log().filter((l) => l.startsWith("docker up")).length).toBe(2);
    expect(readdirSync(join(root, "data/transit")).sort()).toEqual([
      ".lock",
      "live",
      "live.failed",
    ]);
  });

  it("starts the previous image when the new one can't start", () => {
    imagesThatRead({ old: "format 1" });
    stage("one");
    expect(swap().code).toBe(0);
    stage("two", "format 2");
    const r = switching("broken");
    expect(r.code).toBe(1);
    expect(existsSync(join(root, "stopped")), r.out).toBe(false);
    expect([image(), text(), text(`${live()}.failed`)]).toEqual(["old", "one", "two"]);
    expect(existsSync(`${live()}.image`)).toBe(false);
  });

  it.each(["check", "up"])(
    "puts the image back in the next day's run after a cut in the switch's %s",
    (at) => {
      imagesThatRead({ old: "format 1", new: "format 2" });
      stage("one");
      expect(swap().code).toBe(0);
      stage("two", "format 2");
      const script = resolve(SCRIPT, "../swap-staged.sh");
      const cut = spawnSync(
        "bash",
        ["-c", `echo $$ >"${root}/swap.pid"; exec bash "${script}" "${root}" transit`],
        {
          env: { ...env, STAGED: ".upload", TRANSIT_IMAGE: "new", STUB_CUT: at },
          // With Node's socket as its input, `bash -c` takes itself for a remote shell and reads
          // ~/.bashrc, which can put the real docker before the stub.
          stdio: "ignore",
        },
      );
      expect(cut.signal).toBe("SIGKILL");
      expect(text()).toBe("two");
      expect(existsSync(join(root, "stopped"))).toBe(at === "up");
      const repair = spawnSync("bash", [script, root, "transit-repair"], { env, encoding: "utf8" });
      expect(repair.status, repair.stdout + repair.stderr).toBe(0);
      expect([image(), text(), text(`${live()}.upload`)]).toEqual(["old", "one", "two"]);
      expect(existsSync(join(root, "stopped"))).toBe(false);
      expect(existsSync(`${live()}.image`)).toBe(false);
      // and the switch can be done again
      expect(switching("new").code).toBe(0);
      expect([image(), text(), text(`${live()}.before`)]).toEqual(["new", "two", "one"]);
    },
  );

  it("finishes a switch that was cut off after its check, and keeps the way back", () => {
    imagesThatRead({ old: "format 1", new: "format 2" });
    stage("one");
    expect(swap().code).toBe(0);
    stage("two", "format 2");
    expect(switching("new").code).toBe(0);
    spawnSync("mv", ["-T", `${live()}.before`, `${live()}.old`]);
    writeFileSync(
      `${live()}.image`,
      "666f726d61742031|localhost/openwebmap-motis:before-switch|docker\n",
    );
    stage("six", "format 2");
    const r = swap();
    expect(r.code, r.out).toBe(0);
    expect([image(), text(), text(`${live()}.before`)]).toEqual(["new", "six", "one"]);
    // a way back that fails doesn't lose it either
    expect(switching("wrong", { STAGED: ".before" }).code).toBe(1);
    expect([image(), text(), text(`${live()}.before`)]).toEqual(["new", "six", "one"]);
  });

  it("notes the image anew when the note is from an earlier switch", () => {
    imagesThatRead({ old: "format 1", new: "format 2" });
    stage("one");
    expect(swap().code).toBe(0);
    stage("two", "format 2");
    expect(switching("new").code).toBe(0);
    writeFileSync(`${live()}.image`, "666f726d61742031|gone|docker\n");
    expect(switching("wrong", { STAGED: ".before" }).code).toBe(1);
    expect([image(), text(), text(`${live()}.before`)]).toEqual(["new", "two", "one"]);
  });

  it("doesn't start a switch it couldn't finish", () => {
    imagesThatRead({ old: "format 1", new: "format 2" });
    stage("one");
    expect(swap().code).toBe(0);
    stage("two", "format 2");
    expect(switching("gone").code).toBe(1);
    expect(switching("new", { COMPOSE: "" }).out).toContain("needs COMPOSE");
    mkdirSync(`${live()}.before`);
    expect(switching("new").out).toContain("from an earlier switch");
    expect([image(), text(), text(`${live()}.upload`)]).toEqual(["old", "one", "two"]);
  });

  it("swaps the plain files in when they can't be packed, or the host isn't set up", () => {
    stage("one");
    const r = swap({ STUB_HELPER: "mount" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("WARNING: the timetables stay unpacked");
    expect(lstatSync(join(live(), "tt.bin")).isFile()).toBe(true);
    stage("two");
    expect(swap({ PACKED_FILES_HELPER: "" }).code).toBe(0);
    expect(lstatSync(join(live(), "tt.bin")).isFile()).toBe(true);
    expect(text()).toBe("two");
  });
});

/** The time of one file on another, to the nanosecond (utimes has a double's precision). */
function sameTime(from: string, to: string) {
  expect(spawnSync("touch", ["-r", from, to]).status).toBe(0);
}
