#!/usr/bin/env python3
"""Adds Wikipedia's short texts to a region search index (ADR 0014).

For each place of the region file with a `wikipedia` or `wikidata` tag: the first sentences of
its Wikipedia article (as the places service shows them online: about 320 characters)
in the country's language and in English, with the article's title for the
link. They go into the file's `wiki` table (document id → zlib of {"de": {"t": text, "p":
title}, …}), where the app's offline place card reads them.

Fetched through the Wikidata and Wikipedia APIs, one request at a time, and kept in a cache
(data/offline-wiki/cache.sqlite by default): a region built again asks only for what is new.

    scripts/data/offline-wiki-texts.py data/tiles/offline/<id>.<build>.search.sqlite.part \
        [--cache data/offline-wiki/cache.sqlite] [--max-age-days 90] \
        [--cached-only [--complete] [--listed <the region's search file the app has now>]]
    scripts/data/offline-wiki-texts.py --fill [--minutes 300] <search file> …

--cached-only asks nobody: the texts the cache has, however old, and none for the other places. It
only reads the cache, so another run may fill it meanwhile. With --listed it fails if the region
would have clearly fewer texts than that file. With --complete it fails if the cache lacks a place.

--fill only asks for what the cache lacks for the places of these files, and changes none of them
(.github/workflows/offline-search.yml). When all is there, it asks anew for what is older than
--max-age-days, in the time left. After --minutes it stops between two requests, and exits with 75 if
the cache still lacks some: the next run goes on there. It also stops when Wikimedia refuses again and
again or asks to wait past that time.
--sitelinks <file> takes the items' article titles from Wikidata's public dump first, one download
instead of thousands of requests, which wait for hours whenever Wikidata lags:
https://dumps.wikimedia.org/wikidatawiki/latest/wikidatawiki-latest-wb_items_per_site.sql.gz (1.9 GB,
new every month; its file time has to be the server's, curl -R). Then it asks for the texts, and for the few
items that are newer than the dump or whose newer answer lacks a language.

Env: WIKI_USER_AGENT (the User-Agent of the requests; Wikimedia asks for a way to contact the
operator: set one with yours), WIKI_DELAY_S (seconds from one request to the next, default 0.5, without
a WIKI_USER_AGENT 6: Wikimedia allows such clients 10 requests a minute; longer for a while after each
refusal).
"""

import argparse
import gzip
import http.client
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from collections.abc import Iterable, Iterator
from contextlib import closing, suppress
from email.utils import parsedate_to_datetime
from itertools import islice

USER_AGENT = os.environ.get("WIKI_USER_AGENT", "offline-region-builder/1.0 (python-urllib)")
# Wikimedia's limits (https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits, 2026): 10 requests a
# minute without a way to contact the operator, 200 with one
DELAY_S = float(os.environ.get("WIKI_DELAY_S") or ("0.5" if "WIKI_USER_AGENT" in os.environ else "6"))
MAX_DELAY_S = max(10.0, DELAY_S)
# Article languages by Photon country code, those the Android app has. English is always
# included, and all there is for the countries not here.
LANGUAGES = {
    "de": ["de"], "at": ["de"], "ch": ["de", "fr"], "li": ["de"],
    "nl": ["nl"], "be": ["nl", "fr"], "lu": ["fr", "de"], "fr": ["fr"], "mc": ["fr"],
    "dk": ["da"], "fo": ["da"], "cz": ["cs"], "pl": ["pl"], "pt": ["pt"], "se": ["sv"], "fi": ["sv"],
    "es": ["es"], "ad": ["es", "fr"], "gi": ["es"], "it": ["it"], "sm": ["it"], "va": ["it"],
}
ARTICLE_LANGS = {cc: (*langs, "en") for cc, langs in LANGUAGES.items()}
WIKIDATA_BATCH = 50
EXTRACT_BATCH = 20  # the API's limit for intros
CACHE_BATCH = 500  # leave room for the timestamp under SQLite's older limit of 999 parameters
SENTENCE_END = re.compile(r"[.!?](?:\s|$)")
QID = re.compile(r"^Q[1-9][0-9]{0,11}$")
WIKIPEDIA_TAG = re.compile(r"^([a-z-]{2,12}):(.+)$")


