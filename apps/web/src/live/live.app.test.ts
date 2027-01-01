// @vitest-environment page
import type { ImagerySourcesResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import {
  type AppOptions,
  act,
  button,
  click,
  fix,
  later,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { decryptPosition, encryptPosition, importKey, newKey } from "./crypto.ts";

const ID = "AbCdEfGhIjKlMnOp";
const NOW = Date.parse("2026-06-10T10:00:00Z");
const BERLIN: [number, number] = [13.405, 52.52];
const COLOGNE: [number, number] = [6.9583, 50.9413];

/** Opens someone's link: their position in Berlin, encrypted as the sharer's app does it. */
async function watch(at = "", options: AppOptions = {}) {
  const { key, text } = await newKey();
  const blob = await encryptPosition(key, { lon: BERLIN[0], lat: BERLIN[1], accuracy: 5, t: NOW });
  const share = { ended: false };
  const app = await openApp(`/?live=${ID}#k=${text}${at}`, {
    now: NOW,
    ...options,
    routes: {
      ...options.routes,
      [`/api/places/v1/live/${ID}`]: () =>
        share.ended ? Response.json({ error: "ended" }, { status: 404 }) : blob,
    },
  });
  await waitFor(() => expect(app.$(".live-banner")?.textContent).toContain("updated"));
  await waitFor(() => expect(app.map.getCenter().toArray()).toEqual(BERLIN));
  return { ...app, share };
}

test("sharing sends the position encrypted with the key of the link, until the relay confirms the stop", async () => {
  const relay: { method: string; body: Record<string, unknown> | undefined }[] = [];
  let reachable = true;
  const { $, device } = await openApp("/", {
    now: NOW,
    position: null,
    routes: {
      "/api/places/v1/live*": async (request) => {
        if (!reachable) return Response.error();
        const text = await request.text();
        relay.push({ method: request.method, body: text ? JSON.parse(text) : undefined });
        if (request.method !== "POST") return new Response(null, { status: 204 });
        return Response.json(
          { id: ID, token: "t", expiresAt: new Date(NOW + 3_600_000).toISOString() },
          { status: 201 },
        );
      },
    },
  });
  // started from the settings; the home screen only shows a running share
  expect($(".live-share")).toBeNull();
  await click(button("Settings"));
  // Standing still: the browser has a recent fix but doesn't repeat it for the watch.
  const position = { ...fix(BERLIN), timestamp: Date.now() - 6_000 };
  navigator.geolocation.getCurrentPosition = (success) => success(position);
  await click(button("Start sharing"));
  await screen.findByText(/^Last update/);
  const link = new URL($(".live-share")?.dataset.url ?? "");
  expect(link.search).toBe(`?live=${ID}`);
  const key = await importKey(/^#k=([\w-]{43})$/.exec(link.hash)?.[1] ?? "");
  if (!key) throw new Error("no key in the link");
  expect(relay.map((r) => r.method)).toEqual(["POST", "PUT"]);
  expect(relay[0]?.body).toEqual({ minutes: 60 });
  expect(Object.keys(relay[1]?.body ?? {}).sort()).toEqual(["data", "iv"]);
  const sent = await decryptPosition(key, relay[1]?.body as { iv: string; data: string });
  expect(sent).toMatchObject({ lon: BERLIN[0], lat: BERLIN[1], t: position.timestamp });
  await tick(10_000);
  await device.move(COLOGNE);
  await waitFor(() => expect(relay.map((r) => r.method)).toEqual(["POST", "PUT", "PUT"]));

  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await click(button("Copy link"));
  await screen.findByRole("button", { name: "Link copied" });
  expect(copied).toHaveBeenCalledWith(link.href);
  await click(button("Back"));
  await screen.findByRole("heading", { name: /^Sharing your location until/ });

  // the first stop doesn't reach the relay: it keeps trying until it does
  reachable = false;
  await click(button("Stop"));
  await screen.findByText("Stopping…");
  await tick(1000);
  expect($(".live-share")?.textContent).toContain("Stopping…");
  reachable = true;
  await tick(60_000);
  await waitFor(() => expect($(".live-share")).toBeNull());
  expect(relay.at(-1)?.method).toBe("DELETE");
});

test("the link shows the sharer's position without telling the server where, then the end", async () => {
  const app = await watch("&map=13/50.94130/6.95830", { position: null });
  const { $, share, requests } = app;
  expect($(".live-marker")).not.toBeNull();
  // the key never stays in the address bar, nor does the sharer's position
  expect(location.href).not.toContain("k=");
  // past the area card's settle delay after the map's move to the sharer: no lookups around them
  await tick(3000);
  expect(decodeURIComponent(location.hash)).toBe("#map=13/50.94130/6.95830");
  const aboutTheArea = () =>
    requests
      .map((r) => r.url)
      .filter((url) =>
        /\/api\/(traffic\/v1\/|search\/reverse|places\/v1\/(forecast|warnings))/.test(url),
      );
  expect(aboutTheArea()).toEqual([]);
  expect($(".area-card")).toBeNull();

  share.ended = true;
  await tick(10_000);
  await waitFor(() => expect($(".live-banner")?.textContent).toContain("Sharing has ended"));
  // closing goes back to the viewer's own view: only that one is asked about
  await click($(".live-banner button[aria-label=Close]"));
  expect($(".live-banner")).toBeNull();
  expect($(".live-marker")).toBeNull();
  expect(app.map.getCenter().toArray()).toEqual(COLOGNE);
  await tick(3000);
  await waitFor(() => expect(app.asked("/api/search/reverse")).not.toHaveLength(0));
  for (const at of app.asked("/api/search/reverse"))
    expect(Number(at.searchParams.get("lat"))).toBeCloseTo(50.94, 1);
  expect(aboutTheArea().filter((url) => /52\.[45]/.test(url))).toEqual([]);
  // after leaving the shared view, moving the map updates the URL again
  app.map.jumpTo({ center: [7, 51] });
  await waitFor(() => expect(location.hash).toBe("#map=13/51/7"));
});

test("panning by keyboard pauses following until Re-centre, zoom and rotation don't", async () => {
  const { map, $ } = await watch();
  // MapLibre starts a camera move with the key that triggered it, without a drag.
  const move = (key: string, options: object, shiftKey = false) =>
    act(async () => {
      map.easeTo(options, { originalEvent: new KeyboardEvent("keydown", { key, shiftKey }) });
    });
  await move("-", { zoom: 14 });
  await move("ArrowRight", { bearing: 15 }, true);
  expect($(".live-banner .link-button")).toBeNull();

  await move("ArrowRight", { center: [13.409, 52.52] });
  await click(button("Re-centre"));
  expect(map.getCenter().toArray()).toEqual(BERLIN);
  expect($(".live-banner .link-button")).toBeNull();
});

test("a link without its key says so", async () => {
  const { $, asked } = await openApp(`/?live=${ID}`);
  await waitFor(() => expect($(".live-banner")?.textContent).toContain("incomplete or damaged"));
  expect(asked("/api/places/v1/live/*")).toEqual([]);
});

const RESTAURANT: Routes = {
  "/api/search/reverse": {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [6.959, 50.9415] },
        properties: {
          osm_type: "N",
          osm_id: 1,
          osm_key: "amenity",
          osm_value: "restaurant",
          name: "Brauhaus",
        },
      },
    ],
  },
};

