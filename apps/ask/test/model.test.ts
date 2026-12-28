import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { AskQuery, AskStop } from "@openwebmap/shared/ask";
import { RateLimiter } from "@openwebmap/shared/limits";
import { describe, expect, it } from "vitest";
import { Budget } from "../src/model/budget.ts";
import { Claude, costOf, type Messages, MODELS } from "../src/model/claude.ts";
import { EXAMPLES, SCHEMA, SYSTEM } from "../src/model/prompt.ts";
import { Reader } from "../src/model/reader.ts";
import { redact, restore } from "../src/model/redact.ts";
import { readAnswerRequest, readQuery } from "../src/query.ts";

const QUERY: AskQuery = {
  stops: [{ find: ["amenity=restaurant"], traits: [{ id: "quiet" }], nearby: [] }],
  where: { kind: "place", text: "Ulm" },
  notUnderstood: ["kosher"],
};

describe("a query from outside", () => {
  it("lets through what the contract knows, and nothing else", () => {
    expect(readQuery(QUERY)).toEqual(QUERY);
    expect(readQuery({ ...QUERY, extra: "x" })).toEqual(QUERY);
    const stop = QUERY.stops[0];
    const full = {
      stops: [
        {
          ...stop,
          traits: [{ id: "dogs", not: true }],
          not: { find: ["tourism=gallery"], cuisine: ["pizza"], names: ["Starbucks"] },
          price: { max: 15, of: "main", optional: true },
          time: { day: "su", optional: true },
          where: { kind: "place", text: "Blaubeuren" },
        },
      ],
      where: { kind: "reach", mode: "transit", withinMin: 90, from: "Ulm" },
      than: "closer",
      back: "19:00",
      notUnderstood: [],
    };
    expect(readQuery(full)).toEqual(full);
    expect(readQuery({ ...full, than: "better" })).toBeUndefined();
    expect(readQuery({ ...full, where: { ...full.where, withinMin: 9999 } })).toBeUndefined();
    const bad = (change: object) => readQuery({ ...QUERY, stops: [{ ...stop, ...change }] });
    expect(bad({ find: ["amenity=restaurant; DROP TABLE place"] })).toBeUndefined();
    expect(bad({ find: ["name=Anna"] })).toBeUndefined();
    expect(bad({ find: [] })).toBeUndefined();
    expect(bad({ traits: [{ id: "haunted" }] })).toBeUndefined();
    expect(bad({ time: { day: "today", at: "25:00" } })).toBeUndefined();
    expect(bad({ price: { max: -1, of: "main" } })).toBeUndefined();
    expect(bad({ dish: ["x".repeat(101)] })).toBeUndefined();
    expect(readQuery({ ...QUERY, stops: Array(6).fill(stop) })).toBeUndefined();
    expect(readQuery("hello")).toBeUndefined();
  });

  it("bounds what an answer may cost", () => {
    const request = { query: QUERY, around: [10, 48.4] };
    expect(readAnswerRequest(request)).toEqual(request);
    expect(readAnswerRequest({ ...request, radiusM: 1e9 })).toBeUndefined();
    expect(readAnswerRequest({ ...request, around: [Number.NaN, 1] })).toBeUndefined();
    const route = { polyline: "x".repeat(60_001), withinM: 300 };
    expect(readAnswerRequest({ ...request, route })).toBeUndefined();
  });
});

