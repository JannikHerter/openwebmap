import { describe, expect, it } from "vitest";
import { floorLabel, hoursChecked, socialLinks } from "./cardFacts.ts";

describe("floorLabel", () => {
  const floor = (level: string) =>
    floorLabel({ id: "N1", name: "Shop", lngLat: [13.4, 52.5], tags: { level } });

  it("names the floors to look on", () => {
    expect(floor("1")).toBe("Floor 1");
    expect(floor("-1")).toBe("Floor -1");
    expect(floor("0;1")).toBe("Floor 0 / 1");
  });

  it("says nothing for the ground floor, a whole building or an unreadable value", () => {
    for (const level of ["0", "-1;0;1;2", "0-3", "EG", ""]) expect(floor(level)).toBeUndefined();
  });
});

describe("hoursChecked", () => {
  const now = new Date("2026-12-25T12:00:00Z");
  const checked = (date: string) =>
    hoursChecked({ "check_date:opening_hours": date }, now)?.toISOString().slice(0, 7);

  it("tells of a check of the last year, or one three years ago or more", () => {
    expect(checked("2026-12-24")).toBe("2026-12");
    expect(checked("2025-12-01")).toBe("2025-12");
    expect(checked("2025-11-30")).toBeUndefined();
    expect(checked("2024-01-01")).toBeUndefined();
    expect(checked("2023-12-31")).toBe("2023-12");
    expect(checked("2019-05")).toBe("2019-05");
  });

  it("ignores what is no date, and one still to come", () => {
    for (const date of ["2027-01-01", "2026-13-01", "2026", "yes", "24.12.2026"])
      expect(checked(date)).toBeUndefined();
    expect(hoursChecked({}, now)).toBeUndefined();
  });
});

describe("socialLinks", () => {
  const instagram = (value: string) => socialLinks({ "contact:instagram": value })[0]?.url;
  const facebook = (value: string) => socialLinks({ "contact:facebook": value })[0]?.url;

  it("takes a link or a user name, without what shared links carry along", () => {
    for (const value of [
      "cafe.krone",
      "@cafe.krone",
      "instagram.com/cafe.krone",
      "http://www.instagram.com/cafe.krone/?igsh=abc#top",
      "cafe.krone;cafe.krone.berlin",
    ])
      expect(instagram(value)).toBe("https://instagram.com/cafe.krone");
    expect(facebook("https://de-de.facebook.com/profile.php?id=100&fbclid=x")).toBe(
      "https://de-de.facebook.com/profile.php?id=100",
    );
    expect(facebook("Kele-Könyv-Vár-247622268620922")).toBe(
      "https://facebook.com/Kele-K%C3%B6nyv-V%C3%A1r-247622268620922",
    );
  });

  it("never leads to another site under the network's name", () => {
    for (const value of [
      "https://example.org/cafe.krone",
      "https://instagram.com.example.org/cafe",
      "https://instagram.com@example.org/cafe",
      "https://notinstagram.com/cafe",
      "javascript:alert(1)//instagram.com",
      "https://www.instagram.com/",
      "yes, ask at the bar",
      "",
    ])
      expect(instagram(value)).toBeUndefined();
  });

  it("lists both networks, but not the page the website already is", () => {
    const tags = { "contact:facebook": "cafekrone", "contact:instagram": "cafekrone" };
    expect(socialLinks(tags).map((l) => l.name)).toEqual(["Instagram", "Facebook"]);
    const website = "https://www.facebook.com/cafekrone/";
    expect(socialLinks({ ...tags, website }).map((l) => l.name)).toEqual(["Instagram"]);
  });
});
