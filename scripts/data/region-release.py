#!/usr/bin/env python3
"""A generation of the region's data as a GitHub release: the runners pack and describe it, the
serve host starts the run, waits for it and fetches the parts (docs/hosting.md#region-data-from-
github-actions). Only Python's standard library, curl and zstd: the serve host has no Node.

On a runner (.github/workflows/region-data.yml):
  region-release.py pack <part> <data dir> <out dir> <path ...>
      the paths below the data dir (files, or directories with all files in them) as
      <part>.tar.zst.000, .001, … (each under a release asset's 2 GiB) and <part>.json, which
      lists the chunks and the files with their sizes and SHA-256
  region-release.py seal <dir with the <part>.json files> <out> <part,part,…> key=value …
      generation.json: the parts (all of them must be there) and what they were made from

On the serve host:
  region-release.py start <repo> <generation> <state.json> [input=value …]
      starts the workflow through GitHub's API and remembers the run
  region-release.py wait <repo> <generation> <state.json> <generation.json>
      until the release is published; failed jobs are run again (RERUNS, default 2)
  region-release.py fetch <generation.json> <part> <dir> [<folder> <file or pattern …>]
      downloads the part's chunks (resuming, a wrong one again), and unpacks them into <dir>
      while it checks every file. <dir> is complete exactly when it exists. These files of
      <folder> in it go into <folder>/packed.erofs as they arrive, never to the disk as they
      are: `packed-files.sh adopt` checks that image and puts them in their places. Exit 4:
      the packing failed, not the download.
  region-release.py size <generation.json> <part> [<folder> <file or pattern …>]
      the bytes a fetch needs on disk

Environment: GITHUB_TOKEN (start, and wait's reruns: "Actions: read and write" on this
repository only; without it wait only polls), POLL_S (wait: 300, one or two requests each), RERUNS,
WAIT_HOURS (24), KEEP_CHUNKS=1 (don't delete chunks while unpacking: a fetch cut short then
downloads nothing twice), GITHUB_API and RELEASE_URL (tests).
"""

import fnmatch
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

CHUNK = int(os.environ.get("CHUNK_BYTES", 1_900_000_000))  # an asset "must be under 2 GiB"
BLOCK = 1 << 20
DROP = 64 << 20  # how much of a file that is read or written once may be in memory
API = os.environ.get("GITHUB_API", "https://api.github.com")
WORKFLOW = "region-data.yml"
PART = re.compile(r"[a-z][a-z0-9-]*")
GENERATION = re.compile(r"data-[a-z0-9-]{1,80}")
# what a path in a part may look like: below the data folder, nothing hidden but .done files
PATH = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_.-]*[A-Za-z0-9_-])*")


def log(text):
    print(f"==> {time.strftime('%H:%M:%S')} {text}", flush=True)


def gb(n):
    return f"{n / 1e9:.2f} GB"


def passing(f, blocks):
    """The blocks, one by one, and what of the file f they were read from or written to is out of the
    page cache soon after: tens of GB that pass through it once push out what the live services need.
    A file that was written is on the disk when the last block has been taken (not after a break)."""
    since = 0

    def drop():
        if f.writable():
            f.flush()
        os.fsync(f.fileno())  # (only what is on the disk can go)
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)

    for block in blocks:
        yield block
        since += len(block)
        if since >= DROP:
            drop()
            since = 0
    drop()


def blocks_of(source):
    return iter(lambda: source.read(BLOCK), b"")


def sha256(path, again=False):
    """(again: the file is read once more soon, and stays in the page cache)"""
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        if again:
            return hashlib.file_digest(f, "sha256").hexdigest()
        for block in passing(f, blocks_of(f)):
            digest.update(block)
    return digest.hexdigest()


def write_json(path, value):
    with open(f"{path}.part", "w") as f:
        json.dump(value, f, indent=1)
    os.replace(f"{path}.part", path)


def check_path(path):
    if not PATH.fullmatch(path) or ".." in path.split("/"):
        sys.exit(f"unexpected path: {path!r}")
    return path


# ---- on a runner ----


