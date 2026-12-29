// scripts/data/sharing-feeds.py and its list: the shared bikes, scooters and cars of the region.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { forOldApps } from "../../../apps/transit/src/sharing-credits.ts";
import { licenseUrl } from "../../../packages/shared/src/licenses.ts";

const SCRIPTS = resolve(import.meta.dirname, "..");

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("python3", ["-I", join(SCRIPTS, "sharing-feeds.py"), ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

interface Entry {
  id: string;
  url: string;
  country: string;
  credit: { name: string; licence: string; url: string };
  docks?: boolean;
  every?: number;
  header?: string;
  name?: string;
  ownName?: true;
}
const json = (env?: Record<string, string>) => JSON.parse(run(["json"], env).out) as Entry[];
const withHeader = () => JSON.parse(run(["json-header"]).out) as Entry[];

const systems = readFileSync(join(SCRIPTS, "sharing-feeds.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as Record<string, string> & { docks?: true; every?: number });

describe("sharing-feeds.jsonl", () => {
  it("says for every system where it is, its licence and where that was read, and whom to name", () => {
    for (const s of systems) {
      const id = s.id ?? "";
      expect(id).toMatch(/^[\p{L}\p{N}_.-]+$/u);
      expect(s.country, id).toMatch(/^[a-z]{2}$/);
      for (const k of ["url", "licence_at", "credit_url"]) expect(s[k], id).toMatch(/^https:\/\//);
      expect(s.credit?.trim(), id).toBeTruthy();
      // share-alike: ODbL only with the French access point's conditions
      // (docs/data-sources/transit.md#licences-of-the-sharing-systems)
      if (s.every) expect(s.every_at, id).toMatch(/^https:\/\//);
      if (s.licence?.startsWith("ODbL"))
        expect(s.licence_at, id).toMatch(/^https:\/\/transport\.data\.gouv\.fr\/datasets\//);
    }
    const used = systems.filter((s) => !s.off);
    expect(new Set(used.map((s) => s.url)).size).toBe(used.length);
  });

  it("names an operator once for all its systems, with a licence the apps can link", () => {
    const byName = new Map<string, Set<string>>();
    for (const { id, credit } of [...json(), ...withHeader()]) {
      expect(licenseUrl(credit.licence), id).toMatch(/^https:/);
      byName.set(credit.name, (byName.get(credit.name) ?? new Set()).add(JSON.stringify(credit)));
    }
    // (an authority can have records of its own for each of its networks)
    for (const name of ["nextbike", "Donkey Republic", "JCDecaux", "Beryl", "MobiData BW", "Entur"])
      expect(byName.get(name)?.size, name).toBe(1);
  });

  it("hands on the names of the systems that the apps call by them", () => {
    const named = systems.filter((s) => !s.off && "ownName" in s);
    const passed = [...json(), ...withHeader()].filter((f) => f.ownName === true);
    const names = (l: Array<{ id?: string; name?: string }>) => l.map((f) => [f.id, f.name]).sort();
    expect(names(passed)).toEqual(names(named));
    for (const f of passed) expect(f.name, f.id).toBeTruthy();
    expect(passed.some((f) => f.header) && passed.some((f) => !f.header)).toBe(true);
  });

  it("gives apps from before `credits=1` only what is CC0 or from a publisher they name", () => {
    const all = [...json(), ...withHeader()];
    const old = all.filter(({ id }) => forOldApps(new Map(all.map((f) => [f.id, f.credit])))(id));
    const names = old.filter((f) => f.credit.licence !== "CC0").map((f) => f.credit.name);
    expect([...new Set(names)].sort()).toEqual(["JCDecaux", "MobiData BW", "esel.ac"]);
    // most of them: two of the five are CC0
    expect(old.filter((f) => f.credit.licence === "CC0").length).toBeGreaterThan(100);
  });

  it("has only the systems of the countries that are served, and none that is off", () => {
    const all = json();
    expect(all.length).toBeGreaterThan(300);
    const off = new Set(systems.filter((s) => s.off).map((s) => s.id));
    expect(all.filter((s) => off.has(s.id))).toEqual([]);
    const benelux = json({ REGION_COUNTRIES: "lu be" });
    expect(new Set(benelux.map((s) => s.country))).toEqual(new Set(["be", "lu"]));
    expect(json({ REGION_COUNTRIES: "li" })).toEqual([]);
  });

  it("leaves Bolt out of trips until use of the operator name is cleared across the bundles", () => {
    const feeds = [...json(), ...withHeader()];
    expect(feeds.filter((f) => f.url.includes("/bolt"))).toEqual([]);
  });

  it("has the systems that need a header only where an older service doesn't look", () => {
    const hosts: Record<string, string> = {
      "Client-Identifier": "gbfs.urbansharing.com",
      "ET-Client-Name": "api.entur.io",
      Authorization: "sharedmobility.ch",
    };
    const apart = withHeader();
    // (a header's value goes to one publisher only)
    for (const s of apart) expect(new URL(s.url).host, s.id).toBe(hosts[s.header ?? ""]);
    expect(new Set(apart.map((s) => s.header))).toEqual(new Set(Object.keys(hosts)));
    const plain = json().filter(
      (s) => s.header || Object.values(hosts).includes(new URL(s.url).host),
    );
    expect(plain).toEqual([]);
    const lines = run(["shell"]).out.trim().split("\n");
    expect(lines.length).toBe(json().length);
    expect(lines.join("\n")).not.toMatch(/entur|sharedmobility|urbansharing/);
    expect(lines.every((l) => l.split("|").length === 4)).toBe(true);
  });
});
