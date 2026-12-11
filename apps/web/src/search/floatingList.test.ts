import { describe, expect, it } from "vitest";
import { placeList } from "./floatingList.ts";

describe("placeList", () => {
  it("puts the list below a field near the top, as tall as its content", () => {
    // the directions panel on a desktop window: the panel ends at 334 px, the list goes past it
    expect(placeList({ top: 147, bottom: 187 }, 440, 900)).toEqual({
      side: "below",
      top: 193,
      maxHeight: 440,
    });
  });

  it("opens upwards from a field low on the screen (the phone's bottom sheet)", () => {
    expect(placeList({ top: 657, bottom: 697 }, 440, 844)).toEqual({
      side: "above",
      bottom: 193,
      maxHeight: 440,
    });
  });

  it("stays below when the room there is enough for a short list", () => {
    expect(placeList({ top: 657, bottom: 697 }, 52, 844)).toEqual({
      side: "below",
      top: 703,
      maxHeight: 129,
    });
  });

  it("on a short window, takes the larger side and fits it", () => {
    expect(placeList({ top: 147, bottom: 187 }, 440, 400)).toEqual({
      side: "below",
      top: 193,
      maxHeight: 195,
    });
    expect(placeList({ top: 250, bottom: 290 }, 440, 400)).toEqual({
      side: "above",
      bottom: 156,
      maxHeight: 232,
    });
  });
});
