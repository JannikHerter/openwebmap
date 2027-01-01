// scripts/ci/download-artifact.sh: large artifacts of a run (.github/workflows/region-data.yml),
// resumed, checked and unpacked. Only GitHub (gh, curl) is a stub.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
let artifacts: string[];
const read = (file: string) => readFileSync(join(root, file), "utf8");
const log = () => (existsSync(join(root, "log")) ? read("log").trim().split("\n") : []);

/** An artifact with one file, as GitHub has it. */
function publish(id: number, name: string, file: string, content: string, digest?: string) {
  writeFileSync(join(root, file), content);
  const zip = join(root, "web", `${id}`);
  const r = spawnSync("python3", ["-I", "-m", "zipfile", "-c", zip, file], { cwd: root });
  expect(r.status, String(r.stderr)).toBe(0);
  rmSync(join(root, file));
  const bytes = readFileSync(zip);
  const sum = createHash("sha256").update(bytes).digest("hex");
  artifacts.push([id, bytes.length, name, digest ?? `sha256:${sum}`].join("\t"));
}

/** `cuts`: what the server does with each download, "all", or after how many bytes it hangs up. */
function run(name: string, cuts: string[] = []) {
  writeFileSync(join(root, "list"), `${artifacts.join("\n")}\n`);
  writeFileSync(join(root, "dead"), "");
  writeFileSync(join(root, "cuts"), cuts.map((c) => `${c}\n`).join(""));
  const script = join(import.meta.dirname, "download-artifact.sh");
  const r = spawnSync("bash", [script, name, "out/here"], {
    cwd: root,
    env: {
      PATH: `${root}/bin:${process.env.PATH}`,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "1",
      GH_TOKEN: "t",
    },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const unpacked = () => readdirSync(join(root, "out/here")).sort();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-artifact-"));
  artifacts = [];
  for (const d of ["bin", "web"]) mkdirSync(join(root, d));
  const stub = (name: string, body: string) =>
    writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}`, { mode: 0o755 });
  stub("sleep", `echo "sleep $1" >>"${join(root, "log")}"`);
  // (like the real one it prints the server's error too, without a line's end)
  stub(
    "gh",
    `cd "${root}"; if [[ -s refuse ]]; then sed -i 1d refuse; printf '{"message":"Bad gateway","status":"502"}'; exit 1; fi
cat list`,
  );
  // asked for the address, or for the file from where the last one stopped
  stub(
    "curl",
    `cd "${root}"; out=""; url=\${!#}
if [[ $* == *redirect_url* ]]; then id=\${url%/zip}; echo x >>asked; echo "https://blob/\${id##*/}?$(wc -l <asked)"; cat >/dev/null; exit; fi
resume=0
while (($#)); do case $1 in -o) out=$2 ;; -C) resume=1 ;; esac; shift; done
if grep -qxF "$url" dead; then printf 403; exit 22; fi
address=$url; url=\${url%%[?]*}; f="web/\${url##*/}"; from=0; [[ $resume == 0 || ! -f $out ]] || from=$(stat -c %s "$out")
echo "\${url##*/} from $from" >>log
cut="$(head -1 cuts)"; sed -i 1d cuts
case \${cut:-all} in expired) echo "$address" >>dead; printf 403; exit 22 ;; no-range) ((from == 0)) || exit 33; cut=all ;; 416) printf 416; exit 22 ;; esac
[[ $resume == 1 ]] || rm -f "$out"
case \${cut:-all} in
  all) tail -c +$((from + 1)) "$f" >>"$out" ;;
  wrong) head -c "$(stat -c %s "$f")" /dev/zero >"$out" ;;
  *) tail -c +$((from + 1)) "$f" | head -c "$cut" >>"$out"; exit 18 ;;
