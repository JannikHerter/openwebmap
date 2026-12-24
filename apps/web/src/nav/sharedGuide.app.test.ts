// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { button, click, later, openApp, waitFor } from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";

/** Metres east along 50.943° N, and north of it. */
const at = (east: number, north = 0): [number, number] => [
  6.946 + east / 70_110,
  50.943 + north / 111_195,
];

/** A road east with a turn at 500 m, over the stops at these metres, answered from any start. */
const trip = (from: number, stops: number[]) => {
  const legs = [...stops, 1500].map((to, i, ends) => {
    const start = i ? (ends[i - 1] as number) : from;
    const vertices = [start, ...(start < 500 && to > 500 ? [500] : []), to];
    const maneuvers = vertices.map((m, index) => ({
      type: index === 0 ? 1 : index === vertices.length - 1 ? 4 : 10,
      instruction: index === 0 ? "Head east." : m === 500 ? "Turn at 500." : "Arrive.",
      begin_shape_index: index,
      end_shape_index: Math.min(index + 1, vertices.length - 1),
      length: ((vertices[index + 1] ?? m) - m) / 1000,
      time: ((vertices[index + 1] ?? m) - m) / 10,
    }));
    const summary = { length: (to - start) / 1000, time: (to - start) / 10 };
    return {
      shape: encodePolyline(
        vertices.map((m) => at(m)),
        6,
      ),
      maneuvers,
      summary,
    };
  });
  return { legs, summary: { length: (1500 - from) / 1000, time: (1500 - from) / 10 } };
};

/** On the way, 200 m from its start, with the rules shared with the Android app. */
async function drive(stops: number[] = []) {
  const asked: number[][] = [];
  const headings: unknown[] = [];
  const answers: Array<ReturnType<typeof later<unknown>>> = [];
  let driving = false;
  const points = [0, ...stops, 1500].map((m) => at(m).join(",")).join(";");
  const app = await openApp(
    `/?dir=${points}&names=${["Start", ...stops, "End"].join("|")}&mode=auto`,
    {
      stored: { sharedNavigationRules: true },
      position: at(0),
      routes: {
        ...driveRoutes,
        "/api/route/route": async (request) => {
          const { locations } = await bodyOf(request);
          const metres = locations.map(({ lon }: { lon: number }) =>
            Math.round((lon - 6.946) * 70_110),
          );
          if (!driving) return { trip: trip(0, stops) };
          asked.push(metres);
          headings.push(locations[0].heading);
          const answer = later<unknown>();
          answers.push(answer);
          return answer.promise;
        },
      },
    },
  );
  const { $, device } = app;
  await waitFor(() => expect($(".start-button")).not.toBeNull());
  await click(button("Start"));
  await waitFor(() => expect($(".navigation")).not.toBeNull());
  const go = async (metres: number[], north = 0, heading?: number) => {
    for (const m of metres)
      await device.move(at(m, north), {
        accuracy: 4,
        speed: 10,
        ...(heading === undefined ? {} : { heading }),
      });
  };
  await go([0, 100, 200], 0, 90);
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Turn at 500."));
  driving = true;
  const status = () => $(".nav-status")?.textContent;
  return { ...app, go, asked, headings, answers, status };
}

test("driving back along the route asks for a new one", async () => {
  const { go, asked, headings, status } = await drive();
  await go([190, 180, 170, 160], 0, 270);
  expect(asked).toEqual([]);
  await go([150], 0, 270);
  await waitFor(() => expect(asked).not.toHaveLength(0));
  expect(asked[0]?.[0]).toBe(150);
  // one that goes on the way the car drives now, if there is one
  expect(new Set(headings)).toEqual(new Set([270]));
  expect(status()).toBeTruthy();
});

test("back on the route calls a new one off", async () => {
  const { $, go, asked, answers, status, speech } = await drive();
  await go([210, 220, 230], 80, 90);
  await waitFor(() => expect(asked).not.toHaveLength(0));
  expect(status()).toBeTruthy();
  await go([240, 255, 270, 285, 300], 0, 90);
  await waitFor(() => expect($(".nav-status")).toBeNull());
  // the answer that comes now is for a car that isn't there any more
  for (const answer of answers) await answer.resolve({ trip: trip(230, []) });
  await go([460], 0, 90);
  await waitFor(() => expect(speech.said).toContainEqual(expect.stringContaining("Turn at 500.")));
  expect($(".nav-status")).toBeNull();
});

test("a stop reached while a new route is asked for isn't driven back to", async () => {
  const { go, asked, answers, status } = await drive([700]);
  await go([300, 400, 500, 600], 0, 90);
  await go([610, 620, 630], 60, 90);
  await waitFor(() => expect(asked[0]).toEqual([630, 700, 1500]));
  // past the stop on a road beside
  await go([680, 700, 720], 30, 90);
  const before = asked.length;
  await answers[0]?.resolve({ trip: trip(630, [700]) });
  await waitFor(() => expect(asked.length).toBeGreaterThan(before));
  expect(asked[before]).toEqual([720, 1500]);
  expect(status()).toBeTruthy();
});
