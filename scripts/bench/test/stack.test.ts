import { describe, expect, it } from "vitest";
import { grown, parseHost, parseUsage } from "../stack/cgroups.ts";
import { citiesOf, EUROPE } from "../stack/places.ts";
import { compare, report, summarize } from "../stack/report.ts";
import { board, plan, schedule, tile, typedText, typing } from "../stack/requests.ts";
import { carTrip, distanceM, rng } from "../valhalla-requests.ts";

describe("cities", () => {
  it("has a city with a position in each country, and picks countries", () => {
    for (const c of EUROPE) {
      expect(c.country).toMatch(/^[a-z]{2}$/);
      expect(c.weight).toBeGreaterThan(0);
      expect(c.at[0]).toBeGreaterThan(-25);
      expect(c.at[0]).toBeLessThan(35);
      expect(c.at[1]).toBeGreaterThan(34);
      expect(c.at[1]).toBeLessThan(66);
    }
    expect(new Set(citiesOf("de NL").map((c) => c.country))).toEqual(new Set(["de", "nl"]));
    expect(citiesOf("all")).toBe(EUROPE);
    expect(() => citiesOf("de xx")).toThrow("xx");
  });
});

describe("requests", () => {
  const cities = citiesOf("de nl be lu at ch li");
  const time = "2027-01-13T06:30:00Z";

  it("are the same for the same seed", () => {
    const some = () => {
      const rand = rng(5);
      return [carTrip(rand, cities), plan(rand, cities, time), board(rand, cities, time)];
    };
    expect(some()).toEqual(some());
  });

  it("name a plan's distance as it is", () => {
    const rand = rng(1);
    const kinds = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = plan(rand, cities, time);
      kinds.add(p.kind);
      const q = new URL(p.calls[0]?.path ?? "", "http://x").searchParams;
      const at = (k: string): [number, number] => {
        const [lat = 0, lon = 0] = (q.get(k) ?? "").split(",").map(Number);
        return [lon, lat];
      };
      const km = distanceM(at("fromPlace"), at("toPlace")) / 1000;
      if (p.kind === "plan in a city") expect(km).toBeLessThan(6);
      else if (p.kind === "plan 30-300 km") expect(km).toBeLessThan(307);
      else expect(km).toBeGreaterThan(290);
    }
    expect(kinds.size).toBe(3);
  });

  it("type a found address round by round, up to four requests at once", () => {
    const text = typedText({
      street: "Rue de la Gare",
      housenumber: "12",
      city: "Esch",
      name: "X",
    });
    expect(text).toBe("Rue de la Gare 12 Esch");
    const rounds = typing(text ?? "", [6, 49.5]);
    expect(rounds[0]?.calls.map((c) => new URL(c.path, "http://x").searchParams.get("q"))).toEqual([
      "Rue",
      "Rue",
      "Rue",
    ]);
    expect(rounds.at(-1)?.calls).toHaveLength(4);
    expect(typedText({ name: "Vaduz", city: "Vaduz" })).toBe("Vaduz");
    expect(typedText({})).toBeUndefined();
  });

  it("ask for tiles inside the archive", () => {
    const rand = rng(3);
    for (let i = 0; i < 100; i++) {
      const range = tile(rand, 1_000_000).calls[0]?.headers?.range ?? "";
      const [from = -1, to = -1] = range.replace("bytes=", "").split("-").map(Number);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);
      expect(to).toBeLessThan(1_000_000);
    }
  });

  it("arrive at the asked rate, in order", () => {
    const plan = schedule(rng(1), { route: 60, match: 600 }, 10, 600);
    const of = (s: string) => plan.filter((a) => a.stream === s).length;
    expect(of("route") / 6000).toBeCloseTo(1, 1);
    expect(of("match") / 60_000).toBeCloseTo(1, 1);
    expect(plan.every((a, i) => i === 0 || a.at >= (plan[i - 1]?.at ?? 0))).toBe(true);
    expect(plan.at(-1)?.at).toBeLessThan(600_000);
  });
});

