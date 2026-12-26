// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { maps } from "../src/namespace.ts";
import { answerWith, box, StubEngine, settle, useStubEngine } from "./stub.ts";

// biome-ignore lint/suspicious/noExplicitAny: written as the sites' JavaScript is
const g = maps as any;
const berlin = { lat: 52.5163, lng: 13.3777 };
const markersOn = (div: HTMLElement) => div.querySelectorAll(".owm-markerLayer > *").length;

beforeEach(() => {
  document.body.replaceChildren();
  useStubEngine();
});

describe("Map", () => {
  it("answers at once, before anything has loaded", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    expect([map.getZoom(), map.getCenter().toJSON(), map.getMapTypeId()]).toEqual([
      10,
      berlin,
      "roadmap",
    ]);
    // as documented: not before the map is initialised
    expect(map.getBounds()).toBeUndefined();
    await settle();
    // 600 × 400 px of a world of 256 · 2^10 px
    const { west, east } = map.getBounds()?.toJSON() ?? { west: 0, east: 0 };
    expect(east - west).toBeCloseTo((600 / (256 * 2 ** 10)) * 360, 6);
  });
  it("says idle after it was made, after a change and after a gesture", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    const log: string[] = [];
    for (const n of ["idle", "zoom_changed", "center_changed", "dragstart", "dragend"])
      map.addListener(n, () => log.push(n));
    await settle();
    expect(log.filter((n) => n === "idle")).toHaveLength(1);
    log.length = 0;
    map.setZoom(12);
    await settle();
    expect(log).toEqual(["zoom_changed", "idle"]);
    log.length = 0;
    StubEngine.all[0]?.gesture({ lat: 52 });
    await settle();
    expect(log).toEqual(["dragstart", "center_changed", "dragend", "idle"]);
    expect(map.getCenter().lat()).toBe(52);
  });
  it("doesn't say that the tiles are there when the map can't be drawn", async () => {
    const { provideEngine } = await import("../src/map/engine.ts");
    provideEngine(() => Promise.reject(new Error("no WebGL")));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const log: string[] = [];
    for (const n of ["idle", "tilesloaded"]) map.addListener(n, () => log.push(n));
    await settle();
    await vi.waitFor(() => expect(div.querySelector('[role="alert"]')).not.toBeNull());
    map.setZoom(11);
    await settle();
    expect(new Set(log)).toEqual(new Set(["idle"]));
    quiet.mockRestore();
    warned.mockRestore();
  });
  it("ends at the place when a zoom follows a movement at once", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 12 });
    await settle();
    const engine = StubEngine.all.at(-1) as StubEngine;
    engine.easeTo = () => {}; // under way, nothing has moved yet
    map.panTo({ lat: 52.52, lng: 13.4 });
    map.setZoom(15);
    expect(map.getZoom()).toBe(15);
    expect(map.getCenter().lng()).toBeCloseTo(13.4, 6);
  });
  it("fits a boundary at a whole zoom", () => {
    const map = new g.Map(box(), { center: berlin, zoom: 3 });
    map.fitBounds({ south: 52.3, west: 13, north: 52.6, east: 13.8 }, 0);
    expect(map.getZoom()).toBe(10);
    expect(map.getCenter().lng()).toBeCloseTo(13.4);
  });
  it("passes a site's own style on to the engine", async () => {
    const styles = [{ featureType: "water", stylers: [{ color: "#000000" }] }];
    const map = new g.Map(box(), { center: berlin, zoom: 3, styles });
    await settle();
    expect(StubEngine.all[0]?.look.styles).toEqual(styles);
    map.setOptions({ styles: [] });
    expect(StubEngine.all[0]?.look.styles).toEqual([]);
  });
  it("still shows markers when the base map can't load", async () => {
    const div = box();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { provideEngine } = await import("../src/map/engine.ts");
    provideEngine(() => Promise.reject(new Error("offline")));
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    new g.Marker({ position: berlin, map });
    await settle();
    expect(markersOn(div)).toBe(1);
    error.mockRestore();
  });
});