def pack(part, data, out, paths):
    if not PART.fullmatch(part):
        sys.exit(f"unexpected part: {part}")
    files = []
    for path in paths:
        full = os.path.join(data, path)
        if os.path.isdir(full):
            for folder, _, names in os.walk(full):
                files += [os.path.relpath(os.path.join(folder, n), data) for n in names]
        else:
            files.append(path)
    files = sorted(check_path(f) for f in files)
    if not files:
        sys.exit(f"{part}: no files")
    listed = []
    for f in files:
        full = os.path.join(data, f)
        if os.path.islink(full) or not os.path.isfile(full):
            sys.exit(f"{part}: {f} is no regular file")
        about = {"size": os.path.getsize(full), "mtime": int(os.path.getmtime(full))}
        listed.append({"path": f, **about, "sha256": sha256(full, again=True)})
    os.makedirs(out, exist_ok=True)
    # (level 3: the routing graph to 41 %, ~1 GB/s on four cores)
    zstd = subprocess.Popen(
        ["zstd", "-q", "-T0", "-3", "-c"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    )
    failed = []

    def write():
        try:
            with tarfile.open(fileobj=zstd.stdin, mode="w|", format=tarfile.GNU_FORMAT, bufsize=BLOCK) as tar:
                for f in files:
                    info = tarfile.TarInfo(f)
                    info.size = os.path.getsize(os.path.join(data, f))
                    info.mtime = int(os.path.getmtime(os.path.join(data, f)))
                    info.mode = 0o644
                    with open(os.path.join(data, f), "rb") as content:
                        tar.addfile(info, content)
        except Exception as error:  # reported by the main thread
            failed.append(error)
        finally:
            zstd.stdin.close()

    writer = threading.Thread(target=write)
    writer.start()
    chunks = []
    step = min(BLOCK, CHUNK)  # (a read has to fit into a chunk: the tests' are small)
    block = zstd.stdout.read(step)
    while block:
        name = f"{part}.tar.zst.{len(chunks):03}"
        digest, size = hashlib.sha256(), 0
        with open(os.path.join(out, name), "wb") as f:
            while block and size + len(block) <= CHUNK:
                f.write(block)
                digest.update(block)
                size += len(block)
                block = zstd.stdout.read(step)
        chunks.append({"name": name, "size": size, "sha256": digest.hexdigest()})
    writer.join()
    if zstd.wait() or failed:
        sys.exit(f"{part}: packing failed {failed}")
    write_json(os.path.join(out, f"{part}.json"), {"part": part, "files": listed, "chunks": chunks})
    log(
        f"{part}: {len(files)} files, {gb(sum(f['size'] for f in listed))}"
        f" → {gb(sum(c['size'] for c in chunks))} in {len(chunks)} chunks"
    )


def seal(folder, out, parts, about):
    generation = {"format": 1, **dict(a.split("=", 1) for a in about), "parts": {}}
    for part in parts.split(","):
        with open(os.path.join(folder, f"{part}.json")) as f:
            described = json.load(f)
        if described["part"] != part or not described["chunks"]:
            sys.exit(f"{part}.json describes {described['part']}")
        generation["parts"][part] = {k: described[k] for k in ("files", "chunks")}
    write_json(out, generation)
    log(f"{generation.get('generation')}: {', '.join(generation['parts'])}")


# ---- on the serve host ----


def limited_for(error):
    """Seconds until GitHub takes requests again if it refused this one for its rate limit, else 0.
    The limit is per person, not per token (5000 an hour, shared with everything they run)."""
    if error.code not in (403, 429):
        return 0
    after, reset = error.headers.get("Retry-After", ""), error.headers.get("X-RateLimit-Reset", "")
    if after.isdigit():
        seconds = int(after)
    elif error.headers.get("X-RateLimit-Remaining") == "0" and reset.isdigit():
        seconds = int(reset) - time.time()
    else:
        return 0
    return min(max(seconds, 1), 3700)  # (it resets hourly)


def request(url, body=None):
    for last in (False, False, True):
        try:
            return request_once(url, body)
        except urllib.error.HTTPError as error:
            pause = limited_for(error)
            if last or not pause:
                raise
            log(f"GitHub's rate limit is used up, going on in {pause / 60:.0f} min")
            time.sleep(pause)


def request_once(url, body):
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "openwebmap-region-update",
    }
    if os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    data = None if body is None else json.dumps(body).encode()
    with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=60) as answer:
        text = answer.read()
    return json.loads(text) if text else {}


def find_run(repo, generation):
    """The run whose name has the generation (run-name in the workflow)."""
    runs = request(f"{API}/repos/{repo}/actions/workflows/{WORKFLOW}/runs?event=workflow_dispatch&per_page=30")
    return next((r["id"] for r in runs["workflow_runs"] if generation in r["display_title"].split()), None)


