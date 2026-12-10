import { createElement, Suspense } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { lazyNamed } from "./lazy.ts";

const Hello = ({ name }: { name: string }) => createElement("b", null, `hello ${name}`);
const inSuspense = (view: ReturnType<typeof createElement>) =>
  renderToString(createElement(Suspense, { fallback: "waiting" }, view));

describe("lazyNamed", () => {
  it("suspends on first use when nothing loaded it yet", () => {
    const View = lazyNamed(async () => ({ Hello }), "Hello");
    expect(inSuspense(createElement(View, { name: "a" }))).toContain("waiting");
  });

  it("renders directly once preloaded, without a fallback", async () => {
    let loads = 0;
    const View = lazyNamed(async () => {
      loads++;
      return { Hello };
    }, "Hello");
    await View.preload();
    await View.preload();
    const html = inSuspense(createElement(View, { name: "b" }));
    expect(html).toContain("hello b");
    expect(html).not.toContain("waiting");
    expect(loads).toBe(1);
  });

  it("leaves a failed preload to the first render", async () => {
    let fail = true;
    const View = lazyNamed(async () => {
      if (fail) throw new Error("offline");
      return { Hello };
    }, "Hello");
    await expect(View.preload()).resolves.toBeUndefined();
    fail = false;
    await View.preload();
    expect(inSuspense(createElement(View, { name: "c" }))).toContain("hello c");
  });
});
