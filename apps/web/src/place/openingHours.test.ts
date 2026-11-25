import { describe, expect, it } from "vitest";
import { evaluateOpenStates } from "./openingHours.ts";

const hours = "Mo-Su 09:00-18:00; PH off";
const amsterdam: [number, number] = [4.9041, 52.3676];
const cologne: [number, number] = [6.9583, 50.9413];
const berlin: [number, number] = [13.405, 52.52];

async function state(lngLat: [number, number], at: string, region = {}) {
  const states = await evaluateOpenStates(
    [{ id: "x", value: hours, lngLat, region }],
    new Date(at),
  );
  return states.get("x")?.state;
}

describe("opening hours on public holidays", () => {
  it("uses the holidays of the country the place is in", async () => {
    // King's Day: closed in Amsterdam, a normal Tuesday in Cologne
    expect(await state(amsterdam, "2027-04-27T12:00:00+02:00")).toBe("closed");
    expect(await state(cologne, "2027-04-27T12:00:00+02:00")).toBe("open");
    // German Unity Day is no holiday in the Netherlands
    expect(await state(amsterdam, "2028-10-03T12:00:00+02:00")).toBe("open");
    expect(await state(cologne, "2028-10-03T12:00:00+02:00")).toBe("closed");
  });
  it("uses the German state's own holidays when the state is known", async () => {
    // Corpus Christi: a holiday in North Rhine-Westphalia, not in Berlin
    const day = "2027-05-27T12:00:00+02:00";
    expect(await state(cologne, day, { state: "North Rhine-Westphalia" })).toBe("closed");
    expect(await state(berlin, day, { state: "Berlin" })).toBe("open");
  });
});
