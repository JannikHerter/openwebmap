// @vitest-environment page
import { expect, test, vi } from "vitest";
import { loadApp } from "./app.ts";

test("runs the app when its styles are there, and what doesn't need them at once", () => {
  document.body.innerHTML = `<template id="first-app"><script type="module" src="/main.js"></script><link rel="modulepreload" href="/shell.js"><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css"><script type="module" async src="/early.js"></script></template>`;
  // kept out of the page, which would try to load them
  const added: HTMLElement[] = [];
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    added.push(...(nodes as HTMLElement[]));
  });
  const files = (selector: string) =>
    added
      .filter((tag) => tag.matches(selector))
      .map(
        (tag) => new URL(tag.getAttribute("src") ?? tag.getAttribute("href") ?? "", location.href),
      )
      .map((url) => url.pathname);
  loadApp();
  expect(files("script")).toEqual(["/early.js"]);
  expect(files("[rel=modulepreload]").sort()).toEqual(["/main.js", "/shell.js"]);
  const [first, second] = added.filter((tag) => tag.matches("[rel=stylesheet]"));
  first?.dispatchEvent(new Event("load"));
  expect(files("script")).toEqual(["/early.js"]);
  // one that fails doesn't keep the app from starting
  second?.dispatchEvent(new Event("error"));
  expect(files("script")).toEqual(["/early.js", "/main.js"]);
  loadApp();
  expect(files("script")).toHaveLength(2);
});

test("starts the app when the start map has been on the screen", async () => {
  document.body.innerHTML = `<template id="first-app"><script type="module" src="/main.js"></script></template>`;
  const added: string[] = [];
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    for (const node of nodes as HTMLElement[]) added.push(node.localName);
  });
  vi.stubGlobal("__owmFirst", { painted: false });
  loadApp();
  // it downloads meanwhile
  expect(added).toEqual(["link"]);
  await vi.waitFor(() => expect(added).toEqual(["link", "script"]));
});