test("the nearby list looks around the viewer, not the sharer", async () => {
  const { $, asked } = await watch("", { position: COLOGNE, routes: RESTAURANT });
  await click(button("Restaurants"));
  await waitFor(() => expect($(".category .result-name")?.textContent).toBe("Brauhaus"));
  const lookups = asked("/api/search/reverse");
  expect(lookups.length).toBeGreaterThan(0);
  for (const { searchParams } of lookups) {
    expect(Number(searchParams.get("lon"))).toBeCloseTo(COLOGNE[0], 3);
    expect(Number(searchParams.get("lat"))).toBeCloseTo(COLOGNE[1], 3);
  }
});

test("without a position of the viewer's own there is no nearby list", async () => {
  const { asked } = await watch("", { position: "denied", routes: RESTAURANT });
  await click(button("Restaurants"));
  // (shown once the list has found no position: it asks nothing after)
  await screen.findByText(/^Your location isn.t available/);
  expect(asked("/api/search/reverse")).toEqual([]);
});

test("the aerial photos of the sharer's area name their publisher", async () => {
  const { $, asked } = await watch("", {
    stored: { "map-layers": { base: "satellite" } },
    routes: {
      "/api/places/v1/imagery/sources": {
        minZoom: 12,
        maxZoom: 19,
        sources: [
          { attribution: "Geoportal Berlin, dl-de/zero-2-0" },
        ] as ImagerySourcesResponse["sources"],
      } satisfies ImagerySourcesResponse,
    },
  });
  await tick(1000);
  // the licences want the publisher on the map, not only the generic line in the credits
  await waitFor(() => expect($(".imagery-credit")?.textContent).toContain("Geoportal Berlin"));
  expect($(".imagery-credit a")?.getAttribute("href")).toBe(
    "https://www.govdata.de/dl-de/zero-2-0",
  );
  expect(asked("/api/places/v1/imagery/sources").at(-1)?.searchParams.get("bbox")).toMatch(
    /^13\.\d+,52\.\d+,13\.\d+,52\.\d+$/,
  );
});

