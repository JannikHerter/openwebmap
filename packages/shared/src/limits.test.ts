import { describe, expect, it } from "vitest";
import { clientKey, limitsPrivateClients, RateLimiter } from "./limits.ts";

describe("clients on a private network", () => {
  it("are limited unless RATE_LIMIT_PRIVATE_CLIENTS=0", () => {
    expect(limitsPrivateClients({})).toBe(true);
    expect(limitsPrivateClients({ RATE_LIMIT_PRIVATE_CLIENTS: "1" })).toBe(true);
    expect(limitsPrivateClients({ RATE_LIMIT_PRIVATE_CLIENTS: "0" })).toBe(false);
  });

  it("pass without a bucket when they aren't limited, everyone else still has one", () => {
    const limiter = new RateLimiter(2, 0.001, false);
    const t0 = 1_000_000;
    // the development stack's e2e tests: the Docker host's address, through the gateway
    for (const client of ["172.18.0.1", "127.0.0.1", "10.1.2.3", "fd12:3456:789a:1::/64"])
      expect([1, 2, 3, 4].map(() => limiter.take(client, t0))).toEqual([true, true, true, true]);
    expect(limiter.size).toBe(0);
    for (const client of ["203.0.113.5", "2001:db8:0:0::/64", "unknown"])
      expect([1, 2, 3].map(() => limiter.take(client, t0))).toEqual([true, true, false]);
  });

  it("are limited by default", () => {
    const limiter = new RateLimiter(2, 0.001);
    expect([1, 2, 3].map(() => limiter.take("172.18.0.1", 1_000_000))).toEqual([true, true, false]);
  });
});

describe("what a limiter remembers", () => {
  it("is gone as soon as the bucket is full, not a whole day after a single request", () => {
    const aDay = new RateLimiter(2000, 2000 / 86_400);
    aDay.take("203.0.113.5", 0);
    aDay.take("203.0.113.6", 0, 1000);
    aDay.sweep(60_000);
    expect(aDay.size).toBe(1);
    aDay.sweep(43_200_000);
    expect(aDay.size).toBe(0);
  });

  it("isn't looked through again with every request of a crowd", () => {
    const limiter = new RateLimiter(2, 0.001);
    let sweeps = 0;
    const sweep = limiter.sweep.bind(limiter);
    limiter.sweep = (now) => {
      sweeps++;
      sweep(now);
    };
    for (let i = 0; i < 30_000; i++) limiter.take(`client ${i}`, 0);
    expect(limiter.size).toBe(30_000);
    expect(sweeps).toBe(2);
  });
});

describe("clientKey", () => {
  it("takes the address of a client on the private network that doesn't say who it is", () => {
    // a dev server's proxy straight to the service (no gateway, no X-Client-IP)
    expect(clientKey(undefined, "172.18.0.1")).toBe("172.18.0.1");
    expect(clientKey(undefined, "::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(clientKey(undefined, "::1")).toBe("::1");
    expect(clientKey("  ", "10.0.0.2")).toBe("10.0.0.2");
    // the gateway's header still wins, and without either the client stays unknown
    expect(clientKey("198.51.100.7", "172.18.0.5")).toBe("198.51.100.7");
    expect(clientKey(undefined)).toBe("unknown");
    expect(clientKey(undefined, "203.0.113.20")).toBe("203.0.113.20");
  });
});
