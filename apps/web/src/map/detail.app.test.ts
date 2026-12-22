// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { type App, button, click, openApp, screen, waitFor } from "../test/app.tsx";

/** The light map: without smoothed edges, for browsers that draw WebGL on the CPU. */

const COLOGNE = "/#map=12/50.9413/6.9583";
const light = ({ map }: App) => map.getPaintProperty("water", "fill-antialias") === false;

async function choose(name: RegExp) {
  await click(button("Settings"));
  await click(screen.getByRole("radio", { name }));
}

test("the map detects software rendering on its own canvas and still permits full detail", async () => {
  vi.stubGlobal("devicePixelRatio", 2);
  // only the real map reports software rendering, a throwaway probe reports hardware
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
  ) {
    if (kind !== "webgl2") return null;
    const renderer = this.isConnected ? "Google SwiftShader" : "NVIDIA";
    return { RENDERER: 1, getExtension: () => null, getParameter: () => renderer } as never;
  });
  const app = await openApp(COLOGNE);
  expect(light(app)).toBe(true);
  expect(app.map.getPixelRatio()).toBe(1);
  await choose(/^Full/);
  await waitFor(() => expect(light(app)).toBe(false));
  expect(app.map.getPixelRatio()).toBe(2);
});

test("the light map detail applies at once and is remembered", async () => {
  let app = await openApp(COLOGNE);
  expect(light(app)).toBe(false);
  await choose(/^Light \(/);
  await waitFor(() => expect(light(app)).toBe(true));
  app = await openApp(COLOGNE, { keepStorage: true });
  expect(light(app)).toBe(true);
});
