// @vitest-environment page
import { expect, test } from "vitest";
import { type App, button, click, openApp, screen, waitFor } from "../test/app.tsx";

const twoNames = ({ map }: App) =>
  JSON.stringify(map.getLayoutProperty("places_locality", "text-field")).includes("font-scale");

test("local names under the translated ones can be switched off, also after a reload", async () => {
  let app = await openApp();
  expect(twoNames(app)).toBe(true);
  await click(button("Settings"));
  await click(await screen.findByRole("checkbox", { name: /local script/ }));
  await waitFor(() => expect(twoNames(app)).toBe(false));
  app = await openApp("/", { keepStorage: true });
  expect(twoNames(app)).toBe(false);
});
