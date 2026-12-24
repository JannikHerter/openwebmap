// Memory, disk reads and CPU of the stack's containers and of the machine, from cgroup v2 and
// /proc (serving load test, load.ts).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const SERVICES = ["valhalla", "motis", "geocoder", "transit", "traffic", "places", "gateway"];
const MB = 1024 * 1024;

export interface Usage {
  /** MB the processes hold, and MB of cached files charged to the container */
  anonMB: number;
  fileMB: number;
  /** counters since the container's start */
  majorFaults: number;
  readMB: number;
  /** cached files that were dropped for lack of memory and needed again soon after */
  refaultMB: number;
  cpuS: number;
  /** times it was held at its limit, and processes killed there */
  atLimit: number;
  oomKills: number;
}

/** The "key value" lines of memory.stat, cpu.stat and memory.events. */
function flat(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const [key, value] = line.split(" ");
    if (key && value !== undefined) out[key] = Number(value);
  }
  return out;
}

export function parseUsage(f: { stat: string; events: string; cpu: string; io: string }): Usage {
  const stat = flat(f.stat);
  const events = flat(f.events);
  // One read can be listed twice: for the disk and for what lies on top of it (some runners' disks,
  // the loop device of packed files). All data is on one disk, so the largest is the disk's.
  const read = Math.max(0, ...[...f.io.matchAll(/\brbytes=(\d+)/g)].map((m) => Number(m[1])));
  return {
    anonMB: (stat.anon ?? 0) / MB,
    fileMB: (stat.file ?? 0) / MB,
    majorFaults: stat.pgmajfault ?? 0,
    readMB: read / MB,
    refaultMB: ((stat.workingset_refault_file ?? 0) * 4096) / MB,
    cpuS: (flat(f.cpu).usage_usec ?? 0) / 1e6,
    atLimit: events.max ?? 0,
    oomKills: events.oom_kill ?? 0,
  };
}

/** What a counter grew by. After a restart the container's counters begin again at 0. */
export const grown = (before: number, after: number) => (after >= before ? after - before : after);

export interface Container {
  name: string;
  dir: string;
}

export function containers(project = "openwebmap"): Container[] {
  return SERVICES.flatMap((name) => {
    try {
      const id = execFileSync("docker", ["inspect", "-f", "{{.Id}}", `${project}-${name}-1`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return [{ name, dir: `/sys/fs/cgroup/system.slice/docker-${id}.scope` }];
    } catch {
      return [];
    }
  });
}

export function readUsage(dir: string): Usage | undefined {
  try {
    const read = (f: string) => readFileSync(`${dir}/${f}`, "utf8");
    return parseUsage({
      stat: read("memory.stat"),
      events: read("memory.events"),
      cpu: read("cpu.stat"),
      io: read("io.stat"),
    });
  } catch {
    return undefined; // restarting right now
  }
}

export interface Host {
  availableMB: number;
  /** ms in which every process waited for memory, and for the disk (pressure stall information) */
  memoryStallMs: number;
  ioStallMs: number;
  busyS: number;
}

export function parseHost(f: { meminfo: string; memory: string; io: string; stat: string }): Host {
  const full = (text: string) => Number(/^full .*total=(\d+)/m.exec(text)?.[1] ?? 0) / 1000;
  const [user = 0, nice = 0, system = 0, , , irq = 0, softirq = 0] = (
    /^cpu +(.*)$/m.exec(f.stat)?.[1] ?? ""
  )
    .split(" ")
    .map(Number);
  return {
    availableMB: Number(/^MemAvailable: +(\d+)/m.exec(f.meminfo)?.[1] ?? 0) / 1024,
    memoryStallMs: full(f.memory),
    ioStallMs: full(f.io),
    busyS: (user + nice + system + irq + softirq) / 100,
  };
}

export function readHost(): Host {
  const read = (f: string) => readFileSync(f, "utf8");
  return parseHost({
    meminfo: read("/proc/meminfo"),
    memory: read("/proc/pressure/memory"),
    io: read("/proc/pressure/io"),
    stat: read("/proc/stat"),
  });
}

export interface PhaseUsage {
  containers: Record<
    string,
    {
      anonPeakMB: number;
      fileMB: number;
      majorFaults: number;
      readMB: number;
      refaultMB: number;
      cpuS: number;
      atLimit: number;
      oomKills: number;
      restarts: number;
    }
  >;
  host: { availableMinMB: number; memoryStallMs: number; ioStallMs: number; busyS: number };
}

/**
 * Watches the containers while a phase runs. Reads once a second: a container killed and started
 * again in between has new counters, so growth is added up from read to read.
 */
export function watch(list = containers(), everyMs = 1000): () => PhaseUsage {
  const start = readHost();
  let availableMinMB = start.availableMB;
  const last = new Map<string, Usage>();
  const sum: PhaseUsage["containers"] = {};
  const read = () => {
    availableMinMB = Math.min(availableMinMB, readHost().availableMB);
    for (const c of list) {
      const now = readUsage(c.dir);
      if (!now) continue;
      const before = last.get(c.name) ?? now;
      last.set(c.name, now);
      sum[c.name] ??= {
        anonPeakMB: 0,
        fileMB: 0,
        majorFaults: 0,
        readMB: 0,
        refaultMB: 0,
        cpuS: 0,
        atLimit: 0,
        oomKills: 0,
        restarts: 0,
      };
      const s = sum[c.name] as PhaseUsage["containers"][string];
      s.anonPeakMB = Math.max(s.anonPeakMB, now.anonMB);
      s.fileMB = now.fileMB;
      for (const k of [
        "majorFaults",
        "readMB",
        "refaultMB",
        "cpuS",
        "atLimit",
        "oomKills",
      ] as const)
        s[k] += grown(before[k], now[k]);
      if (now.cpuS < before.cpuS) s.restarts++;
    }
  };
  read();
  const timer = setInterval(read, everyMs);
  return () => {
    clearInterval(timer);
    read();
    const end = readHost();
    return {
      containers: sum,
      host: {
        availableMinMB,
        memoryStallMs: end.memoryStallMs - start.memoryStallMs,
        ioStallMs: end.ioStallMs - start.ioStallMs,
        busyS: end.busyS - start.busyS,
      },
    };
  };
}
