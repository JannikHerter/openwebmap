#!/usr/bin/env python3
"""The search files of the offline regions that a runner makes (.github/workflows/offline-search.yml)
and their list, offline-search.json: the search index they were cut from (`index`: its `built`), and
each region's box, file size and SHA-256.

    offline-search-files.py list <index>/meta.json <dir> <lines of "region<tab>box">
        checks that each <region>.search.sqlite is of this index, region and box, and writes the list
    offline-search-files.py texts <dir> <offline-wiki cache> [<jobs>]
        adds Wikipedia's texts out of the cache to every file of the list (asks nobody, and fails
        if the cache lacks some), and writes the list anew
    offline-search-files.py merge <cache> <other cache> …
        adds what the others have and <cache> lacks or has from an earlier request (no <cache>: a new one)
"""

import hashlib
import json
import os
import runpy
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing


def described(folder, rid, box, built):
    path = f"{folder}/{rid}.search.sqlite"
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
        meta = dict(db.execute("SELECT k, v FROM meta"))
    # (one of an earlier run can be of another index, or of an older box)
    if meta["built"] != built or json.loads(meta["bbox"]) != box or meta["region"] != rid:
        sys.exit(f"{path} is of another index or box: delete it and run this again")
    with open(path, "rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    texts = {"texts": int(meta["wiki_texts"])} if "wiki_texts" in meta else {}
    return {"id": rid, "bbox": box, "size": os.path.getsize(path), "sha256": digest, **texts}


def save(folder, built, regions):
    files = [described(folder, rid, box, built) for rid, box in regions]
    path = f"{folder}/offline-search.json"
    with open(f"{path}.part", "w", encoding="utf-8") as f:
        json.dump({"format": 1, "index": built, "regions": files}, f)
    os.replace(f"{path}.part", path)
    print(f"==> {len(files)} search file(s), {sum(f['size'] for f in files) / 1e9:.2f} GB")


def list_files(meta, folder, lines):
    with open(meta, encoding="utf-8") as f:
        built = str(json.load(f)["built"])
    regions = [line.split("\t") for line in lines.splitlines()]
    save(folder, built, [(rid, [float(v) for v in box.split(",")]) for rid, box in regions])


def add_texts(folder, cache, jobs="4"):
    with open(f"{folder}/offline-search.json", encoding="utf-8") as f:
        listed = json.load(f)
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "offline-wiki-texts.py")

    def one(region):
        done = subprocess.run(
            [sys.executable, "-I", script, f"{folder}/{region['id']}.search.sqlite", "--cache", cache, "--cached-only", "--complete"],
            capture_output=True, text=True)
        print(f"    {region['id']}: {(done.stderr.strip().splitlines() or ['no output'])[-1].removeprefix('==> ')}", flush=True)
        return done.returncode

    with ThreadPoolExecutor(int(jobs)) as pool:
        if any(list(pool.map(one, listed["regions"]))):
            sys.exit("not every region got its texts")
    save(folder, listed["index"], [(r["id"], r["bbox"]) for r in listed["regions"]])


def merge(cache, *others):
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "offline-wiki-texts.py")
    with closing(runpy.run_path(script)["open_cache"](cache)) as db:
        for other in others:
            with closing(sqlite3.connect(f"file:{other}?mode=ro", uri=True)) as source:
                if source.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                    sys.exit(f"{other} is damaged")
            db.execute("ATTACH ? AS other", (other,))
            for table, key, columns in (("entity", "qid", "sitelinks, fetched, sites"), ("extract", "key", "text, title, fetched")):
                new = ", ".join(f"{c} = excluded.{c}" for c in columns.split(", "))
                db.execute(f"INSERT INTO {table}({key}, {columns}) SELECT {key}, {columns} FROM other.{table} WHERE true "
                           f"ON CONFLICT({key}) DO UPDATE SET {new} WHERE excluded.fetched > {table}.fetched")
            db.commit()
            db.execute("DETACH other")
        n = [db.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("entity", "extract")]
    print(f"==> {cache}: {n[0]} items, {n[1]} articles")


if __name__ == "__main__":
    commands = {"list": (list_files, (3,)), "texts": (add_texts, (2, 3)), "merge": (merge, range(2, 9))}
    command, arguments = commands.get(sys.argv[1] if len(sys.argv) > 1 else "", (None, ()))
    if not command or len(sys.argv) - 2 not in arguments:
        sys.exit(__doc__)
    command(*sys.argv[2:])
