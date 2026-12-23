// @vitest-environment page
import { cleanup, render } from "@testing-library/react";
import { createElement, useEffect, useState } from "react";
import { expect, test } from "vitest";

let answer: (text: string) => void = () => {};
const answered = new Promise<string>((resolve) => {
  answer = resolve;
});
let stateSet: Promise<void> | undefined;

function View() {
  const [text, setText] = useState("");
  useEffect(() => {
    stateSet = answered.then(setText);
  }, []);
  return text;
}

test("an answer that comes after the file's end may still set state", async () => {
  render(createElement(View));
  cleanup();
  // what vitest-setup.ts does after a file's last test
  const files = Symbol.for("owm.testFiles");
  await (globalThis as { [files]?: { endFile?(testsRan: boolean): Promise<void> } })[
    files
  ]?.endFile?.(true);
  expect(typeof window).toBe("undefined");
  answer("late");
  await expect(stateSet).resolves.toBeUndefined();
});
