#!/usr/bin/env python3
"""Restarts a service that hangs, for check.sh (docs/hosting.md#restarting-what-hangs).

  restart.py run <compose project> <data dir> <state.json> <restarts per hour> [dry]
  restart.py reported <state.json> <time>   the restarts until then have been reported

Docker starts a container again when it ends, not when it is only unhealthy. Prints one line for
the report. Exit code of `run`:

  0  nothing was restarted
  3  something was, now or in an earlier run whose report didn't arrive: it has to be reported

What keeps it careful:
- A service is restarted when an earlier run, at least WAIT_S ago, saw the same container unhealthy
  and none of its health checks has passed since. One that is only slow passes some.
- Only a container that was healthy after its start: where a restart didn't help (bad data, a bad
  version), another one doesn't either.
- One service in a run, and only so many restarts per hour, all services together. When MANY are
  unhealthy at once it is the box (no memory, a full disk, Docker), and restarts would add to that.
- Never during a data swap. The swaps lock these files; they are held here (shared) during the
  restart, so that a swap that begins then waits for its end.
- What ran and how it ended is written down before and after: a run that is cut still counts.
"""

import fcntl
import json
import os
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

WAIT_S = 240  # (the runs are 5 min apart, give or take the timer's 30 s)
CHECK_S = 35  # a health check that times out, and the pause until the next (docker-compose.yml)
HOUR = 3_600
DAY = 86_400
MANY = 3
# Held alone by swap-staged.sh (map, routing, search), and by the jobs for the timetables
SWAP_LOCKS = (".region-stage.lock", "transit/.lock")
# There while region-update.sh goes back to the previous routing graph, also after a cut
GOING_BACK = "jobs/region-update/graph-back"


def docker(*args, timeout=20, check=True):
    return subprocess.run(
        ["docker", *args], capture_output=True, text=True, timeout=timeout, check=check
    ).stdout


def inspect(ids):
    """{container id: (service, State)}; one that is gone by now is left out."""
    if not ids:
        return {}
    form = '{{.Id}}\t{{index .Config.Labels "com.docker.compose.service"}}\t{{json .State}}'
    rows = docker("inspect", "--type", "container", "--format", form, *ids, check=False)
    found = {}
    for row in rows.splitlines():
        container, service, state = row.split("\t", 2)
        found[container] = (service, json.loads(state))
    return found


def health(state):
    """healthy, unhealthy or starting; None: no health check, or it doesn't run."""
    return (state.get("Health") or {}).get("Status") if state["Status"] == "running" else None


def look(found, before, now):
    """What is remembered of each container: since when it is unhealthy, and if it ever was well."""
    after = {}
    for container, (service, state) in found.items():
        status = health(state)
        if status is None:
            continue
        old = before.get(container, {})
        if old.get("started") != state["StartedAt"]:
            old = {}
        after[container] = seen = {
            "service": service,
            "started": state["StartedAt"],
            "healthy": old.get("healthy", False) or status == "healthy",
        }
        if status == "unhealthy":
            # Checks failed in a row. One that passed began the count anew: then it is smaller
            # than what the time since the last look adds up to (2: checks can take longer)
            seen["at"], seen["streak"] = now, state["Health"]["FailingStreak"]
            same = "since" in old and (
                seen["streak"] >= old["streak"] + (now - old["at"]) / CHECK_S - 2
            )
            seen["since"] = min(old["since"], now) if same else now
    return after


