/**
 * Performance budgets: sizes and counts that don't depend on time, checked against the
 * budgets in perf-budgets.json (CI's `budgets` job, docs/development.md#performance-budgets).
 *
 *   pnpm --filter @openwebmap/web build && node scripts/ci/perf-budgets.ts
 *
 *   --dist <dir>         the web app's build (default apps/web/dist)
 *   --apk-bytes <n>      the Android debug APK's size (CI's android job measures it)
 *   --baseline <file>    main's metrics (an --out of main's run): the change against main
 *   --out <file>         write the metrics, as a baseline for others
 *   --all                every budget must be measured (CI)
 *   --without <metric>   leave this budget out (CI: the APK's, when the android job skipped)
 *   --without-web-build  skip bundle sizes only, still measure the map style
 *
 * Fails (exit 1) when a metric is over its budget plus the tolerance, or has no budget.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

export type Unit = "bytes" | "count";

export interface Budget {
  budget: number;
  unit: Unit;
  /** What is measured, for the table. */
  what: string;
  /** Overrides the file's tolerance: how far over its budget a metric may go (0.02 = 2 %). */
  tolerance?: number;
}

export interface Budgets {
  tolerance: number;
  metrics: Record<string, Budget>;
}

export type Metrics = Record<string, number>;

export interface Row {
  name: string;
  what: string;
  unit: Unit;
  value: number | undefined;
  budget: number | undefined;
  /** The most the value may be: the budget plus its tolerance. */
  limit: number | undefined;
  main: number | undefined;
  status: "ok" | "over" | "no budget" | "not measured";
}

export const BUDGETS_FILE = "scripts/ci/perf-budgets.json";

/** A budget well above its value guards little: this far below, the table suggests lowering it. */
const SLACK = 0.1;

export function evaluate(budgets: Budgets, metrics: Metrics, main: Metrics = {}): Row[] {
  const names = [...new Set([...Object.keys(budgets.metrics), ...Object.keys(metrics)])];
  return names.map((name) => {
    const b = budgets.metrics[name];
    const value = metrics[name];
    const limit = b && Math.floor(b.budget * (1 + (b.tolerance ?? budgets.tolerance)));
    return {
      name,
      what: b?.what ?? "",
      unit: b?.unit ?? "count",
      value,
      budget: b?.budget,
      limit,
      main: main[name],
      status: !b
        ? "no budget"
        : value === undefined
          ? "not measured"
          : value > (limit as number)
            ? "over"
            : "ok",
    };
  });
}

export function format(value: number | undefined, unit: Unit): string {
  if (value === undefined) return "–";
  if (unit === "count") return String(value);
  // kB up to 10 MB: the web app's totals change by a kilobyte or two
  return value >= 1e7 ? `${(value / 1e6).toFixed(2)} MB` : `${(value / 1e3).toFixed(1)} kB`;
}

export function change(row: Row): string {
  if (row.value === undefined || row.main === undefined) return "–";
  const d = row.value - row.main;
  if (d === 0) return "±0";
  const abs = row.unit === "count" ? String(Math.abs(d)) : format(Math.abs(d), row.unit);
  // (not when it rounds to 0.0 %)
  const percent = row.main ? ((Math.abs(d) / row.main) * 100).toFixed(1) : "0.0";
  const pct = percent === "0.0" ? "" : ` (${d > 0 ? "+" : "−"}${percent} %)`;
  return `${d > 0 ? "+" : "−"}${abs}${pct}`;
}

function note(row: Row): string {
  switch (row.status) {
    case "over":
      return "OVER BUDGET";
    case "no budget":
      return `no budget: add it to ${BUDGETS_FILE}`;
    case "not measured":
      return "not measured";
    default:
      return row.value !== undefined &&
        row.budget !== undefined &&
        row.value < row.budget * (1 - SLACK)
        ? `ok, ${Math.round((1 - row.value / row.budget) * 100)} % below: lower the budget?`
        : "ok";
  }
}

