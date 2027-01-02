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

// `answers` is Python: what the API says to a URL (`q`: its query, `n`: the number of the request)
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
    name = "Ort"
${answers.replace(/^/gm, "    ")}
    print("asked", q.get("ids") or urlparse(url).hostname[:2] + " " + q["titles"])
    if "ids" in q:
        body = {"entities": {i: {"sitelinks": {"dewiki": {"title": f"{name} {i}"}}} for i in q["ids"].split("|")}}
    else:
        body = {"query": {"pages": [{"title": t, "extract": f"Text von {t}."} for t in q["titles"].split("|")]}}
    return io.BytesIO(json.dumps(body).encode())
urllib.request.urlopen = urlopen
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`,
  );
  const files = readdirSync(at("out"))
    .filter((f) => f.endsWith(".sqlite"))
    .sort();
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

it("stops for good when Wikipedia refuses one in three requests, not for one in ten", () => {
  expect(cut({}, "luxembourg").code).toBe(0);
  // a place per item, so that there is a lot to ask for
  const many = `
import json, sqlite3, sys, zlib
db = sqlite3.connect(sys.argv[1])
docs = [{"cc": "gb", "x": {"wikidata": f"Q{i}"}} for i in range(1, 4001)]
db.execute("UPDATE meta SET v = '4000' WHERE k = 'doc_block'")
db.execute("UPDATE doc SET z = ?", [zlib.compress("\\n".join(map(json.dumps, docs)).encode())])
db.commit()`;
  expect(run("python3", ["-Ic", many, at("out/luxembourg.search.sqlite")]).code).toBe(0);
  const seldom = fill("if n % 10 == 0: refuse(url, 503)");
  expect(seldom.code, seldom.out).toBe(0);
  rmSync(at("cache.sqlite"));
  const often = fill("if n % 3 == 0: refuse(url, 503)");
  expect(often.code).toBe(1);
  expect(often.out).toContain("keeps refusing (HTTP 503)");
});

it.each([
  ["429", 'raise urllib.error.HTTPError(url, 429, "no", {"Retry-After": "240"}, None)'],
  [
    "maxlag",
    `
    busy = io.BytesIO(b'{"error": {"code": "maxlag"}}')
    busy.headers = {"Retry-After": "240"}
    return busy`,
  ],
])(
  "waits as long as Wikipedia asks (%s), also when the time for old texts ends meanwhile",
  (_, no) => {
    expect(cut({}, "luxembourg").code).toBe(0);
    expect(fill("").code).toBe(0);
    const r = fill(
      // (the articles have new titles, so their texts are missing after that)
      `
name = "Neu"
print("at", clock[0])
if "ids" in q: clock[0] += 2600
elif n == 2: ${no}`,
      ...["--minutes", "60", "--max-age-days", "-1"],
    );
    expect(r.code, r.out).toBe(0);
    const times = [...r.out.matchAll(/^at (.*)$/gm)].map((m) => Number(m[1]));
    expect(times.length).toBeGreaterThan(2);
    expect((times[2] ?? 0) - (times[1] ?? 0)).toBeGreaterThan(239);
  },
);

it("offers the regions when only the refresh of old texts is refused", () => {
  expect(cut({}, "luxembourg").code).toBe(0);
  expect(fill("").code).toBe(0);
  const old = ["--minutes", "300", "--max-age-days", "-1"];
  const r = fill("refuse(url, 503)", ...old);
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain("The other old texts next time");
  expect(addTexts().code).toBe(0);
  // a text that is missing is another matter
  sql(at("cache.sqlite"), "DELETE FROM extract");
  expect(fill("refuse(url, 503)", ...old).code).toBe(1);
});

it("keeps its time limit when Wikipedia asks to wait longer", () => {
  expect(cut({}, "luxembourg").code).toBe(0);
  const r = fill(
    `if n == 2: raise urllib.error.HTTPError(url, 429, "no", {"Retry-After": "7200"}, None)`,
    "--minutes",
    "50",
  );
  expect(r.code).toBe(1);
  expect(r.out).toContain("asks to wait 7200 s: stopped");
  expect(asked(r.out)).toEqual(["asked Q1|Q2"]);
});

it("asks until all regions have their texts, also when an article was renamed meanwhile", () => {
  expect(cut().code).toBe(0);
  // Q1 was asked for in German and English long ago. The second region wants Danish: the
  // answer has a new German title, whose text the first one needs
  const old = `
