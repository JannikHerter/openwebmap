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

describe("clientKey", () => {
  it("keeps IPv4 addresses and groups IPv6 by /64", () => {
    expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("2001:db8:aa:bb:1:2:3:4")).toBe("2001:db8:aa:bb::/64");
    expect(clientKey("2001:db8:aa:bb::9")).toBe(clientKey("2001:db8:aa:bb:ffff::1"));
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });
  it("believes the gateway's X-Client-IP only from the gateway's network", () => {
    expect(clientKey("198.51.100.7", "::ffff:127.0.0.1")).toBe("198.51.100.7");
    // straight from the internet: its own address, whatever the header says
    expect(clientKey("198.51.100.7", "203.0.113.20")).toBe("203.0.113.20");
  });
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
