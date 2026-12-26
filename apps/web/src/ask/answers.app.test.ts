// @vitest-environment page
import type { AskAnswerRequest, AskCheck, AskQuery, AskTime } from "@openwebmap/shared/ask";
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
  // (right below the question: no level is left out)
  const headings = app.$$(".ask-stop h3").map((h) => h.textContent);
  expect(headings).toEqual(["Fits", "Comes closest"]);
  expect(app.$(".ask [role=status]")?.textContent).toBe("Places that fit: 1");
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

test("what fits further away stands apart, and an empty map is said to be that", async () => {
  const nearby = { find: ["leisure=playground"], traits: [], withinM: 300 };
  const late: AskCheck = {
    wish: { type: "open", time: { day: "today", at: "now", until: "18:00" } },
    verdict: "yes",
    likely: "openEnd",
    detail: { hours: "11:00+" },
  };
  const further = [found("n2", "Fern", [late])];
  const closest = [found("n3", "Adler", [{ wish: { type: "nearby", nearby }, verdict: "no" }])];
  const app = await ask(QUESTION, service(byRules(asks()), answers({ further, closest })));
  const [open] = checksOf(await result("Fern"));
  expect(open).toMatch(/^Open now – 6:00 PM: probably/);
  expect(open).toContain("not when it closes");
  expect(checksOf(await result("Adler"))[0]).toContain("none on the map");
  const headings = app.$$(".ask-stop h3").map((h) => h.textContent);
  expect(headings).toEqual(["Fits, but is further away", "Comes closest"]);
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

const followUp = async (question: string) => {
  await fill(screen.getByRole("textbox", { name: "Follow-up question" }), question);
  await click(button("Ask"));
};

test("something closer than that, and something cheaper", async () => {
  const price = (max: number): AskCheck => ({
    wish: { type: "price", price: { max: 15, of: "main" } },
    verdict: "yes",
    detail: { dish: "Curry", price: max },
  });
  const pricey = asks({ stops: [stop({ price: { max: 15, of: "main" } })] });
  const app = await ask(
    QUESTION,
    service(
      ({ question }) =>
        byRules({
          ...pricey,
          ...(question === "Something closer" ? { than: "closer" } : {}),
          ...(question === "Something cheaper" ? { than: "cheaper" } : {}),
        }),
      answers({ fits: [found("n1", "Linde", [price(12.5)])] }),
    ),
  );
  await result("Linde");
  await followUp("Something closer");
  await screen.findByRole("button", { name: "Remove Closer than Linde" });
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(2));
  await result("Linde");
  await followUp("Something cheaper");
  await screen.findByRole("button", { name: "Remove Cheaper than Linde" });
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(3));
  const [first, closer, cheaper] = await sent<AskAnswerRequest>(app, ANSWER);
  // (measured from where the first was)
  expect(closer).toMatchObject({ around: first?.around, nearerThanM: 350, except: ["n1"] });
  expect(cheaper?.except).toEqual(["n1"]);
  expect(first).not.toHaveProperty("except");
  expect(cheaper?.nearerThanM).toBeUndefined();
  expect(cheaper?.query.stops[0]?.price?.max).toBeCloseTo(12.49);
});

test("cheaper, and cheaper still: what was compared with doesn't come back", async () => {
  const menu = [
    ["n1", "Linde", 12.5],
    ["n2", "Krone", 11],
    ["n3", "Hirsch", 9],
  ] as const;
  const price = (max: number): AskCheck => ({
    wish: { type: "price", price: { max: 15, of: "main" } },
    verdict: "yes",
    detail: { dish: "Curry", price: max },
  });
  const pricey = asks({ stops: [stop({ price: { max: 15, of: "main" } })] });
  const app = await ask(
    QUESTION,
    service(
      ({ previous }) => byRules({ ...pricey, ...(previous ? { than: "cheaper" } : {}) }),
      ({ except = [] }) => {
        const [id, name, max] = menu.find(([id]) => !except.includes(id)) ?? menu[0];
        return answers({ fits: [found(id, name, [price(max)])] });
      },
    ),
  );
  await result("Linde");
  await followUp("Something cheaper");
  await result("Krone");
  await followUp("And cheaper still?");
  await result("Hirsch");
  const requests = await sent<AskAnswerRequest>(app, ANSWER);
  expect(requests.map((r) => r.except)).toEqual([undefined, ["n1"], ["n2", "n1"]]);
});

