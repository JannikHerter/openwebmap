"""own.py <out file>: ten times a second what Valhalla's processes hold and how many threads it has; once a second one
line with the most of both, and what Valhalla, MOTIS and the geocoder waited for a core. As root, until it is gone."""
import json, subprocess, sys, time

BOXES = ("valhalla", "motis", "geocoder", "transit", "gateway")
ids = {b: subprocess.run(["docker", "inspect", "-f", "{{.Id}}", f"openwebmap-{b}-1"], capture_output=True, text=True).stdout.strip() for b in BOXES}
root = {b: f"/sys/fs/cgroup/system.slice/docker-{i}.scope" for b, i in ids.items() if i}


def read(box, name):
    with open(f"{root[box]}/{name}") as f:
        return f.read()


def field(text, key):
    return next(int(line.split()[1]) for line in text.splitlines() if line.startswith(f"{key} "))


with open(sys.argv[1], "a", buffering=1) as out:
    try:
        while True:
            own = threads = running = 0
            for _ in range(10):
                own = max(own, field(read("valhalla", "memory.stat"), "anon"))
                threads = max(threads, int(read("valhalla", "pids.current")))
                time.sleep(0.1)
            line = dict(t=time.time(), own=round(own / 2**20), threads=threads, peak=round(int(read("valhalla", "memory.peak")) / 2**20), oom=field(read("valhalla", "memory.events"), "oom_kill"))
            for box in root:
                wait = int(read(box, "cpu.pressure").split("total=")[1].split()[0]) / 1e6
                line[box] = [field(read(box, "cpu.stat"), "usage_usec") / 1e6, wait]
            out.write(json.dumps(line) + "\n")
    except (OSError, StopIteration):
        pass
