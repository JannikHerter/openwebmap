import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { feedMessageProblem } from "../src/gtfs-rt.ts";
import {
  copiesDir,
  plausible,
  prepareRt,
  type RtAnswer,
  type RtFeed,
  RtRelay,
  readCopy,
} from "../src/realtime.ts";
import type { RtIndex } from "../src/rt-calls.ts";
import { notices } from "../src/rt-notices.ts";
import { createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla } from "./fakes.ts";

// real feeds, trimmed to the header and two entities; and OpenOV's answer to too many requests
const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures/gtfs-rt", name)));
const TRIPS = fixture("openov-tripupdates.pb");
const ALERTS = fixture("openov-alerts.pb");
const TOO_MANY = fixture("openov-429.html");

const FEEDS: RtFeed[] = [
  { id: "nl-1", url: "https://gtfs.openov.nl/gtfs-rt/tripUpdates.pb" },
  { id: "nl-2", url: "https://gtfs.openov.nl/gtfs-rt/trainUpdates.pb" },
  { id: "nl-3", url: "https://gtfs.openov.nl/gtfs-rt/alerts.pb" },
  { id: "de-1", url: "https://stc.traines.eu/mirror/german-delfi-gtfs-rt/latest.gtfs-sa.pbf" },
];

const bytesOf = async (a: RtAnswer) => a.status === 200 && new Response(readCopy(a.file)).bytes();

interface Call {
  url: string;
  at: number;
  headers: Record<string, string>;
}

function setup(extra: Partial<ConstructorParameters<typeof RtRelay>[0]> = {}) {
  let now = Date.UTC(2026, 11, 4, 8, 0, 0);
  const clock = { now: () => now, advance: (s: number) => (now += s * 1000) };
  const calls: Call[] = [];
  // per URL the answers to come (the last one repeats)
  const answers = new Map<string, Array<() => Response>>();
  const ok = (body: Uint8Array, etag?: string) => () =>
    new Response(body.slice(), { headers: etag ? { etag } : {} });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const at = (extra.now ?? clock.now)();
    calls.push({ url, at, headers: (init?.headers ?? {}) as Record<string, string> });
    const queue = answers.get(url);
    const next = queue && (queue.length > 1 ? queue.shift() : queue[0]);
    return next ? next() : ok(url.includes("alerts") ? ALERTS : TRIPS)();
  }) as typeof globalThis.fetch;
  const logs: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "gtfs-rt-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const relay = new RtRelay({
    dir,
    feeds: FEEDS,
    userAgent: "OpenWebMap-test",
    fetch,
    now: clock.now,
    log: (m) => logs.push(m),
    hostGaps: { "gtfs.openov.nl": 30 },
    ...extra,
  });
  const tooMany = () => new Response(TOO_MANY.slice(), { status: 429 });
  return { clock, calls, answers, relay, logs, ok, tooMany, dir };
}

/** Polls every second for `s` seconds, like start() does. */
async function run(t: ReturnType<typeof setup>, s: number) {
  for (let i = 0; i < s; i++) {
    await t.relay.pollDue();
    t.clock.advance(1);
  }
}

/** One field of a protobuf message: a number, text or messages. */
function pb(num: number, value: number | bigint | string | Uint8Array[]): Uint8Array {
  const varint = (n: bigint) => {
    const out: number[] = [];
    for (let v = BigInt.asUintN(64, n); ; v >>= 7n) {
      if (v < 128n) return Buffer.from([...out, Number(v)]);
      out.push(Number(v & 127n) | 128);
    }
  };
  if (typeof value !== "string" && !Array.isArray(value))
    return Buffer.concat([varint(BigInt(num * 8)), varint(BigInt(value))]);
  const body = typeof value === "string" ? Buffer.from(value) : Buffer.concat(value);
  return Buffer.concat([varint(BigInt(num * 8 + 2)), varint(BigInt(body.length)), body]);
}
const feedAt = (iso: string, ...entities: Uint8Array[]) =>
  Buffer.concat([pb(1, [pb(1, "2.0"), pb(3, Date.parse(iso) / 1000)]), ...entities]);
/** A trip whose departure from its first stop has this delay (s). */
const delayed = (trip: string, delay: number, more: Uint8Array[] = []) =>
  pb(2, [
    pb(1, trip),
    pb(3, [pb(1, [pb(1, trip), ...more]), pb(2, [pb(1, 1), pb(3, [pb(1, delay)])])]),
  ]);
const DATE = [pb(3, "20261225")];

