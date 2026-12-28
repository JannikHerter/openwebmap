import { createHmac, randomBytes } from "node:crypto";
import type { AskParseRequest, AskParseResponse, AskQuery } from "@openwebmap/shared/ask";
import type { RateLimiter } from "@openwebmap/shared/limits";
import type { Lexicon } from "../parse/rules.ts";
import { moneyIn, nothingBut, parseRules, withMeal } from "../parse/rules.ts";
import { readQuery, shorten } from "../query.ts";
import type { Budget } from "./budget.ts";
import { outline, redact, restore } from "./redact.ts";

export interface Spent {
  /** Dollars; missing: unknown, then the most it could cost counts. */
  cost?: number;
  tokens?: { input: number; cached: number; output: number };
}
/** What a model made of a question. `query` null: it isn't a question about places. */
export type Reading = Spent & ({ query: AskQuery | null } | { failed: string });

/** Something that reads questions: Claude today, a small model on our own server one day. */
export interface QuestionModel {
  name: string;
  most(question: string, previous?: AskQuery): number;
  read(question: string, previous?: AskQuery, signal?: AbortSignal): Promise<Reading>;
}

export interface ReaderOptions {
  lexicon: Lexicon;
  /** Without them our rules are all there is. */
  model?: QuestionModel;
  budget?: Budget;
  visitors?: RateLimiter;
  /** Dollars of the day's budget that one visitor may have, by what a question can cost. */
  shares?: RateLimiter;
  log?: (line: string) => void;
  /**
   * Only one kind of place at a time: no day trips, no outings with several stops, and a
   * follow-up changes what was looked for, not the kind of place.
   */
  onePlace?: boolean;
}

const KEPT = 5000;
/** Whether it looks for what the question before did; a new search leaves that behind. */
const goesOn = (query: AskQuery, previous?: AskQuery): previous is AskQuery =>
  !!previous &&
  query.stops.some((stop) =>
    previous.stops.some((was) => was.find.some((f) => stop.find.includes(f))),
  );
const isOuting = ({ stops, where, back }: AskQuery) =>
  stops.length > 1 || where.kind === "reach" || !!back || stops.some((stop) => stop.where);
/** So many questions at the model at the same time; the next ones have to do without. */
const AT_ONCE = 8;

/**
 * Turns a question into a query: our rules first, and the language model only for what they
 * don't understand, if the user agreed, the visitor has a share left and the day some budget.
 * No question is logged or written to disk.
 */
export class Reader {
  private readonly o: ReaderOptions;
  /** Readings of the model by a keyed hash of the question, never by its words. */
  private readonly kept = new Map<string, AskQuery | null>();
  private readonly secret = randomBytes(32);
  private running = 0;

  constructor(options: ReaderOptions) {
    this.o = options;
  }

  get hasModel(): boolean {
    return !!this.o.model && !!this.o.budget;
  }

  async read(request: AskParseRequest, visitor: string): Promise<AskParseResponse> {
    const answer = await this.understand(request, visitor);
    return this.o.onePlace ? this.forOnePlace(answer, request) : answer;
  }

  /** The same answer, if it is about one kind of place; else why there is none. */
  private forOnePlace(answer: AskParseResponse, { question, previous }: AskParseRequest) {
    const { query } = answer;
    if (!query) return answer;
    const outing = isOuting(query);
    if (!outing && (!previous || goesOn(query, previous))) return answer;
    // (half understood: whether it is one, only the model could tell)
    if ("model" in answer) return { by: answer.by, model: answer.model };
    if (outing) return { by: "rules" as const, model: "outing" as const };
    // a question that says all it wants needs nothing of the one before
    const alone = parseRules(question, undefined, this.o.lexicon);
    return !alone.left.length && JSON.stringify(alone.query) === JSON.stringify(query)
      ? answer
      : { by: "rules" as const, model: "new" as const };
  }

  private async understand(request: AskParseRequest, visitor: string): Promise<AskParseResponse> {
    const { question, previous } = request;
    const { query, left } = parseRules(question, previous, this.o.lexicon);
    if (query && !left.length) return { query, by: "rules" };
    const without = (model: "consent" | "off" | "budget" | "visitor" | "failed" | "unrelated") => ({
      ...(query ? { query } : {}),
      by: "rules" as const,
      model,
    });
    const { model, budget, visitors, shares } = this.o;
    if (!model || !budget) return without("off");
    if (!request.model) return without("consent");

    const { text, taken } = redact(question);
    // (nobody agreed to send the words of the question before, only this one's)
    const before = previous && outline(previous, taken);
    // (a model gives the number only)
    const { currency, among } = previous?.stops.at(-1)?.price ?? {};
    const money = moneyIn(question) ?? (currency ? { currency } : among && { among });
    const whole = (read: AskQuery) => {
      const back = restore(read, taken);
      const stops = back.stops.map((s) =>
        s.price && !s.price.currency && money ? { ...s, price: { ...s.price, ...money } } : s,
      );
      // (what wasn't understood of the question before never went out: it is still said)
      const old = goesOn(back, previous) ? previous.notUnderstood : [];
      // (no field says "nothing but vegan", and a model may drop it)
      const only = nothingBut(question, !!previous) ?? [];
      const words = new Set([...old, ...back.notUnderstood, ...[only].flat()]);
      const notUnderstood = shorten([...words]);
      // (a long link in the place of a name makes it no query any more)
      const query = readQuery({ ...back, stops, notUnderstood });
      return query
        ? { query: withMeal(question, query), by: "model" as const }
        : without("unrelated");
    };
    const known = this.kept.get(this.key(text, before));
    if (known !== undefined) return known ? whole(known) : without("unrelated");
    if (this.running >= AT_ONCE) return without("failed");
    if (visitors && !visitors.take(visitor)) return without("visitor");
    const most = model.most(text, before);
    if (shares && !shares.take(visitor, Date.now(), most)) return without("visitor");
    const settle = budget.book(most);
    if (!settle) {
      shares?.give(visitor, most);
      return without("budget");
    }
    this.running++;
    let reading: Reading;
    try {
      reading = await model.read(text, before);
    } catch (err) {
      reading = { failed: (err as Error).name };
    } finally {
      this.running--;
    }
    const cost = reading.cost ?? most;
    settle(cost);
    shares?.give(visitor, most - cost);
    if ("failed" in reading) {
      this.o.log?.(`${model.name}: ${reading.failed}`);
      return without("failed");
    }
    this.keep(this.key(text, before), reading.query);
    return reading.query ? whole(reading.query) : without("unrelated");
  }

  private key(text: string, previous?: AskQuery): string {
    const plain = text.toLowerCase().replace(/\s+/g, " ").trim();
    return createHmac("sha256", this.secret)
      .update(`${plain}\n${previous ? JSON.stringify(previous) : ""}`)
      .digest("base64");
  }

  private keep(key: string, query: AskQuery | null) {
    if (this.kept.size >= KEPT) this.kept.delete(this.kept.keys().next().value as string);
    this.kept.set(key, query);
  }
}
