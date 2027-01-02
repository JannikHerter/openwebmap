// @vitest-environment page
import type { ReviewSummariesResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { type MangroveReview, Reviews, validateReviewJwt } from "../../../places/src/reviews.ts";
import { standInMangrove } from "../../../places/test/mangrove-stand-in.ts";
import {
  act,
  button,
  click,
  fill,
  later,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";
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
  await fill(screen.getByLabelText("Name shown with it (optional)"), " Walker ");
  expect(localStorage.getItem("owm:review-nickname")).toBeNull();
  expect(sent).toEqual([]);
  await click(button("Publish review"));
  await screen.findByText(/review is published/);
  expect(localStorage.getItem("owm:review-nickname")).toBe(JSON.stringify("Walker"));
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

const DOM = "/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom";

test.each(["", "Walker"])("cancelling a review keeps the last nickname %j", async (last) => {
  const { sent, routes } = noReviews();
  const name = () => screen.getByLabelText<HTMLInputElement>("Name shown with it (optional)");
  await openApp(DOM, { routes, stored: last ? { "review-nickname": last } : {} });
  await click(await screen.findByRole("button", { name: "3 stars" }));
  expect(name().value).toBe(last);
  await fill(name(), "Private name");
  await click(button("Cancel"));
  expect(sent).toEqual([]);

  await openApp("/?place=2.294500,48.858400&name=Eiffel%20Tower", { routes, keepStorage: true });
  await click(await screen.findByRole("button", { name: "4 stars" }));
  expect(name().value).toBe(last);
});

/** The places service's own code for reviews, before a stand-in for Mangrove. */
function placesService(rows: MangroveReview[] = []) {
  const mangrove = standInMangrove(rows);
  const reviews = new Reviews("test", mangrove.get, undefined, (src) => `/photo?${src}`);
  const submitted: ReturnType<typeof payloadOf>[] = [];
  const routes: Routes = {
    [REVIEWS]: async (request, url) => {
      if (request.method !== "POST")
        return reviews.forPlace({
          name: url.searchParams.get("name") ?? "",
          lat: Number(url.searchParams.get("lat")),
          lon: Number(url.searchParams.get("lon")),
        });
      const review = validateReviewJwt((await bodyOf(request)).jwt);
      if (typeof review === "string") return new Response(review, { status: 400 });
      submitted.push(payloadOf(review.jwt));
      const answer = await mangrove.submit("", { body: review.jwt });
      if (!answer.ok) return new Response("{}", { status: 502 });
      reviews.written(review);
      return { ok: true };
    },
    [`${REVIEWS}/original/*`]: async (_request, url) =>
      (await reviews.original(url.pathname.split("/").at(-1) ?? "")) ??
      new Response("{}", { status: 404 }),
  };
  return { mangrove, routes, submitted };
}

const region = async () => within(await screen.findByRole("region", { name: "Reviews" }));
/**
 * The list's reviews, once they are what `check` expects: a change's message is there one render
 * before the old list goes to be loaded again.
 */
const listed = (check: (items: HTMLElement[]) => void) =>
  waitFor(() => {
    const list = within(screen.getByRole("region", { name: "Reviews" }));
    const items = list.getAllByRole("listitem");
    check(items);
    return items;
  });
const pick = async (label: string, content: string) => {
  const input = screen.getByLabelText<HTMLInputElement>(label);
  const file = new File([content], "key.json");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
};

test("a review written here can be edited and deleted, also with the key's backup on another device", async () => {
  const src = `https://files.mangrove.reviews/${"b".repeat(43)}`;
  const { mangrove, routes, submitted } = placesService([
    {
      signature: "c".repeat(86),
      kid: "someone else's",
      payload: {
        sub: "geo:50.941300,6.958300?q=K%C3%B6lner%20Dom&u=30",
        rating: 100,
        opinion: "Not mine.",
        iat: 4_000_000_000,
        images: [{ src, label: "The nave" }],
      },
    },
  ]);
  await openApp(DOM, { routes });
  await click(await screen.findByRole("button", { name: "Write a review" }));
  await click(screen.getByRole("radio", { name: "2 stars" }));
  await fill(screen.getByLabelText("What was it like? (optional)"), "Wort\nthe climb.");
  await click(button("Publish review"));
  await screen.findByText(/review is published/);

  // someone else's has its photo, but nothing to change; mine is first, though it is older
  const items = await listed((all) =>
    expect(all.map((li) => li.textContent?.match(/Wort the climb|Not mine/)?.[0])).toEqual([
      "Wort the climb",
      "Not mine",
    ]),
  );
  const [mine, other] = items.map((li) => within(li));
  expect(other?.getByRole("img", { name: "The nave" }).getAttribute("src")).toBe(`/photo?${src}`);
  expect(other?.queryByRole("button")).toBeNull();

  // the form has the review as it was signed, line break included
  await click(mine?.getByRole("button", { name: "Edit your review" }));
  const text = await screen.findByLabelText<HTMLTextAreaElement>("What was it like? (optional)");
  expect(text.value).toBe("Wort\nthe climb.");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "2 stars" }).checked).toBe(true);
  await fill(text, "Worth\nthe climb.");
  await click(screen.getByRole("radio", { name: "4 stars" }));
  await click(button("Save changes"));
  await screen.findByText("Your changes are published.");
  const id = mangrove.reviews.find(
    (r) => !r.payload?.action && r.payload?.rating === 25,
  )?.signature;
  expect(submitted.at(-1)).toMatchObject({
    sub: `urn:maresi:${id}`,
    action: "edit",
    rating: 75,
    opinion: "Worth\nthe climb.",
  });
  await listed(([first]) => expect(first?.textContent).toContain("Worth the climb."));

  // the key in a file, after a warning
  await openApp("/", { keepStorage: true });
  const files = catchDownloads();
  await click(button("Settings"));
  await click(button("Back up review key"));
  expect(files).toEqual([]);
  expect(screen.getByRole("dialog").textContent).toContain("don't send it to anyone");
  await click(button("Save file"));
  expect(files.map((f) => f.name)).toEqual([
    expect.stringMatching(/^openwebmap-review-key-.*\.json$/),
  ]);
  const backup = (await files[0]?.blob.text()) ?? "";

  // another browser, which has a key of its own already
  const { d, ...pub } = await crypto.subtle.exportKey(
    "jwk",
    (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]))
      .privateKey,
  );
  await openApp(DOM, { routes, stored: { "mangrove-key": { ...pub, d } } });
  await region();
  expect(screen.queryByRole("button", { name: "Edit your review" })).toBeNull();
  await openApp("/", { keepStorage: true });
  await click(button("Settings"));
  await pick("Restore review key", "{}");
  await screen.findByText("There is no review key in this file.");
  await pick("Restore review key", backup);
  await screen.findByText(/^Key restored/);
  // its own key still signs new reviews
  expect(JSON.parse(localStorage.getItem("owm:mangrove-key") ?? "{}").d).toBe(d);

  await openApp(DOM, { routes, keepStorage: true });
  await click(await screen.findByRole("button", { name: "Delete your review" }));
  const dialog = within(screen.getByRole("dialog"));
  const count = submitted.length;
  await click(dialog.getByRole("button", { name: "Cancel" }));
  expect(submitted).toHaveLength(count);
  await click(await screen.findByRole("button", { name: "Delete your review" }));
  await click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete your review" }),
  );
  await screen.findByText("Your review is deleted.");
  expect(submitted.at(-1)).toMatchObject({ sub: `urn:maresi:${id}`, action: "delete" });
  await listed((all) =>
    expect(all.map((li) => li.textContent)).toEqual([expect.stringContaining("Not mine.")]),
  );
});

