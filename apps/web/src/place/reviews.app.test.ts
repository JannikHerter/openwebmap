// @vitest-environment happy-dom
import type { ReviewSummariesResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import {
  button,
  click,
  fill,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { straightRoutes } from "../test/router.ts";

/** Open reviews (Mangrove): signed on the device, sent through our service. */

const REVIEWS = "/api/places/v1/reviews";
const payloadOf = (jwt = "") =>
  JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));

/** A place without reviews yet, and what was published. */
function noReviews() {
  const sent: string[] = [];
  const routes: Routes = {
    [REVIEWS]: async (request) => {
      if (request.method === "POST") {
        sent.push((await bodyOf(request)).jwt);
        return { ok: true };
      }
      return { reviews: [], count: 0, source: "Mangrove Reviews", license: "CC BY 4.0" };
    },
  };
  return { sent, routes };
}

test("a review is signed on the device and sent through our service", async () => {
  const { sent, routes } = noReviews();
  await openApp("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom", { routes });
  // nothing reviewed yet: tapping a star opens the form with it chosen
  await click(await screen.findByRole("button", { name: "4 stars" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "4 stars" }).checked).toBe(true);
  await fill(screen.getByLabelText("What was it like? (optional)"), "Worth the climb.");
  expect(sent).toEqual([]);
  await click(button("Publish review"));
  await screen.findByText(/review is published/);
  const [jwt = ""] = sent;
  expect(jwt.split(".")).toHaveLength(3);
  const payload = payloadOf(jwt);
  expect(payload).toMatchObject({ rating: 75, opinion: "Worth the climb." });
  expect(payload.sub).toMatch(/^geo:50\.941300,6\.958300\?q=/);
  // the key stays on this device, and it is the one that signed
  const { d, ...stored } = JSON.parse(localStorage.getItem("owm:mangrove-key") ?? "{}");
  expect(d).toBeTruthy();
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const key = await crypto.subtle.importKey(
    "jwk",
    { ...stored, key_ops: ["verify"] },
    algorithm,
    true,
    ["verify"],
  );
  const [head, body, signature = ""] = jwt.split(".");
  expect(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      Buffer.from(signature, "base64url"),
      new TextEncoder().encode(`${head}.${body}`),
    ),
  ).toBe(true);
});

test("the end of a trip to a place asks for a rating, published only on a second tap", async () => {
  const CAFE = "/?simulate=1&place=13.4071636,52.5177268&name=Café zur Alten Zicke&osm=n4962929345";
  const { sent, routes } = noReviews();
  const options = { now: "2026-12-20T12:00:00Z", routes: { ...straightRoutes(), ...routes } };
  const arrive = async (keepStorage = false) => {
    const app = await openApp(`${CAFE}&cat=amenity=cafe`, { ...options, keepStorage });
    await click(screen.getAllByRole("button", { name: "Directions" })[0]);
    await click(await screen.findByText("Your location"));
    await click(await screen.findByRole("button", { name: "Start" }));
    // 290 m: a position a second until the car is there
    const arrived = () => app.$(".nav-main")?.textContent === "You have arrived";
    for (let s = 0; s < 120 && !arrived(); s++) await tick(1_000);
    expect(arrived()).toBe(true);
    return app.$(".nav-banner") as HTMLElement;
  };
  let banner = await arrive();
  expect(banner.textContent).toContain("How was Café zur Alten Zicke?");
  await click(within(banner).getByRole("button", { name: "4 stars" }));
  // a tap on the stars sends nothing: it says the review is public first
  expect(banner.textContent).toContain("Published openly");
  expect(sent).toEqual([]);
  await click(within(banner).getByRole("button", { name: "Publish review" }));
  await waitFor(() =>
    expect(within(banner).getByRole("status").textContent).toContain("review is published"),
  );
  expect(payloadOf(sent[0])).toMatchObject({
    rating: 75,
    metadata: { osm_id: "node/4962929345", is_personal_experience: true },
  });
  // not asked again for this place on this device
  banner = await arrive(true);
  expect(banner.textContent).not.toContain("How was");
});

test("nearby lists show open-review ratings where there are any", async () => {
  const hotel = (id: number, name: string, lon: number) => ({
    geometry: { type: "Point", coordinates: [lon, 52.5225] },
    properties: { osm_type: "N", osm_id: id, osm_key: "tourism", osm_value: "hotel", name },
  });
  const summaries: string[][] = [];
  const app = await openApp("/#map=16/52.5225/13.4115", {
    routes: {
      "/api/search/*": {
        type: "FeatureCollection",
        features: [hotel(1, "Park Inn", 13.4116), hotel(2, "Alexander", 13.4125)],
      },
      [`${REVIEWS}/summary`]: async (request) => {
        const { places } = (await bodyOf(request)) as { places: { name: string }[] };
        summaries.push(places.map((p) => p.name));
        // the first place has three reviews, the other none
        return {
          summaries: places.map((_, i) => (i === 0 ? { count: 3, average: 80 } : null)),
        } satisfies ReviewSummariesResponse;
      },
    },
  });
  await click(button("Hotels"));
  const rating = await screen.findByRole("img", { name: "4.2 of 5 stars, 3 open reviews" });
  expect(rating.closest(".list-item")?.textContent).toContain("Park Inn");
  expect(app.$$(".result-rating").map((el) => el.textContent)).toEqual([
    expect.stringMatching(/★ 4\.2 \(3\)/),
  ]);
  // one request for the whole list
  expect(summaries).toEqual([["Park Inn", "Alexander"]]);
});