def short(extract: str) -> str:
    """Keep the same continuous prefix as apps/places/src/sources.ts parseWikipediaSummary."""
    end = None
    for match in SENTENCE_END.finditer(extract):
        if match.end() > 320 and end:
            break
        end = match.end()
    return extract[:end].strip()


last_request = 0.0
delay = DELAY_S
stop_at = float("inf")
requests = 0
refusals = 0.0
# --fill: a few refusals, or one in ten requests for long, only make it slower. One in four ends
# the run: then something is wrong, and asking on would only be a load
MAX_REFUSALS = 12
max_refusals = float("inf")


class OutOfTime(Exception):
    pass


refused = False  # (no request any more in this run)


def retry_pause(retry_after: str | None, otherwise: float) -> float:
    """Seconds to wait after a refusal: the server's Retry-After (seconds or a date), at least our own pause."""
    asked = 0.0
    if retry_after and retry_after.strip().isdigit():
        asked = float(retry_after)
    elif retry_after:
        with suppress(ValueError, TypeError):
            asked = parsedate_to_datetime(retry_after).timestamp() - time.time()
    return max(asked, otherwise)


def wait_for(host: str | None, pause: float) -> None:
    """Waits before the next try. Also when --fill's time ends meanwhile: what comes next asks the
    same host. Only a pause longer than our own ones, which the host asked for, ends the run."""
    if time.time() + pause >= stop_at and pause > 300:
        raise RuntimeError(f"{host} asks to wait {pause:.0f} s: stopped")
    time.sleep(pause)


def slower() -> None:
    global delay
    delay = min(max(delay, 0.5) * 2, MAX_DELAY_S)


def get_json(url: str) -> dict:
    global last_request, delay, refusals, requests
    host = urllib.parse.urlsplit(url).hostname
    if refused:
        raise RuntimeError(f"{host} refused before")
    attempt = lags = 0
    while attempt < 8:
        if time.time() >= stop_at:
            raise OutOfTime
        backoff = min(2 ** min(attempt + lags, 8) * 5, 300)
        wait = last_request + delay - time.time()
        if wait > 0:
            time.sleep(wait)
        last_request = time.time()
        requests += 1
        lagging = False
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                body = json.load(res)
                # Their replicas lag behind: an answer (200) that asks to come back later. Slower from
                # now on, like after a refusal, but --fill waits until it is over (a request every
                # five minutes) instead of giving up: https://www.mediawiki.org/wiki/Manual:Maxlag_parameter
                if isinstance(body, dict) and (body.get("error") or {}).get("code") == "maxlag":
                    lagging = True
                    raise urllib.error.HTTPError(url, 503, "maxlag", res.headers, None)
        # (OSError: URLError, timeouts and dropped connections)
        except (OSError, http.client.HTTPException, json.JSONDecodeError) as e:
            headers = getattr(e, "headers", None)
            pause = retry_pause(headers and headers.get("Retry-After"), backoff)
            code = getattr(e, "code", None) or 0
            # refused as too many: from now on slower, not only once
            if code in (429, 503):
                slower()
            if (code == 429 or code >= 500) and not lagging:
                refusals += 1
                if refusals > max_refusals:
                    raise RuntimeError(f"{host} keeps refusing (HTTP {code}): stopped") from e
            print(f"    {host}: {e}, again in {pause:.0f} s, "
                  f"then every {delay:.1f} s", file=sys.stderr)
            wait_for(host, pause)
            # (without --fill there is no end of the time that would end the waiting)
            if lagging and stop_at != float("inf"):
                lags += 1
            else:
                attempt += 1
            continue
        error = body.get("error") if isinstance(body, dict) else {"info": "no JSON object"}
        # any other error: nothing to cache (an empty answer would read as "no article" for 90 days)
        if error:
            raise RuntimeError(f"{url.split('?')[0]}: {error.get('code', '')} {error.get('info', '')}")
        # back to the usual pace little by little: half the extra pause after about 35 answers
        delay = max(DELAY_S, delay * 0.98)
        refusals *= 0.98
        return body
    raise RuntimeError(f"no answer from {url.split('?')[0]}")


