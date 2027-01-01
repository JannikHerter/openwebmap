// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { type App, box, button, click, openApp, option, screen, waitFor } from "../test/app.tsx";
import { bodyOf, DRIVE, DRIVE_FROM_HERE, driveRoutes, recorded, START } from "../test/drive.ts";
import { askedRouter } from "../test/router.ts";

/** Valhalla has one route. Around one of its spots there is another: the Holzelfinger Steige. */
const withAlternative = {
  ...driveRoutes,
  "/api/route/route": async (request: Request) =>
    (await bodyOf(request)).exclude_locations ? recorded.holzelfingen : { trip: recorded.trip },
};
const hint = () => screen.queryByText(/The link and QR code don’t save this alternative/);
const described = (name: string) => {
  const by = button(name).getAttribute("aria-describedby");
  return by ? document.getElementById(by)?.textContent : undefined;
};
async function alternatives({ $$ }: App) {
  await waitFor(() => expect($$(".route-option")).toHaveLength(2));
  return $$(".route-option");
}

test("sharing an alternative explains how to send the selected path", async () => {
  const app = await openApp(DRIVE, { routes: withAlternative });
  const [first, second] = await alternatives(app);
  expect(hint()).toBeNull();

  await click(second);
  expect(hint()).not.toBeNull();
  for (const name of ["Share", "Send to phone"])
    expect(described(name)).toMatch(/recalculated from your stops.*GPX file/);
  await click(first);
  expect(hint()).toBeNull();
  expect(described("Share")).toBeUndefined();
});

test("sharing an alternative from Your location explains what GPX discloses", async () => {
  const app = await openApp(DRIVE_FROM_HERE, { position: START, routes: withAlternative });
  await click(box("Start"));
  await click(await option("Your location"));
  await click((await alternatives(app))[1]);
  expect(described("Share")).toMatch(
    /leave your location blank.*GPX file includes this path and your precise location/,
  );
});

async function refreshingDrive() {
  const app = await openApp(DRIVE_FROM_HERE, {
    position: START,
    routes: withAlternative,
    stored: { "pinned-routes": [new URLSearchParams(DRIVE.slice(1)).toString()] },
  });
  await click(box("Start"));
  await click(await option("Your location"));
  await alternatives(app);
  await app.device.move(null);
  await click(button("Refresh route"));
  expect(button("Refresh route").getAttribute("aria-busy")).toBe("true");
  return app;
}

test.each(["fix", "denied"] as const)(
  "a late refresh cannot reset the alternative on a pinned drive (%s)",
  async (reply) => {
    const app = await refreshingDrive();
    // The pinned trip starts at the same coordinates, but has no GPS stop.
    await click(button("Back"));
    await click(button("Reutlingen Car · Geisingen"));
    await click((await alternatives(app))[1]);
    const selected = () => app.$$(".route-option")[1]?.getAttribute("aria-pressed");
    const drives = async () =>
      (await askedRouter(app)).filter((b) => b.costing === "auto" && b.alternates).length;
    const before = await drives();
    expect(selected()).toBe("true");
    await app.device.move(reply === "fix" ? [9.403, 48.235] : reply);
    expect(selected()).toBe("true");
    expect(await drives()).toBe(before);
  },
);

test("starting navigation keeps the chosen route when a pending refresh gets its fix", async () => {
  const app = await refreshingDrive();
  await click(app.$$(".route-option")[1]);
  await click(button("Start"));
  await waitFor(() => expect(app.$(".navigation")).not.toBeNull());
  const before = app.asked("/api/route/route").length;
  await app.device.move(START);
  await waitFor(() => expect(app.$(".nav-distance")).not.toBeNull());
  expect(app.asked("/api/route/route")).toHaveLength(before);
  await click(button("End"));
  expect(app.$$(".route-option")[1]?.getAttribute("aria-pressed")).toBe("true");
});

test("the border notice beside Start follows the selected route", async () => {
  // Two Austrian endpoints. Only one alternative goes through Germany.
  const trip = (via: [number, number], countries: string[]) => ({
    legs: [
      {
        shape: encodePolyline([[13.044, 47.813], via, [11.401, 47.265]], 6),
        maneuvers: [],
        summary: { admins: countries.map((country_code) => ({ country_code })) },
      },
    ],
    summary: { length: 185, time: 8100 },
  });
  const app = await openApp(
    "/?dir=13.044,47.813;11.401,47.265&names=Salzburg|Innsbruck&mode=auto",
    {
      routes: {
        ...driveRoutes,
        "/api/route/route": {
          trip: trip([12.7, 47.42], ["AT", "AT"]),
          alternates: [{ trip: trip([12.12, 47.8], ["AT", "DE", "AT"]) }],
        },
      },
    },
  );
  const [inland, abroad] = await alternatives(app);
  const notice = "Crosses a national border";
  const summary = () => app.$(".route-summary")?.textContent;
  expect(inland?.textContent).not.toContain(notice);
  expect(abroad?.textContent).toContain(notice);
  expect(summary()).not.toContain(notice);
  await click(abroad);
  expect(summary()).toContain(notice);
  await click(inland);
  expect(summary()).not.toContain(notice);
});

test("the route line is coloured by live traffic", async () => {
  const speeds = (current_flow: number) => ({ current_flow, no_flow: 100 });
  const { map } = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/api/route/trace_attributes": async (request) => {
        const body = await bodyOf(request);
        if (!body.filters?.attributes?.includes("edge.speeds_non_faded")) return { edges: [] };
        return {
          shape: body.encoded_polyline,
          edges: [
            // the usual speed, then a third of it, then unknown
            { begin_shape_index: 0, end_shape_index: 10, speeds_non_faded: speeds(98) },
            { begin_shape_index: 10, end_shape_index: 30, speeds_non_faded: speeds(30) },
            { begin_shape_index: 30, end_shape_index: 50 },
          ],
        };
      },
    },
  });
  await waitFor(() => expect(map.data("owm-route-traffic")).toHaveLength(1));
  const [slow] = map.data("owm-route-traffic");
  const [route] = map.data("owm-routes");
  expect(slow.properties.level).toBe("slow");
  expect(slow.geometry.coordinates).toEqual(route.geometry.coordinates.slice(10, 31));
});
