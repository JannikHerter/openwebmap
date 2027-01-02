import { encodePolyline } from "@openwebmap/shared/polyline";
import type { Map as DevMap } from "maplibre-gl";
import { expect, jumpTo, type Locator, mapIdle, type Page, test } from "./fixtures.ts";

const COLOGNE_DUESSELDORF =
  "/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto";

test("short landscape screens keep both turns, speed and position in view", {
  tag: "@phone",
}, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("owm:language", '"de"'));
  // with both warnings, the traffic and the street photos, and a legend: the least room
  await page.route(/\/api\/traffic\/v1\/(events\?|flow\/)/, (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.addInitScript(() =>
    localStorage.setItem("owm:map-layers", JSON.stringify({ streetPhotos: true, air: true })),
  );
  await page.route("**/api/places/v1/street/tiles/**", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/places/v1/air/stations?eea=1&national=1&sensors=1", (r) =>
    r.fulfill({ json: { stations: [] } }),
  );
  // Keep the exit within 600 m so its sign and the following turn show together.
  const shape = encodePolyline(
    [
      [6.958, 50.943],
      [6.951, 50.943],
      [6.951, 50.947],
      [6.946, 50.947],
    ],
    6,
  );
  const maneuvers = [
    { type: 1, instruction: "Richtung Westen fahren." },
    {
      type: 20,
      instruction: "An der Ausfahrt abfahren Richtung Zoobrücke/Nippes.",
      sign: {
        exit_toward_elements: [{ text: "Zoobrücke" }, { text: "Nippes" }, { text: "Lindenthal" }],
      },
    },
    { type: 15, instruction: "Links abbiegen." },
    { type: 4, instruction: "Ziel erreicht." },
  ].map((turn, i) => ({
    ...turn,
    begin_shape_index: i,
    end_shape_index: Math.min(i + 1, 3),
    length: 0.4,
    time: 400,
  }));
  // 22 minutes, like real trips: from 10 minutes the arrival time takes a line of its own.
  const trip = { summary: { length: 1.3, time: 1300 }, legs: [{ shape, maneuvers }] };
  await page.route("**/api/route/route", (route) => route.fulfill({ json: { trip } }));
  await page.route("**/api/route/trace_attributes", (route) =>
    route.fulfill({ json: { edges: [{ speed_limit: 50, length: 1.3 }] } }),
  );
  // the page's clock, to stop the simulated drive below
  await page.clock.install();
  await page.goto("/?simulate=1&dir=6.958,50.943;6.946,50.947&names=Start|Ziel&mode=auto");
  await page.locator(".start-button").click({ timeout: 20_000 });
  await expect(page.locator(".nav-main")).toContainText("Zoobrücke", { timeout: 20_000 });
  await expect(page.locator(".speed-sign")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".nav-then")).toBeVisible();
  const alert = page.locator(".traffic-alert");
  await expect(alert).toBeVisible();
  // `?simulate=1` drives 4 m a second here (4× the trip's pace), and the exit's sign goes
  // once it is passed. So that a slow browser (CI) can't get there during the
  // viewports below, the page's time stops here and goes on by a second (one step of the
  // drive, 4 m) for the map to follow each size. It stops 10 s ahead (40 m): a time that has
  // passed by when the command arrives is an error.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 10_000));
  // The sign used to cover the last line of the traffic warning on narrow phones. The panels
  // don't need the map to follow: one frame, not the 60 of a second.
  await page.setViewportSize({ width: 338, height: 750 });
  await page.clock.fastForward(1000);
  const warning = await alert.boundingBox();
  const sign = await page.locator(".nav-speed").boundingBox();
  expect(warning && sign && warning.y + warning.height <= sign.y).toBe(true);
  // The speed display used to cover the last line of the air quality note.
  const air = await page.locator(".air-legend").boundingBox();
  expect(air && sign && air.y + air.height <= sign.y).toBe(true);
  // Nor may the trip bar grow into the sign: the arrival time has a line of its own.
  const bar = await page.locator(".nav-footer").boundingBox();
  expect(bar && sign && sign.y + sign.height <= bar.y).toBe(true);
  // The overview shows the car and the destination between the panels.
  const overviewFits = async () => {
    await page.getByRole("button", { name: "Verbleibende Route anzeigen" }).click();
    await page.clock.fastForward(1000);
    for (const selector of [".marker.end", ".nav-position"]) {
      await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
      const pin = await page.locator(selector).boundingBox();
      for (const panel of [".nav-banner", ".nav-speed", ".nav-footer"]) {
        const over = await page.locator(panel).boundingBox();
        if (!pin || !over) throw new Error("Missing navigation overlay");
        const beside = pin.x + pin.width <= over.x || pin.x >= over.x + over.width;
        const apart = beside || pin.y + pin.height <= over.y || pin.y >= over.y + over.height;
        expect(apart, `${selector} behind ${panel}`).toBe(true);
      }
    }
  };
  await overviewFits();
  await page.getByRole("button", { name: "Zentrieren" }).click();
  for (const viewport of [
    { width: 320, height: 256 },
    { width: 568, height: 320 },
  ]) {
    await page.setViewportSize(viewport);
    await page.clock.runFor(1000);
    for (const selector of [".nav-main", ".nav-sign", ".nav-then", ".speed-sign", ".speedometer"]) {
      await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
    }
    const turn = await page.locator(".nav-then").boundingBox();
    const speed = await page.locator(".nav-speed").boundingBox();
    expect(turn && speed && turn.y + turn.height <= speed.y).toBe(true);
    // Inside the viewport can still mean behind the banner or trip bar.
    const banner = await page.locator(".nav-banner").boundingBox();
    const footer = await page.locator(".nav-footer").boundingBox();
    await expect(page.locator(".nav-position")).toBeInViewport({ ratio: 1 });
    const marker = await page.locator(".nav-position").boundingBox();
    if (!banner || !speed || !footer || !marker) throw new Error("Missing navigation overlay");
    expect(marker.y >= banner.y + banner.height || marker.x >= banner.x + banner.width).toBe(true);
    expect(marker.x).toBeGreaterThanOrEqual(speed.x + speed.width);
    expect(marker.x + marker.width).toBeLessThanOrEqual(footer.x);
    for (const button of await page.locator(".nav-footer :is(button, select)").all()) {
      await button.click({ trial: true });
    }
    // The warning can be in the viewport but hidden behind the turn banner.
    await expect(alert).toBeInViewport({ ratio: 1 });
    await alert.locator("span").click({ trial: true });
    await alert.getByRole("button").click({ trial: true });
    await page.locator(".street-alert > span").click({ trial: true });
    // The legend keeps its place below the turn and the warning.
    const legend = await page.locator(".air-legend").boundingBox();
    const traffic = await alert.boundingBox();
    if (!legend || !traffic) throw new Error("Missing legend or warning");
    for (const over of [banner, traffic]) {
      const beside = legend.x >= over.x + over.width || legend.x + legend.width <= over.x;
      expect(beside || legend.y >= over.y + over.height, "the legend is covered").toBe(true);
    }
  }
  await overviewFits();
});

