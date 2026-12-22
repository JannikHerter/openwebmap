// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { act, button, click, openApp, screen, tick } from "../test/app.tsx";

/** The map's scale: its unit and when it shows (MapView.tsx), chosen in Settings. */
const choose = async (name: string) => {
  await click(button("Settings"));
  await click(await screen.findByRole("radio", { name }));
};

test("the map scale uses the unit chosen for distances, also after a reload", async () => {
  const { $ } = await openApp();
  const unit = () => $(".maplibregl-ctrl-scale")?.textContent;
  expect(unit()).toBe("metric");
  await choose("Miles");
  expect(unit()).toBe("imperial");
  await openApp("/", { keepStorage: true });
  expect(unit()).toBe("imperial");
});

test("the map scale can be limited to zooming, also after a reload", async () => {
  const { $ } = await openApp();
  const hidden = () => $(".map")?.dataset.hideScale;
  expect(hidden()).toBe("false");
  await choose("Only when zooming");
  expect(hidden()).toBe("true");
  const { map } = await openApp("/", { keepStorage: true, now: "2026-03-10T12:00:00Z" });
  expect(hidden()).toBe("true");
  await act(async () => void map.jumpTo({ zoom: 17 }));
  expect(hidden()).toBe("false");
  await tick(2500);
  expect(hidden()).toBe("true");
});
