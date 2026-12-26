import { expect, test } from "vitest";
import { firstFiles, splitEnglish } from "./first-texts.ts";

const FILES: Record<string, string> = {
  "/src/main.tsx": `import { App } from "./App.tsx";
import type { Trip } from "./Trip.tsx";
import "./styles.css";
import {
  a,
  b,
} from "./lib/many.ts";
export * from "./lib/again.ts";
import { region } from "@openwebmap/shared/region";
import { createElement } from "react";`,
  "/src/App.tsx": `const Card = lazyNamed(() => import("./Card.tsx"), "Card");
import { a } from "./lib/many.ts";`,
  "/src/lib/many.ts": "",
  "/src/lib/again.ts": "",
  "/shared/region.ts": "",
};

test("the first load is what the entries import, not what they load later or only as a type", async () => {
  const files = await firstFiles(["/src/main.tsx"], "/shared", async (file) => {
    const code = FILES[file];
    if (code === undefined) throw new Error(`${file} was read`);
    return code;
  });
  expect([...files.keys()].sort()).toEqual(Object.keys(FILES).sort());
});

test("English is split by the keys the first load mentions, plural forms together", () => {
  const en = { search: "Search", stops_one: "{n} stop", stops_other: "{n} stops", zone: "Zone" };
  const code = `const KEY = "search"; tn("stops", 2)`;
  expect(splitEnglish(en, new Map([["/src/App.tsx", code]]))).toEqual({
    first: { search: "Search", stops_one: "{n} stop", stops_other: "{n} stops" },
    later: { zone: "Zone" },
  });
});

/* biome-ignore-start lint/suspicious/noTemplateCurlyInString: the code of a file */
test.each([
  "t(`mode_${m}`)",
  't(on ? `mode_${m}` : "x")',
  "const key: MessageKey = `mode_${m}`; t(key)",
  't(("mode_" + m) as MessageKey)',
])("a key put together in the first load fails the build: %s", (code) => {
  const files = new Map([["/src/App.tsx", code]]);
  expect(() => splitEnglish({ mode_a: "A" }, files)).toThrow("/src/App.tsx");
});

test("other strings put together in the first load are fine", () => {
  const files = new Map([["/src/App.tsx", "const id = `route-${n}`; const css = `zoom${n}`"]]);
  expect(splitEnglish({ mode_a: "A" }, files).later).toEqual({ mode_a: "A" });
});
/* biome-ignore-end lint/suspicious/noTemplateCurlyInString: the code of a file */