describe("plausible", () => {
  const left = (iso: string, ...entities: Uint8Array[]) => {
    const feed = feedAt(iso, ...entities);
    const out = plausible(feed, Date.parse(iso));
    expect(feedMessageProblem(out)).toEqual({ timestamp: Date.parse(iso) / 1000 });
    return entities.map((e) => Buffer.from(out).includes(e));
  };

  it("leaves a feed that is all right as it is", () => {
    for (const feed of [TRIPS, ALERTS]) expect(plausible(feed, Date.UTC(2026, 11, 4))).toBe(feed);
  });

  it("keeps only route and stop notices from a mixed feed when forecasts are unreliable", () => {
    const at = "2026-12-25T10:00:00Z";
    const notice = (id: string, target: Uint8Array) => pb(2, [pb(1, id), pb(5, [pb(5, [target])])]);
    const route = notice("r", pb(2, "line"));
    const stop = notice("s", pb(5, "stop"));
    const raw = feedAt(
      at,
      route,
      delayed("bus", 60, DATE),
      pb(2, [pb(1, "v"), pb(4, [pb(1, [pb(1, "bus")])])]),
      notice("t", pb(4, [pb(1, "bus")])),
      notice("a", pb(1, "agency")),
      stop,
    );
    expect(plausible(raw, Date.parse(at), "alerts")).toEqual(feedAt(at, route, stop));
  });

  it("leaves trips without a date to MOTIS, at night too", () => {
    const vehicle = pb(2, [pb(1, "v"), pb(4, [pb(1, [pb(1, "bus")]), pb(4, 7)])]);
    const all = [
      delayed("a", 60),
      delayed("b", 60, DATE),
      vehicle,
      delayed("empty", 0, [pb(3, "")]),
    ];
    expect(left("2026-12-26T00:30:00Z", ...all)).toEqual([true, true, true, true]);
  });

  it("leaves out trips hours before their time, or a day late", () => {
    const delays = [-14_879, -3600, 0, 43_200, 43_201, 86_218, -86_300];
    expect(
      left("2026-12-26T12:00:00Z", ...delays.map((s, i) => delayed(`t${i}`, s, DATE))),
    ).toEqual([false, true, true, true, false, false, false]);
    const arrival = (delay: number, more: Uint8Array[] = []) =>
      pb(2, [pb(1, "x"), pb(3, [pb(1, [pb(1, "x"), ...more]), pb(2, [pb(2, [pb(1, delay)])])])]);
    // (a cancelled trip stays cancelled)
    expect(
      left("2026-12-26T12:00:00Z", arrival(60), arrival(-7200), arrival(-7200, [pb(4, 3)])),
    ).toEqual([true, false, true]);
  });

  it("reads a delay in any encoding a decoder takes", () => {
    const trip = (varint: number[]) => {
      const event = [Uint8Array.of(0x08, ...varint)];
      return pb(2, [pb(1, "x"), pb(3, [pb(1, [pb(1, "x")]), pb(2, [pb(3, event)])])]);
    };
    const minute = trip([0xbc, 0x80, 0x00]); // 60, padded
    const early = trip([0xc4, 0xff, 0xff, 0xff, 0x0f]); // -60 in 5 bytes
    const more = trip([0xbc, 0x80, 0x80, 0x80, 0x10]); // 60 + 2^32: the low 32 bits count
    const tooEarly = trip([0xe0, 0xab, 0xff, 0xff, 0x0f]); // -10,784 in 5 bytes
    expect(left("2026-12-26T12:00:00Z", minute, early, more, tooEarly)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});

describe("feedMessageProblem", () => {
  it("accepts real feeds and reads their header timestamp", () => {
    for (const feed of [TRIPS, ALERTS]) {
      const { problem, timestamp } = feedMessageProblem(feed);
      expect(problem).toBeUndefined();
      expect(timestamp).toBeGreaterThan(Date.UTC(2026, 0, 1) / 1000);
    }
  });

  it("rejects an HTML error page, an empty body and a cut-off feed", () => {
    expect(feedMessageProblem(TOO_MANY).problem).toBe("not a protobuf message");
    expect(feedMessageProblem(new Uint8Array()).problem).toBe("no feed header");
    expect(feedMessageProblem(TRIPS.slice(0, TRIPS.length - 5)).problem).toBe(
      "not a protobuf message",
    );
    // an entity alone, without the header
    expect(feedMessageProblem(new Uint8Array([0x12, 0x02, 0x0a, 0x00])).problem).toBe(
      "no feed header",
    );
  });
  it("rejects a feed whose entity is broken inside", () => {
    // the real header, then an entity "x" whose trip_update (field 3) claims 5 bytes but has 1
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    // (the fixture's header: field 1 with a one-byte length)
    expect(TRIPS[0]).toBe(0x0a);
    expect(TRIPS[1]).toBeLessThan(0x80);
    const entity = (inner: number[]) => [0x12, inner.length, ...inner];
    const broken = entity([0x0a, 0x01, 0x78, 0x1a, 0x05, 0x0a]);
    const fine = entity([0x0a, 0x01, 0x78, 0x1a, 0x02, 0x0a, 0x00]);
    expect(feedMessageProblem(new Uint8Array([...header, ...fine])).problem).toBeUndefined();
    expect(feedMessageProblem(new Uint8Array([...header, ...broken])).problem).toBe(
      "broken entity",
    );
    expect(
      feedMessageProblem(new Uint8Array([...header, ...entity([0x1a, 0x02, 0x0a, 0x00])])).problem,
    ).toBe("entity without id");
  });

  it("rejects tags and lengths a protobuf decoder rejects, at any depth", () => {
    const header = [...TRIPS.slice(0, 2 + (TRIPS[1] ?? 0))];
    const entity = (inner: number[]) => [0x12, inner.length, ...inner];
    const id = [0x0a, 0x01, 0x78];
    const problem = (bytes: number[]) => feedMessageProblem(new Uint8Array(bytes)).problem;
    // inside an entity: a tag of six bytes, a tag above 32 bits, field number 0
    expect(problem([...header, ...entity([...id, 0xa8, 0x80, 0x80, 0x80, 0x80, 0x00, 0x01])])).toBe(
      "broken entity",
    );
    expect(problem([...header, ...entity([...id, 0xf8, 0xff, 0xff, 0xff, 0x7f, 0x01])])).toBe(
      "broken entity",
    );
    expect(problem([...header, ...entity([...id, 0x00, 0x01])])).toBe("broken entity");
    // a length of six bytes (zero, padded), and a varint value of eleven bytes
    expect(problem([...header, ...entity([...id, 0x12, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00])])).toBe(
      "broken entity",
    );
    expect(problem([...header, ...entity([...id, 0x10, ...Array(10).fill(0xff), 0x01])])).toBe(
      "broken entity",
    );
    // the same at the top level
    expect(problem([...header, 0x12, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00])).toBe(
      "not a protobuf message",
    );
  });

  // ~0.2 s alone, but several seconds on a busy machine (pnpm check runs all test files in
  // parallel): the test checks memory, not speed. Quadratic work would still time out.
  it("checks a huge feed in one pass, without memory per entity", { timeout: 60_000 }, () => {
    // 2.5 million entities (12 MiB), the last one broken. Fewer don't prove the point:
    // collecting them first takes ~70 bytes each, only ~2× the limit below at 1 million.
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    const n = 2_500_000;
    const entities = n * 5;
    const buf = new Uint8Array(header.length + entities + 2);
    buf.set(header);
    // one entity, then doubled in place (no array per entity)
    buf.set([0x12, 0x03, 0x0a, 0x01, 0x78], header.length);
    for (let done = 5; done < entities; done *= 2)
      buf.copyWithin(
        header.length + done,
        header.length,
        header.length + Math.min(done, entities - done),
      );
    buf.set([0x12, 0x05], header.length + entities);
    const before = process.memoryUsage().heapUsed;
    expect(feedMessageProblem(buf).problem).toBe("not a protobuf message");
    // (collecting the entities first took hundreds of MB)
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(32 * 1024 * 1024);
  });

  it("rejects entities without the fields the schema requires", () => {
    // a parser such as MOTIS' (proto2) rejects the whole feed over one of these
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    // (tags of fields ≥ 16 take two bytes; the contents here stay under 128 bytes)
    const tag = (num: number) => {
      const key = num * 8 + 2;
      return key < 128 ? [key] : [(key % 128) + 128, Math.floor(key / 128)];
    };
    const msg = (num: number, inner: number[]) => [...tag(num), inner.length, ...inner];
    const feed = (part: number[]) =>
      feedMessageProblem(new Uint8Array([...header, ...msg(2, [...msg(1, [0x78]), ...part])]))
        .problem;
    const float = (num: number) => [(num << 3) | 5, 0, 0, 0x80, 0x3f];
    // trip_update (3) needs its trip (1)
    expect(feed(msg(3, []))).toBe("trip update without trip");
    expect(feed(msg(3, msg(1, [])))).toBeUndefined();
    // vehicle (4): a position (2) needs latitude (1) and longitude (2)
    expect(feed(msg(4, msg(2, float(1))))).toBe("position without longitude");
    expect(feed(msg(4, msg(2, [...float(1), ...float(2)])))).toBeUndefined();
    expect(feed(msg(4, []))).toBeUndefined();
    // alert (5): header_text (10) → translation (1) needs its text (1)
    expect(feed(msg(5, msg(10, msg(1, msg(2, [0x64, 0x65])))))).toBe("translation without text");
    expect(feed(msg(5, msg(10, msg(1, msg(1, [0x68, 0x69])))))).toBeUndefined();
    // cause_detail (17) is a translated string too; image (15) needs url and media type
    expect(feed(msg(5, msg(17, msg(1, []))))).toBe("translation without text");
    expect(feed(msg(5, msg(15, msg(1, msg(1, [0x75])))))).toBe("image without media type");
    // a stop time update whose arrival (2) lacks its length: broken deep inside
    expect(feed(msg(3, [...msg(1, []), ...msg(2, [0x12])]))).toBe("broken entity");
    expect(feed(msg(3, [...msg(1, []), ...msg(2, msg(2, [0x10, 0x05]))]))).toBeUndefined();
  });
});

// The relay writes real files, many small waits that a busy machine stretches from milliseconds to
// seconds: room for that. The time in the tests is simulated, so none of them checks speed.
const FILES = { timeout: 60_000 };

describe("RtRelay", FILES, () => {
  it("asks each publisher one feed at a time, its gap apart", async () => {
    const t = setup();
    await run(t, 95);
    const openov = t.calls.filter((c) => c.url.includes("openov"));
    // 0 s, 30 s, 60 s, 90 s: every feed once, then the first one again
    expect(
      openov.map((c) => [c.url.split("/").pop(), (c.at - (openov[0]?.at ?? 0)) / 1000]),
    ).toEqual([
      ["tripUpdates.pb", 0],
      ["trainUpdates.pb", 30],
      ["alerts.pb", 60],
      ["tripUpdates.pb", 90],
    ]);
    // the other publisher in parallel, at most every minIntervalS (one feed there)
    const delfi = t.calls.filter((c) => c.url.includes("traines")).map((c) => c.at);
    expect(delfi.length).toBe(2);
    expect(((delfi[1] ?? 0) - (delfi[0] ?? 0)) / 1000).toBe(60);
    expect(t.calls[0]?.headers["User-Agent"]).toBe("OpenWebMap-test");
    // some name their files another type and answer 406 when it isn't accepted
    expect(t.calls[0]?.headers.Accept).toMatch(/, \*\/\*;q=0\.1$/);
  });

  it("keeps serving the last good copy after a 429 and waits longer before the next request", async () => {
    const t = setup();
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(TRIPS), t.tooMany, t.ok(TRIPS)]);
    await run(t, 95); // nl-1 ok at 0, nl-2 at 30, nl-3 at 60, nl-1 → 429 at 90
    const served = t.relay.get("nl-1");
    expect(served.status).toBe(200);
    expect(await bytesOf(served)).toEqual(TRIPS);
    const before = t.calls.filter((c) => c.url.includes("openov")).length;
    await run(t, 55); // up to 149 s
    // 60 s after the 429 (twice the gap), not 30 s
    expect(t.calls.filter((c) => c.url.includes("openov")).length).toBe(before);
    await run(t, 2);
    expect(t.calls.filter((c) => c.url.includes("openov")).length).toBe(before + 1);
    // a single 429 is no news: logged only when a feed is no longer served
    expect(t.logs).toEqual([]);
  });

  it("doesn't replace the copy with a body that is no feed", async () => {
    const t = setup();
    t.answers.set(FEEDS[2]?.url ?? "", [
      t.ok(ALERTS),
      () => new Response(TOO_MANY.slice(), { status: 200 }),
    ]);
    await run(t, 151); // nl-3 at 60 (ok) and at 150 (HTML)
    const s = t.relay.status().find((f) => f.id === "nl-3");
    expect(s).toMatchObject({ served: true, bytes: ALERTS.length, ok: 1, failed: 1 });
    expect(s?.error).toBe("not a protobuf message");
  });

  it("serves a feed without the trips whose delay can't be right", async () => {
    const t = setup();
    const [bus, wrong] = [delayed("bus", 60), delayed("early", -7200)];
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(feedAt("2026-12-04T00:30:00Z", bus, wrong))]);
    await run(t, 1);
    expect(await bytesOf(t.relay.get("nl-1"))).toEqual(
      new Uint8Array(feedAt("2026-12-04T00:30:00Z", bus)),
    );
  });

  it("asks with the copy's ETag and takes a 304 as a confirmation", async () => {
    const t = setup();
    t.answers.set(FEEDS[3]?.url ?? "", [
      t.ok(ALERTS, '"v1"'),
      () => new Response(null, { status: 304 }),
    ]);
    await run(t, 61); // at 0 and 60 s, now 61 s
    const delfi = t.calls.filter((c) => c.url.includes("traines"));
    expect(delfi[0]?.headers["If-None-Match"]).toBeUndefined();
    expect(delfi[1]?.headers["If-None-Match"]).toBe('"v1"');
    const s = t.relay.status().find((f) => f.id === "de-1");
    expect(s).toMatchObject({ served: true, ok: 2, confirmedAgeS: 1, changedAgeS: 61 });
  });

  it("stops serving a copy the publisher hasn't confirmed for maxAgeS, and says so once", async () => {
    const t = setup({ maxAgeS: 600 });
    t.answers.set(FEEDS[3]?.url ?? "", [t.ok(ALERTS), t.tooMany]);
    await run(t, 600);
    expect(t.relay.get("de-1").status).toBe(200);
    await run(t, 300); // 429s with backoff up to maxBackoffS: no confirmation for > 600 s
    expect(t.relay.get("de-1").status).toBe(503);
    expect(t.logs).toEqual(["GTFS-RT de-1: HTTP 429 (not served)"]);
    t.answers.set(FEEDS[3]?.url ?? "", [t.ok(ALERTS)]);
    await run(t, 301);
    expect(t.relay.get("de-1").status).toBe(200);
    expect(t.logs).toEqual(["GTFS-RT de-1: HTTP 429 (not served)", "GTFS-RT de-1: works again"]);
    expect(t.relay.get("nope").status).toBe(404);
  });

  it("spares every publisher when an older import doesn't name their gaps", async () => {
    const t = setup({ hostGaps: undefined });
    await run(t, 300);
    const at = t.calls.filter((c) => c.url.includes("openov")).map((c) => c.at);
    const gaps = at.slice(1).map((x, i) => (x - (at[i] ?? 0)) / 1000);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(30);
  });

  it("doesn't let a failing feed starve the others of its publisher", async () => {
    const t = setup({ hostGaps: { "gtfs.openov.nl": 10 } });
    t.answers.set(FEEDS[0]?.url ?? "", [() => new Response("gone", { status: 404 })]);
    await run(t, 300);
    const counts = (name: string) => t.calls.filter((c) => c.url.endsWith(name)).length;
    expect(counts("trainUpdates.pb")).toBeGreaterThanOrEqual(3);
    expect(counts("alerts.pb")).toBeGreaterThanOrEqual(3);
    expect(t.relay.get("nl-1").status).toBe(503);
  });

  // 40 operators behind one proxy, as France's: with one gap of 30 s for every publisher the
  // copies were 20 minutes old
  const proxied = Array.from({ length: 40 }, (_, i) => ({
    id: `fr-${i}`,
    url: `https://proxy.example/${i}`,
  }));

  it("asks a publisher of many feeds for each of them every minute, some of them broken", async () => {
    const t = setup({ feeds: proxied });
    // (unchanged after the first round: a new copy each time is 260 files to pack and write)
    const same = () => new Response(null, { status: 304 });
    for (const f of proxied) t.answers.set(f.url, [t.ok(TRIPS, '"a"'), same]);
    // ten in a row fail, two hang behind the proxy (its 504)
    for (const f of proxied.slice(3, 13))
      t.answers.set(f.url, [() => new Response("", { status: f.id === "fr-4" ? 504 : 404 })]);
    await run(t, 600);
    for (const f of proxied) {
      const calls = t.calls.filter((c) => c.url === f.url).length;
      const works = t.relay.get(f.id).status === 200;
      expect([f.id, works]).toEqual([f.id, !proxied.slice(3, 13).includes(f)]);
      // (polled once a second here, so the gap of 1.5 s takes 2: a round is 80 s, not 60)
      if (works) expect(calls).toBeGreaterThanOrEqual(8);
      else expect(calls).toBeLessThanOrEqual(5);
    }
    // one at a time, and never two within a second
    const at = t.calls.map((c) => c.at);
    expect(new Set(at).size).toBe(at.length);
  });

  it("waits longer when the publisher says too many, or most of its feeds fail", async () => {
    const down = setup({ feeds: proxied });
    for (const f of proxied) down.answers.set(f.url, [() => new Response("", { status: 502 })]);
    await run(down, 600);
    // 20 in a row, then one in 5 minutes
    expect(down.calls.length).toBeLessThanOrEqual(23);
    const refused = setup({ feeds: proxied });
    for (const f of proxied) refused.answers.set(f.url, [refused.tooMany]);
    await run(refused, 600);
    expect(refused.calls.length).toBeLessThanOrEqual(5);
  });

  it("keeps the downloads under way together under maxLoadingBytes, not the copies", async () => {
    const t = setup({ feeds: proxied, maxLoadingBytes: 1.5 * TRIPS.length });
    await run(t, 80); // every feed once, 2 s apart
    expect(t.relay.status().every((f) => f.served)).toBe(true);

    // two publishers whose responses don't end: the second one read gives up
    const u = setup({ maxLoadingBytes: 1.5 * TRIPS.length });
    const open = new Set<ReadableStreamDefaultController>();
    const hanging = () => {
      let c: ReadableStreamDefaultController;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          c = controller;
          c.enqueue(TRIPS.slice());
          open.add(c);
        },
        cancel: () => void open.delete(c),
      });
      return new Response(body);
    };
    for (const f of [FEEDS[0], FEEDS[3]]) u.answers.set(f?.url ?? "", [hanging]);
    const first = u.relay.pollDue();
    await vi.waitFor(() =>
      expect(u.relay.status().find((f) => f.error)?.error).toContain("under way larger than"),
    );
    expect(open.size).toBe(1);
    for (const c of open) c.close();
    await first;
    expect(u.relay.status().filter((f) => f.served)).toHaveLength(1);
  });

  it("keeps serving the good copy when a 200 has a broken entity", async () => {
    const t = setup();
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    const broken = new Uint8Array([...header, 0x12, 0x06, 0x0a, 0x01, 0x78, 0x1a, 0x05, 0x0a]);
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(TRIPS), t.ok(broken)]);
    await run(t, 91); // nl-1 at 0 (good) and at 90 (broken)
    const served = t.relay.get("nl-1");
    expect(await bytesOf(served)).toEqual(TRIPS);
    expect(t.relay.status().find((f) => f.id === "nl-1")?.error).toBe("broken entity");
  });

  it("keeps the good copy and its confirmation time when a stop time update is broken", async () => {
    const t = setup();
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    // entity "x": trip_update { trip {}, stop_time_update { arrival <no length> } }
    const broken = new Uint8Array([
      ...header,
      ...[0x12, 0x0a, 0x0a, 0x01, 0x78, 0x1a, 0x05, 0x0a, 0x00, 0x12, 0x01, 0x12],
    ]);
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(TRIPS), t.ok(broken)]);
    await run(t, 91);
    const served = t.relay.get("nl-1");
    expect(await bytesOf(served)).toEqual(TRIPS);
    expect(t.relay.status().find((f) => f.id === "nl-1")).toMatchObject({
      bytes: TRIPS.length,
      confirmedAgeS: 91,
      error: "broken entity",
    });
  });

  it("keeps the good copy and its confirmation time when a 200 has a tag a decoder rejects", async () => {
    const t = setup();
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    // entity "x" with a six-byte tag
    const bad = new Uint8Array([
      ...header,
      0x12,
      0x0a,
      0x0a,
      0x01,
      0x78,
      0xa8,
      0x80,
      0x80,
      0x80,
      0x80,
      0x00,
      0x01,
    ]);
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(TRIPS), t.ok(bad)]);
    await run(t, 91);
    const served = t.relay.get("nl-1");
    expect(await bytesOf(served)).toEqual(TRIPS);
    expect(t.relay.status().find((f) => f.id === "nl-1")).toMatchObject({
      bytes: TRIPS.length,
      confirmedAgeS: 91,
      error: "broken entity",
    });
  });

  it("keeps the good copy and its confirmation time when a 200 lacks a required field", async () => {
    const t = setup();
    const header = TRIPS.slice(0, 2 + (TRIPS[1] ?? 0));
    // entity "x" with an empty trip_update: no trip descriptor
    const invalid = new Uint8Array([...header, 0x12, 0x05, 0x0a, 0x01, 0x78, 0x1a, 0x00]);
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(TRIPS), t.ok(invalid)]);
    await run(t, 91); // nl-1 at 0 (good) and at 90 (invalid); now 91 s
    const served = t.relay.get("nl-1");
    expect(await bytesOf(served)).toEqual(TRIPS);
    expect(t.relay.status().find((f) => f.id === "nl-1")).toMatchObject({
      served: true,
      bytes: TRIPS.length,
      confirmedAgeS: 91,
      ok: 1,
      failed: 1,
      error: "trip update without trip",
    });
  });

  it("doesn't hold up one publisher while another one's download hangs", async () => {
    let release = () => {};
    const hanging = new Promise<void>((r) => {
      release = r;
    });
    const t = setup();
    const fake = (async (input: string | URL | Request) => {
      if (String(input).includes("traines")) await hanging;
      return new Response((String(input).includes("alerts") ? ALERTS : TRIPS).slice());
    }) as typeof globalThis.fetch;
    const relay = new RtRelay({
      feeds: FEEDS,
      dir: t.dir,
      userAgent: "x",
      fetch: fake,
      now: t.clock.now,
      tickMs: 1,
    });
    relay.start();
    // the DELFI mirror hangs; OpenOV's three feeds still come one after the other
    await vi.waitFor(
      () => {
        t.clock.advance(1);
        expect(["nl-1", "nl-2", "nl-3"].map((id) => relay.get(id).status)).toEqual([200, 200, 200]);
      },
      { interval: 1, timeout: 20_000 },
    );
    expect(relay.get("de-1").status).toBe(503);
    release();
    await relay.stop();
  });

  it("keeps minIntervalS per feed and the gap per host after errors too", async () => {
    // a short gap: after a 429 the same feed waits minIntervalS, not 2 × 5 s
    const t = setup({ hostGapS: 5 });
    t.answers.set(FEEDS[3]?.url ?? "", [t.tooMany]);
    await run(t, 200);
    const delfi = t.calls.filter((c) => c.url.includes("traines")).map((c) => c.at);
    const gaps = delfi.slice(1).map((at, i) => (at - (delfi[i] ?? 0)) / 1000);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(60);
    // a long gap: the backoff after an error doesn't undercut it (maxBackoffS 300 < 600)
    const u = setup({ hostGaps: { "stc.traines.eu": 600 } });
    u.answers.set(FEEDS[3]?.url ?? "", [u.tooMany]);
    await run(u, 1300);
    const slow = u.calls.filter((c) => c.url.includes("traines")).map((c) => c.at);
    expect(slow.length).toBe(3);
    expect(((slow[1] ?? 0) - (slow[0] ?? 0)) / 1000).toBeGreaterThanOrEqual(600);
  });

  it("gives up on a response larger than maxBytes", async () => {
    const t = setup({ maxBytes: 100 });
    await run(t, 1);
    expect(t.relay.status().find((f) => f.id === "nl-1")?.error).toBe(
      "response larger than 100 bytes",
    );
  });
});

