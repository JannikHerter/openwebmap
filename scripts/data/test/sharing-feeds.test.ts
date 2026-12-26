// scripts/data/sharing-feeds.py and its list: the shared bikes, scooters and cars of the region.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forOldApps } from "../../../apps/transit/src/sharing-credits.ts";
import { licenseUrl } from "../../../packages/shared/src/licenses.ts";

const SCRIPTS = resolve(import.meta.dirname, "..");
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-sharing-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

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

  it("has the systems that need a header only where an older service doesn't look", () => {
    const entur = withHeader();
    expect(new Set(entur.map((s) => s.header))).toEqual(new Set(["ET-Client-Name"]));
    expect(json().filter((s) => s.header || s.url.includes("entur"))).toEqual([]);
    expect(entur.every((s) => s.url.startsWith("https://api.entur.io/"))).toBe(true);
    const lines = run(["shell"]).out.trim().split("\n");
    expect(lines.length).toBe(json().length);
    expect(lines.join("\n")).not.toContain("entur");
    expect(lines.every((l) => l.split("|").length === 4)).toBe(true);
  });
});

describe("sharing-feeds.py check", () => {
  const check = (feeds: unknown, header?: unknown) => {
    const files = [join(dir, "gbfs-feeds.json"), join(dir, "gbfs-header-feeds.json")] as const;
    writeFileSync(files[0], JSON.stringify(feeds));
    rmSync(files[1], { force: true });
    if (header !== undefined) writeFileSync(files[1], JSON.stringify(header));
    return run(["check", ...files]);
  };
  it("takes its own list, a part of it and one from before the credits", () => {
    const all = json();
    expect(check(all, withHeader()).code).toBe(0);
    expect(check(all, []).code).toBe(0);
    expect(check(all).code).toBe(0);
    expect(check([]).code).toBe(0);
    expect(check(all.map(({ id, url }) => ({ id, url }))).code).toBe(0);
  });
  it("refuses any address, header or field it doesn't know", () => {
    const [a] = json();
    const [entur] = withHeader();
    const { header: _, ...bare } = entur as Entry;
    for (const bad of [
      { ...a, url: "https://elsewhere.example/gbfs.json" },
      { ...a, id: "other" },
      { ...a, id: [1] },
      { ...a, header: "Authorization" },
      { ...a, more: 1 },
      { ...a, every: 60 },
      { ...a, docks: true }, // its stations that say 0 would take no bikes back
      { ...a, credit: { ...a?.credit, licence: "CC0" } }, // older apps would show it unnamed
      { ...a, country: "xx" },
      { id: a?.id },
      bare, // it would be asked without its header
      entur, // the same, by an older service
      null,
    ]) {
      const r = check([bad]);
      expect(r.code, JSON.stringify(bad)).toBe(1);
      expect(r.err).toContain("is not a feed this box lists");
    }
    for (const bad of [bare, { ...entur, header: "Authorization" }, a])
      expect(check([], [bad]).err).toContain("gbfs-header-feeds.json: ");
    expect(check([a, a]).err).toContain("an id twice");
    expect(check({}).err).toContain("not a list");
  });
});