/** The failures, one message each, for the log and GitHub's annotations. */
export function failures(rows: Row[], requireAll: boolean): string[] {
  return rows.flatMap((r) => {
    if (r.status === "over")
      return [
        `${r.name} is ${format(r.value, r.unit)}, over its budget of ${format(r.budget, r.unit)}` +
          ` (the most with the tolerance: ${format(r.limit, r.unit)}; main: ${format(r.main, r.unit)}).` +
          ` Make it smaller, or raise the budget in ${BUDGETS_FILE} and give the reason in the PR.`,
      ];
    if (r.status === "no budget")
      return [`${r.name} (${format(r.value, r.unit)}) has no budget in ${BUDGETS_FILE}.`];
    if (r.status === "not measured" && requireAll) return [`${r.name} wasn't measured.`];
    return [];
  });
}

export function textTable(rows: Row[]): string {
  const cells = [
    ["metric", "value", "budget", "vs main", ""],
    ...rows.map((r) => [
      r.name,
      format(r.value, r.unit),
      format(r.budget, r.unit),
      change(r),
      note(r),
    ]),
  ];
  const widths = [0, 1, 2, 3].map((i) => Math.max(...cells.map((c) => (c[i] ?? "").length)));
  return cells
    .map((c) =>
      c
        .map((cell, i) =>
          i === 0 || i === 4 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export function markdownTable(rows: Row[]): string {
  const icon = (r: Row) => (r.status === "ok" ? "✅" : r.status === "not measured" ? "➖" : "❌");
  return [
    "| | metric | value | budget | vs main | what |",
    "|---|---|--:|--:|--:|---|",
    ...rows.map(
      (r) =>
        `| ${icon(r)} | \`${r.name}\` | ${format(r.value, r.unit)} | ${format(r.budget, r.unit)} | ${change(r)} | ${r.what}${r.status === "ok" ? "" : ` (${note(r)})`} |`,
    ),
  ].join("\n");
}

export function withoutWebBuild(budgets: Budgets): Budgets {
  return {
    ...budgets,
    metrics: Object.fromEntries(
      Object.entries(budgets.metrics).filter(([name]) => !name.startsWith("web.")),
    ),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      dist: { type: "string", default: "apps/web/dist" },
      "apk-bytes": { type: "string" },
      baseline: { type: "string" },
      out: { type: "string" },
      all: { type: "boolean", default: false },
      without: { type: "string" },
      "without-web-build": { type: "boolean" },
    },
  });
  let budgets = JSON.parse(readFileSync(BUDGETS_FILE, "utf8")) as Budgets;
  if (values.without) delete budgets.metrics[values.without];
  // imported here: the tests of this file don't need the web app's style
  const { styleMetrics, webMetrics } = await import("../../apps/web/scripts/size-metrics.ts");
  const metrics: Metrics = styleMetrics();
  if (values["without-web-build"]) {
    budgets = withoutWebBuild(budgets);
  } else {
    if (!existsSync(`${values.dist}/index.html`))
      throw new Error(
        `no web build in ${values.dist} (in CI: did the check job fail?). Locally: pnpm --filter @openwebmap/web build`,
      );
    Object.assign(metrics, webMetrics(values.dist));
  }
  const apk = values["apk-bytes"];
  // empty when the android job failed: --all then reports it below the table
  if (apk) {
    if (!/^\d+$/.test(apk))
      throw new Error(`no APK size ("${apk}"): in CI, did the android job fail before its APK?`);
    metrics["android.apk.debug"] = Number(apk);
  }
  const main =
    values.baseline && existsSync(values.baseline)
      ? (JSON.parse(readFileSync(values.baseline, "utf8")) as Metrics)
      : undefined;
  if (values.out) writeFileSync(values.out, `${JSON.stringify(metrics, null, 2)}\n`);

  const rows = evaluate(budgets, metrics, main);
  console.log(textTable(rows));
  if (!main) console.log("\n(no metrics of main to compare with)");
  const failed = failures(rows, values.all);
  if (failed.length) console.log("");
  for (const message of failed)
    console.log(process.env.GITHUB_ACTIONS ? `::error::${message}` : message);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Performance budgets\n\n${markdownTable(rows)}\n\n` +
        (main ? "" : "No metrics of main to compare with.\n\n") +
        (failed.length
          ? `${failed.map((m) => `- ${m}`).join("\n")}\n`
          : `Budgets: \`${BUDGETS_FILE}\` (docs/development.md#performance-budgets).\n`),
    );
  if (failed.length) process.exitCode = 1;
}

if (import.meta.main)
  await main().catch((e: Error) => {
    console.log(process.env.GITHUB_ACTIONS ? `::error::${e.message}` : e.message);
    process.exitCode = 1;
  });