describe("a view that is changed while it changes", () => {
  it("takes what a listener sets: a limit, a style, a centre", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    await settle();
    const engine = StubEngine.all.at(-1) as StubEngine;
    const styles = [{ featureType: "poi", stylers: [{ visibility: "off" }] }];
    map.addListener("zoom_changed", () => {
      if (map.getZoom() > 15) map.setZoom(15);
      map.setOptions({ styles });
    });
    map.setZoom(18);
    expect([map.getZoom(), engine.camera.zoom]).toEqual([15, 15]);
    expect(engine.look.styles).toEqual(styles);
    map.addListener("center_changed", () => {
      if (map.getCenter().lat() > 53) map.setCenter({ lat: 53, lng: 13 });
    });
    engine.gesture({ lat: 54 });
    expect([map.getCenter().lat(), map.getCenter().lng(), engine.camera.lat]).toEqual([53, 13, 53]);
  });
  it("follows what it is bound to, and leads it", async () => {
    const [a, b] = [box(), box()].map((div) => new g.Map(div, { center: berlin, zoom: 4 }));
    await settle();
    const [first, second] = StubEngine.all.slice(-2) as [StubEngine, StubEngine];
    b.bindTo("zoom", a);
    b.bindTo("center", a);
    a.setZoom(7);
    a.setCenter({ lat: 50, lng: 8 });
    expect([second.camera.zoom, second.camera.lat, second.camera.lng]).toEqual([7, 50, 8]);
    second.gesture({ lat: 51, zoom: 9 });
    expect([first.camera.zoom, first.camera.lat]).toEqual([9, 51]);
    a.moveCamera({ center: berlin, zoom: 12 });
    expect([first, second].map((e) => [e.camera.lat, e.camera.zoom])).toEqual([
      [berlin.lat, 12],
      [berlin.lat, 12],
    ]);
  });
  it("isn't stopped by a map beside it that follows it and is followed", async () => {
    const [a, b] = [box(), box()].map((div) => new g.Map(div, { center: berlin, zoom: 4 }));
    await settle();
    const idle = vi.fn();
    a.addListener("idle", idle);
    for (const [from, to] of [
      [a, b],
      [b, a],
    ])
      for (const event of ["center_changed", "zoom_changed", "idle"])
        from.addListener(event, () => {
          if (event !== "zoom_changed") to.setCenter(from.getCenter());
          if (event !== "center_changed") to.setZoom(from.getZoom());
        });
    const [first, second] = StubEngine.all.slice(-2) as [StubEngine, StubEngine];
    const stop = vi.spyOn(first, "stop");
    first.gesture({ lat: 51, zoom: 6 });
    await settle();
    expect(stop).not.toHaveBeenCalled();
    expect([second.camera.lat, second.camera.zoom]).toEqual([51, 6]);
    expect(idle).toHaveBeenCalledTimes(1);
  });
  it("lets the visitor drag on while the page sets what it was told", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    await settle();
    const engine = StubEngine.all.at(-1) as StubEngine;
    const stop = vi.spyOn(engine, "stop");
    const { onMove, onMoveEnd } = engine.setup.events;
    onMove({ ...engine.camera, lat: 52, zoom: 10.3 });
    map.setCenter(map.getCenter().toJSON());
    map.setZoom(map.getZoom());
    expect(stop).not.toHaveBeenCalled();
    onMove({ ...engine.camera, lat: 51.9 });
    // something else is a wish of the page's
    map.setCenter({ lat: 50, lng: 8 });
    expect([stop.mock.calls.length, engine.camera.lat]).toEqual([1, 50]);
    onMoveEnd(true);
    // so on its way to a place: only another one is a new wish
    engine.easeTo = () => onMove({ ...engine.camera, lat: 50.1 });
    map.panTo({ lat: 50.2, lng: 8 });
    stop.mockClear();
    map.setCenter(map.getCenter());
    expect(stop).not.toHaveBeenCalled();
    map.setCenter({ lat: 49, lng: 8 });
    expect(engine.camera.lat).toBe(49);
  });
  it("comes to rest when a page asks for what its limits don't allow", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10, maxZoom: 12 });
    await settle();
    let idle = 0;
    map.addListener("idle", () => {
      idle++;
      map.setZoom(15);
    });
    map.setZoom(11);
    for (let i = 0; i < 4; i++) await settle();
    expect([map.getZoom(), idle]).toEqual([12, 2]);
  });
  it("agrees with what it is bound to, whoever has the limits", async () => {
    const [a, b] = [8, 22].map(
      (maxZoom) => new g.Map(box(), { center: berlin, zoom: 8, maxZoom }),
    ) as [typeof g.Map, typeof g.Map];
    await settle();
    b.bindTo("zoom", a);
    const second = StubEngine.all.at(-1) as StubEngine;
    b.setZoom(11);
    expect([a.getZoom(), b.getZoom(), second.camera.zoom]).toEqual([8, 8, 8]);
    second.gesture({ zoom: 9 });
    expect([a.getZoom(), b.getZoom(), second.camera.zoom]).toEqual([8, 8, 8]);
    // both have limits, and they contradict each other: it ends
    b.setOptions({ minZoom: 10 });
    a.setZoom(7);
    expect([a.getZoom(), second.camera.zoom]).toEqual([8, 10]);
    // a model of the site's own takes what the map says, as a LatLng
    const model = new g.MVCObject();
    model.set("center", { ...berlin });
    model.set("zoom", 15);
    a.bindTo("center", model);
    a.bindTo("zoom", model);
    expect([a.getCenter().lat(), model.get("zoom")]).toEqual([berlin.lat, 8]);
  });
  it("says a change only once beyond the date line", async () => {
    const map = new g.Map(box(), { center: { lat: 0, lng: 179 }, zoom: 4 });
    await settle();
    const moved = vi.fn();
    map.addListener("center_changed", moved);
    StubEngine.all.at(-1)?.gesture({ lng: 183 });
    map.setZoom(5);
    map.setZoom(6);
    expect(map.getCenter().lng()).toBeCloseTo(-177);
    expect(moved).toHaveBeenCalledTimes(1);
  });
  it("fits once it is shown, and keeps what was set after that", async () => {
    const div = box(0, 0);
    const map = new g.Map(div, { center: berlin, zoom: 4 });
    await settle();
    map.fitBounds({ south: 50, west: 8, north: 50, east: 8 });
    map.setZoom(14);
    g.event.trigger(map, "resize"); // too early
    for (const [key, value] of [
      ["clientWidth", 600],
      ["clientHeight", 400],
    ] as const)
      Object.defineProperty(div, key, { configurable: true, value });
    g.event.trigger(map, "resize");
    expect([map.getZoom(), map.getCenter().lat()]).toEqual([14, expect.closeTo(50)]);
  });
  it("keeps to a restriction, over the date line too, and lets all of it be seen", async () => {
    const newZealand = { south: -47.35, west: 166.28, north: -34.36, east: -175.81 };
    const at = (strictBounds: boolean) => {
      const restriction = { latLngBounds: newZealand, strictBounds };
      const center = { lat: -41, lng: 174 };
      const map = new g.Map(box(300, 600), { center, zoom: 1, restriction });
      return [map.getCenter().lng(), StubEngine.all.at(-1)?.setup.allowed];
    };
    const [loose] = at(false);
    expect(loose).toBeGreaterThan(166);
    const zoomOut = async (strict: boolean) => {
      at(strict);
      await settle();
      const camera = { lat: -41, lng: 174, zoom: 0, heading: 0, tilt: 0 };
      return StubEngine.all.at(-1)?.setup.allowed(camera).zoom ?? 0;
    };
    // the whole country is 300 px wide at 4.1, and taller than wide
    expect(await zoomOut(false)).toBeLessThan(await zoomOut(true));
  });
  it("goes out by a little at once, also right after it was made", async () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    await settle();
    StubEngine.all.at(-1)?.gesture({ zoom: 9.7 });
    expect(map.getZoom()).toBe(9);
  });
  it("numbers a site's own tiles from the date line, east of Greenwich as well", async () => {
    const asked: string[] = [];
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    map.overlayMapTypes.push(
      new g.ImageMapType({
        getTileUrl: (at: { x: number; y: number }, z: number) => {
          asked.push(`${z}/${at.x}/${at.y}`);
          return null;
        },
      }),
    );
    await settle();
    expect(asked).toContain("10/550/335");
    expect(asked.every((a) => a.startsWith("10/5"))).toBe(true);
  });
  it("gives its engine back when the page is gone, and takes a new one when it returns", async () => {
    const seen: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          seen.push(callback);
        }
        observe() {}
      },
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const div = box();
      const map = new g.Map(div, { center: berlin, zoom: 10 });
      new g.Marker({ map, position: berlin });
      await vi.runAllTimersAsync();
      const engine = StubEngine.all.at(-1);
      div.remove();
      for (const see of seen) see();
      await vi.runAllTimersAsync();
      expect(engine?.removed).toBe(true);
      map.setZoom(11);
      document.body.append(div);
      for (const see of seen) see();
      await vi.runAllTimersAsync();
      const again = StubEngine.all.at(-1);
      expect(again).not.toBe(engine);
      expect(again?.camera.zoom).toBe(11);
      expect(again?.surface.querySelectorAll(".owm-markerLayer > *")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("shapes", () => {
  it("lie by their zIndex, and one restyled in place stays where the pointer is", () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const circles = [3, 1, 2, 1].map(
      (zIndex, i) =>
        new g.Circle({ map, center: berlin, radius: 100, zIndex, strokeWeight: i + 1 }),
    );
    const drawn = () =>
      [...div.querySelectorAll(".owm-shapes > g > path:nth-child(2)")].map((p) =>
        p.getAttribute("stroke-width"),
      );
    expect(drawn()).toEqual(["2", "4", "3", "1"]);
    const svg = div.querySelector(".owm-shapes") as Element;
    const put = vi.spyOn(svg, "insertBefore");
    circles[1].setOptions({ zIndex: 1, fillColor: "red" });
    expect(put).not.toHaveBeenCalled();
    circles[1].setOptions({ zIndex: 9 });
    circles[0].setMap(null);
    expect(drawn()).toEqual(["4", "3", "2"]);
  });
});

