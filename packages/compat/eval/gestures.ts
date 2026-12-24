/**
 * What only a real engine shows, against the build at :18200: a visitor's gestures stay within the
 * site's limits, a hover over a shape that restyles itself, many shapes, maps that come and go.
 *
 *   node eval/gestures.ts [wheel|drag|hover|state|together|turned|many|leave]     (each under a minute, alone or side by side)
 */
import { chromium } from "@playwright/test";

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const only = process.argv[2];
const wants = (name: string) => !only || only === name;
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.setDefaultTimeout(15_000);
page.on("pageerror", (e) => console.log(`[uncaught] ${e.stack ?? e}`));
page.on("console", (m) => m.type() === "error" && console.log(`[error] ${m.text()}`));
page.on("requestfailed", (r) => console.log(`[failed] ${r.url()} ${r.failure()?.errorText}`));
/** A map of its own page, once its first tiles are there. */
const open = async (options: object) => {
  await page.goto("http://127.0.0.1:18201/gestures.html");
  await page.evaluate(async (o) => {
    // biome-ignore lint/suspicious/noExplicitAny: the page's own globals
    const w = window as any;
    w.map = new w.google.maps.Map(document.getElementById("a"), o);
    await new Promise((r) => w.google.maps.event.addListenerOnce(w.map, "tilesloaded", r));
  }, options);
  await page.mouse.move(300, 200);
};
// biome-ignore lint/suspicious/noExplicitAny: whatever the page answers
const ask = (code: string): Promise<any> => page.evaluate(code);
const still = () =>
  ask(`new Promise((r) => { google.maps.event.addListenerOnce(map, "idle", () => r(1));
    setTimeout(() => r(0), 8000); })`);
const check = (what: string, ok: boolean, seen: unknown) =>
  console.log(`${ok ? "ok    " : "FAILED"} ${what}: ${JSON.stringify(seen)}`);
const berlin = { lat: 52.5, lng: 13.4 };

for (const isFractionalZoomEnabled of wants("wheel") ? [true, false] : []) {
  await open({ center: berlin, zoom: 10, maxZoom: 11, minZoom: 9, isFractionalZoomEnabled });
  await ask(`window.zooms = []; map.addListener("zoom_changed", () => zooms.push(map.getZoom()))`);
  for (const [name, delta] of [
    ["in", -400],
    ["out", 400],
  ] as const) {
    const done = still();
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, delta);
    await done;
    const zooms = (await ask("zooms.concat(map.getZoom())")) as number[];
    check(
      `wheel ${name}, zoom 9 to 11, fractional ${isFractionalZoomEnabled}`,
      Math.max(...zooms) <= 11 &&
        Math.min(...zooms) >= 9 &&
        zooms.at(-1) === (name === "in" ? 11 : 9),
      [Math.min(...zooms), Math.max(...zooms), zooms.at(-1)],
    );
  }
}

if (wants("drag")) {
  const latLngBounds = { south: 52.3, west: 13.0, north: 52.7, east: 13.8 };
  await open({ center: berlin, zoom: 12, restriction: { latLngBounds } });
  const done = still();
  await page.mouse.down();
  for (let x = 300; x > -900; x -= 100) await page.mouse.move(x, 200);
  await page.mouse.up();
  // (let go outside the map, MapLibre ends the drag with the next movement)
  await page.mouse.move(310, 210);
  check("idle after a drag that ended outside", (await done) === 1, await done);
  const east = await ask("map.getBounds().getNorthEast().lng()");
  check("a drag ends at the restriction (13.8)", east <= 13.8001 && east > 13.79, east);
}

if (wants("hover")) {
  await open({ center: berlin, zoom: 12 });
  await ask(`window.n = { over: 0, click: 0 };
  map.data.addGeoJson({ type: "Feature", properties: {}, geometry: { type: "Polygon",
    coordinates: [[[13.3, 52.4], [13.5, 52.4], [13.5, 52.6], [13.3, 52.6], [13.3, 52.4]]] } });
  map.data.addListener("mouseover", (e) => { n.over++; map.data.revertStyle();
    map.data.overrideStyle(e.feature, { strokeWeight: 8 }); });
  map.data.addListener("click", () => n.click++); 0`);
  await page.mouse.move(310, 210);
  await page.mouse.move(320, 215);
  await page.mouse.down();
  await page.mouse.up();
  await ask("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))");
  const n = await ask("n");
  check(
    "a shape restyled on hover hears one mouseover and the click",
    n.over === 1 && n.click === 1,
    n,
  );
}

