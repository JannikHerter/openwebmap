import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { parseWikipediaSummary } from "../../../apps/places/src/sources.ts";

const script = resolve(import.meta.dirname, "../offline-wiki-texts.py");

function offlineSummary(extract: string): string {
  return execFileSync(
    "python3",
    [
      "-I",
      "-c",
      'import runpy, sys; print(runpy.run_path(sys.argv[1])["short"](sys.argv[2]))',
      script,
      extract,
    ],
    { encoding: "utf8" },
  ).trimEnd();
}

const lead =
  "Der Bahnhof liegt im Zentrum. Mit täglich 329.000 Reisenden zählt er zu den größten Bahnhöfen.";
const abbreviation = "Hier halten z.B. Regionalzüge und u. a. Busse nach St. Gallen.";

it.each([
  [`${lead} ${"Weitere Verbindungen ".repeat(12)}folgen.`, lead],
  [abbreviation, abbreviation],
  ["Bahnhof mit 1.500 Gleisen", "Bahnhof mit 1.500 Gleisen"],
])("keeps a continuous Wikipedia excerpt online and offline (%#)", (extract, expected) => {
  expect(parseWikipediaSummary({ extract })?.text).toBe(expected);
  expect(offlineSummary(extract)).toBe(expected);
});

// A region file with two places and a cache that knows one of them.
const MAKE_FILES = String.raw`
import json, runpy, sqlite3, sys, zlib
wiki = runpy.run_path(sys.argv[1])
cache = wiki["open_cache"](sys.argv[2] + "/cache.sqlite")
cache.execute("INSERT INTO entity VALUES ('Q1', ?, 1, 'de en')", (json.dumps({"de": "Vaduz"}),))
cache.execute("INSERT INTO extract VALUES ('de:Vaduz', 'Deutsch.', 'Vaduz', 1)")
cache.commit()
db = sqlite3.connect(sys.argv[2] + "/region.sqlite")
db.executescript("CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT); INSERT INTO meta VALUES('doc_block', '64'); CREATE TABLE doc(b INTEGER PRIMARY KEY, z BLOB);")
docs = [{"cc": "li", "x": {"wikidata": q}} for q in ("Q1", "Q2")]
db.execute("INSERT INTO doc VALUES (0, ?)", (zlib.compress("\n".join(map(json.dumps, docs)).encode()),))
db.commit()
`;

// Use the real schema and compressed geocoder blocks. Neither database leaves memory.
function checkCache(program: string) {
  const setup = String.raw`
import importlib.util, json, sqlite3, sys, zlib
from urllib.parse import parse_qs, urlparse

spec = importlib.util.spec_from_file_location("wiki", sys.argv[1])
wiki = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wiki)
cache = wiki.open_cache(":memory:")
def no_network(url):
    raise AssertionError(url)
wiki.get_json = no_network

def cut(docs, source=cache, **options):
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
        INSERT INTO meta VALUES('doc_block', '64');
        CREATE TABLE doc(b INTEGER PRIMARY KEY, z BLOB);
    """)
    for i in range(0, len(docs), 64):
        data = "\n".join(json.dumps(d) for d in docs[i:i+64])
        db.execute("INSERT INTO doc VALUES (?, ?)", (i // 64, zlib.compress(data.encode())))
    wiki.add_texts(db, source, **{"fresh": 100, **options})
    rows = {k: json.loads(zlib.decompress(z)) for k, z in db.execute("SELECT id, z FROM wiki")}
    assert int(dict(db.execute("SELECT k, v FROM meta"))["wiki_texts"]) == len(rows)
    db.close()
    return rows
`;
  execFileSync("python3", ["-IB", "-c", setup + program, script], { stdio: "pipe" });
}

it("includes German and English articles for Liechtenstein", () => {
  checkCache(`
cache.execute("INSERT INTO entity VALUES ('Q1', ?, 100, 'de en')",
    (json.dumps({"de": "Vaduz", "en": "Vaduz"}),))
cache.executemany("INSERT INTO extract VALUES (?, ?, 'Vaduz', 100)",
    [("de:Vaduz", "Deutsch."), ("en:Vaduz", "English.")])
assert cut([{"cc": "li", "x": {"wikidata": "Q1"}}]) == {
    0: {"de": {"t": "Deutsch.", "p": "Vaduz"}, "en": {"t": "English.", "p": "Vaduz"}}
}
`);
});