describe("RtRelay.restore", FILES, () => {
  // the message's own timestamp (s): the clock starts there, not hours later
  const made = feedMessageProblem(TRIPS).timestamp ?? 0;
  const startAtMade = (t: ReturnType<typeof setup>) => t.clock.advance(made - t.clock.now() / 1000);
  const TRIPS_ONLY = FEEDS.filter((f) => !f.url.includes("alerts"));

  /** A relay that has all its copies, and `again()`: one started on its folder after it. */
  async function before(extra: Parameters<typeof setup>[0] = {}) {
    const t = setup({ feeds: TRIPS_ONLY, hostGaps: {}, ...extra });
    startAtMade(t);
    await run(t, 80);
    expect(t.relay.status().every((f) => f.served)).toBe(true);
    t.calls.length = 0;
    const again = (more: Parameters<typeof setup>[0] = {}) => {
      const next = setup({
        feeds: TRIPS_ONLY,
        hostGaps: {},
        ...extra,
        dir: t.dir,
        now: t.clock.now,
        ...more,
      });
      return { ...next, clock: t.clock };
    };
    return { ...t, again };
  }

  it("serves the copies of before the restart at once", async () => {
    const t = await before();
    t.clock.advance(20);
    const u = t.again();
    expect(u.relay.get("nl-1").status).toBe(503);
    expect(await u.relay.restore()).toBe(3);
    expect(await bytesOf(u.relay.get("nl-1"))).toEqual(TRIPS);
    expect(u.relay.status().every((f) => f.served && f.feedAgeS !== null)).toBe(true);
    // nobody was asked for that
    expect(u.calls).toEqual([]);
  });

  it("doesn't ask a publisher sooner than without the restart", async () => {
    // when each feed is asked (s), with a restart after `at` s
    const asked = async (feeds: RtFeed[], gapS: number, at: number, s: number) => {
      const options = { feeds, hostGaps: { "gtfs.openov.nl": gapS } };
      const t = setup(options);
      startAtMade(t);
      await run(t, at);
      const u = setup({ ...options, dir: t.dir, now: t.clock.now });
      await u.relay.restore();
      await run({ ...u, clock: t.clock }, s - at);
      return [...t.calls, ...u.calls].map((c) => [
        FEEDS.find((f) => f.url === c.url)?.id,
        c.at / 1000 - made,
      ]);
    };
    // the gap between two feeds of a host: nl-3 is due at 31 s, but not allowed yet
    expect(await asked(FEEDS.slice(0, 3), 30, 31, 91)).toEqual([
      ["nl-1", 0],
      ["nl-2", 30],
      ["nl-3", 60],
      ["nl-1", 90],
    ]);
    // the feed's own minute: its host could be asked after a second
    expect(await asked(FEEDS.slice(0, 1), 1, 20, 61)).toEqual([
      ["nl-1", 0],
      ["nl-1", 60],
    ]);
  });

  it("starts without copies when the folder has what it can't delete", async () => {
    const t = setup({ feeds: TRIPS_ONLY });
    mkdirSync(join(t.dir, "x.pb.zst"));
    expect(await t.relay.restore()).toBe(0);
    expect(t.logs).toHaveLength(1);
    rmSync(t.dir, { recursive: true });
    expect(await t.relay.restore()).toBe(0);
    expect(t.logs).toHaveLength(2);
  });

  it("asks for the whole feed again when its file is gone", async () => {
    const t = setup({ feeds: FEEDS.slice(0, 1) });
    const same = () => new Response(null, { status: 304 });
    t.answers.set(FEEDS[0]?.url ?? "", [t.ok(TRIPS, '"a"'), same, t.ok(TRIPS, '"a"')]);
    await run(t, 1);
    rmSync(join(t.dir, readdirSync(t.dir)[0] ?? ""));
    await run(t, 60);
    expect(t.relay.get("nl-1").status).toBe(503);
    await run(t, 200);
    expect(t.calls[2]?.headers["If-None-Match"]).toBeUndefined();
    expect(await bytesOf(t.relay.get("nl-1"))).toEqual(TRIPS);
  });

  it("serves no copy longer than restoredMaxAgeS after the publisher's last answer", async () => {
    const t = await before({ restoredMaxAgeS: 120 });
    const down = () => new Response(null, { status: 500 });
    const u = t.again();
    for (const f of TRIPS_ONLY) u.answers.set(f.url, [down]);
    t.clock.advance(30);
    expect(await u.relay.restore()).toBe(3);
    await run(u, 1);
    expect(u.relay.get("nl-1").status).toBe(200);
    // without a restart it would be served for 10 min
    t.clock.advance(120);
    expect(u.relay.get("nl-1").status).toBe(503);
    expect(t.relay.get("nl-1").status).toBe(200);
    // after a long stop: gone, the file too
    const v = t.again();
    expect(await v.relay.restore()).toBe(0);
    expect(readdirSync(t.dir)).toEqual([]);
  });

  it("goes by the feed's own timestamp too, until the publisher answers again", async () => {
    const t = await before();
    // the publisher still answers, with the same old message
    t.clock.advance(300);
    await run(t, 70);
    expect(t.relay.get("nl-1").status).toBe(200);
    const u = t.again();
    expect(await u.relay.restore()).toBe(0);
    expect(u.relay.get("nl-1").status).toBe(503);
    await run(u, 70);
    expect(u.relay.get("nl-1").status).toBe(200);
  });

  it("keeps a restored copy by the usual rules once the publisher has answered", async () => {
    const t = await before();
    const u = t.again();
    expect(await u.relay.restore()).toBe(3);
    await run(u, 70);
    t.clock.advance(400);
    expect(u.relay.get("nl-1").status).toBe(200);
  });

  it("counts a 304 as an answer: the copy's age starts again", async () => {
    const t = setup({ feeds: FEEDS.slice(0, 1), restoredMaxAgeS: 100 });
    startAtMade(t);
    t.answers.set(FEEDS[0]?.url ?? "", [
      t.ok(TRIPS, '"a"'),
      () => new Response(null, { status: 304 }),
    ]);
    await run(t, 61); // 200 at 0 s, 304 at 60 s
    expect(t.calls).toHaveLength(2);
    const file = readdirSync(t.dir)[0] ?? "";
    expect(statSync(join(t.dir, file)).mtimeMs).toBe((made + 60) * 1000);
  });

  it("uses no broken file, no copy of another URL, and deletes what it doesn't need", async () => {
    const t = await before();
    const files = readdirSync(t.dir).sort(); // de-1, nl-1, nl-2
    expect(files).toHaveLength(3);
    const at = new Date(t.clock.now());
    const put = (name: string, bytes: Uint8Array) => {
      writeFileSync(join(t.dir, name), bytes);
      utimesSync(join(t.dir, name), at, at);
    };
    const nl1 = files[1] ?? "";
    put(nl1, readFileSync(join(t.dir, nl1)).subarray(0, -20)); // cut off
    put(`${nl1}.tmp`, new Uint8Array([1, 2]));
    put("notes.txt", new Uint8Array([1]));
    // a new import: nl-2 is another feed now, de-1 is gone
    const feeds = [FEEDS[0], { id: "nl-2", url: "https://gtfs.openov.nl/other.pb" }] as RtFeed[];
    const u = t.again({ feeds });
    expect(await u.relay.restore()).toBe(0);
    expect(readdirSync(t.dir)).toEqual(["notes.txt"]);
    await run(u, 70);
    expect(u.relay.status().every((f) => f.served)).toBe(true);
    // one file per feed, however often they are written
    await run(u, 200);
    expect(readdirSync(t.dir)).toHaveLength(3);
  });
});