test("cheaper than a place whose price nobody knows: nothing is, and it says so", async () => {
  const app = await ask(
    QUESTION,
    service(({ question }) =>
      byRules(asks({ ...(question === QUESTION ? {} : { than: "cheaper" }), notUnderstood: [] })),
    ),
  );
  await result("Linde");
  await followUp("Something cheaper");
  await screen.findByText(/^There is no price to compare with/);
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(2));
  const [first, cheaper] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(first).not.toHaveProperty("unsure");
  expect(cheaper?.unsure).toBe(true);
});

test("cheaper, and under ten: the lower one counts", async () => {
  const main = (max: number) => stop({ price: { max, of: "main" } });
  const app = await ask(
    QUESTION,
    service(
      ({ question }) =>
        byRules(
          question === QUESTION
            ? asks({ stops: [main(15)] })
            : asks({ stops: [main(10)], than: "cheaper" }),
        ),
      answers({
        fits: [
          found("n1", "Linde", [
            {
              wish: { type: "price", price: { max: 15, of: "main" } },
              verdict: "yes",
              detail: { dish: "Curry", price: 12.5 },
            },
          ]),
        ],
      }),
    ),
  );
  await result("Linde");
  await followUp("Something cheaper, under €10");
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(2));
  const [, cheaper] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(cheaper?.query.stops[0]?.price?.max).toBe(10);
});