describe("what lies over the map", () => {
  it("stays the same element when the engine comes: a site may listen on it", async () => {
    const div = box();
    new g.Map(div, { center: berlin, zoom: 10 });
    // what Terra Draw looks for
    const find = () => div.querySelector('div[style*="z-index: 3;"]');
    const surface = find();
    expect(surface).not.toBeNull();
    await settle();
    expect(find()).toBe(surface);
    expect(StubEngine.all.at(-1)?.surface.contains(surface)).toBe(true);
  });
  it("credits the relief's makers where the relief is shown", () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const credit = () => div.querySelector(".owm-credit")?.textContent;
    expect(credit()).toContain("OpenStreetMap");
    expect(credit()).not.toContain("Mapterhorn");
    map.setMapTypeId("terrain");
    expect(credit()).toContain("Mapterhorn");
  });
  it("lets a control whose stylesheet insists on its sides stand there on the map", () => {
    const div = box();
    const style = document.createElement("style");
    style.textContent = "#insists { top: initial !important; bottom: 85px !important }";
    document.head.append(style);
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const field = document.createElement("input");
    const plain = document.createElement("input");
    field.id = "insists";
    const list = map.controls[g.ControlPosition.TOP_LEFT];
    list.push(field);
    list.push(plain);
    expect(field.parentElement?.className).toBe("owm-controls");
    expect(field.style.position).toBe("absolute");
    expect(plain.parentElement?.className).toBe("owm-corner");
    list.removeAt(0);
    expect(field.isConnected).toBe(false);
    expect(plain.isConnected).toBe(true);
    style.remove();
  });
  it("has a menu of map types and a camera control for a site that asks for them", () => {
    const div = box();
    const map = new g.Map(div, {
      center: berlin,
      zoom: 10,
      cameraControl: true,
      mapTypeControlOptions: { style: g.MapTypeControlStyle.DROPDOWN_MENU },
    });
    const button = (label: string) =>
      div.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const camera = button("Map controls");
    expect(button("Move left")?.closest("[hidden]")).not.toBeNull();
    camera?.click();
    expect(button("Move left")?.closest("[hidden]")).toBeNull();
    button("Map")?.click();
    button("Terrain")?.click();
    expect(map.getMapTypeId()).toBe("terrain");
  });
});