describe("what the model doesn't get to see", () => {
  it("takes out addresses, numbers and links, and puts them back", () => {
    const asked =
      "Blumen auf dem Weg zur Langen Straße 12a, ruf 0731 123 45 67 an oder anna@example.org";
    const { text, taken } = redact(asked);
    expect(text).not.toMatch(/12a|0731|anna|Straße/);
    expect(text).toContain("Blumen auf dem Weg zur [address");
    expect(restore({ to: text }, taken)).toEqual({ to: asked });
    for (const q of [
      "bakery near 12 High Street",
      "tabac 3 rue de la Paix",
      "bij Keizersgracht 100",
    ])
      expect(redact(q).text, q).toMatch(/\[address 1\]/);
  });

  it("takes out a point on the map, however it is written", () => {
    for (const point of [
      ...["48.3984, 9.9916", "48,3984 9,9916", "48.3984;-9.9916", "52.5200N 13.4050E"],
      ...["48°23'54\"N 9°59'30\"E", "N 48° 23.904' E 9° 59.496'", "48° N, 9° E"],
    ]) {
      const { text, taken } = redact(`halal ${point}`);
      expect(text, point).not.toMatch(/\d{2}|°/);
      expect(restore(text, taken), point).toBe(`halal ${point}`);
    }
    for (const q of ["Pool über 25° warm", "unter 15,50 € um 20.30", "Tisch für 12, 3 Kinder"])
      expect(redact(q).text).toBe(q);
  });

  it("puts back a link with a dollar in it as it was", () => {
    const { text, taken } = redact("https://example.org/?a=$&b");
    expect(restore(text, taken)).toBe("https://example.org/?a=$&b");
  });

  it("takes no more than the address", () => {
    for (const q of [
      "kosher Pizzeria Hauptstr. 12",
      "kosher Pizzeria hauptstraße 12",
      "kosher Pizzeria HAUPTSTRASSE 12",
      "kosher Pizzeria 12 high street",
      "kosher Pizzeria 12 High St",
      "kosher Pizzeria 123 Main Rd.",
      "kosher Pizzeria 12 high st",
    ])
      expect(redact(q).text, q).toBe("kosher Pizzeria [address 1]");
    expect(redact("Café Lange Straße 3").text).toBe("[address 1]");
    expect(redact("Bar am Markt 7").text).toBe("Bar am [address 1]");
    expect(redact("Bar an der Donau 12a").text).toBe("Bar an der [address 1]");
    expect(redact("bar am markt 7").text).toBe("bar am [address 1]");
  });

  it("leaves prices, times and names of places", () => {
    for (const q of [
      "vegan unter 15 € um 20:30 in Ulm",
      "restaurant Platz der Republik",
      "open until 22 near Alexanderplatz",
      "2 Stunden Spaziergang, 10 km",
      "Restaurant am Samstag 7 Uhr",
      "am Sonntag 10 Leute im Biergarten",
      "im Umkreis 500",
      "im Zoo 2 Stunden",
      "bar open till 10 in St Gallen",
      "restaurant am markt 7 uhr",
      "am besten 3 gänge",
    ])
      expect(redact(q).text).toBe(q);
  });
});

const folder = () => mkdtempSync(join(tmpdir(), "ask-budget-"));

describe("the day's budget", () => {
  it("never goes over the limit, whatever runs at the same time", () => {
    const budget = new Budget(join(folder(), "b.json"), 1, () => new Date("2026-12-24T10:00Z"));
    const first = budget.book(0.6);
    expect(first).toBeDefined();
    // 0.6 may still be spent
    expect(budget.book(0.6)).toBeUndefined();
    first?.(0.1);
    first?.(0.1);
    expect(budget.state).toMatchObject({ usd: 0.1, calls: 1 });
    expect(budget.book(0.6)).toBeDefined();
  });

  it("remembers over a restart, and starts anew the next day", () => {
    const file = join(folder(), "b.json");
    let now = new Date("2026-12-24T10:00Z");
    new Budget(file, 1, () => now).book(0.9);
    const again = new Budget(file, 1, () => now);
    expect(again.book(0.2)).toBeUndefined();
    now = new Date("2026-12-25T00:00Z");
    expect(again.book(0.2)).toBeDefined();
  });

  it("spends nothing if it can't keep count", () => {
    const now = () => new Date("2026-12-24T10:00Z");
    expect(new Budget("/nowhere/at/all/b.json", 1, now).book(0.1)).toBeUndefined();
    const file = join(folder(), "b.json");
    writeFileSync(file, "{ broken");
    expect(new Budget(file, 1, now).book(0.1)).toBeUndefined();
  });
});

