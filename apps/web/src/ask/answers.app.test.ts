// @vitest-environment page
import type { AskAnswerRequest, AskCheck } from "@openwebmap/shared/ask";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test, vi } from "vitest";
import {
  act,
  box,
  button,
  click,
  fill,
  goBack,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import {
  ADLER,
  ANSWER,
  answers,
  ask,
  asks,
  byRules,
  check,
  checksOf,
  found,
  LINDE,
  PARSE,
  QUESTION,
  result,
  SEARCH,
  sent,
  service,
  stop,
} from "../test/ask.ts";
import { straightRoutes } from "../test/router.ts";

test("what fits, what comes closest, and who says so", async () => {
  const hours: AskCheck = {
    wish: { type: "open", time: { day: "su" } },
    verdict: "yes",
    evidence: { source: "osm", date: "2026-03-10", url: "https://www.openstreetmap.org/node/1" },
    detail: { hours: "11:00–22:00" },
  };
  const price: AskCheck = {
    wish: { type: "price", price: { max: 15, of: "main" } },
    verdict: "yes",
    evidence: {
      source: "website",
      date: "2026-12-24",
      url: "https://linde.example/menu",
      quote: "Linsencurry 12,50",
    },
    detail: { dish: "Linsencurry", price: 12.5 },
  };
  const app = await ask(
    QUESTION,
    service(
      byRules(asks({ notUnderstood: ["romantic"] })),
      answers({ fits: [found("n1", "Linde", [hours, price])], closest: [ADLER] }),
    ),
  );
  const [open, main] = checksOf(await result("Linde"));
  expect(open).toMatch(/^Open Sunday: yes · 11:00–22:00\s*OpenStreetMap, checked Mar 2026$/);
  expect(main).toMatch(
    /^Mains up to €15: yes · Linsencurry €12\.50\s*“Linsencurry 12,50” Website, read /,
  );
  const link = screen.getByRole("link", { name: /^Website, read/ });
  expect(link.getAttribute("href")).toBe("https://linde.example/menu");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(link.getAttribute("rel")).toContain("nofollow");

  const adler = await result("Adler");
  expect(checksOf(adler)).toEqual(["Quiet: not known", "Vegan: no"]);
  expect(within(adler).getByText("Doesn't fit: Vegan")).toBeTruthy();
  expect(within(adler).getByText("Not known: Quiet")).toBeTruthy();
  const headings = app.$$(".ask-stop h4").map((h) => h.textContent);
  expect(headings).toEqual(["Fits", "Comes closest"]);
  expect(screen.getByText("No source tells us: romantic")).toBeTruthy();

  // the question itself stays out of the address and the title (server logs, synced history)
  expect(decodeURIComponent(location.href)).not.toContain("vegan");
  expect(document.title).not.toContain("vegan");
});

test("what sources disagree on, or only the website claims, is no yes", async () => {
  const website = { source: "website", date: "2026-12-24", url: "https://linde.example/" } as const;
  await ask(
    QUESTION,
    service(
      byRules(asks()),
      answers({
        closest: [
          found("n1", "Linde", [
            {
              wish: { type: "trait", id: "glutenFree" },
              verdict: "unknown",
              evidence: { ...website, quote: "alles glutenfrei" },
            },
            {
              wish: { type: "open", time: { day: "su" } },
              verdict: "unknown",
              evidence: website,
              detail: { hours: "11:00–22:00" },
            },
          ]),
        ],
      }),
    ),
  );
  const row = await result("Linde");
  const [gluten, open] = checksOf(row);
  expect(gluten).toMatch(
    /^Gluten-free: not sure\s*The website says: “alles glutenfrei” Website, read .*2026\s*Ask before you order\.$/,
  );
  expect(open).toMatch(/^Open Sunday: not sure\s*Website, read .*2026 · 11:00–22:00$/);
  expect(within(row).getByText("Not sure: Gluten-free, Open Sunday")).toBeTruthy();
  expect(row.querySelector(".ask-check.yes")).toBeNull();
});

test("nothing fits: that comes first", async () => {
  const app = await ask(QUESTION, service(byRules(asks()), answers({ closest: [ADLER] })));
  await result("Adler");
  expect(app.$(".ask-stop")?.textContent).toMatch(
    /^We found no place that surely fits everything\.Comes closest/,
  );
  expect(screen.queryByText("Fits")).toBeNull();
});

test("a website's words stay text, and only web pages are linked", async () => {
  const evil = check("quiet", "yes", {
    evidence: {
      source: "website",
      url: "javascript:alert(1)",
      quote: '<img src=x onerror="alert(1)"><b>quiet</b>',
    },
  });
  const app = await ask(
    QUESTION,
    service(byRules(asks()), answers({ fits: [found("n1", "<i>Linde</i>", [evil])] })),
  );
  const row = await result("<i>Linde</i>");
  expect(row.textContent).toContain('“<img src=x onerror="alert(1)"><b>quiet</b>”');
  expect(app.$(".ask img, .ask b, .ask i")).toBeNull();
  expect(within(row).queryByRole("link")).toBeNull();
});

test("a wish taken away is answered again without reading the question again", async () => {
  const app = await ask(QUESTION, service(byRules(asks())));
  await result("Linde");
  await click(button("Remove Vegan"));
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(2));
  const [first, second] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(first?.around).toEqual([10, 48.4]);
  expect(second?.query).toEqual(asks({ stops: [stop({ traits: [{ id: "quiet" }] })] }));
  expect(second?.around).toEqual(first?.around);
  expect(await sent(app, PARSE)).toHaveLength(1);
  await result("Linde");
  expect(screen.queryByRole("button", { name: "Remove Vegan" })).toBeNull();
});