describe("a map in the page's HTML", () => {
  it("has its markers and controls inside", async () => {
    document.body.innerHTML = `
      <gmp-map center="52.5163,13.3777" zoom="12" map-id="x">
        <gmp-advanced-marker position="52.5,13.4" title="Here" gmp-clickable></gmp-advanced-marker>
        <gmp-advanced-marker position="52.6,13.4"><b>42</b></gmp-advanced-marker>
        <button slot="control-block-start-inline-end">Mine</button>
      </gmp-map>`;
    const element = document.querySelector("gmp-map") as InstanceType<typeof g.MapElement>;
    await settle();
    expect(element.innerMap).toBeInstanceOf(g.Map);
    expect(element.innerMap.getCenter().toJSON()).toEqual(berlin);
    expect(element.zoom).toBe(12);
    expect(markersOn(element)).toBe(2);
    const [plain, own] = element.querySelectorAll("gmp-advanced-marker");
    expect(plain.querySelector("svg")).not.toBeNull();
    expect(plain.position.lat()).toBe(52.5);
    expect(own.querySelector("svg")).toBeNull();
    expect(own.content.textContent).toBe("42");
    expect(element.querySelector(".owm-corner button[slot]")?.textContent).toBe("Mine");
    const zoomed = vi.fn();
    element.addEventListener("gmp-zoomchange", zoomed);
    element.zoom = 13;
    expect(zoomed).toHaveBeenCalledTimes(1);
  });
  it("can be made by a script, piece by piece", () => {
    const map = document.createElement("gmp-map") as InstanceType<typeof g.MapElement>;
    const marker = document.createElement("gmp-advanced-marker") as InstanceType<
      typeof g.marker.AdvancedMarkerElement
    >;
    map.center = berlin;
    map.zoom = 9;
    marker.position = berlin;
    document.body.append(map);
    marker.map = map.innerMap;
    expect(marker.querySelector("svg")).not.toBeNull();
    expect(markersOn(map)).toBe(1);
  });
});