/** A reply as the API sends it. */
const reply = (body: unknown, more: object = {}) =>
  ({
    stop_reason: "end_turn",
    content: [{ type: "text", text: typeof body === "string" ? body : JSON.stringify(body) }],
    usage: {
      input_tokens: 100,
      output_tokens: 200,
      cache_read_input_tokens: 3000,
      cache_creation_input_tokens: 0,
    },
    ...more,
  }) as unknown as Anthropic.Message;

function recorded(answer: () => Anthropic.Message | Promise<Anthropic.Message>) {
  const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const messages: Messages = {
    create: async (body) => {
      sent.push(body);
      return answer();
    },
  };
  return { sent, claude: new Claude({ model: "claude-haiku-5-5", messages }) };
}

describe("the form of the reply", () => {
  interface Form {
    type: string;
    properties?: Record<string, Form>;
    required?: string[];
    items?: Form;
  }
  const formsIn = (form: Form): Form[] => [
    form,
    ...[...Object.values(form.properties ?? {}), ...(form.items ? [form.items] : [])].flatMap(
      formsIn,
    ),
  ];
  const objects = formsIn(SCHEMA as Form).filter((f) => f.properties);

  it("has no more optional fields than the API takes, and all of them last", () => {
    const optional = objects.map(
      ({ properties, required }) => Object.keys(properties ?? {}).slice(required?.length).length,
    );
    expect(optional.reduce((a, b) => a + b)).toBeLessThanOrEqual(24);
    for (const { properties, required = [] } of objects)
      expect(Object.keys(properties ?? {}).slice(0, required.length)).toEqual(required);
  });

  it("is the form of the prompt's examples, which are the queries they stand for", () => {
    const check = (value: unknown, form: Form): void => {
      if (Array.isArray(value)) for (const v of value) check(v, form.items as Form);
      if (!form.properties) return;
      const keys = Object.keys(value as object);
      expect(keys).toEqual(Object.keys(form.properties).filter((key) => keys.includes(key)));
      expect(keys).toEqual(expect.arrayContaining(form.required ?? []));
      for (const key of keys)
        check((value as Record<string, unknown>)[key], form.properties[key] as Form);
    };
    for (const [question, query] of EXAMPLES) {
      const [, shown = ""] = SYSTEM.split(`${JSON.stringify(question)}\n`);
      const json = JSON.parse(shown.split("\n")[0] as string);
      check(json, SCHEMA as Form);
      if (query.stops.length) expect(readQuery(json), question).toEqual(query);
    }
  });
});

describe("asking Claude", () => {
  it("sends the question, the fixed instructions, and nothing else", async () => {
    const { sent, claude } = recorded(() => reply(QUERY));
    const reading = await claude.read("a quiet kosher place in Ulm");
    expect(reading).toMatchObject({ query: QUERY, tokens: { input: 3100, output: 200 } });
    expect(reading.cost).toBeCloseTo((100 * 0.1 + 3000 * 0.01 + 200 * 0.5) / 1e6, 12);
    expect(sent[0]?.messages).toEqual([
      { role: "user", content: '{"question":"a quiet kosher place in Ulm"}' },
    ]);
    expect(Object.keys(sent[0] ?? {}).sort()).toEqual(
      ["max_tokens", "messages", "model", "output_config", "system", "thinking"].sort(),
    );
  });

  it("books at least what a question can cost", async () => {
    const info = MODELS["claude-haiku-5-5"] as (typeof MODELS)[string];
    const { claude } = recorded(() => reply(QUERY));
    const worst = costOf(
      {
        input_tokens: 0,
        output_tokens: info.maxTokens,
        cache_read_input_tokens: 0,
        // a token of text is rarely shorter than two characters
        cache_creation_input_tokens: (SYSTEM.length + JSON.stringify(SCHEMA).length) / 2,
      },
      info.price,
    );
    expect(claude.most("x")).toBeGreaterThan(worst);
  });

  it("takes nothing from a reply that isn't a proper query", async () => {
    const replies: Array<[Anthropic.Message, object]> = [
      [reply({ stops: [], where: { kind: "map" }, notUnderstood: [] }), { query: null }],
      [reply(QUERY, { stop_reason: "refusal" }), { failed: "refusal" }],
      [reply(QUERY, { stop_reason: "max_tokens" }), { failed: "max_tokens" }],
      [reply(QUERY, { stop_reason: "schema_enforcement_failed" }), {}],
      [reply('{"stops": ['), { failed: "no JSON" }],
      [reply({ ...QUERY, stops: [{ find: ["ref=1"], traits: [] }] }), { failed: "not a query" }],
      [reply(QUERY, { content: [] }), { failed: "no JSON" }],
    ];
    for (const [message, expected] of replies) {
      const reading = await recorded(() => message).claude.read("x");
      expect(reading).toMatchObject(expected);
      if (!("query" in expected)) expect(reading).toHaveProperty("failed");
      // it was paid for all the same
      expect(reading.cost).toBeGreaterThan(0);
    }
  });

  it("knows what a failed request cost: nothing with an error status, else nobody knows", async () => {
    const overloaded = recorded(() => {
      throw Anthropic.APIError.generate(529, {}, "overloaded", new Headers());
    });
    expect(await overloaded.claude.read("x")).toEqual({ failed: "HTTP 529", cost: 0 });
    const cut = recorded(() => {
      throw new Anthropic.APIConnectionTimeoutError();
    });
    expect((await cut.claude.read("x")).cost).toBeUndefined();
  });

  it("refuses a model whose price it doesn't know", () => {
    expect(
      () =>
        new Claude({ model: "claude-next", messages: recorded(() => reply("")).claude as never }),
    ).toThrow();
  });
});

