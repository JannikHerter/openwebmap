// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, onTestFinished, test, vi } from "vitest";
import { button, click, later, openApp, waitFor } from "../test/app.tsx";
import { bodyOf, breakRules, driveRoutes } from "../test/drive.ts";

/** Metres east along 50.943° N, and north of it. */
const at = (east: number, north = 0): [number, number] => [
  6.946 + east / 70_110,
  50.943 + north / 111_195,
];

/** A road east with a turn at 500 m, over the stops at these metres, answered from any start. */
const trip = (from: number, stops: number[], goal = 1500) => {
  const legs = [...stops, goal].map((to, i, ends) => {
    const start = i ? (ends[i - 1] as number) : from;
    const vertices = [start, ...(start < 500 && to > 500 ? [500] : []), to];
    const maneuvers = vertices.map((m, index) => ({
      type: index === 0 ? 1 : index === vertices.length - 1 ? 4 : 10,
      instruction: index === 0 ? "Head east." : m === 500 ? "Turn at 500." : "Arrive.",
      begin_shape_index: index,
      end_shape_index: Math.min(index + 1, vertices.length - 1),
      length: Math.abs((vertices[index + 1] ?? m) - m) / 1000,
      time: Math.abs((vertices[index + 1] ?? m) - m) / 10,
    }));
    const summary = { length: Math.abs(to - start) / 1000, time: Math.abs(to - start) / 10 };
    return {
      shape: encodePolyline(
        vertices.map((m) => at(m)),
        6,
      ),
      maneuvers,
      summary,
    };
  });
  const sum = (key: "length" | "time") => legs.reduce((all, leg) => all + leg.summary[key], 0);
  return { legs, summary: { length: sum("length"), time: sum("time") } };
};

/** The same trip over a road 300 m north, from the turn on: 20 s slower. */
const slower = () => {
  const { legs, summary } = trip(0, []);
  const [leg] = legs;
  const line = [at(0), at(500), at(500, 300), at(1500, 300), at(1500)];
  const maneuvers = leg?.maneuvers.map((m, i) => ({
    ...m,
    ...(i === 1 ? { end_shape_index: 4, time: 120 } : i === 2 ? { begin_shape_index: 4 } : {}),
  }));
  const there = { length: 2.1, time: summary.time + 20 };
  return {
    legs: [{ shape: encodePolyline(line, 6), maneuvers, summary: there }],
    summary: there,
  };
};

interface Trip {
  /** More of the address: stays at the stops. */
  query?: string;
  now?: string;
  /** Another route is offered, and chosen. */
  choose?: boolean;
  /** Where it ends, if not at 1500 m. */
  goal?: number;
}

