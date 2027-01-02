// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, click, openApp, screen, waitFor } from "../test/app.tsx";

test("a rotated map gets a compass that turns it north up again", async () => {
  const { map } = await openApp("/#map=12/50.94/6.96");
  const compass = () => screen.queryByRole("button", { name: "Turn the map north up" });
  expect(compass()).toBeNull();
  await act(async () => void map.jumpTo({ bearing: 40 }));
  await click(compass());
  expect(map.getBearing()).toBe(0);
  expect(compass()).toBeNull();
});

test("street photos: from the map menu, and a legend when the layer is on", async () => {
  const { $, asked, map } = await openApp("/#map=15/50.9413/6.9583", {
    position: null,
    routes: { "/api/places/v1/street": {} },
  });
  await act(async () => map.pointer("contextmenu", [6.9583, 50.9413]));
  await click(button("Street photos here"));
  await waitFor(() => expect($("dialog[open]")).not.toBeNull());
  await waitFor(() => expect(asked("/api/places/v1/street")).not.toHaveLength(0));
  const [lookup] = asked("/api/places/v1/street");
  expect(Number(lookup?.searchParams.get("lon"))).toBeCloseTo(6.9583, 4);
  expect(Number(lookup?.searchParams.get("lat"))).toBeCloseTo(50.9413, 4);
  await click($("dialog[open] button[aria-label=Close]"));
  expect($("dialog[open]")).toBeNull();

  const legend = () => screen.queryByRole("region", { name: "Street photos" });
  expect(legend()).toBeNull();
  await click(button("Map layers"));
  await click(button("Street photos"));
  await waitFor(() => expect(legend()?.textContent).toContain("Street with photos"));
  expect(map.getLayer("owm-street-sequences")).toBeDefined();
});
