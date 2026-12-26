import { createHmac, randomBytes } from "node:crypto";
import type { AskParseRequest, AskParseResponse, AskQuery } from "@openwebmap/shared/ask";
import type { RateLimiter } from "@openwebmap/shared/limits";
import type { Lexicon } from "../parse/rules.ts";
import { moneyIn, parseRules, withMeal } from "../parse/rules.ts";
import { readQuery, shorten } from "../query.ts";
import type { Budget } from "./budget.ts";
import { redact, redactAll, restore } from "./redact.ts";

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
  log?: (line: string) => void;
}

const KEPT = 5000;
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
    const { question, previous } = request;
    const { query, left } = parseRules(question, previous, this.o.lexicon);
    if (query && !left.length) return { query, by: "rules" };
    const without = (model: "consent" | "off" | "budget" | "visitor" | "failed" | "unrelated") => ({
      ...(query ? { query } : {}),
      by: "rules" as const,
      model,
    });
    const { model, budget, visitors } = this.o;
    if (!model || !budget) return without("off");
    if (!request.model) return without("consent");

    const { text, taken } = redact(question);
    // (what the question before was about can hold an address too)
    const before = previous && redactAll(previous, taken);
    // (a model gives the number only)
    const { currency, among } = previous?.stops.at(-1)?.price ?? {};
    const money = moneyIn(question) ?? (currency ? { currency } : among && { among });
    const whole = (read: AskQuery) => {
      const back = restore(read, taken);
      // (a long link in the place of a name makes it no query any more)
      const stops = back.stops.map((s) =>
        s.price && !s.price.currency && money ? { ...s, price: { ...s.price, ...money } } : s,
      );
      const query = readQuery({ ...back, stops, notUnderstood: shorten(back.notUnderstood) });
      return query
        ? { query: withMeal(question, query), by: "model" as const }
        : without("unrelated");
    };
    const known = this.kept.get(this.key(text, before));
    if (known !== undefined) return known ? whole(known) : without("unrelated");
    if (this.running >= AT_ONCE) return without("failed");
    if (visitors && !visitors.take(visitor)) return without("visitor");
    const most = model.most(text, before);
    const settle = budget.book(most);
    if (!settle) return without("budget");
    this.running++;
    let reading: Reading;
    try {
      reading = await model.read(text, before);
    } catch (err) {
      reading = { failed: (err as Error).name };
    } finally {
      this.running--;
    }
    settle(reading.cost ?? most);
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
