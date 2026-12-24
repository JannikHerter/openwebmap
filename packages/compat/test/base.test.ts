// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { maps } from "../src/namespace.ts";

const { LatLng, LatLngBounds, MVCArray, MVCObject, OverlayView, event } = maps;
// biome-ignore lint/suspicious/noExplicitAny: written as the sites' JavaScript is
type Any = any;

describe("classes", () => {
  it("can be extended the old way: call, prototype and all", () => {
    function Label(this: Any, text: string) {
      (OverlayView as Any).call(this);
      this.text = text;
    }
    Label.prototype = new (OverlayView as Any)();
    Label.prototype.draw = () => {};
    const [a, b] = [new (Label as Any)("a"), new (Label as Any)("b")];
    expect(a).toBeInstanceOf(OverlayView);
    a.set("x", 1);
    expect([a.get("x"), b.get("x"), a.text]).toEqual([1, undefined, "a"]);
  });
  it("can be extended with class, and by copying the prototype's methods", () => {
    class Mine extends (MVCObject as Any) {
      own = 2;
    }
    const mine = new Mine() as Any;
    mine.set("x", 1);
    expect([mine.get("x"), mine.own, mine instanceof MVCObject]).toEqual([1, 2, true]);
    function Copied() {}
    for (const key in MVCObject.prototype)
      Copied.prototype[key] = (MVCObject.prototype as Any)[key];
    const copied = new (Copied as Any)();
    const heard = vi.fn();
    copied.addListener("x_changed", heard);
    copied.set("x", 1);
    expect(heard).toHaveBeenCalledOnce();
  });
});

describe("events", () => {
  it("calls with the object as this, once, and stops when removed", () => {
    const o = new MVCObject() as Any;
    const calls: unknown[] = [];
    const listener = event.addListener(o, "hey", function (this: unknown, x: unknown) {
      calls.push([this === o, x]);
    });
    event.addListenerOnce(o, "hey", () => calls.push("once"));
    event.trigger(o, "hey", 5);
    event.trigger(o, "hey", 6);
    event.removeListener(listener);
    event.trigger(o, "hey", 7);
    expect(calls).toEqual([[true, 5], "once", [true, 6]]);
  });
  it("one listener that throws doesn't stop the others", () => {
    vi.useFakeTimers();
    const o = new MVCObject() as Any;
    const heard = vi.fn();
    o.addListener("hey", () => {
      throw new Error("the site's own");
    });
    o.addListener("hey", heard);
    event.trigger(o, "hey");
    expect(heard).toHaveBeenCalledOnce();
    expect(() => vi.runAllTimers()).toThrow("the site's own");
    vi.useRealTimers();
  });
  it("puts up with a listener that isn't there", () => {
    const o = new MVCObject() as Any;
    o.addListener("hey", undefined);
    event.addDomListener(window, "load", undefined as never);
    expect(() => {
      event.trigger(o, "hey");
      window.dispatchEvent(new Event("load"));
    }).not.toThrow();
  });
  it("binds properties both ways", () => {
    const [a, b] = [new MVCObject() as Any, new MVCObject() as Any];
    a.set("p", 1);
    b.bindTo("q", a, "p");
    const heard = vi.fn();
    b.q_changed = heard;
    a.set("p", 2);
    expect([b.get("q"), heard.mock.calls.length]).toEqual([2, 1]);
    b.set("q", 3);
    expect(a.get("p")).toBe(3);
    b.unbind("q");
    a.set("p", 4);
    expect(b.get("q")).toBe(3);
  });
  it("arrays tell what changed", () => {
    const array = new MVCArray([1, 2]) as Any;
    const calls: unknown[] = [];
    for (const n of ["insert_at", "set_at", "remove_at"])
      array.addListener(n, (...args: unknown[]) => calls.push([n, ...args]));
    array.push(3);
    array.setAt(0, 9);
    array.removeAt(1);
    expect(calls).toEqual([
      ["insert_at", 2],
      ["set_at", 0, 1],
      ["remove_at", 1, 2],
    ]);
    expect(array.getArray()).toEqual([9, 3]);
  });
});

describe("positions", () => {
  it("reads both forms, wraps the longitude, limits the latitude", () => {
    expect(new LatLng({ lat: 1, lng: 2 }).toString()).toBe("(1, 2)");
    expect(new LatLng(95, 190).toJSON()).toEqual({ lat: 90, lng: -170 });
    expect(new LatLng(1.23456789, 2).toUrlValue()).toBe("1.234568,2");
    expect(new LatLng(1, 2).equals(new LatLng(1, 2))).toBe(true);
    function Mine(this: Any) {
      (LatLng as Any).call(this, 3, 4);
    }
    Mine.prototype = new LatLng(0, 0);
    expect(new (Mine as Any)().toJSON()).toEqual({ lat: 3, lng: 4 });
    const { lat, lng } = new LatLng(1, 2);
    expect([lat(), lng(), Object.keys(new LatLng(1, 2))]).toEqual([1, 2, []]);
  });
  it("a boundary grows, also over the date line", () => {
    const bounds = new LatLngBounds();
    expect(bounds.isEmpty()).toBe(true);
    bounds.extend({ lat: 1, lng: 179 }).extend({ lat: 2, lng: -179 });
    expect(bounds.toJSON()).toEqual({ south: 1, west: 179, north: 2, east: -179 });
    expect(bounds.contains({ lat: 1.5, lng: 180 })).toBe(true);
    expect(bounds.contains({ lat: 1.5, lng: 0 })).toBe(false);
    expect(Math.abs(bounds.getCenter().lng())).toBe(180);
  });
});

describe("geometry", () => {
  it("encodes a line as documented", () => {
    // the example of the public description of the format
    const path = [
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ].map((p) => new LatLng(p));
    const text = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
    expect(maps.geometry.encoding.encodePath(path)).toBe(text);
    expect(maps.geometry.encoding.decodePath(text).map((p) => p.toJSON())).toEqual(
      path.map((p) => p.toJSON()),
    );
  });
  it("measures on the sphere", () => {
    const { spherical } = maps.geometry;
    const [a, b] = [new LatLng(0, 0), new LatLng(0, 1)];
    expect(spherical.computeDistanceBetween(a, b)).toBeCloseTo((6378137 * Math.PI) / 180, 3);
    expect(spherical.computeHeading(a, b)).toBeCloseTo(90);
    expect(spherical.computeOffset(a, 111319.49, 90).lng()).toBeCloseTo(1, 5);
  });
});