test("a follow-up sends the earlier query along, and Back returns to its answer", async () => {
  const terrace = asks({ stops: [stop({ traits: [{ id: "outdoorSeating" }] })] });
  const app = await ask(
    QUESTION,
    service(
      ({ previous }) => byRules(previous ? terrace : asks()),
      ({ query }) =>
        answers({
          fits: [query.stops[0]?.traits.length === 1 ? found("n3", "Hirsch") : LINDE],
        }),
    ),
  );
  await result("Linde");
  await fill(screen.getByRole("textbox", { name: "Follow-up question" }), "And with a terrace?");
  await click(button("Ask"));
  await result("Hirsch");
  expect(await sent(app, PARSE)).toEqual([
    { question: QUESTION },
    { question: "And with a terrace?", previous: asks() },
  ]);
  const requests = app.asked("/api/ask/*").length;
  await goBack();
  await result("Linde");
  expect(app.asked("/api/ask/*")).toHaveLength(requests);
});

const MOTHER = {
  ...{ id: "N77", name: "Mother", address: "Seestraße 5, Blaubeuren" },
  lngLat: [9.78, 48.41] as [number, number],
  savedAt: 1,
};
const toMother = asks({ where: { kind: "route", to: "my mother" } });

test("on the way to my mother: the way goes out, not who lives at its end", async () => {
  const app = await ask(
    "A quiet place on the way to my mother",
    { ...straightRoutes(), ...service(byRules(toMother)) },
    { stored: { saved: [MOTHER] }, position: [10, 48.4] },
  );
  await result("Linde");
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  const line = decodePolyline(request?.route?.polyline ?? "", 6);
  expect(line[0]).toEqual([10, 48.4]);
  expect(line.at(-1)).toEqual([9.78, 48.41]);
  expect(request?.route?.withinM).toBeGreaterThan(0);
  expect(await sent(app, PARSE)).toEqual([{ question: "A quiet place on the way to my mother" }]);
  for (const body of [...(await sent(app, PARSE)), ...(await sent(app, ANSWER))])
    expect(JSON.stringify(body)).not.toContain("Seestraße");
  expect(request?.query.where).toEqual({ kind: "map" });
  expect(app.asked("/api/search/api").map((url) => url.searchParams.get("q"))).not.toContain(
    "my mother",
  );
  expect(screen.getByText(/“my mother”: Mother/)).toBeTruthy();
  expect(screen.getAllByText(/off the route/)).not.toHaveLength(0);

  await click(button("Directions with the chosen places"));
  await waitFor(() => expect(box("Destination").value).toBe("Mother"));
  // from here (the address never says where that is), by the place, to her
  expect(new URL(location.href).searchParams.get("dir")).toBe(
    ";10.000000,48.400000;9.780000,48.410000",
  );
});