it("keeps a neighbouring country's languages from invalidating every cached place", () => {
  checkCache(`
cache.executemany("INSERT INTO entity VALUES (?, ?, 100, ?)", [
    ("Q1", '{"de":"Bahn"}', "de en"),
    ("Q2", '{"nl":"Park"}', "en nl"),
    ("Q3", '{"fr":"Pont"}', "en fr"),
])
cache.executemany("INSERT INTO extract VALUES (?, ?, ?, 100)", [
    ("de:Bahn", "A.", "Bahn"), ("nl:Park", "B.", "Park"),
    ("de:Brücke", "C.", "Brücke"), ("nl:Brug", "D.", "Brug"), ("fr:Pont", "E.", "Pont"),
])
requests = []
def respond(url):
    q = parse_qs(urlparse(url).query)
    requests.append(q["ids"][0])
    assert set(q["sitefilter"][0].split("|")) == {"dewiki", "nlwiki", "enwiki", "frwiki"}
    return {"entities": {"Q3": {"sitelinks": {
        "dewiki": {"title": "Brücke"}, "nlwiki": {"title": "Brug"}, "frwiki": {"title": "Pont"}
    }}}}
wiki.get_json = respond
docs = [{"cc": cc, "x": {"wikidata": q}} for cc,q in [("de","Q1"), ("nl","Q2"), ("de","Q3"), ("nl","Q3")]]
got = cut(docs)
assert requests == ["Q3"], requests
assert [list(got[i]) for i in range(4)] == [["de"],["nl"],["de"],["nl"]]
wiki.get_json = no_network
assert cut(docs) == got
assert cut([{"cc": "fr", "x": {"wikidata": "Q3"}}])[0]["fr"]["p"] == "Pont"
`);
});

it("reads only regional keys in bounded batches, including repeated places", () => {
  checkCache(`
class IndexedReads:
    def execute(self, sql, args=()):
        assert len(args) <= 501, len(args)
        plan = cache.execute("EXPLAIN QUERY PLAN " + sql, args).fetchone()[3]
        assert "SEARCH" in plan, plan
        return cache.execute(sql, args)

ids = list(range(1, 1002))
cache.executemany("INSERT INTO entity VALUES (?, ?, 100, 'en')",
    [(f"Q{i}", json.dumps({"en": f"Town {i}"})) for i in ids])
cache.executemany("INSERT INTO extract VALUES (?, ?, ?, 100)",
    [(f"en:Town {i}", f"Intro {i}", f"Town {i}") for i in ids])
# A different country's cache entry must never even be deserialized.
cache.execute("INSERT INTO entity VALUES ('Q9999', 'not JSON', 100, 'en')")
ids += [1, 501, 1001]
got = cut([{"x": {"wikidata": f"Q{i}"}} for i in ids], IndexedReads())
assert got == {j: {"en": {"t": f"Intro {i}", "p": f"Town {i}"}} for j, i in enumerate(ids)}
assert cut([], IndexedReads()) == {}
`);
});