def start(repo, generation, state, inputs):
    if not GENERATION.fullmatch(generation):
        sys.exit(f"unexpected generation: {generation}")
    if not os.environ.get("GITHUB_TOKEN"):
        sys.exit("no GITHUB_TOKEN: can't start the workflow")
    body = {"ref": os.environ.get("WORKFLOW_REF", "main")}
    body["inputs"] = {"generation": generation, **dict(i.split("=", 1) for i in inputs)}
    try:
        answer = request(f"{API}/repos/{repo}/actions/workflows/{WORKFLOW}/dispatches", body)
    except urllib.error.HTTPError as error:
        # 401: the token expired or was revoked; 403/404: it may not write this repository's Actions
        sys.exit(f"dispatch refused (HTTP {error.code}): {error.read()[:300].decode(errors='replace')}")
    write_json(state, {"run": answer.get("workflow_run_id"), "reruns": 0})
    log(f"started {WORKFLOW} for {generation} {answer.get('html_url', '')}")


def wait(repo, generation, state_path, out):
    poll = float(os.environ.get("POLL_S", 300))
    deadline = time.time() + float(os.environ.get("WAIT_HOURS", 24)) * 3600
    token = bool(os.environ.get("GITHUB_TOKEN"))
    shown = None
    while True:
        try:
            if published(repo, generation, out):
                return
            if not os.path.exists(state_path):  # (GENERATION=…: no run of ours will publish it)
                log(f"{repo} has no published release {generation}")
                sys.exit(3)
            if token:
                with open(state_path) as f:
                    state = json.load(f)
                state["run"] = state["run"] or find_run(repo, generation)
                if state["run"]:
                    status = follow(repo, state)
                    write_json(state_path, state)
                    if status != shown:
                        log(shown := status)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if getattr(error, "code", None) == 401:
                sys.exit("GitHub refuses the token (HTTP 401): expired or revoked?")
            log(f"GitHub doesn't answer ({error}): trying again")
        if time.time() > deadline:
            sys.exit(f"{generation}: not published in time")
        time.sleep(poll)


def published(repo, generation, out):
    try:
        release = request(f"{API}/repos/{repo}/releases/tags/{urllib.parse.quote(generation)}")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return False
        raise
    asset = next((a for a in release["assets"] if a["name"] == "generation.json"), None)
    if not asset:
        return False
    base = os.environ.get("RELEASE_URL", f"https://github.com/{repo}/releases/download")
    url = f"{base}/{generation}"
    with urllib.request.urlopen(f"{url}/generation.json", timeout=60) as answer:
        text = answer.read()
    if len(text) != asset["size"]:
        raise ConnectionError("generation.json was cut short")
    described = json.loads(text)
    if described.get("format") != 1 or described.get("generation") != generation:
        sys.exit(f"{url}/generation.json isn't this generation's, or needs a newer checkout here")
    write_json(out, {**described, "url": url})
    log(f"{generation} is published: {', '.join(described['parts'])}")
    return True


def follow(repo, state):
    """The run's status; starts its failed jobs again, at most RERUNS times."""
    run = request(f"{API}/repos/{repo}/actions/runs/{state['run']}")
    if run["status"] != "completed":
        return f"run {run['status'].replace('_', ' ')}: {run['html_url']}"
    if run["conclusion"] == "success":
        return "run done, waiting for its release"
    if run["conclusion"] == "cancelled" or state["reruns"] >= int(os.environ.get("RERUNS", 2)):
        log(f"the run ended with {run['conclusion']}: {run['html_url']}")
        sys.exit(3)  # (region-update.sh: nothing more to wait for)
    # what has finished stays: only the failed jobs, and those that needed them, run again
    request(f"{API}/repos/{repo}/actions/runs/{state['run']}/rerun-failed-jobs", {})
    state["reruns"] += 1
    return f"run failed, failed jobs started again ({state['reruns']}): {run['html_url']}"


def load(path, part):
    with open(path) as f:
        generation = json.load(f)
    if part not in generation["parts"]:
        sys.exit(f"{generation['generation']} has no part {part}")
    return generation, generation["parts"][part]


def packable(part, folder, patterns):
    """The part's files that go into <folder>/packed.erofs as they arrive, by path. Large ones
    only, as in packed-files.sh. (A generation from before the times were listed has none.)"""
    wanted = [f"{folder}/{pattern}" for pattern in patterns]
    return {
        f["path"]: f
        for f in part["files"]
        if f["size"] >= 1 << 20 and "mtime" in f and any(fnmatch.fnmatchcase(f["path"], w) for w in wanted)
    }


