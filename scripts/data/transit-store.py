#!/usr/bin/env python3
"""Keeps the last good copy of every timetable feed, and the walks between stops, for the import on
GitHub Actions (.github/workflows/transit-import.yml), whose machines start empty every day.

    transit-store.py restore              fills data/transit/feeds from the store
    transit-store.py save                 puts data/transit/feeds into it, after an import that worked
    transit-store.py restore-walks FILE   fetches the list of walks (transit-walks.py). Exits 3 when
                                          the store has none
    transit-store.py save-walks FILE      stores it, unless it is much shorter than the stored one (exit 1)

The store is a *draft* release of the repository (its files are only there for those who may
write to it, and it makes no tag and no notification): release files may be up to 2 GiB each,
without a limit on their sum, while the Actions cache has 10 GB for everything, CI's included.

Feeds from 8 MB on are a file each; the hundreds of small ones share 32 archives, so a save
stays far below GitHub's limits on requests. Every file is named after its content, so only
what changed is uploaded, and nothing is replaced in place: the new files first, then an index
that names them (with state.json, see transit-feeds.py), then the old ones are deleted. A run
that dies in between leaves the last index with all its files.

The list of walks takes weeks to collect and was lost once (29 December 2026), when it was in the
Actions cache. So it is here too, named after its time, its number of walks and its content. The
last two stay: when the newest is broken, delete it by hand and the one before is used.

Environment: GITHUB_REPOSITORY (owner/repo), GH_TOKEN with `contents: write` (drafts can't be
read with less), TRANSIT_STORE (the release's name, default transit-feeds), and for tests
GITHUB_API_URL, GITHUB_UPLOAD_URL, TRANSIT_STORE_RETRIES. TRANSIT_TRIAL (a pull request's or a
branch's import): only reads, a request that would change the store ends the script. A trial runs
main's copy of this file, not the branch's: a change here is tried by its unit tests only.
"""

import concurrent.futures
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.parse
import zlib
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FEEDS = os.path.join(ROOT, "data/transit/feeds")
API = os.environ.get("GITHUB_API_URL") or "https://api.github.com"
UPLOADS = os.environ.get("GITHUB_UPLOAD_URL") or "https://uploads.github.com"
REPO = f"/repos/{os.environ.get('GITHUB_REPOSITORY', '')}"
NAME = os.environ.get("TRANSIT_STORE") or "transit-feeds"
# What restore leaves in data/transit/feeds and the import's scripts read there. One more when those of
# before couldn't use it (or the new ones not the old): then a branch's trial says so (transit-feeds.py trial)
FORMAT = 1
OWN_FILE = 8_000_000
ARCHIVES = 32
ID = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
WALKS = re.compile(r"walks-\d{8}T\d{6}\.\d{6}Z\.(\d+)\.([0-9a-f]{16})\.txt\.gz")
# nothing takes walks off the list, so one with less than this share of the stored one has lost some
WALKS_SHARE = 0.9


