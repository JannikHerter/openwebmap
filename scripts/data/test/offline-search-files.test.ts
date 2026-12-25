// The search files that a runner makes (cut-offline-search.sh, offline-search-files.py and
// offline-wiki-texts.py --fill). Only the geocoder's container and Wikipedia are stubs.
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
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "..");
let root = "";
const at = (...path: string[]) => join(root, ...path);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-offline-search-"));
  mkdirSync(at("index"));
  mkdirSync(at("bin"));
  writeFileSync(at("index/meta.json"), '{"built": "17"}');
  // a file with two places: Q1, and Q2 with an article in its tag
  writeFileSync(
    at("bin/docker"),
    `#!/bin/bash
for mount in "$@"; do [[ $mount == *:/out ]] && out=\${mount%:/out}; done
while [[ $1 != offline ]]; do shift; done
echo "$7" >>"${root}/cuts"
[[ $7 != "$BROKEN" ]] || exit 1
python3 -I - "$out/$(basename "$9")" "$5" "$7" <<'PY'
import json, sqlite3, sys, zlib
file, box, rid = sys.argv[1:]
db = sqlite3.connect(file)
db.execute("CREATE TABLE meta(k TEXT PRIMARY KEY, v)")
db.executemany("INSERT INTO meta VALUES (?,?)", {"format": "2", "region": rid, "built": "17", "bbox": json.dumps(list(map(float, box.split(",")))),
    "docs": "2", "word_block": "16", "doc_block": "16"}.items())
for name in "rec doc hn part pc nw npx cw cpx wl rev tri".split():
    db.execute(f"CREATE TABLE {name}(i,z,b,id,j,s,w,k,n,p,c,d,t)")
db.execute("INSERT INTO rec(i,z) VALUES (0,?)", [zlib.compress(bytes(32))])
docs = [{"cc": "lu", "x": {"wikidata": "Q1"}}, {"cc": "lu", "x": {"wikidata": "Q2", "wikipedia": "fr:Pont"}}]
db.execute("INSERT INTO doc(b,z) VALUES (0,?)", [zlib.compress("\\n".join(map(json.dumps, docs)).encode())])
db.commit()
PY`,
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(command: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(command, args, {
    env: { PATH: `${at("bin")}:${process.env.PATH}`, GEOCODER_IMAGE: "test", ...env },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const cut = (env: Record<string, string> = {}, ...regions: string[]) =>
  run("bash", [join(SCRIPTS, "cut-offline-search.sh"), at("index"), at("out"), ...regions], {
    REGION_COUNTRIES: "lu dk",
    ...env,
  });
const list = () => JSON.parse(readFileSync(at("out/offline-search.json"), "utf8"));
const cuts = () => readFileSync(at("cuts"), "utf8").trim().split("\n").sort();

// `answers` is Python: what the API says to a URL (`q`: its query, `n`: the how manieth request)
function fill(answers: string, ...args: string[]) {
  writeFileSync(
    at("fill.py"),
    `
import io, json, runpy, sys, time, urllib.error, urllib.request
from urllib.parse import parse_qs, urlparse
n = 0
clock = [time.time()]
time.time = lambda: clock[0]
def sleep(s): clock[0] += s
time.sleep = sleep
def refuse(url, code): raise urllib.error.HTTPError(url, code, "no", {}, None)
def urlopen(req, timeout):
    global n
    n += 1
    url = req.full_url
    q = {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}
${answers.replace(/^/gm, "    ")}
    print("asked", q.get("ids") or urlparse(url).hostname[:2] + " " + q["titles"])
    if "ids" in q:
        body = {"entities": {i: {"sitelinks": {"dewiki": {"title": "Ort " + i}}} for i in q["ids"].split("|")}}
    else:
        body = {"query": {"pages": [{"title": t, "extract": f"Text von {t}."} for t in q["titles"].split("|")]}}
    return io.BytesIO(json.dumps(body).encode())
urllib.request.urlopen = urlopen
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`,
  );
  const files = readdirSync(at("out")).filter((f) => f.endsWith(".sqlite"));
  return run("python3", [
    ...["-I", at("fill.py"), join(SCRIPTS, "offline-wiki-texts.py"), "--fill", ...args],
    ...["--cache", at("cache.sqlite"), ...files.map((f) => at("out", f))],
  ]);
}
const asked = (out: string) => out.split("\n").filter((l) => l.startsWith("asked"));
const addTexts = () =>
  run("python3", [
    "-I",
    join(SCRIPTS, "offline-search-files.py"),
    "texts",
    at("out"),
    at("cache.sqlite"),
  ]);

it("cuts the regions of the release's countries and lists them with their checksums", () => {
  const r = cut();
  expect(r.code, r.out).toBe(0);
  expect(cuts()).toEqual(["danmark", "luxembourg"]);
  expect(list()).toMatchObject({ format: 1, index: "17" });
  for (const region of list().regions) {
    const file = readFileSync(at(`out/${region.id}.search.sqlite`));
    expect(region.size).toBe(file.length);
    expect(region.sha256).toBe(createHash("sha256").update(file).digest("hex"));
  }
  expect(cut({}, "atlantis").out).toContain("no offline region for atlantis");
});

it("cuts only what a broken run left, and lists nothing before all are there", () => {
  const broken = cut({ BROKEN: "danmark" });
  expect(broken.code).not.toBe(0);
  expect(broken.out).toContain("danmark: the cut failed");
  expect(existsSync(at("out/offline-search.json"))).toBe(false);
  const again = cut();
  expect(again.code, again.out).toBe(0);
  expect(cuts()).toEqual(["danmark", "danmark", "luxembourg"]);
  // files of an older index are not mixed with a new one's
  writeFileSync(at("index/meta.json"), '{"built": "18"}');
  expect(cut().out).toContain("is of another index or box");
});

it("stops asking when the time is up and goes on there", () => {
  expect(cut({}, "luxembourg").code).toBe(0);
  const before = list();
  const first = fill('if "titles" in q: clock[0] += 3600', "--minutes", "50");
  expect(first.code, first.out).toBe(75);
  expect(asked(first.out)).toEqual(["asked Q1|Q2", "asked de Ort Q1|Ort Q2"]);
  expect(addTexts().out).toContain("the cache lacks");
  expect(list()).toEqual(before);

  const rest = fill("");
  expect(rest.code, rest.out).toBe(0);
  expect(asked(rest.out)).toEqual(["asked fr Pont"]);
  expect(asked(fill("").out)).toEqual([]);
  // (asking doesn't touch the region's file)
  expect(cut({}, "luxembourg").code).toBe(0);
  expect(list()).toEqual(before);

  const done = addTexts();
  expect(done.code, done.out).toBe(0);
  const region = list().regions[0];
  const file = readFileSync(at("out/luxembourg.search.sqlite"));
  expect(region).toMatchObject({ texts: 2, size: file.length });
  expect(region.sha256).toBe(createHash("sha256").update(file).digest("hex"));
});

it("gives up when Wikipedia refuses again and again, not for a single refusal", () => {
  expect(cut({}, "luxembourg").code).toBe(0);
  const once = fill("if n == 1: refuse(url, 429)");
  expect(once.code, once.out).toBe(0);
  rmSync(at("cache.sqlite"));
  for (const code of [429, 503, 500]) {
    const always = fill(`refuse(url, ${code})`);
    expect(always.code).toBe(1);
    expect(always.out).toMatch(/no answer from|keeps refusing/);
    expect(asked(always.out)).toEqual([]);
  }
});
