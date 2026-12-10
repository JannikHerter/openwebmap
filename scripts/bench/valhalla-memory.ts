// Memory of a running valhalla_service, from /proc/<pid>/smaps: anonymous memory, how much of
// it is transparent huge pages, and the glibc malloc heaps behind it (scripts/bench/valhalla.ts).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** glibc's HEAP_MAX_SIZE on 64-bit: every non-main arena lives in heaps of this size. */
const HEAP = 64 * 1024 * 1024;

export interface Memory {
  rssMB: number;
  anonMB: number;
  anonHugeMB: number;
  swapMB: number;
  /** glibc malloc heaps (64 MiB mappings, one or more per arena besides the main one) */
  heaps: number;
  heapsAnonMB: number;
  heapsHugeMB: number;
  /** /proc/<pid>/status THP_enabled: 0 when prctl(PR_SET_THP_DISABLE) is set */
  thpEnabled?: number;
}

interface Mapping {
  start: number;
  end: number;
  perms: string;
  name: string;
  fields: Record<string, number>;
}

function parseMappings(smaps: string): Mapping[] {
  const out: Mapping[] = [];
  let cur: Mapping | undefined;
  for (const line of smaps.split("\n")) {
    const head = /^([0-9a-f]+)-([0-9a-f]+) (\S{4}) \S+ \S+ \d+\s*(.*)$/.exec(line);
    if (head) {
      cur = {
        start: Number.parseInt(head[1] ?? "0", 16),
        end: Number.parseInt(head[2] ?? "0", 16),
        perms: head[3] ?? "",
        name: head[4] ?? "",
        fields: {},
      };
      out.push(cur);
      continue;
    }
    const field = /^(\w+):\s+(\d+) kB/.exec(line);
    if (field && cur) cur.fields[field[1] ?? ""] = Number(field[2]);
  }
  return out;
}

/** Sums of /proc/<pid>/smaps; `status` is /proc/<pid>/status (optional). */
export function parseSmaps(smaps: string, status = ""): Memory {
  const maps = parseMappings(smaps);
  const kb = (m: Mapping, k: string) => m.fields[k] ?? 0;
  const sum = (k: string, ms = maps) => ms.reduce((s, m) => s + kb(m, k), 0) / 1024;
  // a heap: an anonymous read-write mapping on a 64 MiB boundary, its unused rest reserved
  // (---p) right behind it, together exactly 64 MiB
  const heaps = maps.filter((m, i) => {
    if (m.name !== "" || m.perms !== "rw-p" || m.start % HEAP !== 0) return false;
    if (m.end - m.start === HEAP) return true;
    const rest = maps[i + 1];
    return rest?.perms === "---p" && rest.start === m.end && rest.end === m.start + HEAP;
  });
  const thp = /^THP_enabled:\s+(\d)/m.exec(status);
  const round = (x: number) => Math.round(x);
  return {
    rssMB: round(sum("Rss")),
    anonMB: round(sum("Anonymous")),
    anonHugeMB: round(sum("AnonHugePages")),
    swapMB: round(sum("Swap")),
    heaps: heaps.length,
    heapsAnonMB: round(sum("Anonymous", heaps)),
    heapsHugeMB: round(sum("AnonHugePages", heaps)),
    ...(thp ? { thpEnabled: Number(thp[1]) } : {}),
  };
}

// comm is cut to 15 characters: "valhalla_servic"
const FIND_PID =
  'for d in /proc/[0-9]*; do case "$(cat $d/comm 2>/dev/null)" in valhalla_serv*) basename $d; break;; esac; done';

/**
 * Reads the memory of valhalla_service in a Docker container (`docker exec`, so it works
 * without access to the host's /proc), or of a host process given as "pid:<n>".
 */
export function readMemory(target: string): Memory {
  if (target.startsWith("pid:")) {
    const pid = target.slice(4);
    return parseSmaps(
      readFileSync(`/proc/${pid}/smaps`, "utf8"),
      readFileSync(`/proc/${pid}/status`, "utf8"),
    );
  }
  const script = `pid=$(${FIND_PID}); [ -n "$pid" ] || exit 3; cat /proc/$pid/status; echo ==SMAPS==; cat /proc/$pid/smaps`;
  const out = execFileSync("docker", ["exec", target, "sh", "-c", script], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const [status = "", smaps = ""] = out.split("==SMAPS==\n");
  return parseSmaps(smaps, status);
}
