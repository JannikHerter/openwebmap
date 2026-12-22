import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { admission } from "./admission.ts";

const entry = (tags: Record<string, string>, category = "tourism=museum") =>
  admission({
    id: "N1",
    name: "x",
    lngLat: [6, 50],
    category,
    osm: { type: "node", id: 1 },
    tags,
  } as Place);

describe("admission", () => {
  it("links mapped tickets at any attraction, else the venue's website for its prices", () => {
    const website = "https://www.mundaneum.org/";
    const booking = "https://mundaneum.org/billetterie/";
    const tickets = { label: "ticketsAt", url: booking, site: "mundaneum.org" };
    const prices = { label: "checkPrices", url: website, site: "mundaneum.org" };
    expect(entry({ fee: "yes", website, "reservation:website": booking })?.link).toEqual(tickets);
    expect(entry({ "website:booking": booking })).toEqual({ link: tickets });
    expect(entry({ fee: "yes", website })?.link).toEqual(prices);
    expect(entry({ fee: "yes", "contact:website": website })?.link).toEqual(prices);
    // nothing to pay, or nothing known about it: the card's website row is enough
    expect(entry({ fee: "no", website })?.link).toBeUndefined();
    expect(entry({ website })).toBeUndefined();
    expect(entry({ fee: "yes", "website:booking": "javascript:alert(1)" })?.link).toBeUndefined();
  });

  it("keeps conditions and units from becoming a flat price or a promise of free entry", () => {
    expect(entry({ fee: "yes", charge: "5 EUR" })?.charge).toBe("5 EUR");
    expect(entry({ fee: "no" })?.label).toBe("admissionFree");
    expect(entry({ fee: "no", "fee:conditional": "yes @ (Sa-Su)" })?.label).toBe(
      "admissionVariable",
    );
    const weekend = entry({ fee: "yes", charge: "5 EUR", "charge:conditional": "7 EUR @ (Sa-Su)" });
    expect(weekend?.label).toBe("admissionVariable");
    expect(weekend?.charge).toBeUndefined();
    expect(entry({ fee: "yes", charge: "5 EUR/hour" })?.charge).toBeUndefined();
    expect(entry({ fee: "yes" }, "amenity=parking")).toBeUndefined();
  });
});