@contextmanager
def no_swap(data):
    """True while no swap runs, and none can begin."""
    held = []
    try:
        free = True
        for name in SWAP_LOCKS:
            # (no such folder: this box has no such data)
            if not free or not (data / name).parent.is_dir():
                continue
            held.append(os.open(data / name, os.O_RDWR | os.O_CREAT, 0o664))
            try:
                fcntl.flock(held[-1], fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                free = False
        # (after the locks: going back waits for them once its file is there)
        yield free and not (data / GOING_BACK).exists()
    finally:
        for fd in held:
            os.close(fd)


def usage(container):
    """What it used while it hung: a loop and a full memory look the same from outside."""
    form = "{{.CPUPerc}} CPU, {{.MemUsage}}"
    try:
        return docker("stats", "--no-stream", "--format", form, container).strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def clock(at):
    return datetime.fromtimestamp(at, timezone.utc).strftime("%H:%M UTC")


def minutes(s):
    return f"{round(s / 60)} min"


def save(path, state):
    path.parent.mkdir(parents=True, exist_ok=True)
    new = path.with_suffix(".tmp")
    new.write_text(json.dumps(state), encoding="utf-8")
    new.replace(path)


def load(path):
    # Without a readable one it starts over: no container counts as healthy before it is seen so
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
        return {"containers": dict(state["containers"]), "restarts": list(state["restarts"])}
    except (OSError, ValueError, KeyError, TypeError):
        return {"containers": {}, "restarts": []}


def why_not(seen, unhealthy, state, limit, now):
    """Why this unhealthy service isn't restarted in this run; None: it is."""
    if now - seen["since"] < WAIT_S:
        return "looked at again in the next run"
    if not seen["healthy"]:
        return "not healthy since its start, another restart wouldn't help"
    if unhealthy >= MANY:
        return f"{unhealthy} services at once: look at the box itself"
    if limit <= 0:
        return "restarts are off (MONITOR_RESTARTS)"
    if sum(now - r["at"] < HOUR for r in state["restarts"]) >= limit:
        return f"{limit} restarts in the last hour are the limit"
    return None


def restart(container, seen, state, path, data):
    """Restarts it if that is still right; else returns why not."""
    name = seen["service"]
    with no_swap(data) as free:
        if not free:
            return "not restarted, a data swap is running"
        # (a deploy, a stop by hand or a recovery since the first look)
        _, current = inspect([container]).get(container, (name, {"Status": "gone"}))
        if health(current) != "unhealthy" or current["StartedAt"] != seen["started"]:
            return "not restarted, it has just changed"
        used = usage(container)
        entry = {"service": name, "at": time.time(), "result": "cut off", "reported": False}
        state["restarts"].append(entry)
        save(path, state)
        try:
            docker("restart", container, timeout=60)
            entry["result"] = "restarted"
        except subprocess.TimeoutExpired:
            entry["result"] = "restart FAILED: no answer in 60 s"
        except subprocess.CalledProcessError as e:
            entry["result"] = f"restart FAILED: {' '.join(e.stderr.split())[:160]}"
        entry["result"] += f" after {minutes(entry['at'] - seen['since'])}"
        if used:
            entry["result"] += f" ({used})"
        save(path, state)
    return None  # (in the list of restarts)


def run(project, data, path, limit, dry):
    now = time.time()
    state = load(path)
    label = "label=com.docker.compose."
    ids = docker(
        "ps", "-aq", "--no-trunc", "--filter", f"{label}project={project}",
        "--filter", f"{label}oneoff=False",
    ).split()  # fmt: skip
    state["containers"] = look(inspect(ids), state["containers"], now)
    state["restarts"] = [r for r in state["restarts"] if now - r["at"] < DAY or not r["reported"]]
    if not dry:
        save(path, state)

    lines = []
    hung = [(c, s) for c, s in state["containers"].items() if "since" in s]
    done = False
    for container, seen in sorted(hung, key=lambda h: h[1]["since"]):
        reason = why_not(seen, len(hung), state, limit, now)
        if reason is None and done:
            reason = "one restart in a run, this one is next"
        if reason is None and dry:
            reason = "would be restarted"
        if reason is None:
            reason = restart(container, seen, state, path, data)
            done = reason is None
        elif seen["since"] < now:
            reason = f"unhealthy for {minutes(now - seen['since'])}, {reason}"
        if reason is not None:
            lines.append(f"{seen['service']}: {reason}")

    news = [r for r in state["restarts"] if not r["reported"]]
    told = [r for r in state["restarts"] if r["reported"]]
    lines = [f"{r['service']} {r['result']}, {clock(r['at'])}" for r in news] + lines
    if told:
        lines.append(f"last 24 h: {', '.join(r['service'] + ' ' + clock(r['at']) for r in told)}")
    print("; ".join(lines) or "none in 24 h")
    return 3 if news else 0


def main(command, *args):
    path = Path(args[2] if command == "run" else args[0])
    path.parent.mkdir(parents=True, exist_ok=True)
    # one at a time: a run by hand next to the timer's
    with open(path.with_suffix(".lock"), "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if command == "run":
            return run(args[0], Path(args[1]), path, int(args[3]), "dry" in args[4:])
        state = load(path)
        for r in state["restarts"]:
            r["reported"] = r["reported"] or r["at"] <= float(args[1])
        save(path, state)
        return 0


if __name__ == "__main__":
    try:
        sys.exit(main(*sys.argv[1:]))
    except (OSError, subprocess.SubprocessError) as e:
        print(f"can't look after the containers: {e}")
        sys.exit(1)