describe("container usage", () => {
  it("reads cgroup files", () => {
    const usage = parseUsage({
      stat: "anon 104857600\nfile 209715200\npgmajfault 12\nworkingset_refault_file 512\n",
      events: "low 0\nhigh 0\nmax 55\noom 1\noom_kill 1\n",
      cpu: "usage_usec 2500000\nuser_usec 1\n",
      // (packed files: the loop device's reads are the disk's too)
      io: "7:0 rbytes=1048576 wbytes=0\n8:0 rbytes=2097152 wbytes=5\n",
    });
    expect(usage).toEqual({
      anonMB: 100,
      fileMB: 200,
      majorFaults: 12,
      readMB: 2,
      refaultMB: 2,
      cpuS: 2.5,
      atLimit: 55,
      oomKills: 1,
    });
  });

  it("counts on after a restart, when the counters begin at 0 again", () => {
    expect(grown(10, 14)).toBe(4);
    expect(grown(10, 3)).toBe(3);
  });

  it("reads the machine's memory, pressure and CPU time", () => {
    expect(
      parseHost({
        meminfo: "MemTotal: 16000000 kB\nMemAvailable:    2048000 kB\n",
        memory: "some avg10=0.00 total=9000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=5000\n",
        io: "some avg10=0.00 total=9000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=7000\n",
        stat: "cpu  100 0 200 900 50 10 90 0 0 0\ncpu0 1 1 1 1\n",
      }),
    ).toEqual({ availableMB: 2000, memoryStallMs: 5, ioStallMs: 7, busyS: 4 });
  });
});

describe("report", () => {
  it("counts failed requests, with the time they took", () => {
    const phase = summarize({
      label: "10×",
      startedAt: "",
      seconds: 60,
      answers: [
        ...Array.from({ length: 98 }, () => ({ kind: "walk", ms: 20, ok: true })),
        { kind: "walk", ms: 45_000, ok: false },
        { kind: "walk", ms: 45_000, ok: false },
      ],
      errors: { "walk: timeout": 2 },
      emptyPlans: 0,
      generatorCpuS: 6,
      usage: {
        containers: {
          motis: {
            anonPeakMB: 2000,
            fileMB: 10,
            majorFaults: 5,
            readMB: 7,
            refaultMB: 6,
            cpuS: 1,
            atLimit: 3,
            oomKills: 1,
            restarts: 1,
          },
        },
        host: { availableMinMB: 500, memoryStallMs: 600, ioStallMs: 0, busyS: 120 },
      },
    });
    expect(phase.latency.walk).toEqual({
      max: 45_000,
      n: 100,
      failed: 2,
      p50: 20,
      p95: 20,
      p99: 45_000,
    });
    const text = report([phase]);
    expect(text).toContain("| walk | 20 / 20 / 45,000 (100, **2 failed**) |");
    expect(text).toContain("walk: timeout ×2");
    expect(text).toContain("| motis | 2,000 / 10; 7, 6 again; 5; 1 s; 3; **1 (1)** |");
    expect(text).toContain("1.0 / 0.0");
    expect(text).toContain("2.0 (0.1)");
  });

  it("puts the same load on two datasets next to each other", () => {
    const phase = (label: string, ms: number, ok = true) =>
      summarize({
        label,
        startedAt: "",
        seconds: 1,
        answers: [{ kind: "walk", ms, ok }],
        errors: {},
        emptyPlans: 0,
        generatorCpuS: 0,
        usage: {
          containers: {},
          host: { availableMinMB: 0, memoryStallMs: 0, ioStallMs: 0, busyS: 0 },
        },
      });
    const text = compare([phase("warm", 20), phase("30×", 1)], [phase("warm", 40, false)]);
    expect(text).toContain("|  | warm |\n");
    expect(text).toContain("| walk | 20 → 40 / 20 → 40 (**1 failed**) |");
  });
});