it("refreshes stale and unknown keys once, including missing languages and negative answers", () => {
  checkCache(`
cache.executemany("INSERT INTO entity VALUES (?, ?, ?, ?)", [
    ("Q1", '{"de":"Alt","en":"Old"}', 100, "de en"),
    ("Q2", '{"en":"Obsolete"}', 99, "de en"),
    ("Q3", '{}', 100, "en"),
])
cache.executemany("INSERT INTO extract VALUES (?, ?, ?, ?)", [
    ("en:Old", "Cached.", "Old", 100), ("de:Alt", None, None, 100),
    ("en:New", "Stale.", "New", 99), ("de:Neu", None, None, 99),
    ("en:Town: O'Brien", "Tagged.", "Town", 100),
])
docs = [{"cc": "de", "x": {"wikidata": q}} for q in ["Q1", "Q2", "Q3", "Q4", "Q2"]]
docs.append({"cc": "de", "x": {"wikidata": "Q1", "wikipedia": "en:Town: O'Brien"}})
requests = []
def respond(url):
    u = urlparse(url)
    query = parse_qs(u.query)
    if "ids" in query:
        requests.append(query["ids"][0])
        return {"entities": {
            "Q2": {"sitelinks": {"enwiki": {"title": "New"}}},
            "Q3": {"sitelinks": {"dewiki": {"title": "Neu"}, "enwiki": {"title": "Ambiguous"}}},
        }}
    requests.append(query["titles"][0])
    if u.hostname == "de.wikipedia.org":
        return {"query": {"redirects": [{"from": "Neu", "to": "Ziel"}],
                          "pages": [{"title": "Ziel", "extract": "Deutsch."}]}}
    return {"query": {"pages": [{"title": "New", "extract": "Updated."},
                                {"title": "Ambiguous", "extract": "Ignore.", "pageprops": {"disambiguation": ""}}]}}

wiki.get_json = respond
got = cut(docs)
assert requests == ["Q2|Q3|Q4", "Neu", "Ambiguous|New"], requests
assert got == {
    0: {"en": {"t": "Cached.", "p": "Old"}},
    1: {"en": {"t": "Updated.", "p": "New"}},
    2: {"de": {"t": "Deutsch.", "p": "Ziel"}},
    4: {"en": {"t": "Updated.", "p": "New"}},
    5: {"en": {"t": "Tagged.", "p": "Town"}},
}, got
wiki.get_json = no_network
assert cut(docs) == got
`);
});

it("takes what the cache has with --cached-only, however old, and asks for nothing", () => {
  checkCache(`
cache.executemany("INSERT INTO entity VALUES (?, ?, ?, ?)", [
    ("Q1", '{"de":"Bahn","en":"Rail"}', 1, "de en"),
    ("Q2", '{"de":"Park"}', 100, "de"),
])
cache.executemany("INSERT INTO extract VALUES (?, ?, ?, 1)", [
    ("de:Bahn", "A.", "Bahn"), ("de:Park", "B.", "Park"),
])
docs = [{"cc": "de", "x": {"wikidata": q}} for q in ["Q1", "Q2", "Q3"]]
assert cut(docs, fresh=0, cached_only=True) == {
    0: {"de": {"t": "A.", "p": "Bahn"}}, 1: {"de": {"t": "B.", "p": "Park"}}
}
assert cut([{"cc": "it", "x": {"wikidata": "Q9"}}], fresh=0, cached_only=True) == {}
`);
});

it("keeps an outdated row's languages when it asks again", () => {
  checkCache(`
cache.execute("INSERT INTO entity VALUES ('Q1', ?, 1, 'en nl')", ('{"nl":"Rijn"}',))
cache.execute("INSERT INTO extract VALUES ('de:Rhein', 'A.', 'Rhein', 100)")
def respond(url):
    asked = parse_qs(urlparse(url).query)["sitefilter"][0].split("|")
    titles = {"dewiki": "Rhein", "nlwiki": "Rijn"}
    return {"entities": {"Q1": {"sitelinks": {s: {"title": titles[s]} for s in asked if s in titles}}}}
wiki.get_json = respond
cut([{"cc": "de", "x": {"wikidata": "Q1"}}], fresh=50)
assert json.loads(cache.execute("SELECT sitelinks FROM entity").fetchone()[0]) == {"de": "Rhein", "nl": "Rijn"}
`);
});

it("says which places the cache knows without their text", () => {
  checkCache(`
import contextlib, io
cache.executemany("INSERT INTO entity VALUES (?, ?, 1, 'de en')", [
    ("Q1", '{"de":"Bahn"}'), ("Q2", '{"de":"Park"}'), ("Q3", '{}'),
])
cache.execute("INSERT INTO extract VALUES ('de:Park', NULL, NULL, 1)")
log = io.StringIO()
with contextlib.redirect_stderr(log):
    cut([{"cc": "de", "x": {"wikidata": q}} for q in ["Q1", "Q2", "Q3", "Q4"]], fresh=0, cached_only=True)
assert "==> 2 places the cache doesn't know (completely) yet" in log.getvalue(), log.getvalue()
`);
});