test("words nobody understood stay here: only that there are some goes out", async () => {
  const app = await ask(
    "A quiet place that aunt Ida likes",
    service(byRules(asks({ notUnderstood: ["aunt Ida likes"], together: "with the family" }))),
  );
  await screen.findByText("No source tells us: aunt Ida likes");
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(1));
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(request).toMatchObject({ unsure: true, query: { notUnderstood: [] } });
  expect(JSON.stringify(request)).not.toMatch(/Ida|family/);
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

test("another place for the same words: the focus goes to the field, and back to the question", async () => {
  const app = await ask(
    "A quiet place on the way to my mother",
    { ...straightRoutes(), ...service(byRules(toMother)) },
    {
      stored: { saved: [MOTHER, { ...MOTHER, id: "R9", name: "Aunt" }] },
      position: [10, 48.4],
    },
  );
  await result("Linde");
  await click(button("Choose another place"));
  const field = screen.getByRole("combobox", {
    name: "Which place do you mean by “my mother”?",
  });
  expect(document.activeElement).toBe(field);
  await click(field);
  await click(await option(/^Aunt/));
  expect(document.activeElement).toBe(app.$(".ask h2"));
  expect(await screen.findByText(/“my mother”: Aunt/)).toBeTruthy();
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
  expect(app.$(".ask [role=status]")?.textContent).toBe(
    "1. Café: Places that fit: 2. 2. Playground: Places that fit: 0",
  );
  // each choice says of what, and which place it is
  const cafes = within(screen.getByRole("radiogroup", { name: "1. Café" }));
  expect(cafes.getAllByRole("radio").map((r) => r.getAttribute("aria-label"))).toEqual([
    "Take this one: Blau",
    "Take this one: Rot",
  ]);
  expect(app.$$(".ask-stop h3").map((h) => h.textContent)).toEqual(["1. Café", "2. Playground"]);
  await click(within(await result("Rot")).getByRole("radio"));
  await click(button("Directions with the chosen places"));
  await waitFor(() =>
    expect(new URL(location.href).searchParams.get("names")).toMatch(/Rot\|Schiff$/),
  );
});

test("each stop in its own place: the points go out, not the words for them", async () => {
  const app = await ask(
    "A quiet place near my mother, then a playground here",
    service(
      byRules(
        asks({
          stops: [
            stop({ where: { kind: "place", text: "my mother" } }),
            stop({ find: ["leisure=playground"] }),
          ],
        }),
      ),
      answers({ fits: [LINDE] }, { fits: [ADLER] }),
    ),
    { stored: { saved: [MOTHER] } },
  );
  await result("Linde");
  expect(screen.getByText(/“my mother”: Mother/)).toBeTruthy();
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(request?.around).toEqual([10, 48.4]);
  expect(request?.looks).toEqual([{ around: [9.78, 48.41] }, null]);
  expect(JSON.stringify(request)).not.toMatch(/mother|Seestraße/i);
});

const train = (start: number, minutes: number) => {
  const [from, to] = [start, start + minutes * 60_000].map((ms) => new Date(ms).toISOString());
  const place = { name: "Stop", lat: 48.4, lon: 10 };
  return {
    ...{ startTime: from, endTime: to, duration: minutes * 60, transfers: 0 },
    legs: [
      {
        ...{ mode: "REGIONAL_RAIL", routeShortName: "RE 3", tripId: "re3", headsign: "Aalen" },
        ...{ duration: minutes * 60, realTime: false, startTime: from, endTime: to },
        ...{ scheduledStartTime: from, scheduledEndTime: to },
        from: { ...place, departure: from },
        to: { ...place, arrival: to },
        legGeometry: { points: "", precision: 6, length: 0 },
      },
    ],
  };
};
/** Every plan the service is asked for: ten minutes to the stop, 50 on the train. */
const trains = (_: Request, { searchParams: q }: URL) => {
  const at = Date.parse(q.get("time") ?? "");
  const back = q.get("arriveBy") === "true";
  return { itineraries: [train(at + (back ? -60 : 10) * 60_000, 50)], direct: [] };
};

test("a day out: what a train reaches in time, the way there and the last one back", async () => {
  const REACH = "/api/transit/v1/reach";
  const PLAN = "/api/transit/v6/plan";
  const pool = {
    ...found("w7", "Freibad", [
      {
        wish: { type: "open", time: { day: "sa", optional: true } },
        verdict: "yes",
        detail: { hours: "13:00–18:00" },
      },
    ]),
    kind: "leisure=swimming_pool",
  };
  const app = await ask(
    "A pool, an hour by train at most, home by seven",
    {
      ...service(
        byRules(
          asks({
            stops: [stop({ find: ["leisure=swimming_pool"], time: { day: "sa" } })],
            where: { kind: "reach", withinMin: 60, mode: "transit" },
            back: "19:00",
          }),
        ),
        answers({ fits: [pool] }),
      ),
      [REACH]: { stops: [[10.1, 48.5, 900]] },
      [PLAN]: trains,
    },
    { position: [10.001234, 48.401234], now: "2026-06-10T08:00:00Z" },
  );
  await result("Freibad");
  const [reach] = app.asked(REACH);
  // (about where they are, not exactly)
  expect(reach?.searchParams.get("lon")).toBe("10.0012");
  expect(reach?.searchParams.get("max")).toBe("3600");
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(request?.reach).toEqual({ stops: [[10.1, 48.5, 900]] });
  const day = await screen.findByRole("region", { name: "Day out by public transport" });
  await waitFor(() => expect(day.textContent).toContain("Getting there"));
  // at nine one would be there at ten, and it opens at one; back from 18:00 to 18:50
  expect(day.textContent).toMatch(/12:00.*12:50/);
  expect(day.textContent).toContain("13:00–18:00");
  // (on a machine in another time zone each time says that it is the local one)
  expect(day.textContent).toMatch(/(18:00|6:00\sPM)( local time)?–(18:50|6:50\sPM)/);
  // the hours are those of the day one goes there
  expect(request?.query.stops[0]?.time).toEqual({ day: "sa" });
  // (the list is what the timetable reaches, not a promise of a way back for each)
  expect(screen.getByText(/only for the place you choose/)).toBeTruthy();
  expect(screen.getByText("Fits your wishes, in reach by the timetable")).toBeTruthy();
  expect(screen.queryByText("Fits")).toBeNull();
  expect(day.querySelector(".error")).toBeNull();
});

test("a day out: a way longer than asked, and none back, are said", async () => {
  const app = await ask(
    "A pool, half an hour by train at most",
    {
      ...service(
        byRules(
          asks({
            stops: [stop({ time: { day: "sa" } })],
            where: { kind: "reach", withinMin: 30, mode: "transit" },
          }),
        ),
        answers({ fits: [LINDE] }),
      ),
      "/api/transit/v1/reach": { stops: [[10.1, 48.5, 900]] },
      "/api/transit/v6/plan": (request: Request, url: URL) =>
        url.searchParams.get("arriveBy") === "true"
          ? { itineraries: [], direct: [] }
          : trains(request, url),
    },
    { position: [10.001234, 48.401234], now: "2026-06-10T08:00:00Z" },
  );
  await result("Linde");
  const day = await screen.findByRole("region", { name: "Day out by public transport" });
  await waitFor(() => expect(day.textContent).toContain("longer than you asked for"));
  expect(day.textContent).toContain("No way back was found");
  expect(app.$$(".ask-day .error")).toHaveLength(2);
});

test("a day out: another day is another way there, and closer than the same place", async () => {
  const REACH = "/api/transit/v1/reach";
  const byTrain = (time?: AskTime, more: Partial<AskQuery> = {}) =>
    asks({
      stops: [stop(time ? { time } : {})],
      where: { kind: "reach", withinMin: 60, mode: "transit" },
      ...more,
    });
  const app = await ask(
    "Museums on Saturday, an hour by train",
    {
      ...service(
        ({ question }) =>
          byRules(
            question === "Something closer on Sunday"
              ? byTrain({ day: "su" }, { than: "closer" })
              : question === "And then a pool on Sunday"
                ? byTrain(
                    { day: "sa" },
                    {
                      stops: [stop({ time: { day: "sa" } }), stop({ time: { day: "su" } })],
                    },
                  )
                : byTrain({ day: "sa" }),
          ),
        answers({ fits: [LINDE] }),
      ),
      [REACH]: { stops: [[10.1, 48.5, 900]] },
      "/api/transit/v6/plan": trains,
    },
    { position: [10.001234, 48.401234], now: "2026-06-10T08:00:00Z" },
  );
  const left = () => app.asked(REACH).map((url) => new Date(Number(url.searchParams.get("time"))));
  const days = async () =>
    (await sent<AskAnswerRequest>(app, ANSWER)).map((r) => r.query.stops.map((s) => s.time?.day));
  await result("Linde");
  await followUp("Something closer on Sunday");
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(2));
  expect(left().map((d) => d.getDate())).toEqual([13, 14]);
  expect((await sent<AskAnswerRequest>(app, ANSWER))[1]?.nearerThanM).toBe(350);
  // the day taken away: today's trains
  await click(await screen.findByRole("button", { name: /^Remove Open .*Sunday/ }));
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(3));
  expect(left().map((d) => d.getDate())).toEqual([13, 14, 10]);
  await followUp("And then a pool on Sunday");
  await waitFor(async () => expect(await sent(app, ANSWER)).toHaveLength(4));
  expect(await days()).toEqual([["sa"], ["su"], ["we"], ["sa", "su"]]);
  // (each with the trains of its day)
  expect(left().map((d) => d.getDate())).toEqual([13, 14, 10, 13, 14]);
  // (one day's plan doesn't do for two)
  expect(screen.queryByRole("region", { name: "Day out by public transport" })).toBeNull();
});

