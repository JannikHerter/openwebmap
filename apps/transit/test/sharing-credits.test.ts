import { TRANSIT_CREDITS, type TransitCredits } from "@openwebmap/shared/transit-attribution";
import { describe, expect, it } from "vitest";
import { creditsPage } from "../src/credits.ts";
import { packFeed } from "../src/gbfs/packed.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import type { FeedConfig, FeedStatus } from "../src/gbfs/types.ts";
import type { MotisItinerary } from "../src/motis.ts";
import { RentalPlanner } from "../src/rental.ts";
import { type AppDeps, createApp } from "../src/server.ts";
import { creditVehicles, sharingCredits, sharingPublishers } from "../src/sharing-credits.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

type Rental = NonNullable<AppDeps["rental"]>;

const nextbike = { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" };
const paris = { name: "Ville de Paris", licence: "ODbL 1.0", url: "https://a.example/velib" };
const FEEDS: FeedConfig[] = [
  { id: "nextbike-wr", url: "https://a.b/1", credit: nextbike },
  { id: "nextbike-kg", url: "https://a.b/2", credit: nextbike },
  { id: "velib-paris", url: "https://a.b/3", credit: paris },
  { id: "old", url: "https://a.b/4" },
];
const credits = sharingCredits(FEEDS);

const trip = (...providers: Array<string | undefined>) =>
  ({
    legs: providers.map((providerId) =>
      providerId ? { mode: "RENTAL", rental: Object.freeze({ providerId }) } : { mode: "WALK" },
    ),
  }) as unknown as MotisItinerary;

describe("the credits of shared vehicles", () => {
  it("name the publishers whose vehicles are in the answer, each once, and on their legs", () => {
    const trips = [trip(undefined, "nextbike-wr"), trip("nextbike-kg", undefined, "nextbike-wr")];
    expect(creditVehicles(trips, credits)).toEqual([nextbike]);
    expect(trips[1]?.legs[0]?.rental).toEqual({ providerId: "nextbike-kg", credit: nextbike });
    expect(creditVehicles([trip("velib-paris"), trip("nextbike-kg")], credits)).toEqual([
      paris,
      nextbike,
    ]);
  });

  it("are also those all apps name when one isn't known, or there is no vehicle", () => {
    const all = TRANSIT_CREDITS.sharing;
    expect(creditVehicles([trip("velib-paris"), trip("old")], credits)).toEqual([...all, paris]);
    expect(creditVehicles([trip(undefined)], credits)).toEqual(all);
  });

  it("come with a plan", async () => {
    // the ride all the way doesn't come from MOTIS
    const rental = { plan: async () => ({ direct: [trip("velib-paris")] }) } as unknown as Rental;
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] }));
    const ask = async (deps: Partial<AppDeps>) => {
      const app = createApp({
        motis: motis.asMotis(),
        valhalla: new FakeValhalla([]),
        rental,
        maxPrePostS: 1800,
        maxDirectS: 7200,
        ...deps,
      });
      const r = await app.request(
        "/api/v6/plan?fromPlace=52.1,13.1&toPlace=52.2,13.2&directModes=RENTAL&credits=1",
      );
      return ((await r.json()) as { credits: TransitCredits }).credits;
    };
    expect((await ask({ sharingCredits: credits })).sharing).toEqual([paris]);
    expect((await ask({})).sharing).toEqual(TRANSIT_CREDITS.sharing);
    const none = { sharingCredits: credits, rental: { plan: async () => ({ direct: [] }) } };
    expect((await ask(none as unknown as Partial<AppDeps>)).sharing).toEqual(
      TRANSIT_CREDITS.sharing,
    );
  });

  it("are all on the page, with the day of the newest data, in each language", () => {
    const status = [
      { feedId: "nextbike-wr", lastUpdate: "2026-12-24T10:00:00.000Z" },
      { feedId: "nextbike-kg", lastUpdate: "2026-12-25T10:00:00.000Z" },
    ] as FeedStatus[];
    const all = sharingPublishers(FEEDS, status);
    expect(all).toEqual([{ ...nextbike, updated: "2026-12-25T10:00:00.000Z" }, paris]);
    const page = creditsPage([], "de", all);
    expect(page).toContain('<h2 id="sharing">Geteilte Räder, Roller und Autos</h2>');
    expect(page).toContain(
      '<a href="https://www.nextbike.de" rel="noopener noreferrer">nextbike</a></bdi></td><td><a href="https://creativecommons.org/publicdomain/zero/1.0/"',
    );
    expect(page).toContain(">25.12.2026</time>");
    expect(page).toContain('href="https://opendatacommons.org/licenses/odbl/1-0/"');
    const titles = ["en", "de", "nl", "fr", "tr", "ar"].map(
      (l) => /<h2 id="sharing">(.*?)<\/h2>/.exec(creditsPage([], l, all))?.[1],
    );
    expect(new Set(titles).size).toBe(6);
    expect(creditsPage([], "de")).not.toContain('id="sharing"');
  });
});

