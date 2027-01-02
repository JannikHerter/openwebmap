import { describe, expect, it } from "vitest";
import { feedDomain, feedUrlProblem, registrableDomain } from "../src/gbfs/urls.ts";

describe("registrableDomain", () => {
  it("last two labels, three below the usual ccTLD second levels", () => {
    expect(registrableDomain("di.esel.ac")).toBe("esel.ac");
    expect(registrableDomain("api.mobidata-bw.de")).toBe("mobidata-bw.de");
    expect(registrableDomain("gbfs.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("api.voi.com")).toBe("voi.com");
    expect(registrableDomain("co.uk")).toBe("co.uk");
    expect(registrableDomain("localhost")).toBeUndefined();
    expect(registrableDomain("10.0.0.1")).toBeUndefined();
  });
});

describe("feedUrlProblem", () => {
  const feed = "https://di.esel.ac/gbfs/gbfs.json";
  it("allows the configured host and hosts on its registrable domain", () => {
    expect(feedUrlProblem(feed, "https://di.esel.ac/gbfs/x.json")).toBeUndefined();
    expect(feedUrlProblem(feed, "https://esel.ac/gbfs/x.json")).toBeUndefined();
    expect(feedUrlProblem(feed, "https://cdn.esel.ac:8443/x.json")).toBeUndefined();
    expect(feedUrlProblem(feed, "https://ESEL.AC./x.json")).toBeUndefined();
    const nb = "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json";
    expect(feedUrlProblem(nb, "https://gbfs.nextbike.net/maps/x.json")).toBeUndefined();
  });
  it("rejects other domains, internal hosts and IPs", () => {
    for (const url of [
      "https://evil.example/x.json",
      "https://notesel.ac/x.json",
      "https://esel.ac.evil.example/x.json",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/x",
      "https://[fd00::1]/x",
      "https://127.0.0.1/x",
      "https://2130706433/x", // 127.0.0.1 as one number
      "https://localhost/x",
      "https://valhalla:8002/route",
      "https://motis:8080/api",
      "https://x.localhost/x",
      "https://user:pw@esel.ac/x.json",
      "not a url",
    ]) {
      expect(feedUrlProblem(feed, url), url).toBeDefined();
    }
  });
  it("https only, unless the configured feed is http", () => {
    expect(feedUrlProblem(feed, "http://esel.ac/x.json")).toBe("http not allowed");
    expect(feedUrlProblem(feed, "ftp://esel.ac/x.json")).toBe("ftp not allowed");
    expect(feedUrlProblem("http://a.example.org/gbfs", "http://b.example.org/x")).toBeUndefined();
  });
  it("an IP or single-label configured host allows only itself", () => {
    expect(feedUrlProblem("http://localhost:9000/gbfs", "http://localhost:9000/x")).toBeUndefined();
    expect(feedUrlProblem("http://localhost:9000/gbfs", "http://valhalla:8002/x")).toBeDefined();
    expect(feedUrlProblem("http://10.0.0.5/gbfs", "http://10.0.0.5/x")).toBeUndefined();
    expect(feedUrlProblem("http://10.0.0.5/gbfs", "http://0.5/x")).toBeDefined();
  });
  it("keeps to its own name where everybody can have one", () => {
    const beryl = "https://beryl-gbfs-production.web.app/v2_2/Leeds/gbfs.json";
    expect(feedUrlProblem(beryl, "https://beryl-gbfs-production.web.app/x")).toBeUndefined();
    expect(feedUrlProblem(beryl, "https://evil.web.app/x")).toBeDefined();
    const fr = "https://transport.data.gouv.fr/gbfs/x/gbfs.json";
    expect(feedUrlProblem(fr, "https://proxy.transport.data.gouv.fr/x")).toBeUndefined();
    expect(feedUrlProblem(fr, "https://other.gouv.fr/x")).toBeDefined();
    expect([beryl, fr, "http://10.0.0.5/gbfs"].map(feedDomain)).toEqual([
      "beryl-gbfs-production.web.app",
      "data.gouv.fr",
      "10.0.0.5",
    ]);
  });
});
