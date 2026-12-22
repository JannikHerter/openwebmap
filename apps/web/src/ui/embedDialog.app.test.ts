// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import {
  act,
  box,
  button,
  change,
  click,
  fill,
  openApp,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { DRIVE, DRIVE_FROM_HERE, driveRoutes, START } from "../test/drive.ts";

/** "Embed": the HTML that puts a place or trip on another website (the page: src/embed/). */
async function embedDialog() {
  // the preview stays empty: happy-dom loads no frames, and says so at length, but not for a
  // frame that brings its own HTML
  vi.spyOn(HTMLIFrameElement.prototype, "getAttribute").mockImplementation(function (
    this: HTMLIFrameElement,
    name,
  ) {
    return name === "srcdoc" ? "" : Element.prototype.getAttribute.call(this, name);
  });
  await click(button("Embed"));
  const el = await screen.findByRole("dialog", { name: "Embed a map" });
  const dialog = within(el);
  const code = () =>
    dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "HTML for your website" }).value;
  return { ...dialog, code, preview: () => el.querySelector("iframe")?.getAttribute("src") };
}

test("place card: Embed gives the HTML for the place, in the chosen size", async () => {
  await openApp("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const { code, preview, getByRole } = await embedDialog();
  expect(code()).toContain(
    '<iframe src="http://localhost:5173/embed?place=6.958300%2C50.941300&amp;name=K%C3%B6lner+Dom" width="600" height="450" ',
  );
  expect(code()).toContain('title="Map: Kölner Dom"');
  await click(getByRole("button", { name: /^Large/ }));
  expect(code()).toContain('width="800" height="600"');
  await click(getByRole("button", { name: "Custom" }));
  const width = getByRole<HTMLInputElement>("spinbutton", { name: "Width" });
  await fill(width, "500");
  expect(code()).toContain('width="500" height="600"');
  // out of range: the field shows what the snippet uses once it's left
  await fill(width, "2000");
  await act(async () => width.blur());
  expect(width.value).toBe("1920");
  expect(code()).toContain('width="1920" height="600"');
  await change(getByRole("combobox", { name: "Colours" }), "Dark");
  expect(code()).toContain("theme=dark");
  // the preview is what the snippet shows
  expect(code().replaceAll("&amp;", "&")).toContain(`src="${preview()}"`);

  await click(getByRole("button", { name: "Copy HTML" }));
  await waitFor(() => getByRole("button", { name: "Copied" }));
  expect(await navigator.clipboard.readText()).toBe(code());
});

test("directions: Embed puts the route's line in the snippet", async () => {
  const { $ } = await openApp(DRIVE, { routes: driveRoutes });
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  const { code, preview } = await embedDialog();
  const { pathname, searchParams } = new URL(preview() ?? "");
  expect(pathname).toBe("/embed");
  expect(searchParams.get("dir")).toBe("9.402225,48.234986;9.211414,48.491951");
  expect(searchParams.get("mode")).toBe("auto");
  const shape = searchParams.get("shape") ?? "";
  expect(shape.length).toBeGreaterThan(20);
  expect(shape.length).toBeLessThanOrEqual(2000);
  expect(code()).toContain('title="Map: Geisingen → Reutlingen"');
});

test("directions: no Embed for a route from My location (the line would show where you are)", async () => {
  const { $ } = await openApp(DRIVE_FROM_HERE, { routes: driveRoutes, position: START });
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  button("Send to phone");
  expect(screen.queryByRole("button", { name: "Embed" })).toBeNull();
});
