"""Counts the instructions a browser's threads retire in user mode, for scripts/speed.ts.

perf_event_open needs no privileges for one's own processes (kernel.perf_event_paranoid <= 2),
and Node can't call it. Commands on stdin, one answer line each on stdout:
  probe        "ok", or why this machine can't count
  open <pid>   counts this process's main thread from now on, and the threads that starts
  main         instructions of the main thread so far
  read         {"main": <instructions so far>, "workers": {<tid>: <instructions so far>, ...}}
"""

import ctypes
import json
import os
import platform
import struct
import sys
from pathlib import Path

SYSCALL = {"x86_64": 298, "aarch64": 241}
INSTRUCTIONS = 1  # PERF_COUNT_HW_INSTRUCTIONS
libc = ctypes.CDLL(None, use_errno=True)


def pmus():
    """Hybrid CPUs count per kind of core: one counter each, added up."""
    kinds = []
    for name in ("cpu_core", "cpu_atom"):
        try:
            device = Path("/sys/bus/event_source/devices") / name
            # listed without a CPU where a model has no such cores
            if (device / "cpus").read_text().strip():
                kinds.append(int((device / "type").read_text()) << 32)
        except OSError:
            pass
    return kinds or [0]


def open_counter(tid, pmu, inherit):
    # inherit, exclude_kernel, exclude_hv
    flags = (2 if inherit else 0) | 1 << 5 | 1 << 6
    # read_format: time enabled, time running
    attr = struct.pack("IIQQQQQ", 0, 128, pmu | INSTRUCTIONS, 0, 0, 3, flags)
    attr += bytes(128 - len(attr))
    fd = libc.syscall(SYSCALL[platform.machine()], attr, tid, -1, -1, 8)
    if fd < 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
    return fd


def total(fds):
    """One thread's counters, of which only the one for the core it is on runs."""
    values, enabled, running = zip(*(struct.unpack("QQQ", os.read(fd, 24)) for fd in fds))
    # more counters open than the CPU has: the kernel took turns, scale up
    return sum(values) * max(enabled) // sum(running) if sum(running) else sum(values)


class Page:
    """The main thread of a page's process, and the web workers it has started."""

    def __init__(self, pid):
        self.pid = pid
        self.own = [open_counter(pid, pmu, False) for pmu in pmus()]
        # with every thread it starts, from their first instruction
        self.family = [open_counter(pid, pmu, True) for pmu in pmus()]
        self.workers = {}
        self.before = {"0": 0}

    def close(self):
        for fds in (self.own, self.family, *self.workers.values()):
            for fd in fds:
                os.close(fd)

    def read(self):
        """While all of them sleep."""
        main = total(self.own)
        counts = {tid: total(fds) for tid, fds in self.workers.items()}
        # what a worker did before it had a counter of its own is only in the family's
        rest = total(self.family) - main - sum(counts.values()) - sum(self.before.values())
        new = [tid for tid in self.tids() if tid not in self.workers]
        for tid in new:
            self.workers[tid] = [open_counter(int(tid), pmu, False) for pmu in pmus()]
            counts[tid] = 0
        for tid in new or ["0"]:
            self.before[tid] = self.before.get(tid, 0) + max(0, rest) // max(1, len(new))
        workers = {tid: counts.get(tid, 0) + n for tid, n in self.before.items()}
        return json.dumps({"main": main, "workers": workers})

    def tids(self):
        for task in Path(f"/proc/{self.pid}/task").iterdir():
            if (task / "comm").read_text().startswith("DedicatedWorker"):
                yield task.name


page = None
for line in sys.stdin:
    command, *rest = line.split()
    try:
        if command == "probe":
            fds = [open_counter(0, pmu, False) for pmu in pmus()]
            sum(range(100_000))
            answer = "ok" if total(fds) > 100_000 else "the counter stays at 0"
            for fd in fds:
                os.close(fd)
        elif command == "open":
            if page:
                page.close()
            page = Page(int(rest[0]))
            answer = "ok"
        elif command == "main":
            answer = total(page.own)
        else:
            answer = page.read()
    except (OSError, KeyError) as e:
        answer = f"error {e!r}"
    print(answer, flush=True)
