import Anthropic from "@anthropic-ai/sdk";
import type { AskQuery } from "@openwebmap/shared/ask";
import { readQuery } from "../query.ts";
import { SCHEMA, SYSTEM, userMessage } from "./prompt.ts";
import type { QuestionModel, Reading, Spent } from "./reader.ts";

/** Dollars per million tokens (https://platform.claude.com/docs/en/about-claude/pricing). */
interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
type Effort = "low" | "medium" | "high";
interface ModelInfo {
  price: Price;
  /** Room for the reply: a query, and what the model thinks where it can't be told not to. */
  maxTokens: number;
  thinks: boolean;
}
export const MODELS: Record<string, ModelInfo> = {
  "claude-haiku-5-5": {
    price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    maxTokens: 1500,
    thinks: false,
  },
  "claude-sonnet-5-6": {
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    maxTokens: 3000,
    thinks: true,
  },
  "claude-opus-5-6": {
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    maxTokens: 3000,
    thinks: true,
  },
};

type Usage = Pick<
  Anthropic.Usage,
  "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens"
>;
export const costOf = (u: Usage, p: Price) =>
  (u.input_tokens * p.input +
    u.output_tokens * p.output +
    (u.cache_read_input_tokens ?? 0) * p.cacheRead +
    (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
  1e6;

/** The part of the SDK's client that we use: tests put a recorded one in. */
export interface Messages {
  create(
    body: Anthropic.MessageCreateParamsNonStreaming,
    options?: { signal?: AbortSignal },
  ): Promise<Anthropic.Message>;
}

/**
 * The client with the key, or without one with the sign-in of `ant auth login` (a developer's own
 * machine). No retries: each one could be billed, and the budget books one.
 */
export const messagesFor = (apiKey?: string, baseURL?: string): Messages =>
  new Anthropic({
    ...(apiKey ? { apiKey } : {}),
    maxRetries: 0,
    timeout: 20_000,
    ...(baseURL ? { baseURL } : {}),
  }).messages;

/** What a request is, apart from the model: its instructions, the reply's form, what it's about. */
export interface Job {
  system: string;
  schema: Record<string, unknown>;
  content: string;
  /** Room for the reply, if it isn't a query. */
  maxTokens?: number;
}
export type Reply = Spent & ({ json: unknown } | { failed: string });

export interface ClaudeOptions {
  model: string;
  effort?: Effort;
  messages: Messages;
}

/** One request, one reply in the form asked for, and what it cost. The key stays in `messages`. */
export class Caller {
  readonly name: string;
  private readonly info: ModelInfo;
  private readonly effort: Effort;
  private readonly messages: Messages;

  constructor({ model, effort = "low", messages }: ClaudeOptions) {
    const info = MODELS[model];
    // without its price the budget can't hold
    if (!info) throw new Error(`no price known for the model ${model}`);
    this.name = model;
    this.info = info;
    this.effort = effort;
    this.messages = messages;
  }

  /** The most it can cost: a token is at least one byte of UTF-8. */
  most({ system, schema, content, maxTokens = this.info.maxTokens }: Job): number {
    const bytes = Buffer.byteLength(system + JSON.stringify(schema) + content) + 2000;
    const { price } = this.info;
    return (bytes * price.cacheWrite + maxTokens * price.output) / 1e6;
  }

  async call(job: Job, signal?: AbortSignal): Promise<Reply> {
    const { system, schema, content, maxTokens = this.info.maxTokens } = job;
    let message: Anthropic.Message;
    try {
      message = await this.messages.create(
        {
          model: this.name,
          max_tokens: maxTokens,
          // (no server-side `fallbacks`: another model's price would go past the budget, and a
          // refused question about places is simply one we don't answer)
          ...(this.info.thinks ? {} : { thinking: { type: "disabled" as const } }),
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content }],
          output_config: { effort: this.effort, format: { type: "json_schema", schema } },
        },
        signal ? { signal } : undefined,
      );
    } catch (err) {
      // an answer with an error status costs nothing; after a timeout nobody knows
      const refused = err instanceof Anthropic.APIError && typeof err.status === "number";
      return {
        failed: refused ? `HTTP ${err.status}` : (err as Error).name,
        ...(refused ? { cost: 0 } : {}),
      };
    }
    const { usage } = message;
    const cost = costOf(usage, this.info.price);
    const cached = usage.cache_read_input_tokens ?? 0;
    const tokens = {
      input: usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0),
      cached,
      output: usage.output_tokens,
    };
    if (message.stop_reason !== "end_turn")
      return { failed: message.stop_reason ?? "no reason", cost, tokens };
    try {
      const text = message.content.findLast((b) => b.type === "text")?.text ?? "";
      return { json: JSON.parse(text), cost, tokens };
    } catch {
      return { failed: "no JSON", cost, tokens };
    }
  }
}

const jobOf = (question: string, previous?: AskQuery): Job => ({
  system: SYSTEM,
  schema: SCHEMA,
  content: userMessage(question, previous),
});

/** Asks Claude to translate a question. */
export class Claude implements QuestionModel {
  readonly name: string;
  private readonly caller: Caller;

  constructor(options: ClaudeOptions) {
    this.caller = new Caller(options);
    this.name = options.model;
  }

  most(question: string, previous?: AskQuery): number {
    return this.caller.most(jobOf(question, previous));
  }

  async read(question: string, previous?: AskQuery, signal?: AbortSignal): Promise<Reading> {
    const reply = await this.caller.call(jobOf(question, previous), signal);
    if ("failed" in reply) return reply;
    const { json, ...spent } = reply;
    const stops = (json as { stops?: unknown } | null)?.stops;
    if (Array.isArray(stops) && !stops.length) return { query: null, ...spent };
    const query = readQuery(json);
    return query ? { query, ...spent } : { failed: "not a query", ...spent };
  }
}