if (wants("state")) {
  // Pages that keep what the map says and set it again a moment later (React does). On a busy
  // machine it may come a frame late, and is another place then: run this one alone.
  for (const later of ["(f) => queueMicrotask(f)", "(f) => setTimeout(f)"]) {
    await open({ center: berlin, zoom: 10 });
    await ask(`map.addListener("center_changed", () => { const c = map.getCenter().toJSON();
      (${later})(() => map.setCenter(c)); })`);
    const dragged = still();
    await page.mouse.down();
    for (let x = 290; x >= 100; x -= 10) await page.mouse.move(x, 200);
    await page.mouse.up();
    await dragged;
    const lng = (await ask("map.getCenter().lng()")) as number;
    const wide = (200 / (256 * 2 ** 10)) * 360;
    check(`a drag while the page sets the centre again by ${later}`, lng > 13.4 + wide * 0.8, lng);
    const panned = still();
    await ask("map.panTo({ lat: 52.5, lng: 13.9 })");
    await panned;
    const there = await ask("map.getCenter().lng()");
    check("and panTo", Math.abs(there - 13.9) < 1e-6, there);
    const zoomed = still();
    const under = "map._view().fromContainer(100, 200).lng";
    await page.mouse.move(100, 200);
    const before = await ask(under);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -100);
    await zoomed;
    const slid = Math.abs((await ask(under)) - before) / (wide / 200);
    check("and a wheel keeps the place under the pointer (px)", slid < 2, slid);
  }
  await open({ center: berlin, zoom: 9, maxZoom: 10 });
  const limits = await ask(`(async () => {
    let idle = 0;
    map.addListener("idle", () => { idle++; map.setZoom(20); });
    map.setOptions({ minZoom: 12, maxZoom: 15, disableDefaultUI: true });
    await new Promise((r) => setTimeout(r, 500));
    return [map.getZoom(), map.get("maxZoom"), map.get("disableDefaultUI"), idle < 5]; })()`);
  check(
    "other limits, and a page that asks for more",
    String(limits) === "15,15,true,true",
    limits,
  );
}

if (wants("together")) {
  // two maps that show the same, as sites do it: by listeners in both directions, or bound
  for (const how of ["listeners", "bindTo"]) {
    await open({ center: berlin, zoom: 10 });
    await ask(`(() => { const div = document.createElement("div");
      div.style.cssText = "width:600px;height:180px"; document.body.append(div);
      window.other = new google.maps.Map(div, { center: { lat: 0, lng: 0 }, zoom: 3 });
      const link = (a, b, name) => { const set = "set" + name; const get = "get" + name;
        b[set](a[get]());
        a.addListener(name.toLowerCase() + "_changed", () => b[set](a[get]())); };
      for (const name of ["Center", "Zoom"])
        if (${JSON.stringify(how)} === "bindTo") other.bindTo(name.toLowerCase(), map);
        else { link(map, other, name); link(other, map, name); }
      return new Promise((r) => google.maps.event.addListenerOnce(other, "tilesloaded", () => r(1))); })()`);
    const moved = still();
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -100);
    await moved;
    const dragged = still();
    await page.mouse.down();
    for (let x = 290; x >= 100; x -= 10) await page.mouse.move(x, 200);
    await page.mouse.up();
    await dragged;
    const both = (await ask(
      "[map, other].flatMap((m) => [m.getZoom(), +m.getCenter().lng().toFixed(5)])",
    )) as number[];
    const [zoom = 0, lng = 0, zoom2, lng2] = both;
    // (a drag of 200 px, and what it glides on)
    const wide = (200 / (256 * 2 ** zoom)) * 360;
    check(
      `wheel and drag of a map linked to another by ${how}`,
      zoom > 10 && lng > 13.4 + wide * 0.8 && zoom === zoom2 && lng === lng2,
      both,
    );
  }
}

if (wants("turned")) {
  await open({ center: berlin, zoom: 12, mapId: "x", heading: 90 });
  const places = await ask(`(async () => {
    const add = () => { const el = document.createElement("i");
      new google.maps.marker.AdvancedMarkerElement({ map, position: { lat: 52.52, lng: 13.4 }, content: el });
      return () => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top)]; }; };
    const div = map.getDiv();
    const again = new google.maps.Map(div, { center: map.getCenter(), zoom: 12, mapId: "x", heading: 90 });
    window.map = again;
    const early = add();
    await new Promise((r) => google.maps.event.addListenerOnce(again, "tilesloaded", r));
    return [early(), add()()]; })()`);
  check(
    "a marker of a turned map is as right before the engine as after",
    String(places[0]) === String(places[1]),
    places,
  );
}

if (wants("many")) {
  await open({ center: berlin, zoom: 12 });
  const time = await ask(`(() => { const t = performance.now();
  for (let i = 0; i < 4000; i++) new google.maps.Circle({ map, radius: 50,
    center: { lat: 52.4 + (i % 60) / 300, lng: 13.2 + Math.floor(i / 60) / 200 } });
  return Math.round(performance.now() - t); })()`);
  console.log(`       4,000 circles took ${time} ms`);
}

if (wants("leave")) {
  await open({ center: berlin, zoom: 12 });
  await ask(`(async () => {
  window.lost = 0;
  for (const c of document.querySelectorAll("canvas"))
    c.addEventListener("webglcontextlost", () => lost++);
  for (let i = 0; i < 24; i++) {
    const div = document.createElement("div");
    div.style.cssText = "width:200px;height:150px";
    document.body.append(div);
    const other = new google.maps.Map(div, { center: { lat: 50, lng: 8 }, zoom: 5 });
    await new Promise((r) => google.maps.event.addListenerOnce(other, "tilesloaded", r));
    div.remove();
    // a visitor who goes to another page every two seconds
    await new Promise((r) => setTimeout(r, 2000));
  }
})()`);
  const lost = await ask("lost");
  check("a map in sight keeps its picture while 24 others come and go", lost === 0, lost);
}
await browser.close();