def request(url, *args, out=None):
    """One request to GitHub with curl (it streams files of any size; the token stays out of
    the process list)."""
    # (a trial's token could write, as drafts can't be read with less: transit-import.yml)
    if os.environ.get("TRANSIT_TRIAL") and any(a in ("-X", "-d", "-T") for a in args):
        raise SystemExit("a trial import only reads the store, it never writes to it")
    config = f'header = "Authorization: Bearer {os.environ["GH_TOKEN"]}"\n'
    r = subprocess.run(
        ["curl", "-fsSL", "-K", "-", "--retry", os.environ.get("TRANSIT_STORE_RETRIES") or "4", "--retry-all-errors", "--connect-timeout", "30", "--speed-limit", "1000",
         "--speed-time", "60", "-H", "X-GitHub-Api-Version: 2022-11-28", *(["-o", out] if out else []), *args, url],
        input=config.encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode:
        raise SystemExit(f"GitHub: {url.split('?')[0]}: {r.stderr.decode(errors='replace').strip()[-300:]}")
    return r.stdout


def pages(path):
    found, page = [], 1
    while True:
        part = json.loads(request(f"{API}{path}?per_page=100&page={page}"))
        found += part
        if len(part) < 100:
            return found
        page += 1


def release():
    return next((r for r in pages(f"{REPO}/releases") if r["draft"] and r["name"] == NAME), None)


def assets(rel):
    return {a["name"]: a for a in pages(f"{REPO}/releases/{rel['id']}/assets")}


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fetch(asset, path):
    request(f"{API}{REPO}/releases/assets/{asset['id']}", "-H", "Accept: application/octet-stream", out=path)


def upload(rel, name, source):
    request(f"{UPLOADS}{REPO}/releases/{rel['id']}/assets?name={urllib.parse.quote(name)}",
            "-X", "POST", "-H", "Content-Type: application/octet-stream", "-T", source, out=os.devnull)


def now():
    """For a name: to the microsecond, as GitHub refuses a name that is there already."""
    return f"{datetime.now(timezone.utc):%Y%m%dT%H%M%S.%fZ}"


def restore():
    rel = release()
    have = assets(rel) if rel else {}
    os.makedirs(FEEDS, exist_ok=True)
    tmp = os.path.join(FEEDS, ".store")
    # (names sort by time)
    for name in sorted((n for n in have if n.startswith("index-")), reverse=True):
        fetch(have[name], tmp)
        with open(tmp, encoding="utf-8") as f:
            index = json.load(f)
        os.remove(tmp)
        if all(have.get(f["name"], {}).get("state") == "uploaded" for f in index["files"]):
            break
        print(f"{name}: not all its files are there")
    else:
        print("==> the store is empty: every feed is downloaded")
        return

    def one(f):
        part = os.path.join(FEEDS, f["name"] + ".part")
        fetch(have[f["name"]], part)
        if sha256(part) != f["sha256"]:
            raise SystemExit(f"{f['name']} differs from the index")
        if f["name"].endswith(".tar"):
            with tarfile.open(part) as t:
                for m in t:
                    if m.isfile() and ID.fullmatch(m.name.removesuffix(".gtfs.zip")):
                        t.extract(m, FEEDS, filter="data")
            os.remove(part)
        else:
            path = os.path.join(FEEDS, f"{f['feed']}.gtfs.zip")
            os.replace(part, path)
            os.utime(path, ns=(f["mtime_ns"], f["mtime_ns"]))

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        list(pool.map(one, index["files"]))
    with open(os.path.join(FEEDS, "state.json"), "w", encoding="utf-8") as f:
        json.dump(index["state"], f, ensure_ascii=False, indent=0, sort_keys=True)
    print(f"==> restored {name}: {len(index['files'])} files, {sum(have[f['name']]['size'] for f in index['files']) / 1e9:.2f} GB")


def save():
    listed = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "transit-feeds.py"),
                             "shell"], check=True, stdout=subprocess.PIPE, text=True).stdout
    # (only feeds in use: one switched off would be restored and stored every day)
    feeds = [f for f in re.findall(r"^feed ([^|]+)", listed, re.M) if os.path.exists(os.path.join(FEEDS, f"{f}.gtfs.zip"))]
    with open(os.path.join(FEEDS, "state.json"), encoding="utf-8") as f:
        state = json.load(f)
    path = {f: os.path.join(FEEDS, f"{f}.gtfs.zip") for f in feeds}
    # (also of a feed without a file: a trial doesn't ask its publisher again at once)
    away = {f for f in re.findall(r"^feed ([^|]+)", listed, re.M) if "away" in state.get(f, {})}
    digest = {f: state.get(f, {}).get("sha256") or sha256(path[f]) for f in feeds}
    files, small = [], {}
    for f in feeds:
        if os.path.getsize(path[f]) >= OWN_FILE:
            files.append({"name": f"{f}.{digest[f][:16]}.gtfs.zip", "sha256": digest[f], "feed": f,
                          "mtime_ns": os.stat(path[f]).st_mtime_ns, "path": path[f]})
        else:
            small.setdefault(zlib.crc32(f.encode()) % ARCHIVES, []).append(f)
    for n, members in sorted(small.items()):
        tar = os.path.join(FEEDS, f".small-{n}.tar")
        # (the same feeds make the same bytes: no owner, the feed's own time)
        with tarfile.open(tar, "w", format=tarfile.PAX_FORMAT) as t:
            for f in members:
                info = tarfile.TarInfo(f"{f}.gtfs.zip")
                info.size, info.mtime = os.path.getsize(path[f]), int(os.path.getmtime(path[f]))
                with open(path[f], "rb") as data:
                    t.addfile(info, data)
        whole = sha256(tar)
        files.append({"name": f"small-{n}.{whole[:16]}.tar", "sha256": whole, "path": tar})
    try:
        rel = release()
        if not rel:
            body = ("The last good copy of every public transport timetable, for the daily import "
                    "(scripts/data/transit-store.py). Stays a draft: don't publish it.")
            rel = json.loads(request(f"{API}{REPO}/releases", "-d",
                                     json.dumps({"tag_name": NAME, "name": NAME, "draft": True, "body": body})))
        have = assets(rel)
        # (an upload that was cut leaves a file that isn't "uploaded" and blocks its name)
        for name in [n for n, a in have.items() if a["state"] != "uploaded"]:
            request(f"{API}{REPO}/releases/assets/{have.pop(name)['id']}", "-X", "DELETE")

        new = [f for f in files if f["name"] not in have]
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda f: upload(rel, f["name"], f["path"]), new))
        index = f"index-{now()}.json"
        source = os.path.join(FEEDS, ".store")
        with open(source, "w", encoding="utf-8") as f:
            json.dump({"files": [{k: v for k, v in x.items() if k != "path"} for x in files],
                       "state": {k: v for k, v in state.items() if k in path or k in away or "broken" in v}}, f, ensure_ascii=False)
        upload(rel, index, source)
        os.remove(source)
        keep = {index, *(f["name"] for f in files)}
        old = [a for n, a in have.items() if n not in keep and not WALKS.fullmatch(n)]
        for a in old:
            request(f"{API}{REPO}/releases/assets/{a['id']}", "-X", "DELETE")
        print(f"==> stored {len(feeds)} feeds in {len(files)} files: {len(new)} uploaded "
              f"({sum(os.path.getsize(f['path']) for f in new) / 1e9:.2f} GB), {len(old)} old ones deleted")
    finally:
        for n in small:
            os.remove(os.path.join(FEEDS, f".small-{n}.tar"))