test("a day out: hours nobody is sure of plan nothing, and the way is as long as we can look", async () => {
  const app = await ask(
    "Museums this weekend, five hours by train at most",
    {
      ...service(
        byRules(
          asks({
            stops: [stop({ time: { day: "weekend" } })],
            where: { kind: "reach", withinMin: 300, mode: "transit" },
          }),
        ),
        answers({
          closest: [
            found("n1", "Linde", [
              {
                wish: { type: "open", time: { day: "sa" } },
                verdict: "unknown",
                evidence: { source: "website" },
                detail: { hours: "13:00–18:00" },
              },
            ]),
          ],
        }),
      ),
      "/api/transit/v1/reach": { stops: [[10.1, 48.5, 900]] },
      "/api/transit/v6/plan": trains,
    },
    { position: [10.001234, 48.401234], now: "2026-06-10T08:00:00Z" },
  );
  await result("Linde");
  const [request] = await sent<AskAnswerRequest>(app, ANSWER);
  expect(request?.query.stops[0]?.time).toEqual({ day: "sa" });
  expect(app.asked("/api/transit/v1/reach")[0]?.searchParams.get("max")).toBe("10800");
  expect(screen.getByRole("button", { name: /3 h/ })).toBeTruthy();
  const day = await screen.findByRole("region", { name: "Day out by public transport" });
  await waitFor(() => expect(day.textContent).toContain("Getting there"));
  // (nor is there a way for one o'clock)
  const times = app.asked("/api/transit/v6/plan").map((url) => url.searchParams.get("time") ?? "");
  expect(times.map((time) => Date.parse(time))).not.toContain(Date.parse("2026-06-13T13:00+02:00"));
  expect(day.textContent).not.toContain("13:00");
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
