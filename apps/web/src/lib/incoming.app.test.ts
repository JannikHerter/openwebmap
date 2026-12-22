// @vitest-environment happy-dom
import { cleanup } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { act, box, button, click, openApp, option, waitFor, within } from "../test/app.tsx";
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