describe("copiesDir", () => {
  it("falls back when the folder can't be used", () => {
    const dir = mkdtempSync(join(tmpdir(), "gtfs-rt-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const logs: string[] = [];
    const log = (m: string) => logs.push(m);
    expect(copiesDir("", "/tmp/x", log)).toBe("/tmp/x");
    expect(copiesDir(join(dir, "new"), "/tmp/x", log)).toBe(join(dir, "new"));
    expect(logs).toEqual([]);
    writeFileSync(join(dir, "file"), "");
    expect(copiesDir(join(dir, "file", "sub"), "/tmp/x", log)).toBe("/tmp/x");
    expect(logs).toHaveLength(1);
  });
});

describe("GET /internal/gtfs-rt/:id", FILES, () => {
  it("serves MOTIS the relayed feed, 503 without a copy, 404 for unknown feeds", async () => {
    const t = setup();
    const app = createApp({
      motis: new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis(),
      valhalla: new FakeValhalla([]),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      realtime: t.relay,
    });
    expect((await app.request("/internal/gtfs-rt/nl-1")).status).toBe(503);
    await t.relay.pollDue();
    const res = await app.request("/internal/gtfs-rt/nl-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-protobuf");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(TRIPS);
    expect((await app.request("/internal/gtfs-rt/xx")).status).toBe(404);
    const health = (await (await app.request("/health")).json()) as { realtime: unknown[] };
    expect(health.realtime).toHaveLength(4);
  });
});

describe("feeds that need a timetable match", FILES, () => {
  const at = "2026-12-04T08:00:00Z";
  const epoch = Date.parse(at) / 1000;
  const index: RtIndex = {
    version: () => "release",
    route: (_, name) => (name === "6" ? "own-6" : undefined),
    trip: (tag, id) =>
      id === tag
        ? { route: "r", days: { "20261204": epoch - 8 * 3600 }, calls: [[1, "stop", 28800, 28800]] }
        : undefined,
    running: () => new Map(),
  };
  const update = (id: string, date: string, seq: number, delay: number, observed = epoch + delay) =>
    pb(2, [
      pb(1, id),
      pb(3, [
        pb(1, [pb(1, id), pb(3, date), pb(5, "r")]),
        pb(2, [pb(1, seq), pb(4, "stop"), pb(3, [pb(1, delay), pb(2, observed)])]),
        pb(5, delay),
      ]),
    ]);
  const prepare = async (cfg: RtFeed, raw: Uint8Array, now: number) =>
    prepareRt(cfg, raw, now, index);

  it("fetches one file for two operators, splits by the imported trips and expires both even on 304", async () => {
    const url = "https://publisher.test/live";
    const t = setup({
      feeds: [
        { id: "a-1", url, adapter: "calls" },
        { id: "b-1", url, adapter: "calls" },
      ],
      prepare,
    });
    const raw = feedAt(
      at,
      update("a", "20261204", 1, -23),
      update("b", "20261204", 1, 77),
      update("a", "20261205", 1, 99),
      update("b", "20261204", 2, 123),
      update("a", "20261204", 1, 65, epoch + 300),
    );
    t.answers.set(url, [t.ok(raw, "v1"), () => new Response(null, { status: 304 })]);
    await t.relay.pollDue();
    expect(t.calls).toHaveLength(1);
    for (const [id, diff] of [
      ["a", -23],
      ["b", 77],
    ] as const) {
      const expected = pb(2, [
        pb(1, id),
        pb(3, [
          pb(1, [pb(1, id), pb(3, "20261204"), pb(4, 0), pb(5, "r")]),
          pb(2, [pb(1, 1), pb(4, "stop"), pb(3, [pb(1, diff)])]),
        ]),
      ]);
      expect(await bytesOf(t.relay.get(`${id}-1`))).toEqual(new Uint8Array(feedAt(at, expected)));
    }
    t.clock.advance(301);
    await t.relay.pollDue();
    expect(t.calls[1]?.headers["If-None-Match"]).toBe("v1");
    expect(t.relay.status().map((x) => x.served)).toEqual([false, false]);
  });

  it("leaves out a bus on the road that is given the next night's date", () => {
    const night = "2026-12-04T04:30:00Z"; // 5:30 in Rome, on service day 3 December
    const now = Date.parse(night) / 1000;
    const day = (n: number) => Date.parse(`2026-12-0${n}T00:00:00+01:00`) / 1000;
    const buses: RtIndex = {
      ...index,
      trip: () => ({
        route: "r",
        days: { "20261203": day(3), "20261204": day(4) },
        calls: [
          [1, "first", 105600, 105600], // 29:20
          [2, "stop", 106800, 106800], // 29:40
        ],
      }),
    };
    const predicted = (date: string, time?: number) =>
      pb(2, [
        pb(1, "x"),
        pb(3, [
          pb(1, [pb(1, "bus"), pb(3, date)]),
          pb(2, [pb(1, 2), pb(4, "stop"), pb(2, [pb(1, 60), ...(time ? [pb(2, time)] : [])])]),
        ]),
      ]);
    const cancelled = (date: string) =>
      pb(2, [pb(1, "x"), pb(3, [pb(1, [pb(1, "bus"), pb(3, date), pb(4, 3)])])]);
    const left = (adapter: "calls" | "running", entity: Uint8Array) => {
      const cfg = { id: "it-1", url: "https://publisher.test/", adapter };
      const { body } = prepareRt(cfg, feedAt(night, entity), now * 1000, buses);
      return body.length > feedAt(night).length;
    };
    const stopAt = (n: number) => day(n) + 106860;
    for (const right of [
      predicted("20261203", stopAt(3)),
      predicted("20261203"),
      cancelled("20261203"),
    ])
      expect(left("running", right)).toBe(true);
    for (const wrong of [
      predicted("20261204", stopAt(4)),
      predicted("20261204"),
      cancelled("20261204"),
      predicted(""),
      cancelled(""),
    ]) {
      expect(left("calls", wrong)).toBe(true);
      expect(left("running", wrong)).toBe(false);
    }
  });

  it("keeps explicit Moveuskadi predictions but leaves timetable copies and stale trips out", () => {
    for (const id of ["es-euskadi-euskotren", "es-euskadi-tuvisa"]) {
      const cfg = { id: `${id}-1`, url: "https://publisher.test/", adapter: "calls" } as const;
      const timetable: RtIndex = {
        ...index,
        trip: () => ({
          route: "r",
          days: { "20261204": epoch - 28800 },
          calls: [
            [1, "origin", 28740, 28740],
            [2, "stop", 28800, 28800],
          ],
        }),
      };
      const trip = (name: string, time: number, ...event: Uint8Array[]) =>
        pb(2, [
          pb(1, name),
          pb(3, [
            pb(1, [pb(1, id), pb(3, "20261204"), pb(5, "r")]),
            pb(2, [pb(1, 1), pb(4, "origin"), pb(3, [pb(2, epoch - 60)])]),
            pb(2, [pb(1, 2), pb(4, "stop"), pb(3, event)]),
            pb(4, time),
          ]),
        ]);
      const live = trip("live", epoch - 4, pb(1, 90), pb(2, epoch + 90));
      const onTime = trip("on time", epoch - 4, pb(1, 0));
      const raw = feedAt(
        at,
        live,
        onTime,
        trip("schedule", epoch - 1, pb(2, epoch)),
        trip("stale", epoch - 301, pb(1, 60)),
      );
      const { body } = prepareRt(cfg, raw, epoch * 1000, timetable);
      const expected = (name: string, delay: number) =>
        pb(2, [
          pb(1, name),
          pb(3, [
            pb(1, [pb(1, id), pb(3, "20261204"), pb(4, 0), pb(5, "r")]),
            pb(2, [pb(1, 2), pb(4, "stop"), pb(3, [pb(1, delay)])]),
          ]),
        ]);
      expect(body).toEqual(feedAt(at, expected("live", 90), expected("on time", 0)));
    }
  });

  it("restores Atoumod call order only when the unique stops agree with the timetable", () => {
    const cfg = {
      id: "fr-agregat-normandie-1",
      url: "https://publisher.test/",
      adapter: "calls",
    } as const;
    const buses: RtIndex = {
      ...index,
      trip: () => ({
        route: "r",
        days: { "20261204": epoch - 28800 },
        calls: [
          [1, "a", 28800, 28800],
          [2, "b", 29000, 29000],
          [3, "loop", 29100, 29100],
          [4, "loop", 29200, 29200],
        ],
      }),
    };
    const call = (seq: number, stop: string) =>
      pb(2, [pb(1, seq), pb(4, stop), pb(3, [pb(1, 42)])]);
    const trip = (id: string, ...calls: Uint8Array[]) =>
      pb(2, [pb(1, id), pb(3, [pb(1, [pb(1, "t")]), ...calls, pb(4, epoch)])]);
    const raw = feedAt(
      at,
      trip("ok", call(35, "b"), call(28, "a")),
      trip("reversed", call(28, "b"), call(35, "a")),
      trip("ambiguous", call(36, "loop")),
      trip("duplicate", call(28, "a"), call(28, "b")),
      pb(2, [pb(1, "unstamped"), pb(3, [pb(1, [pb(1, "t")]), call(28, "a")])]),
    );
    const expected = pb(2, [
      pb(1, "ok"),
      pb(3, [
        pb(1, [pb(1, "t"), pb(3, "20261204"), pb(4, 0), pb(5, "r")]),
        call(1, "a"),
        call(2, "b"),
      ]),
    ]);
    expect(prepareRt(cfg, raw, epoch * 1000, buses).body).toEqual(feedAt(at, expected));
    expect(prepareRt({ ...cfg, id: "other-1" }, raw, epoch * 1000, buses).body).toEqual(feedAt(at));
  });

  it("keeps Renfe's explicit delay without using the observation as the arrival, and only cancels active trips", () => {
    const cfg = { id: "es-1", url: "https://publisher.test/", adapter: "renfe" } as const;
    const cancel = (date: string) =>
      pb(2, [pb(1, "cancel"), pb(3, [pb(1, [pb(1, "es"), pb(3, date), pb(4, 3)])])]);
    const raw = feedAt(
      at,
      update("es", "20261204", 1, 120, epoch - 43200),
      cancel("20261204"),
      cancel("20261205"),
    );
    const train: RtIndex = {
      ...index,
      trip: () => ({
        route: "r",
        days: { "20261204": epoch - 8 * 3600 },
        calls: [
          [1, "stop", 27000, 27000],
          [2, "terminus", 30600, 30600],
        ],
      }),
    };
    const out = Buffer.from(prepareRt(cfg, raw, epoch * 1000, train).body);
    expect(out.includes(pb(3, [pb(1, 120)]))).toBe(true);
    expect(out.includes(pb(2, epoch - 43200))).toBe(false);
    expect(out.toString()).toContain("cancel");
    expect(out.toString()).not.toContain("20261205");
    const later = "2026-12-04T09:00:00Z";
    const ended = feedAt(later, update("es", "20261204", 1, 120));
    expect(prepareRt(cfg, ended, Date.parse(later), train).body).toEqual(feedAt(later));
    const night = "2026-12-04T00:30:00Z";
    expect(prepareRt(cfg, feedAt(night, cancel("")), Date.parse(night), index).body).toEqual(
      feedAt(night),
    );
  });

  it("finds a trip with an id of another export by its number, else by its planned times", () => {
    const cfg = { id: "fr-1", url: "https://publisher.test/", adapter: "renumbered" } as const;
    // [first departure in minutes after 8:00 UTC, stops]
    const trip = (start: number, stops = ["a", "b", "c"]) => ({
      route: "r",
      days: { "20261204": epoch - 8 * 3600 },
      calls: stops.map((id, i) => {
        const s = 28800 + (start + 5 * i) * 60;
        return [i + 1, id, s, s] as [number, string, number, number];
      }),
    });
    const trips = new Map([
      ["1234567-WINTER_2026001", trip(0)],
      ["1234568-WINTER_2026001", trip(10)],
      ["school", trip(20)],
      ["twin-1", trip(30)],
      ["twin-2", trip(30)],
    ]);
    const renumbered: RtIndex = {
      ...index,
      trip: vi.fn((_, id) => trips.get(id)),
      running: vi.fn((_, date) => (date === "20261204" ? trips : new Map())),
    };
    /** At stops b and c, `late` minutes after the plan of a trip that starts at `start`. */
    const live = (id: string, start: number, late: number, delay = true, stops = ["b", "c"]) =>
      pb(2, [
        pb(1, id),
        pb(3, [
          pb(1, [pb(1, id), pb(5, "other-r")]),
          ...stops.map((name, i) => {
            const time = pb(2, epoch + (start + 5 * (i + 1) + late) * 60);
            const sequence = pb(1, i + 2);
            return pb(2, [sequence, pb(4, name), pb(3, delay ? [pb(1, late * 60), time] : [time])]);
          }),
        ]),
      ]);
    const found = (update: Uint8Array, now = at) => {
      const { body } = prepareRt(cfg, feedAt(now, update), Date.parse(now), renumbered);
      const text = Buffer.from(body).toString("latin1");
      return [...trips.keys()].filter((id) => text.includes(id));
    };
    expect(found(live("X1234568", 10, 3, false))).toEqual(["1234568-WINTER_2026001"]);
    expect(found(live("77", 20, 3))).toEqual(["school"]);
    // two trips have the period's number, no trip these stops, and two run at the same times
    expect(found(live("X2026001", 0, 3, false))).toEqual([]);
    expect(found(live("X1234568", 10, 3, true, ["c", "b"]))).toEqual([]);
    expect(found(live("77", 30, 3))).toEqual([]);
    // no delay to tell the plan, and times no trip has
    expect(found(live("77", 20, 3, false))).toEqual([]);
    expect(found(live("77", 23, 3))).toEqual([]);
    expect(renumbered.trip).not.toHaveBeenCalled();
    // Neither cancellations nor updates without stops need the day's timetable.
    vi.mocked(renumbered.running).mockClear();
    const cancelled = pb(1, [pb(1, "X1234568"), pb(3, "20261204"), pb(4, 3)]);
    const stops = ["b", "c"].map((name, i) => pb(2, [pb(1, i + 2), pb(4, name)]));
    expect(found(pb(2, [pb(1, "x"), pb(3, [cancelled, ...stops])]))).toEqual([]);
    expect(found(live("X1234568", 10, 3, true, []))).toEqual([]);
    expect(renumbered.running).not.toHaveBeenCalled();
    expect(found(live("X1234568", 10, 3, false), "2026-12-04T03:59:00Z")).toEqual([]);
  });

  it("uses only DELFI's sequences on the matching timetable release, leaving out absolute times", () => {
    const cfg = { id: "de-2", url: "https://publisher.test/", adapter: "delfi" } as const;
    const good = pb(2, [
      pb(1, "good"),
      pb(3, [
        pb(1, [pb(1, "train"), pb(3, "20261204")]),
        pb(2, [pb(1, 0), pb(4, "wrong-platform"), pb(2, [pb(1, 42)])]),
      ]),
    ]);
    const feed = (version: string) =>
      Buffer.concat([
        pb(1, [pb(1, "2.0"), pb(3, epoch), pb(4, version)]),
        good,
        update("wrong-time", "20261204", 1, 0),
        delayed("old", 30, [pb(3, "20261201")]),
      ]);
    const out = Buffer.from(prepareRt(cfg, feed("release"), epoch * 1000, index).body);
    expect(out.includes(pb(2, [pb(1, 0), pb(2, [pb(1, 42)])]))).toBe(true);
    expect(out.toString()).not.toMatch(/wrong|old/);
    expect(() => prepareRt(cfg, feed("other"), epoch * 1000, index)).toThrow(/version/);
    expect(() => prepareRt(cfg, feed("release"), (epoch + 301) * 1000, index)).toThrow(/stale/);
  });

  it("sends the client name only to Entur and drops malformed service dates", async () => {
    const url = "https://api.entur.io/realtime/v1/gtfs-rt/trip-updates";
    const t = setup({
      feeds: [{ id: "no-1", url, adapter: "entur" }, FEEDS[0] as RtFeed],
      enturClient: "test-service",
      prepare,
    });
    const active = delayed("bus", 203, [pb(3, "20261204")]);
    t.answers.set(url, [t.ok(feedAt(at, active, delayed("train", 4, [pb(3, "2026-12-04")])))]);
    await t.relay.pollDue();
    expect(
      t.calls.filter((c) => c.headers["ET-Client-Name"] === "test-service").map((c) => c.url),
    ).toEqual([url]);
    expect(await bytesOf(t.relay.get("no-1"))).toEqual(new Uint8Array(feedAt(at, active)));
  });

  it("scopes notices to unique lines and their validity window, including Luxembourg's local time", () => {
    const pid = (line: string, end: number | string) =>
      `<item><guid>n${line}-${end}</guid><description><![CDATA[do&nbsp;odvolání]]></description><title>Line ${line}</title><dateFrom>${epoch - 100}</dateFrom><dateTo>${end}</dateTo><lines><line>${line}</line></lines></item>`;
    const body = notices(
      Buffer.from(
        `<rss><channel>${pid("6", epoch + 60)}${pid("8", epoch + 60)}${pid("6", epoch)}${pid("6", "")}${pid("6", "broken")}</channel></rss>`,
      ),
      true,
      epoch,
      (name) => index.route("cz", name),
    );
    expect(body.toString().match(/own-6/g)).toHaveLength(2);
    expect(body.includes(pb(1, [pb(1, epoch - 100)]))).toBe(true);
    expect(body.toString()).toContain("do odvolání");
    expect(body.toString()).not.toContain("Line 8");
    const lu = notices(
      Buffer.from(
        "<Messages><Message><MessageID>1</MessageID><DateDebut>2026-12-04 09:00</DateDebut><DateFin>2026-12-04 10:00</DateFin><Titre>Bus</Titre><ElementsConcernes><ElementConcerne><ElementType>Ligne</ElementType><ElementValue>6</ElementValue></ElementConcerne></ElementsConcernes></Message></Messages>",
      ),
      false,
      epoch,
      (name) => index.route("lu", name),
    );
    expect(lu.includes(pb(1, [pb(1, epoch), pb(2, epoch + 3600)]))).toBe(true);
    expect(feedMessageProblem(lu)).toEqual({ timestamp: epoch });
  });
});
