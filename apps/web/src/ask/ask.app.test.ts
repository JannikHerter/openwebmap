// @vitest-environment page
import type { AskParseRequest, AskParseResponse } from "@openwebmap/shared/ask";
import { expect, test, vi } from "vitest";
import {
  act,
  button,
  click,
  fill,
  openApp,
  option,
  press,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import {
  ANSWER,
  answers,
  ask,
  asks,
  byRules,
  KINDS,
  LINDE,
  PARSE,
  QUESTION,
  result,
  SEARCH,
  STATUS,
  searchBox,
  sent,
  service,
  ULM,
} from "../test/ask.ts";

test("a question the search doesn't understand is offered, and typing sends the service nothing", async () => {
  const app = await openApp(ULM, { routes: service(byRules(asks())) });
  expect(app.asked("/api/ask/*")).toEqual([]);
  await act(async () => searchBox().focus());
  await fill(searchBox(), QUESTION);
  const row = await option(`Ask the map: ${QUESTION}`);
  const rows = screen.getAllByRole("option");
  expect(rows.indexOf(row)).toBeGreaterThanOrEqual(0);
  expect(app.asked(PARSE)).toEqual([]);
  expect(app.asked(ANSWER)).toEqual([]);

  await fill(searchBox(), "Restaurant");
  await waitFor(() => expect(screen.queryByText(/^Ask the map/)).toBeNull());
  expect(app.asked(PARSE)).toEqual([]);
});

test("Enter on a search with results opens the first one, as ever", async () => {
  const app = await openApp(ULM, {
    routes: {
      ...service(byRules(asks())),
      [SEARCH]: {
        features: [
          {
            geometry: { type: "Point", coordinates: [10.01, 48.41] },
            properties: { osm_type: "N", osm_id: 9, name: "Vegan Corner" },
          },
        ],
      },
    },
  });
  await act(async () => searchBox().focus());
  await fill(searchBox(), "quiet vegan lunch");
  await option("Ask the map: quiet vegan lunch");
  await press("Enter");
  expect(await screen.findByRole("heading", { name: "Vegan Corner" })).toBeTruthy();
  expect(app.asked(PARSE)).toEqual([]);
});

test("without results Enter asks the map", async () => {
  const app = await openApp(ULM, { routes: service(byRules(asks())) });
  await act(async () => searchBox().focus());
  await fill(searchBox(), QUESTION);
  await option(`Ask the map: ${QUESTION}`);
  await press("Enter");
  await result("Linde");
  expect(await sent(app, PARSE)).toEqual([{ question: QUESTION }]);
});

test("without the service, or far from its area, there is no trace of it", async () => {
  const gone = await openApp(ULM, { routes: { [STATUS]: new Response("", { status: 404 }) } });
  await act(async () => searchBox().focus());
  await fill(searchBox(), QUESTION);
  await waitFor(() => expect(gone.asked(STATUS).length).toBeGreaterThan(0));
  await option(/Add a missing place/);
  expect(screen.queryByText(/Ask the map/)).toBeNull();
  await click(button("Settings"));
  await screen.findByRole("group", { name: "Your data" });
  expect(screen.queryByText(/Ask the map/)).toBeNull();

  const far = await openApp("/#map=14/52.52/13.4", { routes: service(byRules(asks())) });
  await act(async () => searchBox().focus());
  await fill(searchBox(), QUESTION);
  await waitFor(() => expect(far.asked(STATUS).length).toBeGreaterThan(0));
  await option(/Add a missing place/);
  expect(screen.queryByText(/Ask the map/)).toBeNull();
});

test("nothing goes to the language model before the user says so, and then the text they left", async () => {
  const reads = ({ model }: AskParseRequest): AskParseResponse =>
    model ? { query: asks(), by: "model" } : { by: "rules", model: "consent" };
  const app = await ask("Quiet dinner with Anna Schmidt", service(reads));
  await screen.findByRole("heading", { name: "Send this question to a language model?" });
  expect(screen.getByText(/Anthropic, a company in the USA/)).toBeTruthy();
  expect(await sent(app, PARSE)).toEqual([{ question: "Quiet dinner with Anna Schmidt" }]);
  expect(app.asked(ANSWER)).toEqual([]);

  await fill(screen.getByLabelText("Text that is sent"), "Quiet dinner for two");
  await click(button("Send this question"));
  await result("Linde");
  // the text, the permission, and nothing else
  expect((await sent(app, PARSE)).slice(1)).toEqual([
    { question: "Quiet dinner for two", model: true },
  ]);
  expect(screen.getByText("Read by a language model from Anthropic.")).toBeTruthy();
  expect(localStorage.getItem("owm:ask-model")).toBeNull();
});

test("what goes along of the question before is shown, and no name in it", async () => {
  const reads = ({ previous }: AskParseRequest): AskParseResponse =>
    previous
      ? { query: asks(), by: "rules", model: "consent" }
      : {
          query: { ...asks(), stops: asks().stops.map((stop) => ({ ...stop, name: "Annas" })) },
          by: "rules",
        };
  await ask(QUESTION, service(reads));
  await result("Linde");
  await fill(screen.getByLabelText("Follow-up question"), "and with a jukebox?");
  await click(button("Ask"));
  const said = await screen.findByText(/this question follows on the one before/);
  expect(said.textContent).toMatch(/goes along too: \S.*Not the names of places/);
  expect(said.textContent).not.toContain("Annas");
});

test("'Always allow' is remembered, and the settings take it back", async () => {
  const routes = service(({ model }) =>
    model ? { query: asks(), by: "model" } : { by: "rules", model: "consent" },
  );
  await ask(QUESTION, routes);
  await click(await screen.findByRole("button", { name: "Always allow" }));
  await result("Linde");

  const again = await ask("Something cozy for tonight", routes, { keepStorage: true });
  await result("Linde");
  expect(await sent(again, PARSE)).toEqual([
    { question: "Something cozy for tonight", model: true },
  ]);

  await openApp(ULM, { routes, keepStorage: true });
  await click(button("Settings"));
  const group = await screen.findByRole("group", { name: "Ask the map" });
  const radio = (name: string) => within(group).getByRole<HTMLInputElement>("radio", { name });
  expect(radio("Always send such questions").checked).toBe(true);
  await click(radio("Never send questions"));

  const never = await ask(QUESTION, routes, { keepStorage: true });
  await screen.findByText(/questions are never sent to the language model/);
  expect(screen.queryByRole("button", { name: "Send this question" })).toBeNull();
  expect(await sent(never, PARSE)).toEqual([{ question: QUESTION }]);
});

test("'Don't send' shows what the rules understood", async () => {
  const app = await ask(QUESTION, service({ query: asks(), by: "rules", model: "consent" }));
  await click(await screen.findByRole("button", { name: "Don't send" }));
  await result("Linde");
  expect(await sent(app, PARSE)).toEqual([{ question: QUESTION }]);
});

test("'Don't send' without anything understood searches for the words", async () => {
  await ask(QUESTION, service({ by: "rules", model: "consent" }));
  await click(await screen.findByRole("button", { name: "Don't send" }));
  await waitFor(() => expect(searchBox().value).toBe(QUESTION));
  expect(document.activeElement).toBe(searchBox());
});

test.each([
  ["off", "there is no language model to help at the moment"],
  ["budget", "today's budget for the language model is used up"],
  ["visitor", "you have used your share of the language model for now"],
  ["failed", "the language model didn't answer"],
  ["unrelated", "We can't read this as a question about places"],
  ["outing", "Outings with several stops and day trips don't work yet"],
] as const)(
  "no help from the model (%s) is said, with a way to the search",
  async (model, says) => {
    const app = await ask(QUESTION, service({ by: "rules", model }));
    await screen.findByText(new RegExp(says));
    expect(app.asked(ANSWER)).toEqual([]);
    await click(button("Search for these words instead"));
    await waitFor(() => expect(searchBox().value).toBe(QUESTION));
  },
);

test("a follow-up to another kind of place can be asked as a new question", async () => {
  const reads = ({ previous }: AskParseRequest): AskParseResponse =>
    previous ? { by: "rules", model: "new" } : byRules(asks());
  const app = await ask(QUESTION, service(reads));
  await result("Linde");
  await fill(await screen.findByRole("textbox", { name: "Follow-up question" }), "And a museum?");
  await click(button("Ask"));
  await screen.findByText(/not look for another kind of place yet/);
  await click(button("Ask this as a new question"));
  await result("Linde");
  const asked = (await sent(app, PARSE)) as AskParseRequest[];
  expect(asked.map((r) => [r.question, !!r.previous])).toEqual([
    [QUESTION, false],
    ["And a museum?", true],
    ["And a museum?", false],
  ]);
});

test("a service that fails can be asked again", async () => {
  let down = true;
  await ask(QUESTION, {
    ...service(byRules(asks())),
    [ANSWER]: () => (down ? new Response("", { status: 500 }) : answers({ fits: [LINDE] })),
  });
  const says = await screen.findByText("Questions can't be answered right now.");
  down = false;
  // (the map has a "Try again" of its own)
  const note = says.closest<HTMLElement>("[role=alert]");
  if (!note) throw new Error("not announced");
  await click(within(note).getByRole("button", { name: "Try again" }));
  await result("Linde");
});

test("a status that failed is asked for again when someone goes back to search", async () => {
  let down = true;
  const routes = service(byRules(asks()));
  const app = await openApp(ULM, {
    routes: {
      ...routes,
      [STATUS]: () =>
        down
          ? new Response("", { status: 502 })
          : Response.json({ area: [9.9, 48.3, 10.1, 48.5], model: false }),
    },
  });
  await act(async () => searchBox().focus());
  await fill(searchBox(), QUESTION);
  await waitFor(() => expect(app.asked(STATUS)).toHaveLength(1));
  await option(/Add a missing place/);
  down = false;
  await act(async () => searchBox().blur());
  vi.setSystemTime(Date.now() + 61_000);
  await act(async () => searchBox().focus());
  await fill(searchBox(), QUESTION);
  await option(`Ask the map: ${QUESTION}`);
  expect(app.asked(STATUS)).toHaveLength(2);
});

test("kinds of places the app has no word for are named by the service", async () => {
  const shop = { ...LINDE, name: "Brettl", kind: "rental=ski" };
  const query = asks({ stops: [{ find: ["rental=ski"], traits: [], nearby: [] }] });
  const routes = service(byRules(query), answers({ fits: [shop] }));
  const app = await ask("ski rental", routes);
  expect(within(await result("Brettl")).getByText(/^Ski rental/)).toBeTruthy();
  expect(app.asked(KINDS)).not.toEqual([]);
  expect(app.$$(".ask-chips")[0]?.textContent).toContain("Ski rental");
});
