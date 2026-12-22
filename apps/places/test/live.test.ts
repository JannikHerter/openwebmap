import { getEventListeners } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveShares, type LiveSnapshot } from "../src/live.ts";
import { NoteLimiter } from "../src/notes.ts";
import { clientKey, createApp } from "../src/server.ts";

const blob = { iv: "A".repeat(16), data: "B".repeat(40) };

describe("LiveShares", () => {
  it("only the creator can update or stop a share", () => {
    let now = 1_000_000;
    const live = new LiveShares(() => now);
    const created = live.create(15);
    if (!created.ok) throw new Error("create failed");
    const { id, token } = created.value;
    expect(live.update(id, "wrong", blob)).toEqual({ ok: false, status: 403 });
    expect(live.update(id, token, blob).ok).toBe(true);
    expect(live.get(id)?.data).toBe(blob.data);
    expect(live.stop(id, "wrong").ok).toBe(false);
    now += 3000;
    expect(live.stop(id, token).ok).toBe(true);
    expect(live.get(id)).toBeUndefined();
  });

  it("rejects odd durations, malformed blobs and too frequent updates", () => {
    let now = 0;
    const live = new LiveShares(() => now);
    expect(live.create(9999).ok).toBe(false);
    const created = live.create(60);
    if (!created.ok) throw new Error("create failed");
    const { id, token } = created.value;
    expect(live.update(id, token, { iv: "short", data: blob.data })).toEqual({
      ok: false,
      status: 400,
    });
    expect(live.update(id, token, { ...blob, data: "<script>".repeat(4) }).ok).toBe(false);
    expect(live.update(id, token, blob).ok).toBe(true);
    now += 1000;
    expect(live.update(id, token, blob)).toEqual({ ok: false, status: 429 });
  });

  it("ends by itself", () => {
    let now = 0;
    const live = new LiveShares(() => now);
    const created = live.create(15);
    if (!created.ok) throw new Error("create failed");
    now += 15 * 60_000;
    expect(live.get(created.value.id)).toBeUndefined();
  });
});

function relay(shares: LiveShares) {
  return createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {} as never,
    live: { shares, limiter: new NoteLimiter(2, 100) },
  });
}