def open_cache(path: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    db = sqlite3.connect(path, timeout=60)
    db.execute("CREATE TABLE IF NOT EXISTS entity(qid TEXT PRIMARY KEY, sitelinks TEXT NOT NULL, fetched REAL NOT NULL)")
    # the languages an item's sitelinks were asked for: a German build's say nothing of Dutch
    if "sites" not in {row[1] for row in db.execute("PRAGMA table_info(entity)")}:
        db.execute("ALTER TABLE entity ADD COLUMN sites TEXT NOT NULL DEFAULT ''")
    db.execute("CREATE TABLE IF NOT EXISTS extract(key TEXT PRIMARY KEY, text TEXT, title TEXT, fetched REAL NOT NULL)")
    return db


def cached_rows(cache: sqlite3.Connection, sql: str, keys: Iterable[str], fresh: float) -> Iterator[tuple]:
    """Look up just this region's keys in the shared cache. Only placeholders go into the SQL."""
    it = iter(keys)
    while batch := list(islice(it, CACHE_BATCH)):
        placeholders = ",".join("?" for _ in batch)
        yield from cache.execute(sql.format(keys=placeholders), (fresh, *batch))


def read_cache(path: str) -> sqlite3.Connection:
    # (a cache that isn't there is an error: the regions would lose their texts without a word.
    # Not mode=ro: that can't undo the half-written commit of a killed run)
    db = sqlite3.connect(f"file:{urllib.parse.quote(os.path.abspath(path))}?mode=rw", uri=True, timeout=60)
    db.execute("PRAGMA query_only = ON")
    return db


def fetch_entities(
    cache: sqlite3.Connection, required: dict[str, tuple[str, ...]], fresh: float, cached_only: bool = False
) -> dict[str, dict[str, str]]:
    """Sitelinks (article titles per language) of Wikidata items, into the cache.

    A Dutch place near the German border shouldn't make us ask for Dutch
    sitelinks for every cached German place. Check each item's languages and
    keep the languages already cached if a later cut needs another one, also
    those of an outdated row: --cached-only reads what this leaves there.
    """
    rows = cached_rows(cache, "SELECT qid, sitelinks, sites, fetched FROM entity WHERE fetched >= ? AND qid IN ({keys})", required, 0)
    known = {}
    for qid, links, sites, fetched in rows:
        had = set(sites.split())
        if cached_only or (fetched >= fresh and had.issuperset(required[qid])):
            known[qid] = json.loads(links)
        else:
            required[qid] = tuple(had.union(required[qid]))
    todo = [] if cached_only else sorted(q for q in required if q not in known)
    for i in range(0, len(todo), WIKIDATA_BATCH):
        batch = todo[i : i + WIKIDATA_BATCH]
        asked = sorted({lang for qid in batch for lang in required[qid]})
        sites = "|".join(f"{lang}wiki" for lang in asked)
        q = urllib.parse.urlencode({
            "action": "wbgetentities", "ids": "|".join(batch), "props": "sitelinks", "sitefilter": sites,
            "format": "json", "maxlag": "5",
        })
        body = get_json(f"https://www.wikidata.org/w/api.php?{q}")
        now = time.time()
        for qid in batch:
            entity = body.get("entities", {}).get(qid, {})
            links = {k[: -len("wiki")]: v.get("title") for k, v in entity.get("sitelinks", {}).items() if v.get("title")}
            known[qid] = links
            cache.execute(
                "INSERT OR REPLACE INTO entity(qid, sitelinks, fetched, sites) VALUES (?, ?, ?, ?)",
                (qid, json.dumps(links, ensure_ascii=False), now, " ".join(asked)),
            )
        cache.commit()
        print(f"    wikidata {min(i + WIKIDATA_BATCH, len(todo))}/{len(todo)}", file=sys.stderr, end="\r")
    if todo:
        print(file=sys.stderr)
    return known


def dump_links(path: str, sites: Iterable[str]) -> Iterator[tuple[int, str, str]]:
    """(item, language, title) of these languages' articles in Wikidata's table wb_items_per_site."""
    # (a row per line; about a hundred million of them, so the whole line is matched at once)
    langs = "|".join(sorted(re.escape(l) for l in sites))
    row = re.compile(rb"\(\d+,(\d+),'(" + langs.encode() + rb")wiki','((?:[^'\\]|\\.)*)'\)[,;]\s*")
    line = b""
    with gzip.open(path) as f:
        for line in f:
            if m := row.fullmatch(line):
                yield int(m[1]), m[2].decode(), re.sub(rb"\\(.)", rb"\1", m[3]).decode()
    if not line.startswith(b"-- Dump completed"):
        raise RuntimeError(f"{path} isn't whole")


def fill_sitelinks(cache: sqlite3.Connection, required: dict[str, tuple[str, ...]], dump: str) -> int:
    """The items that the cache lacks, or knows from before the dump, from the dump. The API is asked for
    the rest: an item newer than the dump, and one whose newer answer lacks a language (the dump's older
    one would lose against it when two caches are merged)."""
    made = os.path.getmtime(dump)
    for qid, sites, fetched in cached_rows(cache, "SELECT qid, sites, fetched FROM entity WHERE fetched >= ? AND qid IN ({keys})", list(required), 0):
        if fetched >= made:
            del required[qid]
        else:
            required[qid] = tuple(set(sites.split()).union(required[qid]))
    links: dict[int, dict[str, str]] = {int(qid[1:]): {} for qid in required}
    rows = newest = 0  # (rows: of these languages, of all items)
    for item, lang, title in dump_links(dump, {l for langs in required.values() for l in langs}) if links else ():
        rows, newest = rows + 1, max(newest, item)
        if (of := links.get(item)) is not None and lang in required[f"Q{item}"]:
            of[lang] = title
    # (another table, or another way of writing it: no item would have an article)
    if links and not rows:
        raise RuntimeError(f"{dump} has no articles")
    required = {qid: langs for qid, langs in required.items() if int(qid[1:]) <= newest}
    with cache:
        cache.executemany(
            "INSERT OR REPLACE INTO entity(qid, sitelinks, fetched, sites) VALUES (?, ?, ?, ?)",
            ((qid, json.dumps(links[int(qid[1:])], ensure_ascii=False), made, " ".join(sorted(langs)))
             for qid, langs in required.items()),
        )
    return len(required)


def fetch_extracts(
    cache: sqlite3.Connection, lang: str, titles: list[str], fresh: float, cached_only: bool = False
) -> dict[str, tuple[str, str] | None]:
    """Intros of Wikipedia articles of one language, into the cache (None: none, or a disambiguation)."""
    prefix = f"{lang}:"
    keys = (prefix + t for t in titles)
    rows = cached_rows(cache, "SELECT key, text, title FROM extract WHERE fetched >= ? AND key IN ({keys})", keys, fresh)
    # A cached negative answer counts as known until it expires.
    known = {k.removeprefix(prefix): (text, title) if text is not None else None for k, text, title in rows}
    todo = [] if cached_only else [t for t in titles if t not in known]
    for i in range(0, len(todo), EXTRACT_BATCH):
        batch = todo[i : i + EXTRACT_BATCH]
        q = urllib.parse.urlencode({
            "action": "query", "prop": "extracts|pageprops", "exintro": "1", "explaintext": "1",
            "exlimit": str(EXTRACT_BATCH), "ppprop": "disambiguation", "redirects": "1",
            "titles": "|".join(batch), "format": "json", "formatversion": "2", "maxlag": "5",
        })
        body = get_json(f"https://{lang}.wikipedia.org/w/api.php?{q}")
        query = body.get("query", {})
        # what each asked-for title became (normalized spelling, redirects)
        to = {t: t for t in batch}
        for step in ("normalized", "redirects"):
            moves = {m["from"]: m["to"] for m in query.get(step, [])}
            to = {t: moves.get(v, v) for t, v in to.items()}
        pages = {p.get("title"): p for p in query.get("pages", [])}
        now = time.time()
        for t in batch:
            page = pages.get(to[t], {})
            text = page.get("extract") or ""
            ok = text and not page.get("missing") and "disambiguation" not in page.get("pageprops", {})
            intro = (short(text), page.get("title")) if ok else None
            known[t] = intro
            cache.execute(
                "INSERT OR REPLACE INTO extract VALUES (?, ?, ?, ?)",
                (prefix + t, *(intro or (None, None)), now),
            )
        cache.commit()
        print(f"    {lang}.wikipedia {min(i + EXTRACT_BATCH, len(todo))}/{len(todo)}", file=sys.stderr, end="\r")
    if todo:
        print(file=sys.stderr)
    return known


# a place's languages, its article titles by language, its item
Wanted = tuple[tuple[str, ...], dict[str, str], str | None]


def tagged_places(region: sqlite3.Connection) -> tuple[dict[int, Wanted], dict[str, tuple[str, ...]]]:
    """The places with a tag, and the languages wanted for each item."""
    block = int(dict(region.execute("SELECT k, v FROM meta"))["doc_block"])

    wanted: dict[int, Wanted] = {}
    required: dict[str, tuple[str, ...]] = {}
    for b, z in region.execute("SELECT b, z FROM doc ORDER BY b"):
        for i, line in enumerate(zlib.decompress(z).split(b"\n")):
            if not line:
                continue
            d = json.loads(line)
            x = d.get("x", {})
            tag = WIKIPEDIA_TAG.match(x.get("wikipedia", "").strip())
            qid = x.get("wikidata", "").strip()
            qid = qid if QID.match(qid) else None
            if not tag and not qid:
                continue
            langs = ARTICLE_LANGS.get(d.get("cc", "").lower(), ("en",))
            if qid and required.setdefault(qid, langs) != langs:
                # The same item can be tagged on both sides of a border.
                required[qid] = tuple(set(required[qid]).union(langs))
            titles = {tag.group(1): tag.group(2).strip()} if tag and tag.group(1) in langs else {}
            wanted[b * block + i] = (langs, titles, qid)
    return wanted, required


def add_texts(
    region: sqlite3.Connection, cache: sqlite3.Connection, fresh: float, cached_only: bool = False,
    fill: bool = False, complete: bool = False,
) -> int:
    wanted, required = tagged_places(region)
    print(f"==> {len(wanted)} places with Wikipedia or Wikidata tags", file=sys.stderr)

    all_langs = {l for langs, _, _ in wanted.values() for l in langs}
    sitelinks = fetch_entities(cache, required, fresh, cached_only)
    unknown = {qid for qid in required if qid not in sitelinks}
    per_lang: dict[str, set[str]] = {l: set() for l in all_langs}
    for langs, titles, qid in wanted.values():
        links = sitelinks.get(qid, {}) if qid else {}
        for l in langs:
            t = titles.get(l) or links.get(l)
            if t:
                titles[l] = t
                per_lang[l].add(t)
    del required, sitelinks
    extracts = {l: fetch_extracts(cache, l, sorted(titles), fresh, cached_only) for l, titles in sorted(per_lang.items())}
    if fill:
        return 0
    # (a title cached without a text is known: there is none)
    not_cached = sum(
        qid in unknown or any(titles.get(l) and titles[l] not in extracts[l] for l in langs)
        for langs, titles, qid in wanted.values()
    )
    if complete and not_cached:
        sys.exit(f"the cache lacks {not_cached} places: nothing changed")

    region.execute("DROP TABLE IF EXISTS wiki")
    region.execute("CREATE TABLE wiki(id INTEGER PRIMARY KEY, z BLOB NOT NULL)")
    n = size = 0
    for id, (langs, titles, _) in sorted(wanted.items()):
        texts = {}
        for l in langs:
            got = extracts[l].get(titles[l]) if titles.get(l) else None
            if got:
                texts[l] = {"t": got[0], "p": got[1]}
        if texts:
            z = zlib.compress(json.dumps(texts, ensure_ascii=False, separators=(",", ":")).encode(), 9)
            region.execute("INSERT INTO wiki VALUES (?, ?)", (id, z))
            n += 1
            size += len(z)
    region.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('wiki_texts', ?)", (str(n),))
    region.commit()
    region.execute("VACUUM")
    print(f"==> {n} places with a text, {size / 1e6:.1f} MB", file=sys.stderr)
    if not_cached:
        print(f"==> {not_cached} places the cache doesn't know (completely) yet", file=sys.stderr)
    return n


def texts_in(path: str) -> int:
    with closing(sqlite3.connect(f"file:{urllib.parse.quote(os.path.abspath(path))}?mode=ro", uri=True)) as db:
        row = db.execute("SELECT v FROM meta WHERE k = 'wiki_texts'").fetchone()
    return int(row[0]) if row else 0


def open_region(path: str) -> closing[sqlite3.Connection]:
    return closing(sqlite3.connect(f"file:{urllib.parse.quote(os.path.abspath(path))}?mode=ro", uri=True))


def fill_cache(args: argparse.Namespace) -> None:
    global max_refusals, refused
    max_refusals = MAX_REFUSALS
    start = time.time()
    end = start + args.minutes * 60 if args.minutes else float("inf")

    def ask(cache: sqlite3.Connection, fresh: float, until: float) -> bool:
        """One pass over all files: whether it had to ask for something."""
        global stop_at
        stop_at, before = until, requests
        for i, path in enumerate(args.region, 1):
            print(f"==> {i}/{len(args.region)} {os.path.basename(path)}", file=sys.stderr)
            with open_region(path) as region:
                add_texts(region, cache, fresh, fill=True)
        return requests > before

    def ask_missing(cache: sqlite3.Connection) -> None:
        # (until a pass asks nothing: an item asked again for another country's language can have
        # a new title, whose text a region before it lacks)
        while ask(cache, 0, end):
            pass

    with closing(open_cache(args.cache)) as cache:
        if args.sitelinks:
            required: dict[str, tuple[str, ...]] = {}
            for path in args.region:
                with open_region(path) as region:
                    for qid, langs in tagged_places(region)[1].items():
                        if required.setdefault(qid, langs) != langs:
                            required[qid] = tuple(set(required[qid]).union(langs))
            print(f"==> {fill_sitelinks(cache, required, args.sitelinks)} items from {args.sitelinks}", file=sys.stderr)
        try:
            ask_missing(cache)
            try:
                # (a quarter of the time stays for the texts of new titles)
                refreshed = ask(cache, start - args.max_age_days * 86400, start + (end - start) * 0.75)
            except OutOfTime:
                refreshed = True
                print("==> the other old texts next time", file=sys.stderr)
            except RuntimeError as e:
                # (all texts are there, only some are old. Unless a new title came before the refusal)
                refused = refreshed = True
                print(f"==> {e}. The other old texts next time", file=sys.stderr)
            if refreshed:
                ask_missing(cache)
        except OutOfTime:
            print("==> time is up, the rest next time", file=sys.stderr)
            sys.exit(75)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("region", nargs="+")
    ap.add_argument("--cache", default="data/offline-wiki/cache.sqlite")
    ap.add_argument("--max-age-days", type=float, default=90)
    ap.add_argument("--cached-only", action="store_true")
    ap.add_argument("--complete", action="store_true")
    ap.add_argument("--listed")
    ap.add_argument("--fill", action="store_true")
    ap.add_argument("--minutes", type=float)
    ap.add_argument("--sitelinks")
    args = ap.parse_args()
    if args.fill:
        fill_cache(args)
        return
    if len(args.region) != 1:
        ap.error("several files only with --fill")
    before = texts_in(args.listed) if args.listed else 0
    fresh = 0 if args.cached_only else time.time() - args.max_age_days * 86400
    cached = read_cache if args.cached_only else open_cache
    with closing(sqlite3.connect(args.region[0])) as region, closing(cached(args.cache)) as cache:
        n = add_texts(region, cache, fresh, args.cached_only, complete=args.complete)
    # (a few fewer are normal: places and articles go)
    if n < before * 0.9:
        sys.exit(f"{n} texts, the region the app offers now has {before}: the cache lacks them")


if __name__ == "__main__":
    main()
