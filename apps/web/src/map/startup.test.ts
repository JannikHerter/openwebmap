// @vitest-environment page
import { expect, it } from "vitest";

it("downloads the MapLibre files the page only names", async () => {
  document.documentElement.setAttribute("data-app", "");
  document.head.innerHTML =
    '<link rel="owm-modulepreload" href="/assets/maplibre-A.js" crossorigin fetchpriority="low">' +
    '<link rel="owm-modulepreload" href="/assets/maplibre-gl-worker-B.js" crossorigin fetchpriority="low">';
  const named = [...document.querySelectorAll("link")];
  await import("./startup.ts");
  const links = [...document.querySelectorAll("link")];
  expect(links.map((l) => [l.rel, l.getAttribute("href")])).toEqual([
    ["modulepreload", "/assets/maplibre-A.js"],
    ["modulepreload", "/assets/maplibre-gl-worker-B.js"],
  ]);
  for (const link of links) {
    // a new element: not every browser looks at a `rel` that changes later
    expect(named).not.toContain(link);
    // without it the map would download the file a second time
    expect(link.getAttribute("crossorigin")).toBe("");
    expect(link.getAttribute("fetchpriority")).toBe("low");
  }
});
