import { type Feed, feedOf } from "../feeds.ts";
import { readCapped } from "../proxy.ts";
import { ANM, parseAnm } from "./anm.ts";
import type { MapFeed } from "./map.ts";
import type { Warned } from "./meteoalarm.ts";
import {
  AEMET,
  aemetPublication,
  FMI,
  parseAemet,
  parseFmi,
  type Snapshot,
} from "./national-cap.ts";

const providers = { es: "aemet", fi: "fmi", ro: "anm" } as const;
type Country = keyof typeof providers;
interface State {
  feed: Feed;
  snapshot?: Snapshot;
  checked?: number;
  busy?: boolean;
  modified?: string;
}

/** Complete publications, swapped only after the whole response has been validated.
 * Spain and Finland replace MeteoAlarm. Romania adds short-lived local nowcasts. */
export class NationalWarnings {
  private readonly states = new Map<Country, State>();
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  constructor(countries: readonly string[], userAgent: string, fetchImpl: typeof fetch = fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.serve(countries);
  }

  serve(countries: readonly string[]) {
    for (const country of Object.keys(providers) as Country[]) {
      if (!countries.includes(country)) this.states.delete(country);
      else if (!this.states.has(country))
        this.states.set(country, { feed: feedOf(`warnings-${providers[country]}`) });
    }
  }

  feeds() {
    return [...this.states.values()].map((s) => s.feed);
  }

  *warnings(now: number): Generator<Warned> {
    for (const state of this.states.values())
      for (const w of state.snapshot?.warnings ?? []) if (w.expires && w.expires > now) yield w;
  }

  mapFeeds(now: number): MapFeed[] {
    return [...this.states].map(([country, s]) => ({
      source: providers[country],
      country,
      checked: s.checked,
      missing: s.snapshot?.missing.some((end) => end > now) ?? false,
    }));
  }

  private async get(url: string, limit: number, modified?: string) {
    const res = await this.fetchImpl(url, {
      headers: {
        "user-agent": this.userAgent,
        ...(modified ? { "if-modified-since": modified } : {}),
      },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
    if (modified && res.status === 304) return;
    if (res.status !== 200) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const body = await readCapped(res, limit);
    if (!body) throw new Error("warning feed too large");
    return { body, modified: res.headers.get("last-modified") ?? "" };
  }

  private async refresh(country: Country, state: State, now: number) {
    const url = country === "es" ? AEMET : country === "fi" ? FMI : ANM;
    const result = await this.get(url, country === "fi" ? 16_000_000 : 4_000_000, state.modified);
    let next = state.snapshot;
    if (result) {
      const xml = result.body.toString("utf8");
      if (country === "fi") next = parseFmi(xml, now);
      else if (country === "ro") next = parseAnm(xml, now);
      else {
        const archive = aemetPublication(xml, now);
        if (archive.published !== next?.published) {
          const data = await this.get(archive.url, 4_000_000);
          if (!data) throw new Error("missing AEMET archive");
          next = parseAemet(data.body, archive.published, now);
        }
      }
    }
    const age = country === "ro" ? 600_000 : 86400_000;
    if (!next || next.published < (state.snapshot?.published ?? 0) || now - next.published >= age)
      throw new Error("stale warning publication");
    state.snapshot = next;
    if (result) state.modified = result.modified;
    state.checked = now;
    state.feed.ok(next.warnings.filter((w) => (w.expires ?? 0) > now).length, {
      at: now,
      dataAt: next.published,
    });
  }

  async poll(now = Date.now(), log: (line: string) => void = () => {}) {
    await Promise.all(
      [...this.states].map(async ([country, state]) => {
        if (state.busy) return;
        state.busy = true;
        try {
          await state.feed.watch(() => this.refresh(country, state, now));
        } catch (err) {
          log(`${country} warnings failed: ${String(err)}`);
        } finally {
          state.busy = false;
        }
      }),
    );
  }

  start() {
    const poll = () => void this.poll(Date.now(), console.warn);
    poll();
    setInterval(poll, 300_000).unref();
  }
}