test("a mother who isn't saved: the user picks the place", async () => {
  const app = await ask(
    "A quiet place on the way to my mother",
    { ...straightRoutes(), ...service(byRules(toMother)) },
    { stored: { saved: [{ ...MOTHER, name: "Seestraße 5" }] }, position: [10, 48.4] },
  );
  const field = await screen.findByRole("combobox", {
    name: "Which place do you mean by “my mother”?",
  });
  expect(app.asked(ANSWER)).toEqual([]);
  await act(async () => field.focus());
  await click(await option(/Seestraße 5/));
  await result("Linde");
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(decodePolyline(request?.route?.polyline ?? "", 6).at(-1)).toEqual([9.78, 48.41]);
});

test("near me asks the device, and says so if it doesn't tell", async () => {
  const app = await ask(
    "Something quiet near me please",
    service(byRules(asks({ where: { kind: "me" } }))),
    { position: "denied" },
  );
  await screen.findByText(/Your location isn't available/);
  expect(app.asked(ANSWER)).toEqual([]);
  await click(button("Look in the part of the map you see"));
  await result("Linde");
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(request?.around).toEqual([10, 48.4]);
});

test("in a town: found with the normal search", async () => {
  const app = await ask("Quiet places to eat in Blaubeuren", {
    ...service(byRules(asks({ where: { kind: "place", text: "Blaubeuren" } }))),
    [SEARCH]: (_, { searchParams }) => ({
      features:
        searchParams.get("q") === "Blaubeuren"
          ? [
              {
                geometry: { type: "Point", coordinates: [9.7843, 48.4119] },
                properties: { osm_type: "R", osm_id: 5, name: "Blaubeuren" },
              },
            ]
          : [],
    }),
  });
  await result("Linde");
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(request?.around).toEqual([9.7843, 48.4119]);
});

test("an outing: a list per stop, and the chosen ones become a trip", async () => {
  const cafe = (id: string, name: string, lon: number) => ({
    ...found(id, name, [], lon),
    kind: "amenity=cafe",
  });
  const outing = asks({
    stops: [stop({ find: ["amenity=cafe"] }), stop({ find: ["leisure=playground"] })],
  });
  const app = await ask(
    "First a café, then a playground",
    {
      ...straightRoutes(),
      ...service(
        byRules(outing),
        answers(
          { fits: [cafe("n10", "Blau", 10.01), cafe("n11", "Rot", 10.02)] },
          { closest: [{ ...found("w12", "Schiff", [], 10.03), kind: "leisure=playground" }] },
        ),
      ),
    },
    { position: [10, 48.4] },
  );
  await result("Blau");
  expect(app.$$(".ask-stop h3").map((h) => h.textContent)).toEqual(["1. Café", "2. Playground"]);
  await click(within(await result("Rot")).getByRole("radio"));
  await click(button("Directions with the chosen places"));
  await waitFor(() =>
    expect(new URL(location.href).searchParams.get("names")).toMatch(/Rot\|Schiff$/),
  );
});

test("the places are on the map; a tap opens the card, and Back the answers", async () => {
  const app = await ask(QUESTION, service(byRules(asks())));
  await result("Linde");
  const pins = app.map.data("owm-nearby");
  expect(pins.map((pin) => pin.properties.name)).toEqual(["Linde", "Adler"]);
  app.map.features = [{ ...pins[1], layer: { id: "owm-nearby-dots" } }];
  await act(async () => app.map.pointer("click", [10.01, 48.4]));
  await screen.findByRole("heading", { name: "Adler" });
  const requests = app.asked("/api/ask/*").length;
  await goBack();
  await result("Linde");
  expect(app.asked("/api/ask/*")).toHaveLength(requests);
});

test("an answer is asked for again after a while: what was open then may be closed", async () => {
  let open = [LINDE];
  const app = await ask(QUESTION, {
    ...service(byRules(asks())),
    [ANSWER]: () => answers({ fits: open }),
  });
  await result("Linde");
  const back = () => act(async () => document.dispatchEvent(new Event("visibilitychange")));
  open = [ADLER];
  await back();
  expect(app.asked(ANSWER)).toHaveLength(1);

  // the page left open
  vi.setSystemTime(Date.now() + 14 * 3600_000);
  await back();
  await result("Adler");
  expect(app.asked(ANSWER)).toHaveLength(2);

  // Back to the question from a place's card
  open = [LINDE];
  await click(await screen.findByRole("button", { name: /Adler/ }));
  await screen.findByRole("heading", { name: "Adler" });
  vi.setSystemTime(Date.now() + 14 * 3600_000);
  await goBack();
  await result("Linde"); // the new answer, not the "Adler" that was kept
});