describe("/v1/live", () => {
  const app = relay(new LiveShares());
  const json = { "content-type": "application/json" };

  it("creates, updates, reads and stops a share", async () => {
    const res = await app.request("/v1/live", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ minutes: 15 }),
    });
    expect(res.status).toBe(201);
    const { id, token } = (await res.json()) as { id: string; token: string };
    const put = await app.request(`/v1/live/${id}`, {
      method: "PUT",
      headers: { ...json, authorization: `Bearer ${token}` },
      body: JSON.stringify(blob),
    });
    expect(put.status).toBe(204);
    const get = await app.request(`/v1/live/${id}`);
    expect(get.headers.get("cache-control")).toBe("no-store");
    expect(((await get.json()) as { data: string }).data).toBe(blob.data);
    const del = await app.request(`/v1/live/${id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(del.status).toBe(204);
    expect((await app.request(`/v1/live/${id}`)).status).toBe(404);
  });

  it("limits how many shares one client starts", async () => {
    const create = () =>
      app.request("/v1/live", {
        method: "POST",
        headers: { ...json, "x-client-ip": "203.0.113.9" },
        body: JSON.stringify({ minutes: 15 }),
      });
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(429);
  });
});

describe("waiting for a live position", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function start(live: LiveShares) {
    const created = live.create(15);
    if (!created.ok) throw new Error("create failed");
    const { id, token } = created.value;
    const version = live.get(id)?.version;
    if (!version) throw new Error("no version");
    return { id, token, version, path: `/v1/live/${id}` };
  }

  it("wakes all viewers on an accepted PUT, catches a change between GETs and wakes on stop", async () => {
    vi.useFakeTimers();
    const live = new LiveShares();
    const app = relay(live);
    const { id, token, path, version } = start(live);
    const watch = (after: string) => app.request(`${path}?after=${after}`);
    const waiting = [watch(version), watch(version)];
    await vi.advanceTimersByTimeAsync(0);
    expect(live.update(id, "wrong", blob).ok).toBe(false);
    expect(live.update(id, token, {}).ok).toBe(false);
    expect(live.get(id)?.version).toBe(version);
    expect(live.update(id, token, blob).ok).toBe(true);
    const first = live.get(id);
    expect(first?.version).toMatch(/^[\w-]{12}$/);
    expect(first?.version).not.toBe(version);
    for (const response of await Promise.all(waiting)) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual(first);
    }
    // A disconnected viewer gets only the newest blob, even with an older version.
    await vi.advanceTimersByTimeAsync(3000);
    live.update(id, token, { ...blob, data: "C".repeat(40) });
    const latest = (await (await watch(version)).json()) as LiveSnapshot;
    expect(latest).toEqual(live.get(id));
    expect(latest.data).not.toBe(blob.data);
    const stopped = watch(latest.version ?? "");
    await vi.advanceTimersByTimeAsync(0);
    expect(live.update(id, token, blob).ok).toBe(false);
    expect(live.stop(id, "wrong").ok).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    live.stop(id, token);
    const end = await stopped;
    expect(end.status).toBe(404);
    expect(end.headers.get("cache-control")).toBe("no-store");
    expect((await watch(version)).status).toBe(404);
  });

  it("returns no body after a quiet wait, then ends at expiry even without a sweep", async () => {
    vi.useFakeTimers();
    const live = new LiveShares();
    const app = relay(live);
    const { id, token, path } = start(live);
    live.update(id, token, blob);
    const url = `${path}?after=${live.get(id)?.version}`;
    const quiet = app.request(url);
    await vi.advanceTimersByTimeAsync(12_000);
    const res = await quiet;
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 12_500);
    const last = app.request(url);
    await vi.advanceTimersByTimeAsync(501);
    expect((await last).status).toBe(404);
    expect(live.get(id)).toBeUndefined();
  });

  it("drops unused shares and releases their pending reads, including during a sweep", async () => {
    vi.useFakeTimers();
    const live = new LiveShares();
    const app = relay(live);
    const { path, version } = start(live);
    await vi.advanceTimersByTimeAsync(179_000);
    const last = app.request(`${path}?after=${version}`);
    await vi.advanceTimersByTimeAsync(1001);
    expect((await last).status).toBe(404);
    const another = start(live);
    const waiting = app.request(`${another.path}?after=${another.version}`);
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + 180_000);
    live.sweep();
    expect((await waiting).status).toBe(404);
  });

  it("bounds waits per share and overall, and frees slots, timers and listeners on disconnect", async () => {
    vi.useFakeTimers();
    const live = new LiveShares();
    const other = start(live);
    const signals: AbortController[] = [];
    const reads: Promise<void>[] = [];
    for (let i = 0; i < 8; i++) {
      const { id, version } = start(live);
      for (let j = 0; j < 16; j++) {
        const controller = new AbortController();
        signals.push(controller);
        reads.push(live.waitForChange(id, version, controller.signal));
      }
      await live.waitForChange(id, version, new AbortController().signal);
      expect(live.get(id)?.version).toBeUndefined();
    }
    expect(vi.getTimerCount()).toBe(128);
    await live.waitForChange(other.id, other.version, new AbortController().signal);
    expect(live.get(other.id)?.version).toBeUndefined();
    for (const controller of signals) {
      controller.abort();
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    }
    await Promise.all(reads);
    await live.waitForChange(other.id, other.version, AbortSignal.abort());
    expect(vi.getTimerCount()).toBe(0);
    expect(live.get(other.id)?.version).toBe(other.version);
  });
});

describe("clientKey", () => {
  it("keeps IPv4 addresses and groups IPv6 by /64", () => {
    expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("2001:db8:aa:bb:1:2:3:4")).toBe("2001:db8:aa:bb::/64");
    expect(clientKey("2001:db8:aa:bb::9")).toBe(clientKey("2001:db8:aa:bb:ffff::1"));
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(clientKey(undefined)).toBe("unknown");
  });
  it("believes the gateway's X-Client-IP only from the gateway's network", () => {
    expect(clientKey("198.51.100.7", "172.18.0.5")).toBe("198.51.100.7");
    expect(clientKey("198.51.100.7", "::ffff:127.0.0.1")).toBe("198.51.100.7");
    // straight from the internet: its own address, whatever the header says
    expect(clientKey("198.51.100.7", "203.0.113.20")).toBe("203.0.113.20");
  });
});

describe("unused shares", () => {
  it("are dropped when they never sent a position", () => {
    let now = 0;
    const live = new LiveShares(() => now);
    const unused = live.create(240);
    const used = live.create(240);
    if (!unused.ok || !used.ok) throw new Error("create failed");
    expect(live.update(used.value.id, used.value.token, blob).ok).toBe(true);
    now += 4 * 60_000;
    live.sweep();
    expect(live.get(unused.value.id)).toBeUndefined();
    expect(live.get(used.value.id)).toBeDefined();
  });

  it("are over after 3 minutes for the sender too, unless a first position came in time", () => {
    let now = 0;
    const live = new LiveShares(() => now);
    const late = live.create(15);
    const inTime = live.create(15);
    if (!late.ok || !inTime.ok) throw new Error("create failed");
    now = 3 * 60_000 - 1;
    expect(live.update(inTime.value.id, inTime.value.token, blob).ok).toBe(true);
    now += 1;
    // no sweep and no other share needed: the answer doesn't depend on who else shares
    expect(live.update(late.value.id, late.value.token, blob)).toEqual({ ok: false, status: 404 });
    expect(live.get(late.value.id)).toBeUndefined();
    // the other one now lasts as long as it was started for
    now = 15 * 60_000 - 1;
    expect(live.get(inTime.value.id)?.data).toBe(blob.data);
    now += 1;
    expect(live.get(inTime.value.id)).toBeUndefined();
  });
});
