// Numbers and Markdown of the serving load test (load.ts).
import { percentile } from "../valhalla-requests.ts";
import type { PhaseUsage } from "./cgroups.ts";

export interface PhaseResult {
  label: string;
  startedAt: string;
  seconds: number;
  answers: Array<{ kind: string; ms: number; ok: boolean }>;
  errors: Record<string, number>;
  /** answered, but without a connection */
  emptyPlans: number;
  usage: PhaseUsage;
  /** the load generator's own share of the machine's CPU */
  generatorCpuS: number;
}

interface Latency {
  n: number;
  failed: number;
  p50: number;
  p95: number;
  p99: number;
}

export type Summary = Omit<PhaseResult, "answers"> & { latency: Record<string, Latency> };

/** Failed ones count with the time they took (a timeout: 45 s), not as fast answers left out. */
export function summarize({ answers, ...rest }: PhaseResult): Summary {
  const latency: Record<string, Latency> = {};
  for (const kind of [...new Set(answers.map((a) => a.kind))].sort()) {
    const of = answers.filter((a) => a.kind === kind);
    const ms = of.map((a) => a.ms);
    latency[kind] = {
      n: of.length,
      failed: of.filter((a) => !a.ok).length,
      p50: percentile(ms, 50),
      p95: percentile(ms, 95),
      p99: percentile(ms, 99),
    };
  }
  return { ...rest, latency };
}

const ms = (x: number) => (x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString("en-US"));
const int = (x: number) => Math.round(x).toLocaleString("en-US");

export function report(phases: Summary[]): string {
  const kinds = [...new Set(phases.flatMap((p) => Object.keys(p.latency)))].sort();
  const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const head = (cells: string[]) => [row(cells), row(cells.map(() => "---"))];
  const out = [
    "**Latency, p50 / p95 / p99 in ms (n)**",
    "",
    ...head(["", ...phases.map((p) => p.label)]),
    ...kinds.map((k) =>
      row([
        k,
        ...phases.map((p) => {
          const l = p.latency[k];
          if (!l) return "–";
          const failed = l.failed ? `, **${l.failed} failed**` : "";
          return `${ms(l.p50)} / ${ms(l.p95)} / ${ms(l.p99)} (${l.n}${failed})`;
        }),
      ]),
    ),
    row(["seconds", ...phases.map((p) => int(p.seconds))]),
    row([
      "failed",
      ...phases.map(
        (p) =>
          Object.entries(p.errors)
            .map(([k, n]) => `${k} ×${n}`)
            .join("; ") || "0",
      ),
    ]),
    row(["plans without a connection", ...phases.map((p) => String(p.emptyPlans))]),
    "",
    "**Per container: process at its highest / cached files at the end, MB; read from disk, MB;",
    "major faults; times held at its limit; OOM kills (restarts)**",
    "",
    ...head(["", ...phases.map((p) => p.label)]),
  ];
  for (const c of [...new Set(phases.flatMap((p) => Object.keys(p.usage.containers)))])
    out.push(
      row([
        c,
        ...phases.map((p) => {
          const u = p.usage.containers[c];
          if (!u) return "–";
          const killed = u.oomKills || u.restarts ? `**${u.oomKills} (${u.restarts})**` : "0";
          return `${int(u.anonPeakMB)} / ${int(u.fileMB)}; ${int(u.readMB)}; ${int(u.majorFaults)}; ${int(u.atLimit)}; ${killed}`;
        }),
      ]),
    );
  out.push(
    row([
      "machine: least memory available, MB",
      ...phases.map((p) => int(p.usage.host.availableMinMB)),
    ]),
    row([
      "all waiting for memory / for the disk, % of the time",
      ...phases.map((p) => {
        const share = (x: number) => (x / p.seconds / 10).toFixed(1);
        return `${share(p.usage.host.memoryStallMs)} / ${share(p.usage.host.ioStallMs)}`;
      }),
    ]),
    row([
      "cores busy (of them the load generator)",
      ...phases.map(
        (p) =>
          `${(p.usage.host.busyS / p.seconds).toFixed(1)} (${(p.generatorCpuS / p.seconds).toFixed(1)})`,
      ),
    ]),
  );
  return out.join("\n");
}