/** On the way, 200 m from its start, with the rules shared with the Android app. */
async function drive(stops: number[] = [], { query = "", now, choose, goal = 1500 }: Trip = {}) {
  const asked: number[][] = [];
  const headings: unknown[] = [];
  const answers: Array<ReturnType<typeof later<unknown>>> = [];
  let driving = false;
  const points = [0, ...stops, goal].map((m) => at(m).join(",")).join(";");
  const app = await openApp(
    `/?dir=${points}&names=${["Start", ...stops, "End"].join("|")}&mode=auto${query}`,
    {
      ...(now && { now }),
      stored: { sharedNavigationRules: true },
      position: at(0),
      routes: {
        ...driveRoutes,
        "/api/route/route": async (request) => {
          const { locations } = await bodyOf(request);
          const metres = locations.map(({ lon }: { lon: number }) =>
            Math.round((lon - 6.946) * 70_110),
          );
          if (!driving)
            return {
              trip: trip(0, stops, goal),
              ...(choose && { alternates: [{ trip: slower() }] }),
            };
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
  /** The routes offered: which one is chosen. */
  const routes = () =>
    [...document.querySelectorAll(".route-option")].map((r) => r.classList.contains("selected"));
  await waitFor(() => expect($(".start-button")).not.toBeNull());
  if (choose) {
    await waitFor(() => expect(routes()).toEqual([true, false]));
    await click($(".route-option:not(.selected)") as Element);
  }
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
  return { ...app, go, asked, headings, answers, status, routes };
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

test("a new route is asked for also from exactly where the first began", async () => {
  const { go, asked } = await drive();
  await go([40, 30, 20, 10, 0], 0, 270);
  await waitFor(() => expect(asked[0]).toEqual([0, 1500]));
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

test("back on the route, the others and the driver's choice are still there", async () => {
  const { go, asked, status, routes } = await drive([], { choose: true });
  await go([210, 220, 230], -80, 90);
  await waitFor(() => expect(asked).not.toHaveLength(0));
  await go([240, 255, 270, 285, 300], 0, 90);
  await waitFor(() => expect(status()).toBeUndefined());
  await click(button("End"));
  await waitFor(() => expect(routes()).toEqual([false, true]));
});

test("the arrival counts the stay at the stop ahead, until that is behind", async () => {
  const { $, go } = await drive([700], { query: "&stay=1-45", now: "2026-03-10T12:00:00Z" });
  const arrival = () => $(".nav-eta strong")?.textContent;
  // 130 s to drive, and the stay
  expect(arrival()).toMatch(/:47/);
  await go([300, 400, 500, 600, 700], 0, 90);
  await waitFor(() => expect(arrival()).toMatch(/:01/));
});

/** `WebAssembly` as in a browser that can't run the shared rules. */
const without = () => {
  const missing = vi.spyOn(WebAssembly, "instantiate").mockRejectedValue(new Error("not here"));
  onTestFinished(() => missing.mockRestore());
};

test("a drive that can't have the shared rules has the old ones", async () => {
  without();
  const { go, speech } = await drive();
  await go([460], 0, 90);
  await waitFor(() => expect(speech.said).toContainEqual(expect.stringContaining("Turn at 500.")));
});

test("should the shared rules fail on the way, the old ones go on with the drive", async () => {
  const { $, go, asked, speech, status } = await drive([700]);
  await go([300, 400, 500, 600, 700, 760], 0, 90);
  const reached = () => speech.said.filter((text) => /700/.test(text)).length;
  await waitFor(() => expect(reached()).toBe(1));
  const failed = await breakRules();
  await go([800, 900, 1000], 0, 90);
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Arrive."));
  expect(failed).toHaveBeenCalledOnce();
  expect(status()).toBeUndefined();
  // the stop stays behind
  await go([1010, 1020, 1030, 1040], 80, 90);
  await waitFor(() => expect(asked).not.toHaveLength(0));
  expect(asked[0]?.slice(1)).toEqual([1500]);
  expect(reached()).toBe(1);
});

test("should they fail while a new route is asked for, a stop reached since stays behind", async () => {
  const { go, asked, answers } = await drive([700]);
  await go([300, 400, 500, 600], 0, 90);
  await go([610, 620, 630], 60, 90);
  await waitFor(() => expect(asked[0]).toEqual([630, 700, 1500]));
  await go([680, 700, 720], 30, 90);
  const before = asked.length;
  await breakRules();
  await go([730], 30, 90);
  await waitFor(() => expect(asked.length).toBeGreaterThan(before));
  await answers[0]?.resolve({ trip: trip(630, [700]) });
  expect(asked.at(-1)).toEqual([730, 1500]);
});

test("should they fail after the arrival, it stays the arrival and is said once", async () => {
  const { $, go, speech } = await drive();
  await go([600, 900, 1200, 1400, 1500], 0, 90);
  const arrived = () => speech.said.filter((text) => /arrived/i.test(text)).length;
  await waitFor(() => expect(arrived()).toBe(1));
  const there = $(".nav-main")?.textContent;
  const failed = await breakRules();
  // the walk to the door
  await go([1505, 1440, 1400], 0, 270);
  expect(failed).toHaveBeenCalledOnce();
  expect($(".nav-main")?.textContent).toBe(there);
  expect(arrived()).toBe(1);
});

test("should they fail on the way back, the drive doesn't begin again on the way out", async () => {
  const { $, go, speech } = await drive([1000], { goal: 0 });
  await go([400, 600, 800, 1000], 0, 90);
  await go([900, 500, 100, 40], 0, 270);
  const left = () => $(".nav-eta")?.textContent;
  await waitFor(() => expect(left()).toContain("40 m"));
  await breakRules();
  await go([38], 0, 270);
  expect(left()).toContain("40 m");
  await go([20, 0], 0, 270);
  await waitFor(() => expect(speech.said).toContainEqual(expect.stringMatching(/arrived/i)));
});

test.each([
  ["while a new route is asked for", "moved"],
  ["with the new route", "route"],
] as const)("should they fail %s, the driver is still asked about a stop", async (_, rule) => {
  const { go, asked, answers, status } = await drive([12_000], { goal: 0 });
  await go([9000, 8980, 8960], 0, 270);
  const question = () => document.querySelector(".nav-question legend")?.textContent;
  expect(question()).toBe("Were you at 12000?");
  await go([8900, 8880, 8860], 100, 270);
  await waitFor(() => expect(asked[0]).toEqual([8860, 12_000, 0]));
  const failed = await breakRules(rule);
  if (rule === "moved") await go([8840], 100, 270);
  for (const answer of answers) await answer.resolve({ trip: trip(8860, [12_000], 0) });
  await waitFor(() => expect(status()).toBeUndefined());
  expect(failed).toHaveBeenCalledOnce();
  expect(question()).toBe("Were you at 12000?");
});
