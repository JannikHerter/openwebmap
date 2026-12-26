// @vitest-environment page
import { describe, expect, test } from "vitest";
import {
  box,
  button,
  click,
  openApp,
  option,
  screen,
  voice,
  waitFor,
  within,
} from "../test/app.tsx";
import { bodyOf, DRIVE_FROM_HERE, driveRoutes, recorded, START } from "../test/drive.ts";
import { FOLLOWING_LANGUAGES } from "./languages.ts";

type Texts = Record<string, string>;
const files = import.meta.glob<Texts>("./locales/*.json", { eager: true, import: "default" });
/** What the app shows for a key: the language's text, English where it has none. */
const texts = (lang: string) => {
  const all = { ...files["./locales/en.json"], ...files[`./locales/${lang}.json`] };
  return (key: string) => all[key] as string;
};

describe.each(FOLLOWING_LANGUAGES)("$name", ({ id, name, locale }) => {
  const text = texts(id);
  const stored = { language: id };

  test("the settings: the language itself, and the English legal pages", async () => {
    await openApp("/", { stored });
    await click(button(text("settings")));
    const about = within(screen.getByRole("navigation", { name: text("about") }));
    const links = about.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links.slice(0, 2)).toEqual([
      [text("legalNotice"), "/legal-notice"],
      [text("privacyPolicy"), "/privacy"],
    ]);
    const language = within(screen.getByRole("group", { name: text("language") }));
    expect(language.getByRole<HTMLOptionElement>("option", { name }).selected).toBe(true);
  });

  test("a place: its kind and features, searched in the language", async () => {
    const { $, asked } = await openApp("/?place=6.96,50.94&name=Merzenich&osm=n1", {
      stored,
      routes: {
        "/api/search/api": {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [6.96, 50.94] },
              properties: {
                ...{ osm_type: "N", osm_id: 1, name: "Merzenich", countrycode: "DE" },
                ...{ osm_key: "shop", osm_value: "bakery", extra: { takeaway: "yes" } },
              },
            },
          ],
        },
      },
    });
    await waitFor(() =>
      expect($(".place-card")?.textContent).toContain(text("attribute.takeaway")),
    );
    expect($(".place-card")?.textContent).toContain(text("kind.bakery"));
    expect(asked("/api/search/api")[0]?.searchParams.get("lang")).toBe(id);
  });

  test("a drive: Valhalla's instructions and the voice in the language", async () => {
    const languages: string[] = [];
    const app = await openApp(DRIVE_FROM_HERE, {
      stored,
      position: START,
      routes: {
        ...driveRoutes,
        "/api/route/route": async (request) => {
          const body = await bodyOf(request);
          languages.push(body.directions_options.language);
          if (body.exclude_locations) return Response.json({ error_code: 442 }, { status: 400 });
          return { trip: recorded.trip };
        },
      },
    });
    const { $, device, speech } = app;
    await speech.load([voice("Chris", "en-US"), voice("Local", locale)]);
    await click(box(text("from")));
    await click(await option(text("myLocation")));
    await waitFor(() => expect($(".route-summary")).not.toBeNull());
    expect(new Set(languages)).toEqual(new Set([locale]));
    // 25 m before the first turn: Valhalla's sentence as it is
    await device.move([9.402801, 48.23447], { accuracy: 3 });
    await click(button(text("start")));
    await waitFor(() => expect(speech.said[0]).toContain("Im Brünnle"));
    expect(speech.voices[0]).toBe("Local");
  });
});
