// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { type App, box, button, change, click, openApp, option, waitFor } from "../test/app.tsx";
import { DRIVE_FROM_HERE, driveRoutes, START } from "../test/drive.ts";

/** Plans the recorded drive from the device's position and starts it before the first turn. */
async function startDriving({ $, device }: App) {
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await device.move([9.402801, 48.23447], { accuracy: 3 });
  await click(button("Start"));
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Im Brünnle"));
}

test("alerts only speaks traffic near a turn and keeps directions on screen", async () => {
  const app = await openApp(DRIVE_FROM_HERE, {
    stored: { voiceMode: "muted" },
    position: START,
    routes: {
      ...driveRoutes,
      "/api/traffic/v1/events/along": {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [9.404526, 48.23364] },
            properties: {
              id: "jam",
              active: true,
              kind: "jam",
              title: "Slow traffic",
              description: [],
            },
          },
        ],
      },
    },
  });
  const { $, device, speech } = app;
  await startDriving(app);
  await waitFor(() => expect($(".nav-traffic-title")?.textContent).toBe("Slow traffic"));
  const picker = box("Voice guidance");
  expect(speech.said).toEqual([]);

  await change(picker, "Alerts only");
  const report = expect.stringMatching(/^Traffic report ahead .*Slow traffic\.$/);
  await waitFor(() => expect(speech.said).toEqual([report]));
  // Pass the first turn and approach the next. The report isn't repeated.
  await device.move([9.40328, 48.234245], { accuracy: 3 });
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Maueräcker"));
  await change(picker, "Directions and alerts");
  await device.move([9.404047, 48.234181], { accuracy: 3 });
  await waitFor(() =>
    expect(speech.said).toEqual([report, expect.stringContaining("Kettenacker")]),
  );
  const before = speech.cancelled;
  await change(picker, "Muted");
  expect(speech.cancelled).toBeGreaterThan(before);
});