test("the settings' long buttons fit a narrow panel", { tag: "@desktop" }, async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 480 });
  await page.route("**/api/places/v1/android/release", (route) => route.fulfill({ status: 404 }));
  const fits = async (element: Locator) => {
    await expect(element).toBeVisible();
    expect(await element.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  };
  await page.addInitScript(() => localStorage.setItem("owm:language", '"nl"'));
  await page.goto("/#map=12/52.52/13.405");
  await page.getByRole("button", { name: "Instellingen" }).click();
  await fits(page.getByRole("button", { name: /^Deze weergave bewaren \(~/ }));
  await fits(page.locator(".settings-panel"));

  await page.addInitScript(() => localStorage.setItem("owm:language", '"fr"'));
  await page.reload();
  await page.getByRole("button", { name: "Paramètres" }).click();
  await fits(page.getByRole("link", { name: "Télécharger l'application (APK)" }));
  await fits(page.locator(".settings-panel"));
});

test("mobile: the nearby filters stay under the finger as results arrive", {
  tag: "@phone",
}, async ({ page }) => {
  // the sheet used to grow with the results, moving a filter away in the middle of a tap
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/search/**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has("osm_tag")) return route.fulfill({ json: { features: [] } });
    await wait;
    const at = [Number(params.get("lon")), Number(params.get("lat"))];
    const properties = { osm_type: "N", osm_key: "amenity", osm_value: "restaurant" };
    const features = ["Pizza Napoli", "Pizzeria Roma"].map((name, i) => ({
      geometry: { coordinates: at },
      properties: { ...properties, osm_id: i + 1, name },
    }));
    return route.fulfill({ json: { features } });
  });
  await page.goto("/#map=15/50.941/6.958");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("pizza");
  await page
    .getByRole("option", { name: /Nearby/ })
    .first()
    .click();
  const pizza = page.getByRole("button", { name: "Pizza", exact: true });
  await pizza.hover();
  await page.mouse.down();
  release();
  await expect(page.locator(".category .result-name")).toHaveCount(2);
  await page.mouse.up();
  await expect(pizza).toHaveAttribute("aria-pressed", "false");
});

test("a printed route has a picture of the map and the turns, no controls", {
  tag: ["@desktop", "@draws"],
}, async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed++;
    };
  });
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });

  // the picture needs the map (under load the route can be there before the map style)
  await page.waitForFunction(() => window.__owmMap?.loaded());
  await page.getByRole("button", { name: "Print" }).click();
  // Taking the map picture can outlast expect.poll's 5 s under load. Wait in the page
  // for the print call within the test's timeout, as for the map above.
  await page.waitForFunction(() => (window as unknown as { printed: number }).printed === 1);
  // the printout has a picture of the map and the turn list, no map controls
  await page.emulateMedia({ media: "print" });
  const picture = page.locator("img.print-map");
  await expect(picture).toBeVisible();
  // a map, not an empty canvas: many colours
  const colours = await picture.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const ctx = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext("2d");
    ctx?.drawImage(img, 0, 0);
    const pixels = ctx?.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data.buffer;
    return new Set(new Uint32Array(pixels ?? new ArrayBuffer(0))).size;
  });
  expect(colours).toBeGreaterThan(100);
  await expect(page.locator(".map-controls")).toBeHidden();
  await expect(page.locator(".maneuvers")).toBeVisible();
  if (process.env.OWM_SHOTS)
    await page.screenshot({ path: `${process.env.OWM_SHOTS}/print.png`, fullPage: true });
});

test("place card: send to phone fits the whole QR code on a short screen", {
  tag: "@desktop",
}, async ({ page, context }) => {
  await page.setViewportSize({ width: 568, height: 240 });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const send = page.getByRole("button", { name: "Send to phone" });
  const dialog = page.getByRole("dialog", { name: "Send to phone" });
  const code = dialog.getByRole("img", { name: "QR code with the link" });
  const close = dialog.getByRole("button", { name: "Close" });
  // Some browsers remember a failed module import even after reconnecting in the same tab.
  await send.waitFor();
  await context.setOffline(true);
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t show the QR code");
  await expect(code).toHaveCount(0);
  await expect(dialog).not.toContainText("Scan the code");
  await close.click();
  await expect(dialog).toBeHidden();
  await context.setOffline(false);
  await send.click();
  await expect(code.locator("path")).toBeAttached();
  await expect(dialog).toContainText("Scan the code");
  // A clipped SVG still counts as visible. Check before any click can scroll the dialog.
  await expect(code).toBeInViewport({ ratio: 1 });
  const box = await code.boundingBox();
  expect(box?.width).toBe(box?.height);
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(dialog).toBeHidden();
});

// The rest of measuring is an app test (measure.app.test.ts): here a real drag, and the target in
// the part of the map the panels leave free.
test("dragging the map measures to the target", async ({ page, isMobile, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto("/#map=14/50.9413/6.9583");
  await mapIdle(page);
  const canvas = page.locator(".maplibregl-canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no map");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const menu = page.getByRole("button", { name: "Measure distance" });
  const touch = isMobile ? await page.context().newCDPSession(page) : null;
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", dy = 0) =>
    touch?.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: y + dy, id: 1 }],
    });
  await page.mouse.click(x, y, { button: "right" });
  await menu.click();
  const bar = page.getByRole("status", { name: "Measure distance" });
  const total = bar.locator(".measure-total");
  const add = bar.getByRole("button", { name: "Add point" });
  await expect(total).toHaveText("0 m");
  if (touch) {
    // The toolbar used to take taps meant for the home card underneath it.
    await page.locator(".area-traffic").tap({ trial: true });
    // Sent together: a pause between them would be a long press.
    await Promise.all([finger("touchStart"), finger("touchMove", -60)]);
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 60, { steps: 6 });
  }
  // Two readings before release, and still just the starting point.
  await expect(page.locator(".measure-aim")).toBeVisible();
  await expect(total).not.toHaveText("0 m");
  const first = (await total.textContent()) ?? "";
  if (touch) await finger("touchMove", -120);
  else {
    // Let go over the panel. The drag must end without another mouse move or a click on Add.
    const end = await add.boundingBox();
    if (!end) throw new Error("no Add point button");
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 6 });
  }
  await expect(total).not.toHaveText(first);
  if (touch) {
    await finger("touchEnd");
    await touch.detach();
  } else {
    await page.mouse.up();
    const dragging = await page.evaluate(() => (window.__owmMap as DevMap).dragPan.isActive());
    expect(dragging).toBe(false);
  }
  await mapIdle(page);
  const covered = await page
    .locator(".measure-aim circle")
    .last()
    .evaluate((dot) => {
      const at = dot.getBoundingClientRect();
      const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
      return top?.matches(".maplibregl-canvas") ? null : (top?.outerHTML ?? "off the screen");
    });
  expect(covered).toBeNull();
  const preview = (await total.textContent()) ?? "";
  if (!isMobile) {
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await mapIdle(page);
    await expect(total).toHaveText(preview);
  }
  await add.click();
  await expect(page.locator(".measure-aim")).toBeHidden();
  await expect(total).toHaveText(preview);

  if (isMobile) {
    // Opening Options raises the sheet into the space the measuring tool used to cover.
    await page.getByRole("button", { name: "Directions", exact: true }).tap();
    const options = page.locator(".options-toggle");
    await options.tap();
    await expect(options).toHaveAttribute("aria-expanded", "true");
    await bar.getByRole("button", { name: "Done" }).tap({ trial: true });
    await page.getByRole("button", { name: "Back", exact: true }).tap();
    await expect(page.locator(".directions-panel")).toBeHidden();
    await expect(total).toHaveText(preview);
  } else {
    // In landscape a click meant for Zoom in could hit Done and discard the line.
    await page.setViewportSize({ width: 896, height: 414 });
    for (const name of ["Map layers", "Zoom in"]) {
      await page.getByRole("button", { name, exact: true }).click({ trial: true, timeout: 5000 });
    }
  }
});

test("bike route shows way types and surface with shares", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto("/?dir=6.0839,50.7753;6.2417,50.5556&names=Aachen|Monschau&mode=bicycle");
  const ways = page.locator("figure.breakdown").filter({ hasText: "Way types" });
  await expect(ways).toBeVisible({ timeout: 20_000 });
  await expect(ways.locator(".breakdown-legend li").first()).toContainText("%");
  await expect(page.locator("figure.breakdown").filter({ hasText: "Surface" })).toContainText(
    "Paved",
  );
});

// (other countries' feeds, prices and plugs: src/charging/charging.app.test.ts)
test("charging stations show live availability (NL feed) in the list and on the card", {
  tag: "@desktop",
}, async ({ page }) => {
  // depends on the live NDW feed having been fetched by the places service at least once
  const probe = await page.request.get(
    "/api/places/v1/charging?bbox=4.88,52.36,4.91,52.38&sources=ndw",
  );
  const { fetched } = (await probe.json()) as { fetched?: { ndw?: string } };
  test.skip(!fetched?.ndw, "places service has no NDW charging data yet (feed unreachable?)");
  await page.goto("/#map=16/52.3739/4.8951"); // Amsterdam, Dam
  await page.getByRole("button", { name: "Charging" }).first().click();
  const badge = page.locator(".category .charging-badge").first();
  await expect(badge).toHaveText(/(\d+ of \d+ free|none of \d+ free)/, { timeout: 20_000 });
  // the counts name their publisher under the list
  await expect(page.locator(".category .charging-source")).toContainText("Source: NDW (DOT-NL)");
  await page
    .locator(".category .list-item")
    .filter({ has: page.locator(".charging-badge") })
    .first()
    .click();
  const card = page.getByRole("region", { name: "Charging points" });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("kW");
  await expect(card).toContainText("NDW (DOT-NL)");
});

/** A 2:1 picture (any image does for the sphere). */
const PANO_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGM4IQcEJwAHIwIJ5FiIOQAAAABJRU5ErkJggg==",
  "base64",
);

/** Coverage tile 15/17437/11371 with one flat picture at 11.5751, 48.1373 and no sequence. */
const STREET_TILE = Buffer.from(
  "GpQBeAIKCHBpY3R1cmVzEhESBgAAAQECAhgBIgUJ7CWsOxoCaWQaDmZpcnN0X3NlcXVlbmNlGgR0eXBlIiYKJDAwMDAwMDAwLTAwMDAtNDAwMC04MDAwLTAwMDAwMDAwMDAwOSImCiQwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDEiBgoEZmxhdCiAIA==",
  "base64",
);

// (the search around the map's centre, and which photo a click opens: src/street/street.app.test.ts)
test("street photos: a click hits the dots drawn from the search and from the coverage tiles", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("owm:map-layers", JSON.stringify({ streetPhotos: true })),
  );
  const picture = (collection: string, id: string, lngLat: [number, number], author: string) => ({
    ...{ collection, id, lngLat, author, panorama: false, url: "/test-pano.png" },
    ...{ license: "CC BY-SA 4.0", source: "Panoramax", sourceUrl: "https://example.org/pic" },
  });
  const searched = picture("sequence", "8", [11.5754, 48.1371], "Searched");
  const inTile = picture(
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000009",
    [11.5751, 48.1373],
    "In the tile",
  );
  await page.route("**/test-pano.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PANO_PNG }),
  );
  await page.route("**/api/places/v1/street/tiles/**", (route) =>
    route.request().url().endsWith("/15/17437/11371")
      ? route.fulfill({ contentType: "application/x-protobuf", body: STREET_TILE })
      : route.fulfill({ status: 204 }),
  );
  await page.route("**/api/places/v1/street/viewpoints?*", (route) =>
    route.fulfill({ json: { pictures: [searched] } }),
  );
  const prev = picture(inTile.collection, "7", [11.575, 48.1373], "Earlier");
  await page.route(`**/api/places/v1/street/${inTile.collection}/${inTile.id}`, (route) =>
    route.fulfill({ json: { picture: { ...inTile, prev } } }),
  );
  await page.route(`**/api/places/v1/street/${prev.collection}/${prev.id}`, (route) =>
    route.fulfill({ json: { picture: { ...prev, next: inTile } } }),
  );
  await page.goto("/#map=17.5/48.1372/11.57525");
  await page.waitForFunction(() => Boolean(window.__owmMap));
  const dialog = page.getByRole("dialog", { name: "Street photos" });
  for (const [{ lngLat, author }, layer] of [
    [searched, "owm-street-pictures"],
    [inTile, "owm-street-tile-pictures"],
  ] as const) {
    // the map follows the open photo: back to where both dots are in view
    await jumpTo(page, { center: [11.57525, 48.1372], zoom: 17.5 });
    await page.waitForFunction((id) => {
      const map = window.__owmMap as DevMap;
      return map.getLayer(id) && map.queryRenderedFeatures({ layers: [id] }).length === 1;
    }, layer);
    const { x, y } = await page.evaluate((at) => {
      const map = window.__owmMap as DevMap;
      const point = map.project(at);
      const box = map.getCanvas().getBoundingClientRect();
      return { x: box.left + point.x, y: box.top + point.y };
    }, lngLat);
    await page.mouse.click(x, y);
    await expect(dialog).toContainText(`© ${author}`);
    if (author === inTile.author) {
      // Disabling the focused button, even briefly during a lookup, drops keys on the page.
      const previous = dialog.getByRole("button", { name: "Previous photo" });
      await previous.press("Enter");
      await expect(dialog).toContainText("© Earlier");
      await expect(previous).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(dialog).toContainText(`© ${author}`);
    }
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  }
});