esac`,
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("unpacks the newest artifact of a name", () => {
  publish(9, "graph", "tiles", "old");
  publish(12, "graph", "tiles", "new");
  publish(13, "graph-of-another", "other", "x");
  const r = run("graph");
  expect(r.code, r.out).toBe(0);
  expect(unpacked()).toEqual(["tiles"]);
  expect(read("out/here/tiles")).toBe("new");
  expect(log()).toEqual(["12 from 0"]);
  expect(readdirSync(join(root, "out"))).toEqual(["here"]);
});

it("takes all that a pattern fits into one folder", () => {
  publish(1, "layer-transit", "a", "a");
  publish(2, "layer-routes", "b", "b");
  publish(3, "layer-data", "c", "c");
  const r = run("layer-[!d]*");
  expect(r.code, r.out).toBe(0);
  expect(unpacked()).toEqual(["a", "b"]);
});

it("goes on where a download was cut, after a pause", () => {
  publish(5, "graph", "tiles", "all of Europe");
  const r = run("graph", ["10", "0", "7", "all"]);
  expect(r.code, r.out).toBe(0);
  expect(read("out/here/tiles")).toBe("all of Europe");
  expect(log()).toEqual([
    "5 from 0",
    "sleep 30",
    "5 from 10",
    "sleep 60",
    "5 from 10",
    "sleep 90",
    "5 from 17",
  ]);
});

it("keeps what it has when the address is no longer good, and asks for a new one", () => {
  publish(5, "graph", "tiles", "all of Europe");
  const r = run("graph", ["10", "expired", "all"]);
  expect(r.code, r.out).toBe(0);
  expect(log().filter((l) => l.startsWith("5 "))).toEqual(["5 from 0", "5 from 10", "5 from 10"]);
});

it.each(["no-range", "416"])(
  "begins again when the server doesn't go on in the middle: %s",
  (how) => {
    publish(5, "graph", "tiles", "all of Europe");
    const r = run("graph", ["10", how, "all"]);
    expect(r.code, r.out).toBe(0);
    expect(read("out/here/tiles")).toBe("all of Europe");
    expect(log().filter((l) => l.startsWith("5 "))).toEqual(["5 from 0", "5 from 10", "5 from 0"]);
  },
);

it("takes the newest one too when GitHub first answers with an error", () => {
  publish(12, "graph", "tiles", "new");
  publish(9, "graph", "tiles", "old");
  writeFileSync(join(root, "refuse"), "once\n");
  const r = run("graph");
  expect(r.code, r.out).toBe(0);
  expect(read("out/here/tiles")).toBe("new");
});

it("downloads a damaged file again from its beginning", () => {
  publish(5, "graph", "tiles", "all of Europe");
  const r = run("graph", ["wrong", "all"]);
  expect(r.code, r.out).toBe(0);
  expect(read("out/here/tiles")).toBe("all of Europe");
  expect(log()).toEqual(["5 from 0", "sleep 30", "5 from 0"]);
});

it.each([
  ["cut each time", ["3", "3", "3", "3", "3"], undefined],
  ["damaged each time", [], `sha256:${"0".repeat(64)}`],
])("gives up and unpacks nothing: %s", (_, cuts, digest) => {
  publish(5, "graph", "tiles", "all of Europe", digest);
  const r = run("graph", cuts);
  expect(r.code).toBe(1);
  expect(r.out).toContain("::error::could not download graph, tried 5 times");
  expect(log().filter((l) => l.startsWith("5 "))).toHaveLength(5);
  expect(unpacked()).toEqual([]);
  expect(readdirSync(join(root, "out"))).toEqual(["here"]);
});

it("fails when the run has no such artifact", () => {
  publish(5, "graph", "tiles", "x");
  const r = run("routing");
  expect(r.code).toBe(1);
  expect(r.out).toContain("no artifact routing");
});

it("fails when GitHub names no checksum", () => {
  publish(5, "graph", "tiles", "x", "");
  const r = run("graph");
  expect(r.code).toBe(1);
  expect(r.out).toContain("no checksum");
  expect(log()).toEqual([]);
});