test("a change is confirmed while the list loads again, and when it can't", async () => {
  const { routes } = placesService();
  const service = routes[REVIEWS] as (request: Request, url: URL) => object;
  /** Set: the list waits for it, true lets it through, false fails it. */
  let list: ReturnType<typeof later<boolean>> | undefined;
  routes[REVIEWS] = async (request: Request, url: URL) =>
    request.method === "POST" || !list || (await list.promise)
      ? service(request, url)
      : new Response("", { status: 503 });
  await openApp(DOM, { routes });
  await click(await screen.findByRole("button", { name: "4 stars" }));
  await fill(screen.getByLabelText("What was it like? (optional)"), "As it was.");
  list = later<boolean>();
  await click(button("Publish review"));
  await screen.findByText(/review is published/);
  await list.resolve(true);

  await click(await screen.findByRole("button", { name: "Edit your review" }));
  await fill(await screen.findByLabelText("What was it like? (optional)"), "As it is.");
  list = later<boolean>();
  await click(button("Save changes"));
  await screen.findByText("Your changes are published.");
  // the review as it was is not shown next to that
  expect(screen.queryByText("As it was.")).toBeNull();
  await list.resolve(true);
  await screen.findByText("As it is.");
  screen.getByText("Your changes are published.");

  list = later<boolean>();
  await click(button("Delete your review"));
  await click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete your review" }),
  );
  await screen.findByText("Your review is deleted.");
  await list.resolve(false);
  screen.getByText("Your review is deleted.");
  expect(screen.queryByText("As it is.")).toBeNull();
});

test("a review that can't be changed right now says so and stays", async () => {
  const { mangrove, routes } = placesService();
  await openApp(DOM, { routes });
  await click(await screen.findByRole("button", { name: "4 stars" }));
  await click(button("Publish review"));
  await click(await screen.findByRole("button", { name: "Delete your review" }));
  // only the key's owner can: here Mangrove no longer knows it as theirs
  for (const r of mangrove.reviews) r.kid = "another";
  const dialog = within(screen.getByRole("dialog"));
  await click(dialog.getByRole("button", { name: "Delete your review" }));
  expect((await dialog.findByRole("alert")).textContent).toMatch(/couldn't be changed/);
  expect((await region()).getAllByRole("listitem")).toHaveLength(1);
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
