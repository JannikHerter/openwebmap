import { describe, expect, it } from "vitest";
import { stateFromUrl } from "./url.ts";

describe("stateFromUrl (public transport)", () => {
  it("restores mode=transit with a departure / arrival time", () => {
    const s = stateFromUrl(
      "?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit&at=2026-11-23T07:30:00.000Z&arrive=1",
    );
    expect(s.view).toBe("directions");
    expect(s.mode).toBe("transit");
    expect(s.waypoints.map((w) => w?.name)).toEqual(["Köln Hbf", "Düsseldorf Hbf"]);
    expect(s.transitTime).toEqual({ arriveBy: true, time: Date.parse("2026-11-23T07:30:00Z") });
  });

  it("leaves now without a time, and ignores a broken one", () => {
    expect(stateFromUrl("?dir=6.95,50.94;6.79,51.22&mode=transit").transitTime).toEqual({
      arriveBy: false,
    });
    expect(stateFromUrl("?dir=6.95,50.94;6.79,51.22&mode=transit&at=soon").transitTime).toEqual({
      arriveBy: false,
    });
  });

  it("restores a place's category (stations show departures)", () => {
    const s = stateFromUrl("?place=6.958300,50.943000&name=Köln Hbf&osm=n123&cat=railway=station");
    expect(s.place?.category).toBe("railway=station");
    expect(stateFromUrl("?place=6.95,50.94&name=X&cat=<b>").place?.category).toBeUndefined();
  });

  it("keeps 'reachable within' on street modes", () => {
    expect(stateFromUrl("?reach=6.95,50.94&name=Köln&mode=transit&min=15").mode).toBe("auto");
  });
});