def needed(part, folder="", *patterns):
    """What a fetch needs on disk: the files, and two chunks (one unpacked, one on its way)."""
    packed = sum(f["size"] for f in packable(part, folder, patterns).values())
    chunks = [c["size"] for c in part["chunks"]]
    # (the image is a little larger than the same files in the release: 43 % of the graph, not 41 %)
    image = min(packed, sum(chunks) * 6 // 5)
    return sum(f["size"] for f in part["files"]) - packed + image + 2 * max(chunks)


def download(url, chunk, folder):
    done = os.path.join(folder, chunk["name"])
    if os.path.exists(done) and os.path.getsize(done) == chunk["size"]:
        return done  # (checked before it got its name)
    partial = f"{done}.part"
    for attempt in range(8):
        if attempt:
            time.sleep(min(60, 2**attempt) * float(os.environ.get("POLL_S", 60)) / 60)
        there = os.path.getsize(partial) if os.path.exists(partial) else 0
        if there < chunk["size"]:
            # (resumes; a slow or stuck connection is given up after a minute)
            command = ["curl", "-fsSL", "--connect-timeout", "30", "--speed-limit", "50000", "--speed-time", "60"]
            if there:
                command += ["-C", str(there)]
            with (
                open(partial, "ab") as f,
                subprocess.Popen([*command, f"{url}/{chunk['name']}"], stdout=subprocess.PIPE) as curl,
            ):
                for block in passing(f, blocks_of(curl.stdout)):
                    f.write(block)
            if curl.returncode:
                log(f"{chunk['name']}: curl exit {curl.returncode}, trying again")
                if curl.returncode == 33:  # (a server that can't resume: from the start)
                    os.remove(partial)
                continue
        if os.path.getsize(partial) == chunk["size"] and sha256(partial) == chunk["sha256"]:
            os.replace(partial, done)
            return done
        log(f"{chunk['name']}: wrong checksum, downloading it again")
        os.remove(partial)
    raise OSError(f"{chunk['name']}: download failed")


class Chunks:
    """The part's chunks as one stream for zstd: the next one downloads while this is read."""

    def __init__(self, url, chunks, folder, keep):
        self.url, self.chunks, self.folder, self.keep = url, chunks, folder, keep
        self.error = None

    def feed(self, pipe):
        try:
            coming = self.ahead(0)
            for i in range(len(self.chunks)):
                path = coming()
                coming = self.ahead(i + 1)
                with open(path, "rb") as f:
                    for block in passing(f, blocks_of(f)):
                        pipe.write(block)
                if not self.keep:
                    os.remove(path)
        except Exception as error:  # reported by fetch
            self.error = error
        finally:
            try:
                pipe.close()
            except OSError:
                pass

    def ahead(self, i):
        if i >= len(self.chunks):
            return None
        result = {}

        def run():
            try:
                result["path"] = download(self.url, self.chunks[i], self.folder)
            except Exception as error:
                result["error"] = error

        thread = threading.Thread(target=run, daemon=True)
        thread.start()

        def path():
            thread.join()
            if "error" in result:
                raise result["error"]
            return result["path"]

        return path


class PackingFailed(OSError):
    """This host can't pack a download after all: fetch exits 4, plain it may go."""


class Packer:
    """Files written to this go into <folder>/packed.erofs, and never to the disk as they are
    (pack-stream.py). <folder>/packed.sha256 says what must be in it: packed-files.sh adopt."""

    def __init__(self, folder, files, inside):
        self.listed = os.path.join(folder, "packed.list")
        names = {path: path.removeprefix(f"{inside}/") for path in files}
        with open(self.listed, "w") as f:
            json.dump(
                [
                    {"name": names[p].replace("/", "."), "size": files[p]["size"], "mtime": files[p]["mtime"]}
                    for p in files
                ],
                f,
            )
        with open(os.path.join(folder, "packed.sha256"), "w") as f:
            f.writelines(f"{files[p]['sha256']} {files[p]['mtime']} {names[p]}\n" for p in files)
            f.flush()
            os.fsync(f.fileno())
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pack-stream.py")
        try:
            self.process = subprocess.Popen(
                [script, os.path.join(folder, "packed.erofs"), self.listed], stdin=subprocess.PIPE
            )
        except OSError as error:
            raise PackingFailed(f"packing failed: {error}") from error

    def write(self, block):
        try:
            self.process.stdin.write(block)
        except OSError as error:  # (it ended before its input)
            raise PackingFailed("packing failed") from error

    def close(self):
        """The end of the input: the image is whole after this."""
        self.process.communicate()
        os.remove(self.listed)
        if self.process.returncode:
            raise PackingFailed("packing failed")


def fetch(generation_path, name, target, inside="", *patterns):
    generation, part = load(generation_path, name)
    if os.path.isdir(target):
        log(f"{name}: fetched already ({target})")
        return
    # both name files here, and come from outside
    expected = {check_path(f["path"]): f for f in part["files"]}
    for path in expected:
        # (root mounts <folder>/packed.erofs: only ever one that this host made, ADR 0022)
        if any(re.fullmatch(r"packed(\..*)?", step) for step in path.split("/")):
            sys.exit(f"{name}: a release must not bring packed files: {path}")
        # (it goes into the list that packed-files.sh reads line by line)
        if type(expected[path].get("mtime", 0)) is not int:
            sys.exit(f"{name}: unexpected time of {path}: {expected[path]['mtime']!r}")
    for chunk in part["chunks"]:
        if not re.fullmatch(rf"{PART.pattern}\.tar\.zst\.[0-9]{{3}}", chunk["name"]):
            sys.exit(f"unexpected chunk name: {chunk['name']!r}")
    folder = f"{target}.chunks"
    unpacked = f"{target}.partial"
    shutil.rmtree(unpacked, ignore_errors=True)
    os.makedirs(unpacked)
    os.makedirs(folder, exist_ok=True)
    chunks = Chunks(generation["url"], part["chunks"], folder, os.environ.get("KEEP_CHUNKS") == "1")
    zstd = subprocess.Popen(["zstd", "-dqc"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    feeder = threading.Thread(target=chunks.feed, args=(zstd.stdin,))
    feeder.start()
    started, total = time.time(), 0
    packed, packer = packable(part, inside, patterns), None
    try:
        if packed:
            folder_in = os.path.join(unpacked, check_path(inside))
            os.makedirs(folder_in)
            packer = Packer(folder_in, packed, inside)
        with tarfile.open(fileobj=zstd.stdout, mode="r|", bufsize=BLOCK) as tar:
            for member in tar:
                want = expected.pop(member.name, None)
                if not want or not member.isreg() or member.size != want["size"]:
                    raise ValueError(f"unexpected file in the archive: {member.name!r}")
                digest, source = hashlib.sha256(), tar.extractfile(member)
                if member.name in packed:
                    for block in blocks_of(source):
                        digest.update(block)
                        packer.write(block)
                else:
                    path = os.path.join(unpacked, member.name)
                    os.makedirs(os.path.dirname(path), exist_ok=True)
                    with open(path, "xb") as f:
                        for block in passing(f, blocks_of(source)):
                            digest.update(block)
                            f.write(block)
                    # (on the disk now, before <dir> gets its name: complete after a power cut too)
                    os.utime(path, (member.mtime, member.mtime))
                if digest.hexdigest() != want["sha256"]:
                    raise ValueError(f"{member.name} differs from its checksum")
                total += member.size
        if expected:
            raise ValueError(f"missing in the archive: {', '.join(sorted(expected)[:5])}")
        # (to the end: zstd's own check of the last frame)
        while zstd.stdout.read(BLOCK):
            pass
        if packer:
            packer.close()
    except (ValueError, tarfile.TarError, OSError) as error:
        cause = chunks.error or error  # (before zstd goes: then the feeder's pipe breaks)
        zstd.kill()
        feeder.join()
        zstd.wait()
        if packer:
            packer.process.communicate()  # (it ends with its input)
        print(f"{name}: {cause}", file=sys.stderr)
        sys.exit(4 if isinstance(cause, PackingFailed) else 1)
    feeder.join()
    if zstd.wait() or chunks.error:
        sys.exit(f"{name}: {chunks.error or 'zstd failed'}")
    os.rename(unpacked, target)
    shutil.rmtree(folder)
    seconds = max(time.time() - started, 0.1)
    log(f"{name}: {len(part['files'])} files, {gb(total)} in {seconds:.0f} s, all checked")


def main(command, *args):
    if command == "pack":
        pack(args[0], args[1], args[2], args[3:])
    elif command == "seal":
        seal(args[0], args[1], args[2], args[3:])
    elif command == "start":
        start(args[0], args[1], args[2], args[3:])
    elif command == "wait":
        wait(*args)
    elif command == "fetch":
        fetch(*args)
    elif command == "size":
        print(needed(load(*args[:2])[1], *args[2:]))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
