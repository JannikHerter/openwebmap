import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("text on the accent colour stays readable in both themes (WCAG 1.4.3)", () => {
  // (the chosen floor's number, primary buttons)
  const css = readFileSync(`${import.meta.dirname}/../styles.css`, "utf8");
  const values = (name: string) =>
    [...css.matchAll(new RegExp(`${name}:\\s*#([0-9a-f]{6});`, "g"))].map((m) => m[1] as string);
  const luminance = (hex: string) => {
    const [r, g, b] = [0, 2, 4].map((i) => {
      const s = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [accent, on] = [values("--accent"), values("--accent-fg")];
  // light and dark
  expect(accent.length).toBeGreaterThanOrEqual(2);
  expect(on).toHaveLength(accent.length);
  for (const [i, colour] of accent.entries()) {
    const [a, b] = [luminance(colour), luminance(on[i] as string)];
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});