describe("a library that reaches deep", () => {
  it("keeps its own `isOpen` on the info window's prototype", async () => {
    const { prototype } = g.InfoWindow;
    const isOpen = vi.fn(() => "mine");
    prototype.isOpen = isOpen;
    const window = new g.InfoWindow({ content: "x", position: berlin });
    window.open(new g.Map(box(), { center: berlin, zoom: 10 }));
    expect(window.isOpen()).toBe("mine");
    delete prototype.isOpen;
    window.close();
    window.open(new g.Map(box(), { center: berlin, zoom: 10 }));
    expect(window.isOpen).toBe(true);
  });
  it("finds one Settings for the page", () => {
    g.Settings.getInstance().experienceIds = ["a"];
    expect([...g.Settings.getInstance().experienceIds]).toEqual(["a"]);
  });
  it("lets visitors draw into the data layer", async () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    await settle();
    map.data.setControls(["Point", "LineString"]);
    const buttons = () => [...div.querySelectorAll<HTMLElement>("button[aria-pressed]")];
    const line = buttons().find((b) => b.title === "polyline");
    line?.click();
    expect(map.data.getDrawingMode()).toBe("LineString");
    for (const lng of [13.3, 13.4, 13.4])
      g.event.trigger(map, "click", { latLng: new g.LatLng(52.5, lng) });
    map.data.setDrawingMode(null);
    const drawn: string[] = [];
    map.data.forEach((f: { getGeometry(): { getType(): string } }) => {
      drawn.push(f.getGeometry().getType());
    });
    expect(drawn).toEqual(["LineString"]);
    map.data.setControls(null);
    expect(buttons().some((b) => b.title === "polyline")).toBe(false);
  });
});