// (walking, dates, credits and what is fetched ahead: src/street/street.app.test.ts)
test("street photos: a 360° picture is drawn with WebGL, and one walks on by its arrow", {
  tag: "@phone",
}, async ({ page }) => {
  const C = "c0000000-0000-4000-8000-000000000000";
  const ref = (id: string, northM: number) => ({
    collection: C,
    id: `a0000000-0000-4000-8000-00000000000${id}`,
    lngLat: [6.9583, 50.9413 + northM / 111_320],
  });
  const here = ref("1", 0);
  const north = ref("2", 6);
  const pano = (r: typeof here, extra: object) => ({
    ...r,
    url: "/test-pano.png",
    panorama: true,
    azimuth: 0,
    source: "Panoramax",
    sourceUrl: "https://example.org/pic",
    ...extra,
  });
  await page.route("**/test-pano*.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PANO_PNG }),
  );
  const picture = pano(here, {
    next: north,
    takenAt: "2025-09-11",
    related: [{ ...ref("3", 0), takenAt: "2024-06-21" }],
    author: "Street photographer",
    license: "CC BY-SA 4.0",
  });
  await page.route("**/api/places/v1/street?*", (route) => route.fulfill({ json: { picture } }));
  await page.route(`**/api/places/v1/street/${C}/${north.id}`, (route) =>
    route.fulfill({
      json: { picture: pano(north, { prev: here, url: "/test-pano-north.png" }) },
    }),
  );
  // asked for only once the first picture has loaded and was drawn on the sphere
  const ahead = page.waitForRequest("**/test-pano-north.png");
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  const dialog = page.getByRole("dialog", { name: "Street photos" });
  // not the flat picture for browsers without WebGL
  await expect(dialog.locator("canvas.street-sphere")).toBeVisible();
  await ahead;
  // Turn the phone sideways with the browser bars up. The date and credits wrap,
  // but the arrow must stay on the picture, clear of the header.
  await page.setViewportSize({ width: 568, height: 289 });
  const arrow = dialog.getByRole("button", { name: "Walk north, 6 m" });
  const photo = await dialog.locator("canvas.street-sphere").boundingBox();
  const box = await arrow.boundingBox();
  expect(photo && box && box.y >= photo.y && box.y + box.height <= photo.y + photo.height).toBe(
    true,
  );
  await arrow.tap();
  await expect(dialog.getByRole("button", { name: "Walk south, 6 m" })).toBeVisible();
  await expect(dialog.locator("canvas.street-sphere")).toBeVisible();

  // Keep the whole direction cone on the map when the sidebar becomes a sheet and back.
  for (const [width, height] of [
    [390, 844],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => {
      const here = document.querySelector(".street-marker")?.getBoundingClientRect();
      const viewer = document.querySelector(".street-dialog")?.getBoundingClientRect();
      const panel = document.querySelector(".panel")?.getBoundingClientRect();
      return (
        here &&
        viewer &&
        panel &&
        here.top >= viewer.bottom &&
        here.bottom <= innerHeight &&
        here.left >= 0 &&
        here.right <= innerWidth &&
        (here.bottom <= panel.top || here.left >= panel.right)
      );
    });
  }
});

