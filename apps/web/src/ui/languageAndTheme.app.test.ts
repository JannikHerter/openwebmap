// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { button, click, openApp, screen } from "../test/app.tsx";

const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });

test("language setting switches the UI and is remembered", async () => {
  // openApp takes the spies of the app before it away
  const spyOnReload = () => vi.spyOn(location, "reload").mockImplementation(() => {});
  const again = () => openApp("/", { keepStorage: true });
  await openApp("/");
  await click(button("Settings"));
  expect(radio("Automatic (browser language)").checked).toBe(true);
  // the page reloads in the chosen language
  const toGerman = spyOnReload();
  await click(radio("Deutsch"));
  expect(toGerman).toHaveBeenCalledTimes(1);
  await again();
  expect(screen.getByRole("combobox", { name: "Orte und Adressen suchen" })).toBeTruthy();
  await click(button("Einstellungen"));
  expect(radio("Deutsch").checked).toBe(true);
  // back to the browser language
  const toAutomatic = spyOnReload();
  await click(radio("Automatisch (Browsersprache)"));
  expect(toAutomatic).toHaveBeenCalledTimes(1);
  await again();
  expect(screen.getByRole("combobox", { name: "Search places and addresses" })).toBeTruthy();
});

test("a dark theme chosen in the settings stays after a reload", async () => {
  const theme = () => document.documentElement.dataset.theme;
  await openApp("/");
  expect(theme()).toBe("light");
  await click(button("Settings"));
  await click(radio("Dark"));
  expect(theme()).toBe("dark");
  document.documentElement.dataset.theme = "";
  await openApp("/", { keepStorage: true });
  expect(theme()).toBe("dark");
});
