// @vitest-environment page
import { cleanup } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { act, box, button, click, fill, openApp, option, waitFor, within } from "../test/app.tsx";
import { askedRouter, straightRoutes } from "../test/router.ts";

const params = () => new URLSearchParams(location.search);
const SEARCH = "Search places and addresses";

test("geo: links and shared map links open the place", async () => {
  const shared = "Kölner Dom\nhttps://www.google.com/maps/place/K/@50.9413,6.9583,17z";
  for (const [url, name, at] of [
    [`/?geo=${encodeURIComponent("geo:0,0?q=52.3731,4.8926(Dam)")}`, "Dam", "4.892600,52.373100"],
    [
      `/?share_title=&share_text=${encodeURIComponent(shared)}&share_url=`,
      "Kölner Dom",
      "6.958300,50.941300",
    ],
    // as the service worker hands it over: in the fragment, which no request carries
    [`/#share_text=${encodeURIComponent(shared)}`, "Kölner Dom", "6.958300,50.941300"],
  ] as const) {
    const { $ } = await openApp(url);
    expect($(".place-card h2")?.textContent).toBe(name);
    expect(params().get("place")).toBe(at);
    expect(location.href).not.toMatch(/geo=|share_/);
  }
});

test("shared words are searched for", async () => {
  const text = encodeURIComponent("Kölner Dom\nhttps://maps.app.goo.gl/x");
  const { asked } = await openApp(`/?share_text=${text}`);
  expect(box(SEARCH).value).toBe("Kölner Dom");
  await waitFor(() => expect(asked("/api/search/api").length).toBeGreaterThan(0));
  expect(asked("/api/search/api")[0]?.searchParams.get("q")).toBe("Kölner Dom");
});

test("a link with two slashes before the query opens like one with a single slash", async () => {
  // "https://openwebmap.org/" joined with "/?dir=…": a path "//" alone would name another host
  const site = `${location.origin}//`;
  const { $ } = await openApp(`${site}?dir=5.1036,52.0935;5.1135,52.0915&mode=pedestrian`, {
    routes: straightRoutes(),
  });
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect(params().get("mode")).toBe("pedestrian");

  // what the app takes out of the address when it starts
  for (const [link, taken] of [
    ["?share_text=Dom", "share_text"],
    ["?live=AbCdEfGhIjKlMnOp#k=key", "k=key"],
    ["#list=x", "list="],
    ["#import=x", "import="],
  ] as const) {
    await openApp(site + link);
    expect(box(SEARCH)).toBeTruthy();
    expect(location.href).not.toContain(taken);
  }
});

const DIRECTIONS = "https://www.google.com/maps/dir/?api=1";
/** Two matches for every name: the second is the one a test picks. */
const twoMatches = (_: Request, url: URL) => ({
  features: [1, 2].map((n) => ({
    geometry: { coordinates: [13.3 + n / 100, 52.5] },
    properties: { osm_type: "N", osm_id: n, name: `${url.searchParams.get("q")} ${n}` },
  })),
});

test("shared directions wait for a match for each stop, then open in order", async () => {
  const link = `${DIRECTIONS}&origin=Alexanderplatz%2C%20Berlin&destination=Berlin%20Zoo&waypoints=Brandenburg%20Gate%2C%20Berlin&travelmode=walking`;
  const app = await openApp(`/#share_url=${encodeURIComponent(link)}`, {
    routes: { ...straightRoutes(), "/api/search/api": twoMatches },
  });
  // not in the home page's search box behind the dialog
  expect(document.activeElement).toBe(box("Start"));
  const names = ["Alexanderplatz, Berlin", "Brandenburg Gate, Berlin", "Berlin Zoo"];
  for (const name of names) {
    expect(await askedRouter(app)).toEqual([]);
    await click(await option(new RegExp(`${name} 2`)));
  }
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  expect(app.$$(".waypoint input").map((field) => (field as HTMLInputElement).value)).toEqual(
    names.map((name) => `${name} 2`),
  );
  expect(params().get("mode")).toBe("pedestrian");
  const queries = app.asked("/api/search/api").map((url) => url.searchParams.get("q"));
  expect([...new Set(queries)]).toEqual(names);
  expect(app.requests.map((r) => r.url).join()).not.toContain("google");
});