describe("a page with old scripts", () => {
  it("may have its own `find` on every array", () => {
    const original = Array.prototype.find;
    // biome-ignore lint/suspicious/noExplicitAny: what such a page does
    (Array.prototype as any).find = () => [0];
    try {
      const map = new g.Map(box(), { center: berlin, zoom: 12 });
      new g.Marker({
        map,
        position: berlin,
        icon: "http://maps.google.com/mapfiles/ms/icons/blue-dot.png",
      });
      map.data.addGeoJson({
        type: "Feature",
        id: 7,
        geometry: { type: "Point", coordinates: [13, 52] },
        properties: { a: 1 },
      });
      expect(map.data.getFeatureById(7).getProperty("a")).toBe(1);
    } finally {
      Array.prototype.find = original;
    }
  });
});

describe("OverlayView", () => {
  it("leaves an old clusterer's own methods alone, and draws when the map has bounds", async () => {
    // (as MarkerClusterer does it: its methods first, then all of OverlayView's in a loop)
    const calls: unknown[] = [];
    // biome-ignore lint/suspicious/noExplicitAny: a constructor of old
    function Clusterer(this: any, map: object) {
      for (const key in g.OverlayView.prototype)
        Clusterer.prototype[key] = g.OverlayView.prototype[key];
      this.setMap(map);
    }
    Clusterer.prototype.onAdd = function () {
      calls.push(["onAdd", !!this.getPanes().overlayMouseTarget]);
    };
    Clusterer.prototype.draw = function () {
      calls.push(["draw", !!this.getMap().getBounds(), !!this.getProjection()]);
    };
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    // biome-ignore lint/suspicious/noExplicitAny: called with new
    new (Clusterer as any)(map);
    expect(calls).toEqual([]);
    await settle();
    expect(calls.slice(0, 2)).toEqual([
      ["onAdd", true],
      ["draw", true, true],
    ]);
  });
  it("finds the base map's own limits", () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    expect(map.mapTypes[map.getMapTypeId()].maxZoom).toBe(22);
  });
});

describe("Marker and InfoWindow", () => {
  it("goes on and off the map", () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const marker = new g.Marker({ position: berlin, map, title: "Gate", custom: 7 });
    expect([markersOn(div), marker.custom, marker.getTitle()]).toEqual([1, 7, "Gate"]);
    marker.setMap(null);
    expect(markersOn(div)).toBe(0);
  });
  it("opens a window with a node or with HTML, and closes it", async () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const marker = new g.Marker({ position: berlin, map });
    const info = new g.InfoWindow({ content: "<b id='x'>Hi</b>" });
    const ready = vi.fn();
    info.addListener("domready", ready);
    marker.addListener("click", () => info.open(map, marker));
    g.event.trigger(marker, "click");
    await settle();
    expect(document.querySelector("#x")?.textContent).toBe("Hi");
    expect(ready).toHaveBeenCalledOnce();
    expect(info.getMap()).toBe(map);
    info.close();
    expect(document.querySelector("#x")).toBeNull();
    expect(info.getMap() ?? null).toBeNull();
  });
  it("never asks Google for a marker's picture", () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    for (const icon of [
      "http://maps.google.com/mapfiles/ms/icons/blue-dot.png",
      "https://maps.gstatic.com/mapfiles/place_api/icons/lodging-71.png",
      { url: "https://chart.googleapis.com/chart?chst=d_map_pin_letter&chld=A|FF0000" },
    ])
      new g.Marker({ position: berlin, map, icon });
    expect(markersOn(div)).toBe(3);
    expect(div.innerHTML).not.toMatch(/https?:\/\/[^"]*(google|gstatic)/);
  });
  it("nor for a cursor or a pin's glyph", () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const at = "https://maps.gstatic.com/mapfiles";
    new g.Marker({ position: berlin, map, cursor: `url("${at}/openhand.cur"), move` });
    new g.Circle({ center: berlin, radius: 9, map, cursor: `url(${at}/closedhand.cur) 8 8, help` });
    const { element } = new g.marker.PinElement({ glyph: new URL("https://lh3.ggpht.com/x.png") });
    new g.marker.AdvancedMarkerElement({ map, position: berlin, content: element });
    expect(div.innerHTML).toMatch(/cursor: move/);
    expect(div.innerHTML).toMatch(/cursor: help/);
    expect(div.innerHTML).not.toMatch(/gstatic|ggpht/);
  });
  it("tells a DOM listener on an advanced marker of a click once", () => {
    const map = new g.Map(box(), { center: berlin, zoom: 10 });
    const marker = new g.marker.AdvancedMarkerElement({ map, position: berlin });
    const clicked = vi.fn();
    g.event.addDomListener(marker, "click", clicked);
    marker.click();
    expect(clicked).toHaveBeenCalledTimes(1);
  });
  it("is one tag on the page when advanced", () => {
    const div = box();
    const map = new g.Map(div, { center: berlin, zoom: 10 });
    const content = document.createElement("i");
    const marker = new g.marker.AdvancedMarkerElement({ map, position: berlin, content });
    expect(marker.contains(content)).toBe(true);
    expect(markersOn(div)).toBe(1);
    marker.map = null;
    expect(markersOn(div)).toBe(0);
  });
});