def stored_walks(rel):
    """The stored lists, the newest last (names sort by time)."""
    return [a for n, a in sorted(assets(rel).items()) if WALKS.fullmatch(n) and a["state"] == "uploaded"]


def restore_walks(path):
    rel = release()
    lists = stored_walks(rel) if rel else []
    if not lists:
        print("**Walks between stops: the store has no list**, so this import has none and asking starts from the beginning.")
        return 3
    count, digest = WALKS.fullmatch(lists[-1]["name"]).groups()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    fetch(lists[-1], path + ".gz")
    try:
        with gzip.open(path + ".gz") as f:
            text = f.read()
    except (OSError, EOFError, zlib.error):
        text = b""
    os.remove(path + ".gz")
    if not hashlib.sha256(text).hexdigest().startswith(digest):
        raise SystemExit(f"{lists[-1]['name']} is damaged")
    with open(path, "wb") as f:
        f.write(text)
    print(f"Walks between stops: {int(count):,} known before this import.")
    return 0


def save_walks(path):
    text = b""
    if os.path.exists(path):  # (not when there was no list and no walk was answered)
        with open(path, "rb") as f:
            text = f.read()
    count, digest = text.count(b"\n"), hashlib.sha256(text).hexdigest()[:16]
    rel = release()
    if not rel:
        raise SystemExit("there is no store yet: `save` makes it")
    lists = stored_walks(rel)
    last, same = WALKS.fullmatch(lists[-1]["name"]).groups() if lists else ("0", "")
    if count < WALKS_SHARE * int(last):
        print(f"**Walks between stops: only {count:,} are left of {int(last):,}.** The store keeps the longer list "
              f"({lists[-1]['name']}). If the shorter one is right, delete the stored ones by hand first.")
        return 1
    if count and digest != same:
        with open(path + ".gz", "wb") as f:
            f.write(gzip.compress(text, mtime=0))
        upload(rel, f"walks-{now()}.{count}.{digest}.txt.gz", path + ".gz")
        os.remove(path + ".gz")
        for a in lists[:-1]:
            request(f"{API}{REPO}/releases/assets/{a['id']}", "-X", "DELETE")
    print(f"Walks between stops: {count:,} stored for the next import, {int(last):,} before.")
    return 0


if __name__ == "__main__":
    COMMANDS = {"restore": restore, "save": save, "restore-walks": restore_walks, "save-walks": save_walks}
    command, args = COMMANDS.get("".join(sys.argv[1:2])), sys.argv[2:]
    if not command or len(args) != command.__code__.co_argcount:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(command(*args))
