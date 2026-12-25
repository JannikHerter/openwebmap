// scripts/data/sharing-feeds.py and its list: the shared bikes, scooters and cars of the region.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  header?: string;
}
const json = (env?: Record<string, string>) => JSON.parse(run(["json"], env).out) as Entry[];

const systems = readFileSync(join(SCRIPTS, "sharing-feeds.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as Record<string, string>);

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
      if (s.licence?.startsWith("ODbL"))
        expect(s.licence_at, id).toMatch(/^https:\/\/transport\.data\.gouv\.fr\/datasets\//);
    }
    const used = systems.filter((s) => !s.off);
    expect(new Set(used.map((s) => s.url)).size).toBe(used.length);
  });

  it("names an operator once for all its systems, with a licence the apps can link", () => {
    const byName = new Map<string, Set<string>>();
    for (const { id, credit } of json()) {
      expect(licenseUrl(credit.licence), id).toMatch(/^https:/);
      byName.set(credit.name, (byName.get(credit.name) ?? new Set()).add(JSON.stringify(credit)));
    }
    // (an authority can have records of its own for each of its networks)
    for (const name of ["nextbike", "Donkey Republic", "JCDecaux", "Beryl", "MobiData BW", "Entur"])
      expect(byName.get(name)?.size, name).toBe(1);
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

  it("gives MOTIS no system that needs a header, and the service its name", () => {
    const entur = json().filter((s) => s.header);
    expect(new Set(entur.map((s) => s.header))).toEqual(new Set(["ET-Client-Name"]));
    expect(entur.every((s) => s.url.startsWith("https://api.entur.io/"))).toBe(true);
    const lines = run(["shell"]).out.trim().split("\n");
    expect(lines.length).toBe(json().length - entur.length);
    expect(lines.join("\n")).not.toContain("entur");
    expect(lines.every((l) => l.split("|").length === 4)).toBe(true);
  });
});

describe("sharing-feeds.py check", () => {
  const check = (feeds: unknown) => {
    const file = join(dir, "gbfs-feeds.json");
    writeFileSync(file, JSON.stringify(feeds));
    return run(["check", file]);
  };
  it("takes its own list, a part of it and one from before the credits", () => {
    const all = json();
    expect(check(all).code).toBe(0);
    expect(check([]).code).toBe(0);
    expect(check(all.filter((s) => !s.header).map(({ id, url }) => ({ id, url }))).code).toBe(0);
  });
  it("refuses any address, header or field it doesn't know", () => {
    const [a] = json();
    const entur = json().find((s) => s.header);
    const { header: _, ...bare } = entur as Entry;
    for (const bad of [
      { ...a, url: "https://elsewhere.example/gbfs.json" },
      { ...a, id: "other" },
      { ...a, id: [1] },
      { ...a, header: "Authorization" },
      { ...a, more: 1 },
      bare, // it would be asked without its header
      null,
    ]) {
      const r = check([bad]);
      expect(r.code, JSON.stringify(bad)).toBe(1);
      expect(r.err).toContain("is not a feed this box lists");
    }
    expect(check([a, a]).err).toContain("an id twice");
    expect(check({}).err).toContain("not a list");
  });
});
