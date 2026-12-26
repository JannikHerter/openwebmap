import type { Cause } from "./causes.ts";
import type { Comparison, Score } from "./score.ts";

export interface Report {
  /** When the checks were asked, the first and the last. */
  from: string;
  to: string;
  scores: Array<Score & { country: string; kind: string; source: string; engine: string }>;
  causes: Record<string, Cause[]>;
  compared?: { old: string; new: string; mayReplace: string };
  comparison: Comparison[];
}

const KINDS: Record<string, string> = {
  "drive-time": "Driving time",
  departure: "Departures",
  route: "Routes",
  search: "Search",
  closure: "Closures",
};

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const number = (n: number) => n.toLocaleString("en-GB");
const isNumber = (x: number | null) => x !== null && Number.isFinite(x);
const pct = (x: number) => (isNumber(x) ? `${(100 * x).toFixed(0)} %` : "–");
const bias = (x: number) => {
  if (!isNumber(x)) return "–";
  const n = Math.round(100 * x);
  return n === 0 ? "none" : `${Math.abs(n)} % too ${n > 0 ? "long" : "short"}`;
};

/** Right, not decidable and wrong as one bar; the numbers stand beside it. */
function bar(s: Score): string {
  const part = (name: string, n: number) =>
    n
      ? `<i class="${name}" style="flex:${n}" title="${number(n)} of ${number(s.checks)} ${name}"></i>`
      : "";
  return `<div class="bar">${part("right", s.ok)}${part("undecided", s.unclear)}${part("wrong", s.off)}</div>`;
}

/** The scoreboard: one page without scripts or requests, from a report. */
export function page(r: Report): string {
  const checks = r.scores.reduce((n, s) => n + s.checks, 0);
  const rows = r.scores
    .toSorted((a, b) => b.off / b.checks - a.off / a.checks)
    .map(
      (
        s,
      ) => `<tr><th>${esc(s.country)} · ${esc(KINDS[s.kind] ?? s.kind)}<small>${esc(s.engine)}, judged by ${esc(s.source)}${s.timedOut ? `, ${number(s.timedOut)} times too slow` : ""}</small></th>
<td class="wide">${bar(s)}</td><td>${number(s.ok)}</td><td>${number(s.unclear)}</td><td>${number(s.off)}</td>
<td>${bias(s.bias)}</td><td>${pct(s.typical)}</td></tr>`,
    );
  const causes = Object.entries(r.causes).flatMap(([engine, list]) =>
    list.map(
      (c) => `<tr><th>${Object.entries(c.where)
        .map(([k, v]) => `${esc(k)} ${esc(v)}`)
        .join(", ")}<small>${esc(engine)}</small></th>
<td>${number(c.off)} of ${number(c.checks)}</td><td>${number(c.newlyOff)}</td><td>${bias(c.bias)}</td><td>${pct(c.explains)}</td></tr>`,
    ),
  );
  const compared = r.comparison.map(
    (c) => `<tr><th>${esc(c.group)}</th><td>${number(c.checks)}</td>
<td>${pct(c.old.typical)} → ${pct(c.new.typical)}</td><td>${number(c.old.off)} → ${number(c.new.off)}</td><td>${esc(c.result)}</td></tr>`,
  );
  const table = (head: string[], body: string[]) =>
    `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body.join("\n")}</tbody></table></div>`;
  const day = (iso: string) => esc(iso.slice(0, 16).replace("T", " "));
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>How right is OpenWebMap?</title>
<style>
:root{color-scheme:light dark;--page:#fff;--ink:#191919;--soft:#666;--line:#e4e4e4;--right:#0aac23;--undecided:#b4b4b4;--wrong:#dc3c3d}
@media(prefers-color-scheme:dark){:root{--page:#191919;--ink:#efefef;--soft:#9c9c9c;--line:#333;--undecided:#666}}
body{margin:0 auto;padding:24px 16px;max-width:920px;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
h1{font-size:24px;margin:0}h2{font-size:17px;margin:36px 0 4px}p{margin:4px 0 12px;color:var(--soft)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:8px 0;padding-inline-end:12px;border-bottom:1px solid var(--line);text-align:end;white-space:nowrap}
th:first-child{text-align:start;font-weight:500;white-space:normal}thead th{color:var(--soft);font-size:13px;font-weight:400}
small{display:block;color:var(--soft);font-weight:400}.wide{min-width:120px;width:30%}thead th{white-space:normal}
.bar{display:flex;gap:2px;height:12px}.bar i{min-width:2px;border-radius:2px}
.right{background:var(--right)}.undecided{background:var(--undecided)}.wrong{background:var(--wrong)}
.key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-inline:12px 5px}.key i:first-child{margin-inline-start:0}
</style>
<h1>How right is OpenWebMap?</h1>
<p>${number(checks)} answers compared with what was measured, ${day(r.from)} to ${day(r.to)} UTC. Most mistakes first.</p>
<p class="key"><i class="right"></i>right<i class="undecided"></i>can't be decided<i class="wrong"></i>wrong</p>
${table(["", "", "Right", "Can't decide", "Wrong", "Off in the median", "Typical miss"], rows)}
${causes.length ? `<h2>Why</h2><p>What the wrong answers have in common, the largest cause first.</p>${table(["Where", "Wrong", "Not counted above", "Off in the median", "Share of all the error"], causes)}` : ""}
${r.compared ? `<h2>May “${esc(r.compared.new)}” replace “${esc(r.compared.old)}”? ${esc(r.compared.mayReplace)}</h2><p>Only if every line says same or better. “Not decided” means that more places have to be asked.</p>${table(["Group", "Checks", "Typical miss", "Wrong", "Result"], compared)}` : ""}
</html>
`;
}