test("pasted directions can be cancelled, and keep a stop's name when the field empties", async () => {
  const { $ } = await openApp("/", {
    routes: { ...straightRoutes(), "/api/search/api": twoMatches },
  });
  const link = `${DIRECTIONS}&origin=52.51,13.37&destination=Alexanderplatz&travelmode=bicycling`;
  await fill(box(SEARCH), link);
  await click(button("Cancel"));
  expect($("dialog")).toBeNull();
  expect(box(SEARCH).value).toBe("");

  await fill(box(SEARCH), link);
  await option(/Alexanderplatz 1/);
  await act(async () => box("Destination").blur());
  await waitFor(() => expect(box("Destination").value).toBe(""));
  expect(box("Destination").placeholder).toBe("Alexanderplatz");
  await fill(box("Destination"), "Alexa");
  await click(await option(/Alexa 2/));
  expect(params().get("mode")).toBe("bicycle");
  expect(params().get("dir")).toContain("13.370000,52.510000");
});

test("a pasted link of this app opens it, one it can't read is not searched for", async () => {
  const { asked, $ } = await openApp();
  await fill(box(SEARCH), "https://maps.app.goo.gl/AbC");
  expect($("dialog")?.textContent).toContain("can’t open this link");
  await click(button("Close"));
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  await fill(box(SEARCH), `${location.origin}/?place=6.958,50.941&name=Dom`);
  expect(reload).toHaveBeenCalledOnce();
  expect(params().get("name")).toBe("Dom");
  expect(asked("/api/search/api")).toEqual([]);
});

test("pasting a driving request after cycling searches only for its destination", async () => {
  const { $, asked } = await openApp("/?view=directions", {
    routes: {
      ...straightRoutes(),
      "/api/search/api": {
        features: [
          {
            geometry: { coordinates: [11.0773, 49.4539] },
            properties: { osm_type: "R", osm_id: 62780, name: "Nuremberg", type: "city" },
          },
        ],
      },
    },
  });
  await click($('[data-mode="bicycle"]'));
  await click(button("Back"));
  await act(async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "google.navigation:q=Nuremberg&mode=d");
    box(SEARCH).dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
  });
  expect($('[data-mode="auto"]')?.getAttribute("aria-selected")).toBe("true");
  expect(box("Destination").value).toBe("Nuremberg");
  await click(await option(/Nuremberg/));
  const queries = asked("/api/search/api").map((url) => url.searchParams.get("q"));
  expect(queries).toContain("Nuremberg");
  expect(queries.join()).not.toContain("google.navigation");
  expect(params().get("mode")).toBe("auto");
  expect(params().get("dir")).toContain("11.077300,49.453900");
});

test("a walking request shared by another app opens its directions, in the stored language", async () => {
  // through the page's own entry, which reads the share before the app starts
  const uri = "google.navigation:q=52.5163,13.3777(Brandenburg+Gate)&mode=w";
  const app = await openApp("/", { stored: { language: "fr" }, routes: straightRoutes() });
  cleanup();
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  history.replaceState(null, "", `/#share_text=${encodeURIComponent(uri)}`);
  vi.resetModules();
  // the page never closes its app: here it must, or React works on when the window is gone
  vi.doMock("react-dom/client", async (original) => {
    const client = await original<typeof import("react-dom/client")>();
    const createRoot: typeof client.createRoot = (...args) => {
      const made = client.createRoot(...args);
      onTestFinished(() => act(async () => made.unmount()));
      return made;
    };
    return { ...client, createRoot };
  });
  await act(async () => void (await import("../main.tsx")));
  const page = within(root);

  const destination = await page.findByRole<HTMLInputElement>("combobox", { name: "Destination" });
  expect(destination.value).toBe("Brandenburg Gate");
  expect(document.documentElement.lang).toBe("fr");
  const walk = root.querySelector('[data-mode="pedestrian"]');
  expect(walk?.getAttribute("aria-selected")).toBe("true");
  expect(location.href).not.toMatch(/share_text|google\.navigation/);
  await click(await page.findByRole("option", { name: "Votre position" }));
  await waitFor(() => expect(root.querySelector(".route-summary")).not.toBeNull());
  const trips = (await askedRouter(app)).filter((body) => body.alternates);
  expect(trips.map((body) => body.costing)).toEqual(["pedestrian"]);
});