import runpy, sys
db = runpy.run_path(sys.argv[1])["open_cache"](sys.argv[2])
db.execute("INSERT INTO entity VALUES ('Q1', '{\\"de\\": \\"Alt\\"}', 1, 'de en fr')")
db.execute("INSERT INTO extract VALUES ('de:Alt', 'Alter Text.', 'Alt', 1)")
db.commit()
other = __import__("sqlite3").connect(sys.argv[3])
import json, zlib
other.execute("UPDATE doc SET z = ?", [zlib.compress(json.dumps({"cc": "dk", "x": {"wikidata": "Q1"}}).encode())])
other.commit()`;
  const made = run("python3", [
    "-Ic",
    old,
    join(SCRIPTS, "offline-wiki-texts.py"),
    at("cache.sqlite"),
    at("out/luxembourg.search.sqlite"),
  ]);
  expect(made.code, made.out).toBe(0);
  const r = fill("");
  expect(r.code, r.out).toBe(0);
  const texts = addTexts();
  expect(texts.code, texts.out).toBe(0);
});

it("asks for missing texts first and for old ones in the time left", () => {
  expect(cut({}, "luxembourg").code).toBe(0);
  expect(fill("").code).toBe(0);
  const later = fill(
    'clock[0] += 60 if "ids" in q else 3000',
    "--minutes",
    "60",
    "--max-age-days",
    "-1",
  );
  // the time went on an old text: all are there, so that is no reason to come again
  expect(later.code, later.out).toBe(0);
  expect(later.out).toContain("the other old texts next time");
  expect(addTexts().code).toBe(0);
});

// a release with files, as folders; gh as the scripts use it
function wiki(command: string, env: Record<string, string> = {}) {
  writeFileSync(
    at("bin/gh"),
    `#!/bin/bash
release="${root}/release"
case "$1 $2" in
  "api "*) [[ -z $DOWN ]] || { echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }
    [[ -d $release ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    ls "$release" | jq -Rn '{assets: [inputs | {name: ., state: "uploaded", created_at: .}]}' ;;
  "release download") cp "$release/$5" "$7/" ;;
  "release create") mkdir "$release"; cp "$4" "$release/" ;;
  "release upload") [[ -z $FULL ]] || exit 1; cp "$4" "$release/" ;;
  "release delete-asset") rm "$release/$4" ;;
esac`,
    { mode: 0o755 },
  );
  return run("bash", [join(SCRIPTS, "offline-wiki-release.sh"), command, at("work/cache.sqlite")], {
    GH_REPO: "owner/map",
    ...env,
  });
}
const sql = (file: string, statement: string) => {
  const r = run("python3", [
    "-Ic",
    `import runpy, sys
db = runpy.run_path(sys.argv[1])["open_cache"](sys.argv[2])
print(db.execute(sys.argv[3]).fetchall())
db.commit()`,
    join(SCRIPTS, "offline-wiki-texts.py"),
    file,
    statement,
  ]);
  expect(r.code, r.out).toBe(0);
  return r.out.trim();
};
const put = (key: string, text: string, time: number) =>
  `INSERT OR REPLACE INTO extract VALUES ('${key}', '${text}', 'T', ${time})`;

it("never loses texts of the release: newer ones win, and an error is not an empty release", () => {
  mkdirSync(at("work"));
  sql(at("work/cache.sqlite"), put("de:A", "neu", 20));
  sql(at("work/cache.sqlite"), put("de:B", "b", 10));
  const first = wiki("put");
  expect(first.code, first.out).toBe(0);
  rmSync(at("work/cache.sqlite"));

  // GitHub doesn't answer
  for (const command of ["get", "put"]) expect(wiki(command, { DOWN: "1" }).code).not.toBe(0);
  expect(existsSync(at("work/cache.sqlite"))).toBe(false);

  // the artifact of an earlier attempt: an older A, a new C
  mkdirSync(at("work/parts/wiki-texts-1"), { recursive: true });
  sql(at("part.sqlite"), put("de:A", "alt", 5));
  sql(at("part.sqlite"), put("de:C", "c", 30));
  run("zstd", ["-q", at("part.sqlite"), "-o", at("work/parts/wiki-texts-1/cache.sqlite.zst")]);
  const got = wiki("get");
  expect(got.code, got.out).toBe(0);
  const all = "[('de:A', 'neu'), ('de:B', 'b'), ('de:C', 'c')]";
  const texts = "SELECT key, text FROM extract ORDER BY key";
  expect(sql(at("work/cache.sqlite"), texts)).toBe(all);

  // an upload that fails leaves the release's file
  const before = readdirSync(at("release"));
  expect(wiki("put", { FULL: "1" }).code).not.toBe(0);
  expect(readdirSync(at("release"))).toEqual(before);

  // a file that wasn't there for get: its texts would be deleted with it
  writeFileSync(at("release/cache-20991231T000000.sqlite.zst"), "");
  const changed = readdirSync(at("release"));
  expect(wiki("put").out).toContain("has another file than before");
  expect(readdirSync(at("release"))).toEqual(changed);
});
