import { TRANSIT_CREDITS, type TransitCredits } from "@openwebmap/shared/transit-attribution";
import { describe, expect, it } from "vitest";
import { creditsPage } from "../src/credits.ts";
import type { FeedConfig, FeedStatus } from "../src/gbfs/types.ts";
import type { MotisItinerary } from "../src/motis.ts";
import { type AppDeps, createApp } from "../src/server.ts";
import { creditVehicles, sharingCredits, sharingPublishers } from "../src/sharing-credits.ts";
import { FakeMotis, FakeValhalla } from "./fakes.ts";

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

  it("are the service's whole list when one isn't known, or there is no vehicle", () => {
    expect(creditVehicles([trip("nextbike-kg"), trip("old")], credits)).toBeUndefined();
    expect(creditVehicles([trip(undefined)], credits)).toBeUndefined();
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
        "/api/v6/plan?fromPlace=52.1,13.1&toPlace=52.2,13.2&directModes=RENTAL",
      );
      return ((await r.json()) as { credits: TransitCredits }).credits;
    };
    expect((await ask({ sharingCredits: credits })).sharing).toEqual([paris]);
    expect((await ask({})).sharing).toEqual(TRANSIT_CREDITS.sharing);
    // without a vehicle: an app can still show one of the answer before, whose licence is the ODbL
    const none = { sharingCredits: credits, rental: { plan: async () => ({ direct: [] }) } };
    expect((await ask(none as unknown as Partial<AppDeps>)).sharing).toEqual([
      ...TRANSIT_CREDITS.sharing,
      paris,
    ]);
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