it("only reads the cache with --cached-only, and fails without one", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-wiki-"));
  try {
    execFileSync("python3", ["-I", "-c", MAKE_FILES, script, dir], { stdio: "pipe" });
    const run = (cache: string) =>
      spawnSync(
        "python3",
        ["-I", script, join(dir, "region.sqlite"), "--cache", join(dir, cache), "--cached-only"],
        { encoding: "utf8" },
      );
    const good = run("cache.sqlite");
    expect(good.status, good.stderr).toBe(0);
    expect(good.stderr).toContain("==> 1 places with a text");
    expect(good.stderr).toContain("==> 1 places the cache doesn't know (completely) yet");
    expect(run("none.sqlite").status).not.toBe(0);
    expect(existsSync(join(dir, "none.sqlite"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("takes article titles from Wikidata's dump, and asks only for what is newer than it", () => {
  checkCache(String.raw`
import gzip, os, tempfile
dump = os.path.join(tempfile.mkdtemp(), "links.sql.gz")
def write(rows, end="-- Dump completed on 2026-12-04  6:36:24\n"):
    with gzip.open(dump, "wt", encoding="utf-8") as f:
        f.write("INSERT INTO wb_items_per_site VALUES\n" + ",\n".join(rows) + ";\n" + end)
    os.utime(dump, (1000, 1000))
rows = [
    r"""(1,1,'enwiki','King\'s Cross, \"A\\B\"')""", "(2,1,'dewiki','Köln (Süd),x')", "(3,1,'eswiki','No')",
    "(4,2,'enwiki','New title')", "(5,3,'enwiki','Old title')", "(6,4,'enwikivoyage','No')",
    "(7,9,'enwiki','Not asked for')",
]
cache.executemany("INSERT INTO entity VALUES (?, ?, ?, ?)", [
    ("Q2", '{"en": "Before the dump"}', 999, "en"),
    ("Q3", '{"en": "After the dump"}', 1001, "en fr"),
    ("Q5", '{"nl": "Gone"}', 1, "en nl"),
    ("Q6", '{"en": "After the dump"}', 1001, "en"),
])
write(rows)
want = {"Q1": ("de", "en"), "Q6": ("en", "fr"), **{q: ("en",) for q in ("Q2", "Q3", "Q4", "Q5", "Q10")}}
assert wiki.fill_sitelinks(cache, want, dump) == 4
known = {q: (json.loads(links), fetched, sites) for q, links, fetched, sites in
         cache.execute("SELECT qid, sitelinks, fetched, sites FROM entity")}
assert known == {
    "Q1": ({"en": r'King' "'" r's Cross, "A\B"', "de": "Köln (Süd),x"}, 1000, "de en"),
    "Q2": ({"en": "New title"}, 1000, "en"),
    "Q3": ({"en": "After the dump"}, 1001, "en fr"),
    "Q4": ({}, 1000, "en"),
    "Q5": ({}, 1000, "en nl"),
    "Q6": ({"en": "After the dump"}, 1001, "en"),
}, known # (Q10 is newer than the dump, and Q6's newer answer lacks a language: the API is asked)
# the dump is fine, but has nothing for the items that are missing
assert wiki.fill_sitelinks(cache, {"Q7": ("en",), "Q12": ("en",)}, dump) == 1
assert cache.execute("SELECT sitelinks, fetched FROM entity WHERE qid = 'Q7'").fetchone() == ("{}", 1000)
# all known: the dump isn't read
write([], "")
assert wiki.fill_sitelinks(cache, {"Q1": ("en",)}, dump) == 0
# half a download, or another table: nothing is written
for broken, end in ((rows, ""), (["(1,'Q11','enwiki','Title')"], "-- Dump completed\n")):
    write(broken, end)
    try:
        wiki.fill_sitelinks(cache, {"Q11": ("en",)}, dump)
        raise SystemExit("accepted")
    except RuntimeError:
        assert cache.execute("SELECT count(*) FROM entity").fetchone() == (7,)
`);
});

it("waits as long as a refusal asks for, then asks more slowly for a while", () => {
  const program = `
import importlib.util, io, json, sys, urllib.error
from email.utils import formatdate
spec = importlib.util.spec_from_file_location("wiki", sys.argv[1])
wiki = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wiki)

now, asked, answers = 1_700_000_000.0, [], []
def sleep(s):
    global now
    now += s
def urlopen(req, timeout):
    asked.append(now)
    answer = answers.pop(0) if answers else {}
    if isinstance(answer, dict):
        res = io.BytesIO(json.dumps(answer).encode())
        res.headers = {"Retry-After": answer.get("retry")}
        return res
    if isinstance(answer, Exception):
        raise answer
    raise urllib.error.HTTPError(req.full_url, 429, "Too many requests", {"Retry-After": answer}, None)
wiki.time.time, wiki.time.sleep, wiki.urllib.request.urlopen = lambda: now, sleep, urlopen

def gaps(n, *replies):
    asked.clear()
    answers[:] = replies
    for _ in range(n):
        wiki.get_json("https://example.org/w/api.php")
    return [round(b - a, 1) for a, b in zip(asked, asked[1:])]

assert gaps(3) == [0.5, 0.5]
assert gaps(1, "60") == [60]
until = int(now) + 90
gaps(1, formatdate(until, usegmt=True))
assert asked[1] == until
assert gaps(1, "1") == [5], "never sooner than our own pause"
assert wiki.delay > 3
later = gaps(400)
assert later[0] > 3 and later[-1] == 0.5
assert gaps(1, {"error": {"code": "maxlag"}}) == [5]
assert 0.9 < wiki.delay <= 1
assert gaps(1, {"error": {"code": "maxlag"}, "retry": "40"}) == [40]
# --fill waits for hours until they no longer lag, but not beyond its time, and not when refused
lag = {"error": {"code": "maxlag"}}
wiki.stop_at, wiki.max_refusals, wiki.refusals = now + 50_000, 12, 0
long = gaps(1, *[lag] * 40, ConnectionResetError(), ConnectionResetError())
assert len(long) == 42 and long[-1] == 300 and wiki.refusals == 0
wiki.stop_at = now + 3000
try:
    gaps(1, *[lag] * 40)
    raise SystemExit("asked on after its time")
except wiki.OutOfTime:
    assert asked[-1] < wiki.stop_at
wiki.stop_at = now + 50_000
try:
    for _ in range(3):
        gaps(1, *["1"] * 6)
    raise SystemExit("asked on although refused")
except RuntimeError:
    assert wiki.refusals > 12
# and without --fill it gives up in the end
wiki.stop_at = wiki.max_refusals = float("inf")
try:
    gaps(1, *[lag] * 40)
    raise SystemExit("waited for ever")
except RuntimeError:
    assert len(asked) == 8
wiki.delay = 0.5
# a dropped connection doesn't end a job of days
assert gaps(1, ConnectionResetError(), wiki.http.client.IncompleteRead(b"")) == [5, 10]
`;
  const { WIKI_DELAY_S: _, ...env } = process.env;
  const named = { ...env, WIKI_USER_AGENT: "test/1.0 (https://example.org)" };
  execFileSync("python3", ["-I", "-c", program, script], { env: named, stdio: "pipe" });
});

it("keeps to Wikimedia's 10 requests a minute for clients without a contact", () => {
  const { WIKI_DELAY_S: _, WIKI_USER_AGENT: __, ...env } = process.env;
  const delay = execFileSync(
    "python3",
    ["-I", "-c", 'import runpy, sys; print(runpy.run_path(sys.argv[1])["DELAY_S"])', script],
    { env, encoding: "utf8" },
  );
  expect(Number(delay)).toBeGreaterThanOrEqual(6);
});
