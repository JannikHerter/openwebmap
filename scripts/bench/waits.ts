// What people wait for, answer by answer: letters typed, addresses, routes, trips, departures,
// weather, charging, traffic, map tiles. The same questions go to one or more targets in turns, one
// at a time (docs/development.md#what-do-users-wait-for).
//
//   node scripts/bench/waits.ts --to live=https://openwebmap.org --out data/bench/waits.json
//   node scripts/bench/waits.ts --region seven --only search,route \
//       --to old=search=http://localhost:23601,route=http://localhost:23701 \
//       --to new=search=http://localhost:23604,route=http://localhost:23704
//   node scripts/bench/waits.ts --compare before.json --compare after.json
//
// A target is a gateway's address, or addresses of the services themselves (the gateway's prefix
// /api/<service> is left out for them). --region seven: only questions in the countries of a
// small setup (de nl be lu at ch li). --only: services, or a kind as the table names it, also several
// times. --fastest: a question's time is its fastest round instead of the middle one, for a busy
// machine (with --rounds 8 or more). --rounds 3, --pause ms between two requests (openwebmap.org
// and any other machine: 300, else 0). They aren't asked between 05:30 and 08:30, when the timetables arrive.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { percentile } from "../../apps/geocoder/eval/common.ts";
import { type Question, questions, SERVICES, type Service, travelDay } from "./waits-questions.ts";

export type Target = { name: string; base: Partial<Record<Service, string>>; gateway: boolean };

export interface Answer {
  id: string;
  kind: string;
  /** per target: ms of every round, null where it failed or wasn't asked */
  ms: Record<string, Array<number | null>>;
  /** per target: how often it wasn't a 2xx */
  failed: Record<string, number>;
  /** per target: how many of those were 429, too many requests from this address */
  refused?: Record<string, number>;
}

export function target(text: string): Target {
  const eq = text.indexOf("=");
  const name = text.slice(0, eq);
  const rest = text.slice(eq + 1);
  if (eq < 1 || !rest) throw new Error(`--to ${text}: <name>=<address>`);
  const trim = (url: string) => url.replace(/\/$/, "");
  if (/^https?:/.test(rest))
    return {
      name,
      gateway: true,
      base: Object.fromEntries(SERVICES.map((s) => [s, trim(rest)])),
    };
  const base: Target["base"] = {};
  for (const part of rest.split(",")) {
    const [service = "", url = ""] = part.split(/=(.*)/s);
    if (!SERVICES.includes(service as Service) || !url)
      throw new Error(`--to ${text}: ${service} isn't one of ${SERVICES.join(", ")}`);
    base[service as Service] = trim(url);
  }
  return { name, base, gateway: false };
}

/** Where a question goes: the gateway's path, or the service's own. */
export function address(t: Target, q: Question): string | undefined {
  const base = t.base[q.service];
  if (!base) return undefined;
  if (t.gateway) return base + q.path;
  // (the transit service has the paths behind /api/transit under /api)
  return (
    base +
    q.path.replace("/api/transit/", "/api/").replace(/^\/api\/(search|route|places|traffic)\//, "/")
  );
}

const middle = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? (s[h] as number) : ((s[h - 1] as number) + (s[h] as number)) / 2;
};

/**
 * A question's time for a target: the middle of its rounds without the first one. Per kind the
 * middle and the 95th percentile over the questions (the slowest, with fewer than 20), the middle of
 * the first rounds, and against the first target the middle of the questions' differences.
 * `fastest`: a question's time is its fastest round, which other work on the machine changes least.
 */
