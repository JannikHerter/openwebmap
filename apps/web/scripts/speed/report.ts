import type { Sample } from "./simulate.ts";
import { notable, type Round, type Row } from "./verdict.ts";

const number = (v: number) =>
  (Math.abs(v) < 10 ? Math.round(v * 10) / 10 : Math.round(v)).toLocaleString("en");
const signed = (v: number) => `${v > 0 ? "+" : ""}${number(v)}`;
const change = (r: Row) =>
  `${signed(r.delta)}${r.a ? ` (${signed((r.delta / r.a) * 100)} %)` : ""}`;
const MARK = { slower: "SLOWER", faster: "faster", same: "same", unclear: "unclear" };

/** A request without what differs between two builds or two moments. */
const generic = (url: string) =>
  url.startsWith("/tiles/")
    ? (url.split("?")[0] as string)
    : url.replace(/-[\w-]{8}\.(\w+)$/, ".$1").replace(/\?.*/, "");

function byUrl(rounds: Round[], scenario: string) {
  const sums = new Map<string, { count: number; bytes: number }>();
  for (const round of rounds)
    for (const [url, bytes] of round[scenario]?.requests ?? []) {
      const sum = sums.get(generic(url)) ?? { count: 0, bytes: 0 };
      sums.set(generic(url), {
        count: sum.count + 1 / rounds.length,
        bytes: sum.bytes + bytes / rounds.length,
      });
    }
  return sums;
}

/** What is behind a scenario's change: where the time went, and which requests differ. */
function where(scenario: string, rows: Row[], rounds: [Round[], Round[]]): string[] {
  // a later round only looks at what was unclear
  const [a, b] = rounds.map((all) => all.filter((r) => r[scenario])) as [Round[], Round[]];
  const lines: string[] = [];
  const mean = (rounds: Round[], key: keyof Sample["spent"]) =>
    rounds.reduce((sum, r) => sum + (r[scenario]?.spent[key] ?? 0), 0) / rounds.length;
  const spent = (["main", "workers", "network", "timers"] as const)
    .map((key) => [key, mean(b, key) - mean(a, key)] as const)
    .filter(([, ms]) => Math.abs(ms) >= 10)
    .map(([key, ms]) => `${key === "main" ? "main thread" : key} ${signed(ms)} ms`);
  if (spent.length) lines.push(`the whole scenario: ${spent.join(", ")}`);
  const counts = rows
    .filter((r) => r.scenario === scenario && !r.decides && r.verdict !== "same")
    .map((r) => `${r.metric} ${number(r.a)} → ${number(r.b)}${r.unit ? ` ${r.unit}` : ""}`);
  if (counts.length) lines.push(`counted: ${counts.join(", ")}`);
  const [before, after] = [byUrl(a, scenario), byUrl(b, scenario)];
  const requests = [...new Set([...before.keys(), ...after.keys()])]
    .map((url) => {
      const [x, y] = [before, after].map((m) => m.get(url) ?? { count: 0, bytes: 0 }) as [
        { count: number; bytes: number },
        { count: number; bytes: number },
      ];
      return { url, count: y.count - x.count, kB: (y.bytes - x.bytes) / 1024 };
    })
    .filter((r) => Math.abs(r.count) >= 1 || Math.abs(r.kB) >= 1)
    .sort((x, y) => Math.abs(y.kB) - Math.abs(x.kB));
  for (const { url, count, kB } of requests.slice(0, 6))
    lines.push(`${url}: ${count ? `${signed(count)} request(s), ` : ""}${signed(kB)} kB`);
  return lines;
}

export function report(rows: Row[], rounds: [Round[], Round[]]): string {
  const lines: string[] = [];
  const deciding = rows.filter((r) => r.decides);
  for (const verdict of ["slower", "faster", "unclear"] as const) {
    const list = deciding.filter((r) => r.verdict === verdict);
    if (list.length)
      lines.push(
        `B is ${verdict === "unclear" ? "neither clearly the same nor different" : verdict} in: ${list.map((r) => `${r.scenario} ${r.metric} ${change(r)}`).join("; ")}`,
      );
  }
  if (!lines.length) lines.push("B is as fast as A.");
  const cells = deciding.map((r) => [
    r.scenario,
    r.metric + (r.unit === "ms" ? "" : ` (${r.unit})`),
    number(r.a),
    number(r.b),
    change(r),
    MARK[r.verdict],
  ]);
  const table = [["scenario", "metric", "A", "B", "change", ""], ...cells];
  const widths =
    table[0]?.map((_, i) => Math.max(...table.map((row) => row[i]?.length ?? 0))) ?? [];
  lines.push("");
  for (const row of table)
    lines.push(
      row
        .map((cell, i) =>
          i < 2 || i > 4 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    );
  for (const scenario of new Set(rows.map((r) => r.scenario))) {
    const changed = rows.some((r) => r.scenario === scenario && notable(r));
    const details = changed ? where(scenario, rows, rounds) : [];
    if (details.length) lines.push("", `${scenario}:`, ...details.map((line) => `  ${line}`));
  }
  return lines.join("\n");
}