async function shareWithSlowUpdate() {
  const pending = later();
  const puts: { request: Request; at: number }[] = [];
  const { $, device } = await openApp("/", {
    now: NOW,
    routes: {
      "/api/places/v1/live": {
        id: ID,
        token: "t",
        expiresAt: new Date(NOW + 3_600_000).toISOString(),
      },
      [`/api/places/v1/live/${ID}`]: (request) => {
        puts.push({ request, at: Date.now() });
        return puts.length === 2 ? pending.promise : {};
      },
    },
  });
  await click(button("Settings"));
  await click(button("Start sharing"));
  await screen.findByText(/^Last update/);
  expect(puts).toHaveLength(1);
  return { $, device, puts, pending };
}

test("a slow live update sends only the latest fix when movement stops", async () => {
  const { $, device, puts, pending } = await shareWithSlowUpdate();
  const key = await importKey(new URL($(".live-share")?.dataset.url ?? "").hash.slice(3));
  if (!key) throw new Error("no key in the link");

  await tick(10_000);
  await device.move([13.406, 52.52]);
  await waitFor(() => expect(puts).toHaveLength(2));
  await tick(2000);
  await device.move([13.4064, 52.52]);
  await tick(2000);
  await device.move([13.4066, 52.52]);
  const repliedAt = Date.now();
  await pending.resolve({});
  await tick(3000);
  await waitFor(() => expect(puts).toHaveLength(3));
  const latest = puts[2];
  if (!latest) throw new Error("no final update");
  expect(latest.at - repliedAt).toBeGreaterThanOrEqual(2500);
  expect(await decryptPosition(key, await latest.request.json())).toMatchObject({
    lon: 13.4066,
    lat: 52.52,
  });
});

test("a still phone keeps sharing until GPS fails, then waits for a new fix", async () => {
  const { $, device, puts, pending } = await shareWithSlowUpdate();

  // The phone is still. The relay answers its next update only after GPS has failed.
  await tick(120_000);
  await waitFor(() => expect(puts).toHaveLength(2));
  await device.move("timeout");
  await pending.resolve({});
  expect($(".live-share .hint")?.textContent).toContain("not available");
  await tick(120_000);
  expect(puts).toHaveLength(2);

  await device.move(BERLIN);
  await screen.findByText(/^Last update/);
  expect(puts).toHaveLength(3);
});