describe("rules first, then the model", () => {
  const hard = "a quiet kosher restaurant in Ulm";
  function reader(answer = () => reply(QUERY), usd = 1, burst = 10) {
    const { sent, claude } = recorded(answer);
    const log: string[] = [];
    const file = join(folder(), "b.json");
    const budget = new Budget(file, usd, () => new Date("2026-12-24T10:00Z"));
    const visitors = new RateLimiter(burst, 0.001, true);
    const r = new Reader({
      lexicon: { isDish: () => false },
      model: claude,
      budget,
      visitors,
      log: (line) => log.push(line),
    });
    return { r, sent, budget, file, log };
  }

  it("takes the place of an only stop as the question's", () => {
    const ulm = { kind: "place", text: "Ulm" } as const;
    const stop = { find: ["amenity=cafe"], traits: [], nearby: [] };
    const read = (...[stops, where]: [unknown[], unknown]) =>
      readQuery({ stops, where, notUnderstood: [] });
    const plain = { stops: [stop], where: ulm, notUnderstood: [] };
    expect(read([{ ...stop, where: ulm }], { kind: "map" })).toEqual(plain);
    expect(read([{ ...stop, where: ulm }], ulm)).toEqual(plain);
    // two places are two places
    const two = [{ ...stop, where: ulm }, stop];
    expect(read(two, { kind: "me" })).toMatchObject({ stops: two, where: { kind: "me" } });
  });

  it("keeps the money that the question names, for a model gives the number only", async () => {
    const price = { max: 20, of: "main" as const };
    const stops = [{ find: ["amenity=restaurant"], traits: [], nearby: [], price }];
    const r = new Reader({
      lexicon: { isDish: () => false },
      model: {
        name: "test",
        most: () => 0,
        read: async () => ({ query: { stops, where: { kind: "map" }, notUnderstood: [] } }),
      },
      budget: new Budget(join(folder(), "b.json"), 1, () => new Date("2026-12-24T10:00Z")),
    });
    const money = async (question: string) => {
      const answer = await r.read({ question, model: true }, "a");
      return answer.query?.stops[0]?.price?.currency;
    };
    expect(await money("kosher for under 20 francs")).toBe("CHF");
    expect(await money("kosher for under 20")).toBeUndefined();
  });

  it("keeps easy questions to itself, and asks before it sends a hard one", async () => {
    const { r, sent } = reader();
    expect(await r.read({ question: "quiet café in Ulm", model: true }, "a")).toMatchObject({
      by: "rules",
      query: { stops: [{ traits: [{ id: "quiet" }] }] },
    });
    expect(await r.read({ question: hard }, "a")).toMatchObject({
      by: "rules",
      model: "consent",
      query: { where: { text: "Ulm" }, notUnderstood: ["kosher"] },
    });
    expect(sent).toHaveLength(0);
    expect(await r.read({ question: hard, model: true }, "a")).toEqual({
      query: QUERY,
      by: "model",
    });
    expect(sent).toHaveLength(1);
  });

  it("sends of the question before only what was understood, and no name", async () => {
    // "restaurant near 12 High Street": its words, taken apart, were never to go out
    const own = (not: string, text: string) => ({
      not: { names: [not] },
      where: { kind: "place" as const, text },
    });
    const previous = {
      ...QUERY,
      where: { kind: "route" as const, to: "Lange Straße", from: "my mother" },
      stops: [{ ...(QUERY.stops[0] as AskStop), name: "Linde", ...own("Krone", "Blaubeuren") }],
      notUnderstood: ["12", "High", "Street", "48.39", "9.99"],
    } as AskQuery;
    const { r, sent } = reader(() =>
      reply({
        ...QUERY,
        stops: [
          { ...(QUERY.stops[0] as AskStop), name: "[name 3]", ...own("[name 4]", "[name 5]") },
        ],
        where: { kind: "route", to: "[name 1]", from: "[name 2]" },
        notUnderstood: ["jukebox"],
      }),
    );
    const { query } = await r.read({ question: "and with a jukebox?", previous, model: true }, "a");
    const out = JSON.stringify(sent[0]?.messages);
    for (const word of [
      "12",
      "High",
      "Street",
      "Lange",
      "mother",
      "Linde",
      "Krone",
      "Blaubeuren",
      "48.39",
    ])
      expect(out, word).not.toContain(word);
    expect(query?.where).toEqual(previous.where);
    expect(query?.stops).toEqual(previous.stops);
    // (and it is still said that nobody understood them)
    expect(query?.notUnderstood).toEqual([...previous.notUnderstood, "jukebox"]);
  });

  it("says that nobody knows of nothing but vegan, whatever the model made of it", async () => {
    const { r } = reader(() =>
      reply({ ...QUERY, stops: [{ ...(QUERY.stops[0] as AskStop), traits: [{ id: "vegan" }] }] }),
    );
    const question = "a kosher place with a jukebox and only vegan food";
    const { query } = await r.read({ question, model: true }, "a");
    expect(query?.notUnderstood).toContain("only vegan");
  });

  it("gives back no query that the service itself would refuse", async () => {
    const link = `https://example.org/${"x".repeat(150)}`;
    const place = reader(() => reply({ ...QUERY, where: { kind: "place", text: "[link 1]" } }));
    expect(await place.r.read({ question: `kosher near ${link}`, model: true }, "a")).toMatchObject(
      { model: "unrelated" },
    );
    const rest = reader(() => reply({ ...QUERY, notUnderstood: ["[link 1]"] }));
    const { query } = await rest.r.read({ question: `kosher ${link}`, model: true }, "a");
    expect(readQuery(query)).toEqual(query);
  });

  it("answers one kind of place at a time, if it is set to", async () => {
    const cafe = { find: ["amenity=cafe"], traits: [], nearby: [] };
    const query = (more: Partial<AskQuery>): AskQuery => ({
      ...{ stops: [cafe], where: { kind: "map" }, notUnderstood: [] },
      ...more,
    });
    let said = query({});
    const { claude, sent } = recorded(() => reply(said));
    const r = new Reader({
      lexicon: { isDish: () => false },
      model: claude,
      budget: new Budget(join(folder(), "b.json"), 1, () => new Date("2026-12-24T10:00Z")),
      onePlace: true,
    });
    const ask = (question: string, previous?: AskQuery) =>
      r.read({ question, model: true, ...(previous ? { previous } : {}) }, "a");
    const museum = query({ stops: [{ ...cafe, find: ["tourism=museum"] }] });

    expect(await ask("café in Ulm")).toMatchObject({ by: "rules", query: { stops: [cafe] } });
    // our rules see it themselves: nothing is sent, nobody is asked for consent
    expect(await ask("breakfast, then a museum")).toEqual({ by: "rules", model: "outing" });
    expect(await ask("a museum, at most an hour by train")).toEqual({
      ...{ by: "rules", model: "outing" },
    });
    expect(sent).toHaveLength(0);
    // the same from the model
    said = query({ stops: [cafe, ...museum.stops] });
    expect(await ask("kosher with a jukebox 1")).toEqual({ by: "rules", model: "outing" });
    // a follow-up: another wish is one, another kind of place isn't, but a whole question is
    expect(await ask("open now", museum)).toMatchObject({ query: { stops: museum.stops } });
    expect(await ask("dentist in Ulm", museum)).toMatchObject({
      query: { stops: [{ find: ["amenity=dentist"] }] },
    });
    said = query({});
    expect(await ask("kosher with a jukebox 2", museum)).toEqual({ by: "rules", model: "new" });
    // what was half understood doesn't say it is an outing
    const half = await r.read({ question: "breakfast, then a kosher museum" }, "a");
    expect(half).toEqual({ by: "rules", model: "consent" });
  });

  it("asks the same question only once, and never writes it down", async () => {
    const { r, sent, file, log } = reader();
    await r.read({ question: hard, model: true }, "a");
    await r.read({ question: `  ${hard.toUpperCase()} `, model: true }, "b");
    expect(sent).toHaveLength(1);
    expect(readFileSync(file, "utf8")).not.toContain("kosher");
    expect(log.join()).not.toContain("kosher");
  });

  it("stops at the visitor's share and at the day's budget", async () => {
    const few = reader(undefined, 1, 1);
    await few.r.read({ question: `${hard} 1a`, model: true }, "a");
    expect(await few.r.read({ question: `${hard} 2b`, model: true }, "a")).toMatchObject({
      model: "visitor",
    });
    expect(await few.r.read({ question: `${hard} 2b`, model: true }, "b")).toMatchObject({
      by: "model",
    });
    const poor = reader(undefined, 0.0001);
    expect(await poor.r.read({ question: hard, model: true }, "a")).toMatchObject({
      model: "budget",
      query: { notUnderstood: ["kosher"] },
    });
    expect(poor.sent).toHaveLength(0);
  });

  it("lets no visitor use up the day for everybody", async () => {
    const { claude } = recorded(() => {
      throw new Anthropic.APIConnectionTimeoutError();
    });
    const most = claude.most(`${hard} 1`);
    const r = new Reader({
      lexicon: { isDish: () => false },
      model: claude,
      budget: new Budget(join(folder(), "b.json"), 10 * most, () => new Date("2026-12-24T10:00Z")),
      visitors: new RateLimiter(10, 0.001, true),
      shares: new RateLimiter(1.5 * most, 0, true),
    });
    const ask = (n: number, who: string) => r.read({ question: `${hard} ${n}`, model: true }, who);
    expect(await ask(1, "a")).toMatchObject({ model: "failed" });
    expect(await ask(2, "a")).toMatchObject({ model: "visitor" });
    expect(await ask(3, "b")).toMatchObject({ model: "failed" });
  });

  it("counts the most a request can cost if nobody knows what it did", async () => {
    const { r, budget } = reader(() => {
      throw new Anthropic.APIConnectionTimeoutError();
    });
    expect(await r.read({ question: hard, model: true }, "a")).toMatchObject({ model: "failed" });
    expect(budget.state.usd).toBeGreaterThan(0.0005);
  });

  it("puts an address back that the model never saw", async () => {
    const { r, sent } = reader(() =>
      reply({ ...QUERY, where: { kind: "place", text: "[address 1]" } }),
    );
    const answer = await r.read({ question: "kosher food near 12 High Street", model: true }, "a");
    expect(JSON.stringify(sent)).not.toContain("High Street");
    expect(answer.query?.where).toEqual({ kind: "place", text: "12 High Street" });
  });

  it("says that a question isn't one about places", async () => {
    const { r } = reader(() => reply({ stops: [], where: { kind: "map" }, notUnderstood: [] }));
    expect(await r.read({ question: "Who won the election?", model: true }, "a")).toEqual({
      by: "rules",
      model: "unrelated",
    });
  });
});
