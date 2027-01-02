// @vitest-environment page
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { contrastRatio } from "../transit/motis.ts";

it("the highlighted search result keeps its text readable in light mode", () => {
  document.documentElement.dataset.theme = "light";
  const style = document.createElement("style");
  style.textContent = readFileSync(`${import.meta.dirname}/../styles.css`, "utf8");
  document.head.append(style);
  document.body.innerHTML = `
    <div class="place-results">
      <div role="option" class="active"><div class="result-address">Berlin</div></div>
      <div role="option" class="active result-add-number"><div class="result-name">Add street number</div></div>
      <div role="option" class="active result-add-place">Add a missing place</div>
    </div>`;
  const list = document.querySelector(".place-results") as Element;
  for (const row of list.children) {
    const bg = getComputedStyle(row).backgroundColor;
    const label = row.querySelector(".result-address, .result-name") ?? row;
    expect(bg).not.toBe(getComputedStyle(list).backgroundColor);
    expect(
      contrastRatio(getComputedStyle(label).color, bg),
      row.textContent,
    ).toBeGreaterThanOrEqual(4.5);
  }
});
