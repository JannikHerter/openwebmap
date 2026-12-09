import { describe, expect, it } from "vitest";
import {
  badgesApart,
  describeView,
  itemLabel,
  type MapItem,
  numbering,
  pickItems,
} from "./mapA11y.ts";

const at = (x: number, y: number) => ({ x, y });
const poi = (name: string, x: number, y: number, detail?: string): MapItem => ({
  kind: "poi",
  name,
  point: at(x, y),
  ...(detail ? { detail } : {}),
});

describe("pickItems", () => {
  it("numbers the nearest to the centre first and stops at nine", () => {
    const many = Array.from({ length: 15 }, (_, i) => poi(`P${i}`, 100 + i * 30, 100));
    const picked = pickItems(many, at(100, 100));
    expect(picked).toHaveLength(9);
    expect(picked.map((p) => p.name)).toEqual([
      "P0",
      "P1",
      "P2",
      "P3",
      "P4",
      "P5",
      "P6",
      "P7",
      "P8",
    ]);
  });

  it("puts a traffic report before a place at about the same distance", () => {
    const event: MapItem = { kind: "event", name: "A3 – Closed", point: at(120, 100) };
    const picked = pickItems([poi("Café", 110, 100), event], at(100, 100));
    expect(picked[0]).toBe(event);
  });

  it("keeps a far report behind a place right at the centre", () => {
    const event: MapItem = { kind: "event", name: "A3 – Closed", point: at(400, 100) };
    expect(pickItems([event, poi("Café", 101, 100)], at(100, 100))[0]?.name).toBe("Café");
  });

  it("says a name drawn twice near each other once", () => {
    const picked = pickItems(
      [poi("Rewe", 100, 100), poi("Rewe", 150, 100), poi("Rewe", 600, 100)],
      at(100, 100),
    );
    expect(picked.map((p) => p.point.x)).toEqual([100, 600]);
  });

  it("numbers only the topmost of things drawn on top of each other", () => {
    const top: MapItem = { kind: "event", name: "A3 – Closed", point: at(200, 100) };
    const under: MapItem = { kind: "event", name: "A3 – Roadworks", point: at(202, 101) };
    expect(pickItems([top, under], at(100, 100))).toEqual([top]);
    // also when the one underneath is nearer the centre: a click there opens the top one
    const nearer: MapItem = { kind: "event", name: "A3 – Roadworks", point: at(197, 100) };
    expect(pickItems([top, nearer], at(100, 100))).toEqual([top]);
  });
});

describe("pickItems with a click check", () => {
  it("numbers only what a click opens, without using up a number", () => {
    const [a, b, c] = [poi("A", 100, 100), poi("B", 130, 100), poi("C", 160, 100)];
    expect(pickItems([a, b, c], at(100, 100), 2, (i) => i !== a)).toEqual([b, c]);
  });
});

describe("badgesApart", () => {
  it("leaves out one whose badge would cover a placed one, flipped at the edge too", () => {
    const apart = badgesApart(400);
    expect(apart(poi("A", 200, 200))).toBe(true);
    expect(apart(poi("B", 210, 200))).toBe(false); // its badge on A's
    expect(apart(poi("C", 260, 200))).toBe(true);
    // 34 and 12 px from the right edge: the second badge flips left, onto the first
    const edge = badgesApart(400);
    expect(edge(poi("D", 366, 200))).toBe(true);
    expect(edge(poi("E", 388, 200))).toBe(false);
  });
});

describe("numbering", () => {
  it("changes when a report is replaced by another with the same title", () => {
    const a: MapItem = { kind: "event", name: "A3 – Closed", point: at(1, 1), id: "a" };
    expect(numbering([a])).toBe(numbering([{ ...a, point: at(5, 5) }]));
    expect(numbering([a])).not.toBe(numbering([{ ...a, id: "b" }]));
  });
});

describe("itemLabel", () => {
  it("adds the kind unless the name says it", () => {
    expect(itemLabel(poi("Einstein", 0, 0, "Café"))).toBe("Einstein, Café");
    expect(itemLabel(poi("Café Einstein", 0, 0, "Café"))).toBe("Café Einstein");
    expect(itemLabel(poi("Bench", 0, 0))).toBe("Bench");
  });
});

describe("describeView", () => {
  it("says where the centre is, the zoom and the numbered items", () => {
    const text = describeView({
      street: "Unter den Linden",
      area: "Mitte",
      zoom: 16.4,
      items: [poi("Einstein", 0, 0, "Café"), { kind: "event", name: "Roadworks", point: at(0, 0) }],
    });
    expect(text).toBe(
      "Centre: Unter den Linden, Mitte. Zoom 16. 2 shown: 1: Einstein, Café; 2: Roadworks.",
    );
  });

  it("says when there is nothing to open", () => {
    expect(describeView({ zoom: 6, items: [] })).toBe("Zoom 6. Nothing to open in view.");
  });
});
