import { describe, expect, it } from "vitest";
import { Link } from "./link.ts";

/** When each of these answers arrives: 100 ms to the first byte, 1000 bytes a ms. */
function arrivals(sizes: number[]) {
  const link = new Link(100, 1_000_000);
  const at: number[] = [];
  let now = 0;
  sizes.forEach((bytes, i) => void link.send(bytes, () => (at[i] = now)));
  while (link.busy) {
    now = link.next();
    link.advance(now);
  }
  return at.map(Math.round);
}

describe("Link", () => {
  it("takes a round trip and the time the bytes need", () => {
    expect(arrivals([50_000])).toEqual([150]);
  });

  it("shares the bandwidth between the answers under way", () => {
    // both flow at half speed until the small one is there
    expect(arrivals([10_000, 50_000])).toEqual([120, 160]);
  });

  it("counts a request from when it was sent", () => {
    const link = new Link(100, 1_000_000);
    const order: string[] = [];
    link.send(100_000, () => order.push("first"));
    link.advance(150);
    link.send(10_000, () => order.push("second"));
    // the first alone until 250, but its last byte was there at 200
    expect(link.next()).toBeCloseTo(200);
    link.advance(200);
    expect(order).toEqual(["first"]);
    expect(link.next()).toBeCloseTo(260);
  });

  it("counts a request that goes out later from then", () => {
    const link = new Link(100, 1_000_000);
    link.advance(20);
    link.send(10_000, () => {}, 50);
    expect(link.next()).toBeCloseTo(160);
  });

  it("delivers what is due in order, also after a long step", () => {
    const link = new Link(100, 1_000_000);
    const order: number[] = [];
    for (const bytes of [3000, 1000, 2000]) link.send(bytes, () => order.push(bytes));
    link.advance(10_000);
    expect(order).toEqual([1000, 2000, 3000]);
    expect(link.next()).toBe(Number.POSITIVE_INFINITY);
  });

  it("gives the bandwidth of a cancelled answer to the others", () => {
    const link = new Link(100, 1_000_000);
    const given = link.send(1_000_000, () => {});
    link.send(50_000, () => {});
    link.advance(120);
    link.cancel(given);
    expect(link.next()).toBeCloseTo(160);
  });
});
