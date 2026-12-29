// @vitest-environment page
import { expect, onTestFinished, test } from "vitest";
import { act, button, openApp, waitFor } from "./app.tsx";

const hangs = () => act(() => new Promise(() => {}));
/** Where a test may be when its time is up: it goes on, but the next one runs. */
const STILL: Record<string, () => Promise<unknown>> = {
  "opening the app": () => openApp(),
  "in an act()": hangs,
  "in a waitFor()": () => waitFor(() => expect(document.title).toBe("the next test's")),
};

const works = async () => {
  await openApp();
  document.title = "the next test's";
  expect(button("Map layers")).toBeTruthy();
};

for (const [where, wait] of Object.entries(STILL)) {
  test(`a test that ends while it is still ${where} stops there`, async () => {
    let end: unknown;
    onTestFinished(() => expect(end).toBe("the test is over"));
    if (wait !== STILL["opening the app"]) await openApp();
    wait().then(
      () => (end = "went on"),
      (error) => (end = error.message),
    );
  });
  test(`… ${where}: the next test has an app that works`, works);
}

test.fails("an act() without await fails the test", async () => {
  await openApp();
  void hangs();
  void act(async () => {});
});
test("… without await: the next test has an app that works", works);

test.fails("an error in the console fails the test", async () => {
  await openApp();
  console.error("logged by the test of this");
});