describe("an app that can't name every publisher", () => {
  const from = { lat: 48.85, lon: 2.35 };
  const to = offset(from, 0, 2000);
  const time = new Date("2026-12-25T10:00:00Z");
  /** One bike each, the ones an old app can't credit nearest: they'd be the fastest offers. */
  const SYSTEMS = [
    ["velib", "Ville de Paris", "ODbL 1.0"],
    ["ecovelo", "Ecovelo", "Licence Ouverte 2.0"],
    ["oslo", "Oslo Bysykkel", "NLOD 2.0"],
    ["beryl", "Beryl", "CDLA-Permissive-2.0"],
    ["jcdecaux", "JCDecaux", "Licence Ouverte 1.0"],
    ["callabike", "MobiData BW", "DL-DE-BY-2.0"],
    ["free", "Somebody new", "CC0"],
  ] as const;
  const FOR_OLD_APPS = ["callabike", "free", "jcdecaux"];
  const bikes = SYSTEMS.map((_, i) => offset(from, 0, 40 + 20 * i));

  function service(withCredits = true) {
    const store = new GbfsStore({ now: () => time.getTime() });
    const asked = new Set<string>();
    store.pollOnDemand(async (ids) => {
      for (const id of ids) asked.add(id);
    }, 1200);
    SYSTEMS.forEach(([id], i) => {
      const type = {
        id: "bike",
        name: "Bike",
        formFactor: "BICYCLE",
        propulsionType: "HUMAN",
      } as const;
      const at = bikes[i] as (typeof bikes)[number];
      const bike = { id: "1", ...at, vehicleTypeId: "bike", isReserved: false, isDisabled: false };
      store.update(
        id,
        packFeed({
          vehicleStatusAt: time.getTime(),
          vehicleStatusTtlS: 60,
          vehicleStatus: [bike],
          vehicleTypes: [{ ...type, returnConstraint: "NONE" }],
        }),
      );
    });
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
    const valhalla = new FakeValhalla([...bikes, to]);
    const app = createApp({
      motis,
      valhalla,
      rental: new RentalPlanner(store, motis, valhalla),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      sharingCredits: withCredits
        ? new Map(SYSTEMS.map(([id, name, licence]) => [id, { name, licence }]))
        : new Map(),
    });
    const ask = async (query: string, userAgent: string) => {
      const r = await app.request(`/api/v6/plan?${query}`, {
        headers: { "User-Agent": userAgent, Accept: "application/json" },
      });
      const { direct, credits } = (await r.json()) as {
        direct: MotisItinerary[];
        credits: TransitCredits;
      };
      const providers = direct.flatMap((d) => d.legs.flatMap((l) => l.rental?.providerId ?? []));
      return { providers: providers.sort(), credits: credits.sharing };
    };
    return { ask, asked };
  }

  const places = `fromPlace=${from.lat},${from.lon}&toPlace=${to.lat},${to.lon}`;
  // what the apps send, from their code at each release (planQuery, planUrl, directRentals)
  const trip =
    `${places}&arriveBy=false&maxPreTransitTime=900&maxPostTransitTime=900&directModes=WALK%2CRENTAL` +
    "&maxDirectTime=1200&language=fr&numItineraries=5&searchWindow=3600&detailedTransfers=false" +
    `&joinInterlinedLegs=false&time=${time.toISOString()}` +
    "&preTransitModes=WALK%2CRENTAL&postTransitModes=WALK%2CRENTAL";
  const now = `${places}&preTransitModes=&postTransitModes=&directModes=RENTAL&maxDirectTime=3600&time=${time.toISOString()}`;
  const ANDROID = "okhttp/4.12.0"; // every release
  const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0";

  it.each([
    ["Android 0.1 to 0.9: a trip", trip, ANDROID],
    ["Android 0.9: a bike now", now, ANDROID],
    ["an old web tab: a trip", `${trip}&missedChanges=true`, FIREFOX],
    ["an old web tab: a bike now", now, FIREFOX],
  ])("%s has only vehicles whose publisher it names, or CC0", async (_, query, userAgent) => {
    const { ask, asked } = service();
    const old = await ask(query, userAgent);
    expect(old.providers).toEqual(FOR_OLD_APPS);
    // 0.9 shows them also under a trip from the answer before
    expect(old.credits).toEqual(TRANSIT_CREDITS.sharing);
    expect([...asked].sort()).toEqual(FOR_OLD_APPS);
  });

  it.each([
    ["Android: a trip", `${trip}&credits=1`, ANDROID],
    ["Android: a bike now", `${now}&credits=1`, ANDROID],
    ["web: a trip", `${trip}&credits=1&missedChanges=true`, FIREFOX],
    ["web: a bike now", `${now}&credits=1`, FIREFOX],
  ])("%s has them all from an app that names each leg's publisher", async (_, query, userAgent) => {
    const { ask, asked } = service();
    const all = await ask(query, userAgent);
    // (the fastest three)
    expect(all.providers).toEqual(["ecovelo", "oslo", "velib"]);
    expect(all.credits.map((c) => c.name).sort()).toEqual([
      "Ecovelo",
      "Oslo Bysykkel",
      "Ville de Paris",
    ]);
    expect(asked.size).toBe(SYSTEMS.length);
  });

  it("doesn't share an answer that is being computed for a newer one", async () => {
    const { ask } = service();
    const both = [ask(`${trip}&credits=1`, ANDROID), ask(trip, ANDROID)] as const;
    const [all, old] = await Promise.all(both);
    expect(all.providers).toEqual(["ecovelo", "oslo", "velib"]);
    expect(old.providers).toEqual(FOR_OLD_APPS);
  });

  it("has all systems of a feed list from before the credits: they are all of its publishers", async () => {
    expect((await service(false).ask(trip, ANDROID)).providers).toHaveLength(3);
  });
});