// The router's services besides /route (sources_to_targets, trace_route, optimized_route,
// isochrone), with its real limits. What the app makes of the answers: src/trip/tripTools,
// src/directions/routeOptions and src/reach/reach.app.test.ts.
test("the router times a meeting point", { tag: "@desktop" }, async ({ page }) => {
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 25_000 });
  await page.getByText("Trip tools").click();
  await page.getByRole("button", { name: "Find a fair place to meet" }).click();
  const first = page.locator(".meeting-list li").first();
  await expect(first).toBeVisible({ timeout: 25_000 });
  await expect(first).toContainText(/Cologne: \d.*Düsseldorf: \d/);
});

test("the router follows a GPX track", { tag: "@desktop" }, async ({ page }) => {
  await page.goto("/?dir=;&mode=bicycle");
  await page.getByText("Trip tools").click();
  const gpx = `<gpx><trk><trkseg>${[
    [50.9375, 6.9603],
    [50.9389, 6.9587],
    [50.9402, 6.9571],
    [50.9413, 6.9583],
  ]
    .map(([lat, lon]) => `<trkpt lat="${lat}" lon="${lon}"/>`)
    .join("")}</trkseg></trk></gpx>`;
  await page
    .locator('.trip-tools input[type="file"]')
    .setInputFiles({ name: "walk.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(gpx) });
  await expect(page.getByText("Following your GPX track.")).toBeVisible();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("the router optimises the order of the stops", { tag: "@desktop" }, async ({ page }) => {
  // Leverkusen lies on the way to Düsseldorf
  await page.goto(
    "/?dir=6.9603,50.9375;6.7735,51.2277;6.9881,51.0327;6.7623,51.4344&names=Cologne|Düsseldorf|Leverkusen|Duisburg&mode=auto",
  );
  await page.getByRole("button", { name: "Optimise stop order" }).click({ timeout: 20_000 });
  await expect
    .poll(() => new URL(page.url()).searchParams.get("names"), { timeout: 20_000 })
    .toBe("Cologne|Leverkusen|Düsseldorf|Duisburg");
});

test("the router finds what is in reach", { tag: "@desktop" }, async ({ page }) => {
  const reach = page.waitForResponse("**/api/route/isochrone", { timeout: 20_000 });
  await page.goto("/?reach=6.958300,50.941300&name=Dom&mode=bicycle&min=15");
  expect((await reach).status()).toBe(200);
});

test("a place card shows its photo in the size the service fetches ahead", async ({
  page,
}, testInfo) => {
  // a 1×1 PNG in both sizes, so the test needs no image service (not as data: URLs, which
  // Chromium's srcset choice treats as already loaded)
  await page.route("**/test-photo/*", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  let asked: URL | undefined;
  await page.route("**/api/places/v1/media?*", (route) => {
    asked = new URL(route.request().url());
    return route.fulfill({
      json: {
        photos: [
          {
            kind: "photo",
            source: "Wikimedia Commons",
            sourceUrl: "https://commons.wikimedia.org/wiki/File:Dom.jpg",
            url: "/test-photo/full.png",
            smallUrl: "/test-photo/small.png",
            width: 1,
            height: 1,
          },
        ],
      },
    });
  });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await expect(page.locator(".photo-hero img")).toBeVisible();
  // the browser picks from the srcset what the app told the service: the small one in the
  // desktop panel, the full one across a phone's screen (2.6 device pixels per pixel)
  const hero = asked?.searchParams.get("hero");
  expect(hero).toBe(testInfo.project.name === "mobile" ? "full" : "small");
  await expect
    .poll(() => page.locator(".photo-hero img").evaluate((img: HTMLImageElement) => img.currentSrc))
    .toMatch(new RegExp(`/test-photo/${hero}\\.png$`));
});

test("navigation keeps a long turn in its banner and the map buttons above the trip bar", {
  tag: "@desktop",
}, async ({ page, context }) => {
  // Valhalla joins a sign's destinations without spaces: one long "word"
  const long =
    "Turn right to take the A 100 ramp toward Magdeburg/Leipzig/Wilmersdorf/Flughafen/Schönefeld/Dreieck-Funkturm/Charlottenburg.";
  // Westwards at first: the map turns, so the compass shows too.
  const shape = encodePolyline(
    [
      [6.958, 50.943],
      [6.946, 50.943],
      [6.946, 50.947],
    ],
    6,
  );
  const leg = { length: 0.6, time: 60 };
  const maneuvers = [
    { type: 1, instruction: "Head west.", begin_shape_index: 0, end_shape_index: 1, ...leg },
    { type: 10, instruction: long, begin_shape_index: 1, end_shape_index: 2, ...leg },
    {
      type: 4,
      instruction: "Arrive.",
      begin_shape_index: 2,
      end_shape_index: 2,
      length: 0,
      time: 0,
    },
  ];
  const trip = { summary: { length: 1.2, time: 120 }, legs: [{ shape, maneuvers }] };
  await page.route("**/api/route/route", (route) => route.fulfill({ json: { trip } }));
  // The car stays there: a simulated drive redraws the map every second, which slows the
  // trial clicks on CI. The page's clock stands too: guidance stops when its position gets old.
  await page.clock.setFixedTime(new Date());
  await context.setGeolocation({ longitude: 6.958, latitude: 50.943, accuracy: 5 });
  await page.addInitScript(() => {
    localStorage.setItem("owm:map-layers", JSON.stringify({ air: true }));
    if (!localStorage.getItem("owm:language")) localStorage.setItem("owm:language", '"ar"');
  });
  const drive = async () => {
    await page.goto("/?dir=6.958,50.943;6.946,50.947&names=Start|End&mode=auto");
    await page.locator(".start-button").click({ timeout: 20_000 });
    await expect(page.locator(".nav-instruction .nav-main")).toContainText("Charlottenburg", {
      timeout: 20_000,
    });
  };

  await page.setViewportSize({ width: 412, height: 839 });
  await drive();
  const banner = await page.locator(".nav-banner").boundingBox();
  const text = await page.locator(".nav-instruction .nav-main").boundingBox();
  if (!banner || !text) throw new Error("no banner or turn");
  expect(text.x).toBeGreaterThanOrEqual(banner.x);
  expect(text.x + text.width).toBeLessThanOrEqual(banner.x + banner.width);
  // nothing sticks out of the page (right-to-left, it would push the page sideways)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  // The list of turns shares its rows' look with Directions: the arrow beside the text, not above.
  await page.locator(".nav-steps").click();
  const steps = page.locator(".nav-steps-dialog");
  const arrow = await steps.locator("li > .icon").first().boundingBox();
  const words = await steps.locator("li > div").first().boundingBox();
  if (!arrow || !words) throw new Error("no turn in Steps");
  expect(arrow.y + arrow.height).toBeGreaterThan(words.y);
  expect(await steps.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  await page.evaluate(() => localStorage.setItem("owm:language", '"en"'));
  // Start on a phone's width so the map credits are collapsed, leaving room for both zoom buttons.
  await page.setViewportSize({ width: 684, height: 384 });
  await drive();
  await expect(page.locator(".air-legend")).toBeVisible();
  for (const width of [684, 512]) {
    await page.setViewportSize({ width, height: 384 });
    await expect(page.locator(".map-button.compass")).toBeVisible();
    await checkMapButtons(page, 6);
  }
});

test("nearby list: chips from the results' tags, notable sights first", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto("/#map=16/52.5163/13.3777");
  await page.getByRole("button", { name: "Things to do" }).first().click();
  await expect(page.locator(".category .result-name").first()).toHaveText("Brandenburg Gate", {
    timeout: 20_000,
  });
  await expect(
    page.locator(".nearby-filters").getByRole("button", { name: "Museum" }),
  ).toBeVisible();
  // the chips' row scrolls sideways, not the panel the list is in
  const sideways = await page.locator(".category").evaluate((el) => {
    let box: HTMLElement | null = el as HTMLElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const panel = box ?? document.documentElement;
    return panel.scrollWidth - panel.clientWidth;
  });
  expect(sideways).toBeLessThanOrEqual(1);
});

// A button can be inside the viewport but lose the click to the category scroll arrow.
async function checkMapButtons(page: Page, count: number) {
  const buttons = page.locator(".map-controls > .map-button:visible");
  await expect(buttons).toHaveCount(count);
  for (const button of await buttons.all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click({ trial: true, timeout: 5000 });
  }
}

test("short windows keep the map buttons clear of the categories, legends and credits", {
  tag: "@desktop",
}, async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.setViewportSize({ width: 1024, height: 300 });
  await page.goto("/");
  await checkMapButtons(page, 6);
  await page.setViewportSize({ width: 854, height: 240 });
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Air quality", exact: true }).click();
  await page.getByRole("button", { name: "Weather warnings", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".air-legend")).toBeVisible();
  // Both layers add credits even when there are no readings or warnings in view.
  const credits = page.locator(".maplibregl-ctrl-attrib");
  await expect(credits).toContainText("MeteoAlarm");
  await credits.getByRole("link", { name: "sources" }).click({ trial: true });
  await page.getByRole("button", { name: "Hide the legend: Air quality" }).click({ trial: true });
  const scale = await page.locator(".maplibregl-ctrl-scale").boundingBox();
  const legends = await page.locator(".layer-stack").boundingBox();
  const attribution = await credits.boundingBox();
  if (!scale || !legends || !attribution) throw new Error("Missing map scale, legends or credits");
  expect(legends.y + legends.height).toBeLessThanOrEqual(scale.y);
  expect(scale.y + scale.height).toBeLessThanOrEqual(attribution.y);
  await checkMapButtons(page, 6);
  // Below the sidebar breakpoint the phone layout keeps Layers and Locate.
  await page.setViewportSize({ width: 767, height: 300 });
  await checkMapButtons(page, 2);
  await page.getByRole("button", { name: "Map layers" }).click();
  await expect(page.getByRole("dialog", { name: "Map layers" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 768, height: 240 });
  // A coarse fix adds an accuracy label beside Locate, which can cover the first column.
  await page.context().setGeolocation({ longitude: 6.99, latitude: 50.94, accuracy: 3000 });
  await page.getByRole("button", { name: "Show my location" }).click();
  await expect(page.locator(".location-accuracy")).toBeVisible();
  await jumpTo(page, { bearing: 40 });
  await checkMapButtons(page, 7);
});

/** A finger drag (real touch input, so `touch-action` and the browser's own panning apply). */
async function swipe(page: Page, x: number, fromY: number, toY: number) {
  const cdp = await page.context().newCDPSession(page);
  const point = (y: number) => [{ x, y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(fromY) });
  for (let i = 1; i <= 8; i++) {
    const y = fromY + ((toY - fromY) * i) / 8;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(y) });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("mobile: the place card's handle swipes the sheet down and up again", {
  tag: "@phone",
}, async ({ page }) => {
  // Late place details (e.g. air quality) can move the handle between boundingBox and touchStart.
  await page.route("**/api/places/v1/**", (route) => route.abort());
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const card = page.getByRole("article", { name: "Kölner Dom" });
  await expect(card).toBeVisible();
  const handle = page.locator(".panel .sheet-handle");
  // a tap toggles it (first: Chrome drops a tap that comes just after a swipe, it stops the fling)
  await handle.tap();
  await expect(handle).toHaveAttribute("aria-expanded", "false");
  await handle.tap();
  await expect(handle).toHaveAttribute("aria-expanded", "true");
  const box = await handle.boundingBox();
  if (!box) throw new Error("no sheet handle");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await swipe(page, x, y, y + 200);
  await expect(handle).toHaveAttribute("aria-expanded", "false");
  await expect(card).toBeHidden();
  const down = await handle.boundingBox();
  if (!down) throw new Error("no sheet handle");
  const y2 = down.y + down.height / 2;
  await swipe(page, x, y2, y2 - 200);
  await expect(handle).toHaveAttribute("aria-expanded", "true");
  await expect(card).toBeVisible();
});

test("Arabic: addresses read left to right, the street photos open beside the panel", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("owm:language", '"ar"');
    localStorage.setItem(
      "owm:saved",
      JSON.stringify([
        {
          id: "N3421260909",
          name: "Potsdam Hauptbahnhof",
          lngLat: [13.0672, 52.3915],
          label: "home",
          address: "near Friedrich-List-Straße, 14473 Potsdam, Germany",
        },
      ]),
    );
  });
  await page.goto("/");
  await expect(page.locator(".shortcuts")).toHaveCSS("direction", "rtl");
  // The commas between the isolated parts need the address's direction too.
  await expect(page.locator(".shortcuts .result-address")).toHaveCSS("direction", "ltr");

  await page.route("**/api/places/v1/street?*", (route) =>
    route.fulfill({
      json: {
        picture: {
          collection: "c0000000-0000-4000-8000-000000000000",
          id: "a0000000-0000-4000-8000-000000000001",
          lngLat: [6.9583, 50.9413],
          url: "/icon.svg",
          panorama: false,
          source: "Panoramax",
          sourceUrl: "https://example.org/pic",
        },
      },
    }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "صور الشوارع" }).click();
  const dialog = page.locator(".street-dialog");
  await expect(dialog).toBeVisible();
  // the side panel is on the right in Arabic
  const panel = await page.locator(".panel").first().boundingBox();
  const box = await dialog.boundingBox();
  if (!panel || !box) throw new Error("no panel or dialog");
  expect(box.x + box.width).toBeLessThanOrEqual(panel.x);
});
