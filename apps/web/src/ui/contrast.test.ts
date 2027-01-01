// @vitest-environment page
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { contrastRatio } from "../transit/motis.ts";

const css = readFileSync(`${import.meta.dirname}/../styles.css`, "utf8");

it("text on the accent colour stays readable in both themes (WCAG 1.4.3)", () => {
  // (the chosen floor's number, primary buttons)
  const values = (name: string) =>
    [...css.matchAll(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, "g"))].map((m) => m[1] as string);
  const [accent, on] = [values("--accent"), values("--accent-fg")];
  // light and dark
  expect(accent.length).toBeGreaterThanOrEqual(2);
  expect(on).toHaveLength(accent.length);
  for (const [i, colour] of accent.entries()) {
    expect(contrastRatio(colour, on[i] as string)).toBeGreaterThanOrEqual(4.5);
  }
});

it("route warnings, errors and white labels on red stay readable in both themes", () => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  document.body.innerHTML = `
    <div class="panel">
      <div class="route-summary stuck"><p class="fact bad"><svg class="icon"></svg>Gap</p></div>
      <p class="status error">Routing failed</p>
    </div>
    <div class="place-results"><div class="result-status error">Search failed</div></div>
    <button class="action danger">End</button>`;
  const look = (selector: string) => getComputedStyle(document.querySelector(selector) as Element);
  for (const theme of ["light", "dark"]) {
    document.documentElement.dataset.theme = theme;
    for (const [selector, surface] of [
      [".fact.bad", ".route-summary"],
      [".fact.bad > .icon", ".route-summary"],
      [".status.error", ".panel"],
      [".result-status.error", ".place-results"],
    ] as const) {
      const ratio = contrastRatio(look(selector).color, look(surface).backgroundColor);
      expect(ratio, `${theme} ${selector}`).toBeGreaterThanOrEqual(4.5);
    }
    const end = look(".action.danger");
    expect(end.color).toMatch(/^#fff(fff)?$/i);
    expect(contrastRatio("#ffffff", end.backgroundColor)).toBeGreaterThanOrEqual(4.5);
  }
});
