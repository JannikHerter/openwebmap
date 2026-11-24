import { describe, expect, it } from "vitest";
import { LiveShares } from "../src/live.ts";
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

describe("/v1/live", () => {
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {} as never,
    live: { shares: new LiveShares(), limiter: new NoteLimiter(2, 100) },
  });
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
        headers: { ...json, "x-forwarded-for": "203.0.113.9" },
        body: JSON.stringify({ minutes: 15 }),
      });
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(429);
  });
});

describe("clientKey", () => {
  it("keeps IPv4 addresses and groups IPv6 by /64", () => {
    expect(clientKey("203.0.113.9, 10.0.0.1")).toBe("203.0.113.9");
    expect(clientKey("2001:db8:aa:bb:1:2:3:4")).toBe("2001:db8:aa:bb::/64");
    expect(clientKey("2001:db8:aa:bb::9")).toBe(clientKey("2001:db8:aa:bb:ffff::1"));
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(clientKey(undefined)).toBe("unknown");
  });
  it("believes X-Forwarded-For only from the gateway's network", () => {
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
});