export function table(answers: Answer[], fastest = false): string {
  const names = [...new Set(answers.flatMap((a) => Object.keys(a.ms)))];
  // a failure can be quick: it is counted, not timed
  const good = (ms: Array<number | null> = []) => ms.filter((x) => x !== null);
  const later = (a: Answer, n: string) => good(a.ms[n]?.slice(1));
  const again = (a: Answer, n: string) => {
    const all = good(a.ms[n]);
    if (fastest) return Math.min(...all);
    return middle(later(a, n).length ? later(a, n) : all);
  };
  const f = (ms: number) => (ms < 10 ? ms.toFixed(1) : ms.toFixed(0));
  const rows = [
    `| kind | n | ${names.map((n) => `${n}: middle / 95 % (first) | `).join("")}${names
      .slice(1)
      .map((n) => `${n} − ${names[0]} | scatter | `)
      .join("")}failed |`,
    `|${" --- |".repeat(3 + names.length + 2 * (names.length - 1))}`,
  ];
  for (const kind of new Set(answers.map((a) => a.kind))) {
    const asked = answers.filter((a) => a.kind === kind);
    const all = asked.filter((a) => names.every((n) => good(a.ms[n]).length));
    const failed = names.map((n) => {
      const count = (by: Answer["failed"] = {}) => by[n] ?? 0;
      const refused = asked.reduce((s, a) => s + count(a.refused), 0);
      const all = asked.reduce((s, a) => s + count(a.failed), 0);
      return refused ? `${all} (${refused} refused)` : `${all}`;
    });
    if (!all.length) {
      rows.push(`| ${kind} | 0 |${" – |".repeat(3 * names.length - 2)} ${failed.join(" / ")} |`);
      continue;
    }
    const cells = names.map((n) => {
      const ms = all.map((a) => again(a, n));
      const firsts = good(all.map((a) => a.ms[n]?.[0] ?? null));
      ms.sort((x, y) => x - y);
      return `${f(middle(ms))} / ${f(ms.length < 20 ? (ms.at(-1) as number) : percentile(ms, 95))} (${firsts.length ? f(middle(firsts)) : "–"})`;
    });
    // how far the later rounds of one question are apart: a difference below it says nothing
    const scatter = (...ns: string[]) => {
      const apart = ns.map((n) =>
        all
          .map((a) => later(a, n))
          .filter((ms) => ms.length > 1)
          .map((ms) => Math.max(...ms) - Math.min(...ms)),
      );
      return apart.every((xs) => xs.length) ? f(Math.max(...apart.map(middle))) : "–";
    };
    const diff = names.slice(1).flatMap((n) => {
      const d = middle(all.map((a) => again(a, n) - again(a, names[0] as string)));
      return [`${d >= 0 ? "+" : "−"}${f(Math.abs(d))}`, scatter(n, names[0] as string)];
    });
    rows.push(`| ${[kind, all.length, ...cells, ...diff, failed.join(" / ")].join(" | ")} |`);
  }
  return rows.join("\n");
}

/** Two result files side by side: each one's only target gets the file's label. */
export function merge(files: Array<{ label: string; answers: Answer[] }>): Answer[] {
  const out = new Map<string, Answer>();
  for (const { label, answers } of files)
    for (const a of answers) {
      const o = out.get(a.id) ?? { id: a.id, kind: a.kind, ms: {}, failed: {} };
      const names = Object.keys(a.ms);
      for (const n of names) {
        const as = names.length > 1 ? `${label} ${n}` : label;
        o.ms[as] = a.ms[n] ?? [];
        o.failed[as] = a.failed[n] ?? 0;
        if (a.refused?.[n]) o.refused = { ...o.refused, [as]: a.refused[n] };
      }
      out.set(a.id, o);
    }
  return [...out.values()].filter((a) => Object.keys(a.ms).length > 1);
}

/** Minutes after midnight in Berlin: the import of the timetables loads the server. */
export function importing(now: Date): boolean {
  const [h = 0, m = 0] = now
    .toLocaleTimeString("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" })
    .split(":")
    .map(Number);
  const min = h * 60 + m;
  return min >= 5 * 60 + 30 && min < 8 * 60 + 30;
}

/** Whether real users are on the other end: every address that isn't on this machine. */
export function isLive(t: Target): boolean {
  return Object.values(t.base).some(
    (u) => !["localhost", "127.0.0.1", "[::1]"].includes(new URL(u).hostname),
  );
}

async function ask(
  t: Target,
  q: Question,
): Promise<{ ms: number; status: number; json?: unknown }> {
  const url = address(t, q) as string;
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(60_000),
      // (a POST would go on as a GET)
      redirect: "error",
      headers: {
        "user-agent": "openwebmap-waits",
        ...(q.headers ?? {}),
        ...(q.body ? { "content-type": "application/json" } : {}),
      },
      ...(q.body ? { method: "POST", body: JSON.stringify(q.body) } : {}),
    });
    const text = await res.text();
    const ms = performance.now() - t0;
    return { ms, status: res.status, ...(q.next && res.ok ? { json: JSON.parse(text) } : {}) };
  } catch {
    return { ms: performance.now() - t0, status: 0 };
  }
}

