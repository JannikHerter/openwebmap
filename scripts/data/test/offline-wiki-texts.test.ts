import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { parseWikipediaSummary } from "../../../apps/places/src/sources.ts";
import { countries } from "./region-config.ts";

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

def cut(docs, source=cache):
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
        INSERT INTO meta VALUES('doc_block', '64');
        CREATE TABLE doc(b INTEGER PRIMARY KEY, z BLOB);
    """)
    for i in range(0, len(docs), 64):
        data = "\n".join(json.dumps(d) for d in docs[i:i+64])
        db.execute("INSERT INTO doc VALUES (?, ?)", (i // 64, zlib.compress(data.encode())))
    wiki.add_texts(db, source, fresh=100)
    rows = {k: json.loads(zlib.decompress(z)) for k, z in db.execute("SELECT id, z FROM wiki")}
    assert int(dict(db.execute("SELECT k, v FROM meta"))["wiki_texts"]) == len(rows)
    db.close()
    return rows
`;
  execFileSync("python3", ["-IB", "-c", setup + program, script], { stdio: "pipe" });
}

it("chooses article languages for every country and includes German in Liechtenstein", () => {
  checkCache(`
missing = set(${JSON.stringify(countries)}) - wiki.LANGUAGES.keys()
assert not missing, f"choose offline article languages for {sorted(missing)}"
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
    ("Q2", '{"pl":"Park"}', "en pl"),
    ("Q3", '{"fr":"Pont"}', "en fr"),
])
cache.executemany("INSERT INTO extract VALUES (?, ?, ?, 100)", [
    ("de:Bahn", "A.", "Bahn"), ("pl:Park", "B.", "Park"),
    ("de:Brücke", "C.", "Brücke"), ("pl:Most", "D.", "Most"), ("fr:Pont", "E.", "Pont"),
])
requests = []
def respond(url):
    q = parse_qs(urlparse(url).query)
    requests.append(q["ids"][0])
    assert set(q["sitefilter"][0].split("|")) == {"dewiki", "plwiki", "enwiki", "frwiki"}
    return {"entities": {"Q3": {"sitelinks": {
        "dewiki": {"title": "Brücke"}, "plwiki": {"title": "Most"}, "frwiki": {"title": "Pont"}
    }}}}
wiki.get_json = respond
docs = [{"cc": cc, "x": {"wikidata": q}} for cc,q in [("de","Q1"), ("pl","Q2"), ("de","Q3"), ("pl","Q3")]]
got = cut(docs)
assert requests == ["Q3"], requests
assert [list(got[i]) for i in range(4)] == [["de"],["pl"],["de"],["pl"]]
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
