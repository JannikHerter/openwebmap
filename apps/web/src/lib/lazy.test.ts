// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { lazyNamed } from "./lazy.ts";

const Hello = ({ name }: { name: string }) => createElement("b", null, `hello ${name}`);
describe("lazyNamed", () => {
  it("renders the empty fallback without suspending while its code is missing", () => {
    const View = lazyNamed(async () => ({ Hello }), "Hello");
    expect(renderToString(createElement(View, { name: "a" }))).toBe("");
  });

  it("renders directly once preloaded, without a fallback", async () => {
    let loads = 0;
    const View = lazyNamed(async () => {
      loads++;
      return { Hello };
    }, "Hello");
    await Promise.all([View.preload(), View.preload()]);
    await View.preload();
    const html = renderToString(createElement(View, { name: "b" }));
    expect(html).toContain("hello b");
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
    expect(renderToString(createElement(View, { name: "c" }))).toContain("hello c");
  });

  it("asks again for a stylesheet that failed, before it loads a view", async () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    document.head.append(link);
    link.dispatchEvent(new Event("error"));
    let loads = 0;
    const View = lazyNamed(async () => {
      loads++;
      return { Hello };
    }, "Hello");
    const loading = View.preload();
    const again = document.head.querySelector("link");
    expect(again).not.toBe(link);
    await Promise.resolve();
    expect(loads).toBe(0);
    again?.dispatchEvent(new Event("load"));
    await loading;
    expect(loads).toBe(1);
  });
});
