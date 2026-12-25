import type {
  AskAnswer,
  AskAnswerRequest,
  AskCheck,
  AskParseRequest,
  AskParseResponse,
  AskPlace,
  AskQuery,
  AskStop,
} from "@openwebmap/shared/ask";
import {
  type App,
  type AppOptions,
  act,
  box,
  click,
  fill,
  openApp,
  option,
  type Routes,
  screen,
} from "./app.tsx";
import { bodyOf } from "./drive.ts";

/** For the app tests about "Ask the map": a stub of its service, made-up answers, and asking. */

export const PARSE = "/api/ask/v1/parse";
export const ANSWER = "/api/ask/v1/answer";
export const STATUS = "/api/ask/v1/status";
export const KINDS = "/api/ask/v1/kinds/en";
export const SEARCH = "/api/search/api";
const AREA: AskAnswer["area"] = [9.8, 48.2, 10.2, 48.6];
export const ULM = "/#map=14/48.4/10";
export const QUESTION = "Quiet, vegan, under €15, open Sunday";

export const stop = (more: Partial<AskStop> = {}): AskStop => ({
  find: ["amenity=restaurant"],
  traits: [],
  nearby: [],
  ...more,
});
export const asks = (more: Partial<AskQuery> = {}): AskQuery => ({
  stops: [stop({ traits: [{ id: "quiet" }, { id: "vegan" }] })],
  where: { kind: "map" },
  notUnderstood: [],
  ...more,
});
export const check = (
  id: "quiet" | "vegan",
  verdict: AskCheck["verdict"],
  more: Partial<AskCheck> = {},
) => ({ wish: { type: "trait", id }, verdict, ...more }) as AskCheck;
export const found = (id: string, name: string, checks: AskCheck[] = [], lon = 10): AskPlace => ({
  ...{ id, name, checks, lon, lat: 48.4, kind: "amenity=restaurant", distanceM: 350 },
});
export const answers = (...stops: Partial<AskAnswer["stops"][number]>[]): AskAnswer => ({
  stops: stops.map((s) => ({ fits: [], closest: [], looked: 40, ...s })),
  area: AREA,
  currency: "EUR",
});

export const LINDE = found("n1", "Linde", [check("quiet", "yes"), check("vegan", "yes")]);
export const ADLER = found("n2", "Adler", [check("quiet", "unknown"), check("vegan", "no")], 10.01);

/** The service: how it reads a question (by its request) and what it answers. */
export const service = (
  parsed: AskParseResponse | ((request: AskParseRequest) => AskParseResponse),
  answer: AskAnswer | ((request: AskAnswerRequest) => AskAnswer) = answers({
    fits: [LINDE],
    closest: [ADLER],
  }),
): Routes => ({
  [STATUS]: { area: AREA, model: true },
  [KINDS]: { "rental=ski": "Ski rental" },
  [PARSE]: async (request) =>
    typeof parsed === "function" ? parsed(await bodyOf(request)) : parsed,
  [ANSWER]: async (request) =>
    typeof answer === "function" ? answer(await bodyOf(request)) : answer,
});

export const byRules = (query: AskQuery): AskParseResponse => ({ query, by: "rules" });

/** What went to the service, each request once (development renders ask twice). */
export async function sent<T>(app: App, path: string): Promise<T[]> {
  const bodies = await Promise.all(
    app.requests.filter((r) => new URL(r.url).pathname === path).map((r) => r.clone().text()),
  );
  return [...new Set(bodies)].map((body) => JSON.parse(body));
}

export const searchBox = () => box("Search places and addresses");

export async function ask(question: string, routes: Routes, options: AppOptions = {}) {
  const app = await openApp(ULM, { ...options, routes });
  await act(async () => searchBox().focus());
  await fill(searchBox(), question);
  await click(await option(`Ask the map: ${question}`));
  return app;
}

/** A result's line in the list, by the place's name. */
export const result = async (name: string) => {
  const row = (await screen.findByText(name, { selector: ".result-name" })).closest("li");
  if (!row) throw new Error(`no row for ${name}`);
  return row;
};
export const checksOf = (row: HTMLElement) =>
  [...row.querySelectorAll(".ask-check")].map((el) => el.textContent?.trim());