describe("Data", () => {
  const json = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: 1,
        properties: { n: "a" },
        geometry: { type: "Point", coordinates: [13, 52] },
      },
      {
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [13, 52],
              [14, 52],
              [14, 53],
              [13, 52],
            ],
          ],
        },
      },
    ],
  };
  it("takes GeoJSON and gives it back", () => {
    const map = new g.Map(box(), { center: berlin, zoom: 6 });
    map.data.addGeoJson(json);
    const back = vi.fn();
    map.data.toGeoJson(back);
    expect(back.mock.calls[0]?.[0]).toEqual(json);
    expect(map.data.getFeatureById(1).getProperty("n")).toBe("a");
    map.data.forEach((f: object) => {
      map.data.remove(f);
    });
    map.data.toGeoJson(back);
    expect(back.mock.calls[1]?.[0].features).toEqual([]);
  });
});

describe("Geocoder", () => {
  const house = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [13.41, 52.52] },
    properties: {
      osm_type: "N",
      osm_id: 5,
      osm_key: "place",
      osm_value: "house",
      type: "house",
      housenumber: "1",
      street: "Alexanderplatz",
      postcode: "10178",
      city: "Berlin",
      state: "Berlin",
      countrycode: "DE",
      country: "Deutschland",
    },
  };
  it("answers a callback and a promise in the API's form", async () => {
    const asked = answerWith({ "/v0/search": { features: [house] } });
    const back = vi.fn();
    const { results } = await new g.Geocoder().geocode({ address: "Alexanderplatz 1" }, back);
    expect(back).toHaveBeenCalledWith(results, "OK");
    expect(results[0].geometry.location.toJSON()).toEqual({ lat: 52.52, lng: 13.41 });
    expect(results[0].geometry.location_type).toBe("ROOFTOP");
    expect(results[0].formatted_address).toMatch(/^Alexanderplatz 1, 10178 Berlin/);
    const parts = Object.fromEntries(
      results[0].address_components.map((c: { types: string[]; long_name: string }) => [
        c.types[0],
        c.long_name,
      ]),
    );
    expect(parts).toMatchObject({
      street_number: "1",
      route: "Alexanderplatz",
      locality: "Berlin",
    });
    expect(asked[0]?.searchParams.get("q")).toBe("Alexanderplatz 1");
  });
  it("says when there is nothing, and when we are asked too often", async () => {
    answerWith({ "/v0/search": { features: [] } });
    const back = vi.fn();
    new g.Geocoder().geocode({ address: "nowhere" }, back);
    await settle();
    expect(back).toHaveBeenCalledWith([], "ZERO_RESULTS");
    globalThis.fetch = async () => Response.json({}, { status: 429 });
    await expect(new g.Geocoder().geocode({ address: "x" })).rejects.toMatchObject({
      code: "OVER_QUERY_LIMIT",
    });
  });
});
