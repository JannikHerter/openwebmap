// @vitest-environment happy-dom
import type { PlaceMediaResponse, PlacePhoto, ReviewsResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { act, fill, later, openApp, screen, waitFor, within } from "../test/app.tsx";

const DOM = "/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom";
const MEDIA = "/api/places/v1/media";
const BY_SA = "https://creativecommons.org/licenses/by-sa/4.0/";

const href = (el: HTMLElement) => el.getAttribute("href");

const photo = {
  kind: "photo",
  source: "Wikimedia Commons",
  sourceUrl: "https://commons.wikimedia.org/wiki/File:Dom.jpg",
  author: "A. Author",
  license: "CC BY-SA 4.0",
  url: "/photo/full.png",
  smallUrl: "/photo/small.png",
} satisfies PlacePhoto;

test("a card shows the reviews as plain text, credited, and searches all of them", async () => {
  const { $$ } = await openApp(DOM, {
    routes: {
      "/api/places/v1/reviews": {
        reviews: [
          {
            // Mangrove: 0 is one star, 100 five
            rating: 75,
            opinion: "<b>Lovely</b> beer",
            license: "CC BY-SA 4.0",
            url: "https://mangrove.reviews/list?signature=import-1",
            modified: true,
            nickname: "Ann",
            date: "2026-05-01T00:00:00Z",
          },
          { rating: 75, nickname: "Café", license: "CC BY 4.0" },
          { opinion: "Short queue.", license: "CC BY-SA 4.0" },
          {
            opinion: "The café has a terrace.",
            license: "CC BY 4.0",
            url: "https://mangrove.reviews/list?signature=terrace",
          },
        ],
        count: 4,
        average: 75,
        source: "Mangrove Reviews",
        license: "CC BY-SA 4.0, CC BY 4.0",
      } satisfies ReviewsResponse,
    },
  });
  const reviews = within(await screen.findByRole("region", { name: "Reviews" }));
  const items = () => reviews.getAllByRole("listitem");
  const first = () => within(items()[0] as HTMLElement);
  expect(items()).toHaveLength(3);
  expect(items()[0]?.textContent).toContain("<b>Lovely</b> beer");
  expect(items()[0]?.textContent).toContain("Edited for display");
  expect(first().getByRole("img", { name: "4 stars" })).toBeTruthy();
  // the average of all
  expect(reviews.getByRole("img", { name: "4 of 5 stars" })).toBeTruthy();
  expect(href(first().getByRole("link", { name: /Mangrove Reviews/ }))).toBe(
    "https://mangrove.reviews/list?signature=import-1",
  );
  // each review with its own licence, linked to the licence's text (CC BY asks for it)
  expect(href(first().getByRole("link", { name: "CC BY-SA 4.0" }))).toBe(BY_SA);
  expect(href(reviews.getByRole("link", { name: "CC BY 4.0" }))).toBe(
    "https://creativecommons.org/licenses/by/4.0/",
  );
  // written in the app (signed on the device), not on Mangrove's site
  expect(reviews.getByRole("button", { name: "Write a review" })).toBeTruthy();

  // the fourth review matches, the nickname in the preview doesn't
  const search = reviews.getByRole("searchbox", { name: "Search reviews (3)" });
  await fill(search, "cafe");
  expect(items().map((item) => item.textContent)).toEqual([
    expect.stringContaining("The café has a terrace."),
  ]);
  expect(href(first().getByRole("link", { name: /Mangrove Reviews/ }))).toBe(
    "https://mangrove.reviews/list?signature=terrace",
  );
  await fill(search, "parking");
  expect(reviews.getByRole("status").textContent).toBe("No matching reviews.");
  await fill(search, "");
  expect(items()).toHaveLength(3);
  // nothing of a review became markup
  expect($$(".place-reviews li b")).toEqual([]);
});

test("a card shows the description and the travel guide, credited, in their own language", async () => {
  const { $ } = await openApp(DOM, {
    routes: {
      [MEDIA]: {
        photos: [],
        // no English article: the German one, named as such
        description: {
          text: "Der Kölner Dom ist eine <i>römisch-katholische</i> Kirche.",
          source: "Wikipedia",
          url: "https://de.wikipedia.org/wiki/K%C3%B6lner_Dom",
          license: "CC BY-SA 4.0",
          lang: "de",
        },
        travel: {
          text: "Cologne is a city on the Rhine.",
          source: "Wikivoyage",
          url: "https://en.wikivoyage.org/wiki/Cologne",
          license: "CC BY-SA 4.0",
          lang: "en",
        },
      } satisfies PlaceMediaResponse,
    },
  });
  await waitFor(() => expect($(".place-description")).not.toBeNull());
  const about = within($(".place-description") as HTMLElement);
  expect(href(about.getByRole("link", { name: "Wikipedia (in German)" }))).toBe(
    "https://de.wikipedia.org/wiki/K%C3%B6lner_Dom",
  );
  expect(href(about.getByRole("link", { name: "CC BY-SA 4.0" }))).toBe(BY_SA);
  // screen readers read it as German
  expect($('.place-description [lang="de"]')?.textContent).toMatch(
    /^Der Kölner Dom ist eine <i>römisch-katholische<\/i>/,
  );
  expect($(".place-travel")?.textContent).toContain("Cologne is a city on the Rhine.");
  expect(
    href(within($(".place-travel") as HTMLElement).getByRole("link", { name: "Wikivoyage" })),
  ).toBe("https://en.wikivoyage.org/wiki/Cologne");
});

test("a card asks for photos by the place's name and shows where they come from", async () => {
  const { $, asked } = await openApp(DOM, {
    routes: { [MEDIA]: { photos: [{ ...photo, via: "nearby" }] } satisfies PlaceMediaResponse },
  });
  await waitFor(() =>
    // found by its title near the place, not linked to it: the card says so
    expect($(".photo-attribution")?.textContent).toBe(
      "Taken nearby · © A. Author · CC BY-SA 4.0 · Wikimedia Commons",
    ),
  );
  const credit = within($(".photo-attribution") as HTMLElement);
  expect(href(credit.getByRole("link", { name: /Wikimedia Commons$/ }))).toBe(photo.sourceUrl);
  expect(href(credit.getByRole("link", { name: "CC BY-SA 4.0" }))).toBe(BY_SA);
  expect(asked(MEDIA).at(-1)?.searchParams.get("name")).toBe("Kölner Dom");
});

test("the gallery grows without replacing a first photo that fell back to full size", async () => {
  const rest = later();
  const { $ } = await openApp(DOM, {
    routes: {
      [MEDIA]: ({ headers }) =>
        headers.get("prefer") === "respond-async"
          ? Response.json({ photos: [photo] }, { status: 202 })
          : rest.promise,
    },
  });
  const shown = () => $(".photo-hero img") as HTMLImageElement;
  await waitFor(() => expect(shown()?.srcset).toContain("/photo/small.png"));
  await act(async () => shown().dispatchEvent(new Event("error")));
  expect(shown().srcset).toBe("");
  expect(shown().getAttribute("src")).toBe("/photo/full.png");
  const fallback = shown();
  await rest.resolve({ photos: [photo, { ...photo, url: "/photo/second.png" }] });
  await waitFor(() => expect($(".photo-count")?.textContent).toBe("1 / 2"));
  expect(shown()).toBe(fallback);
});