async function main() {
  const { values: opts } = parseArgs({
    options: {
      to: { type: "string", multiple: true, default: [] },
      only: { type: "string", multiple: true },
      region: { type: "string", default: "europe" },
      rounds: { type: "string", default: "3" },
      pause: { type: "string" },
      out: { type: "string" },
      compare: { type: "string", multiple: true, default: [] },
      fastest: { type: "boolean", default: false },
    },
  });
  if (opts.compare.length) {
    const files = opts.compare.map((f) => {
      const file = JSON.parse(readFileSync(f, "utf8")) as { at: string; answers: Answer[] };
      return { label: basename(f, ".json"), answers: file.answers };
    });
    if (new Set(files.map((f) => f.label)).size < files.length)
      throw new Error("--compare: two files of the same name, their columns would be too");
    console.log(table(merge(files), opts.fastest));
    return;
  }
  const targets = opts.to.map(target);
  if (!targets.length) throw new Error("--to <name>=<address> is missing");
  const live = targets.some(isLive);
  if (live && importing(new Date()))
    throw new Error("the live site gets its timetables between 05:30 and 08:30: ask later");
  const pause = Number(opts.pause ?? (live ? 300 : 0));
  // services ("search,route") or one kind ("car, over 900 km": kinds have commas)
  const only = opts.only?.flatMap((o) => {
    const parts = o.split(",");
    return parts.every((x) => SERVICES.includes(x as Service)) ? parts : [o];
  });
  const set = questions(opts.region === "seven", travelDay(new Date())).filter(
    (q) =>
      (!only || only.includes(q.service) || only.includes(q.kind)) &&
      targets.every((t) => address(t, q)),
  );
  if (!set.length) throw new Error(`--only ${opts.only}: no such service or kind of question`);
  const answers = new Map<string, Answer>();
  const rounds = Number(opts.rounds);
  const t0 = performance.now();
  let closed = false;
  for (let r = 0; r < rounds && !closed; r++) {
    process.stderr.write(`round ${r + 1} of ${rounds}: ${set.length} questions\n`);
    for (const [i, q] of set.entries()) {
      closed = live && importing(new Date());
      if (closed) break;
      const turn = (i + r) % 2 ? [...targets].reverse() : targets;
      for (const t of turn) {
        let now: Question | undefined = q;
        // a question that leads to another one ("Later" needs the plan's cursor)
        while (now) {
          const { ms, status, json } = await ask(t, now);
          const ok = status >= 200 && status < 300;
          const a: Answer = answers.get(now.id) ?? {
            id: now.id,
            kind: now.kind,
            ms: {},
            failed: {},
          };
          const rows = a.ms[t.name] ?? [];
          a.ms[t.name] = rows;
          rows[r] = ok ? ms : null;
          if (!ok) a.failed[t.name] = (a.failed[t.name] ?? 0) + 1;
          if (status === 429)
            a.refused = { ...a.refused, [t.name]: (a.refused?.[t.name] ?? 0) + 1 };
          answers.set(now.id, a);
          // plans are what the gateway limits (one every two seconds)
          const wait = live && now.service === "transit" ? Math.max(pause, 2000 - ms) : pause;
          if (wait) await new Promise((done) => setTimeout(done, wait));
          now = json === undefined ? undefined : now.next?.(json);
        }
      }
    }
  }
  const all = [...answers.values()];
  // rounds a question wasn't asked in ("Later" after a failed plan)
  for (const a of all)
    for (const ms of Object.values(a.ms)) for (let r = 0; r < ms.length; r++) ms[r] ??= null;
  if (closed)
    console.log("Stopped at 05:30, when the timetables arrive: the last round is short.\n");
  console.log(table(all, opts.fastest));
  console.log(
    `\n${set.length} questions, ${rounds} rounds, ${((performance.now() - t0) / 1000).toFixed(0)} s`,
  );
  for (const a of all)
    for (const [n, k] of Object.entries(a.failed))
      if (k) console.log(`failed ${k}x at ${n}: ${a.id}`);
  if (all.some((a) => a.refused))
    console.log(
      "Refused (429): the script asked for more than one client may. Set a longer --pause.",
    );
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, `${JSON.stringify({ at: new Date().toISOString(), answers: all })}\n`);
  }
}

if (import.meta.main) await main();
