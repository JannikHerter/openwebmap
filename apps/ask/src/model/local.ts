import type { AskQuery } from "@openwebmap/shared/ask";
import { readQuery } from "../query.ts";
import { userMessage } from "./prompt.ts";
import type { QuestionModel, Reading } from "./reader.ts";
import { SMALL_SCHEMA, SMALL_SYSTEM, withoutNulls } from "./small.ts";

export interface LocalOptions {
  /** A server with OpenAI's chat API and JSON schemas on our own machine, like `llama-server`. */
  url: string;
  name: string;
  /** Room for the reply. */
  maxTokens?: number;
}

/**
 * Asks a small open model on our own server to translate a question: it costs nothing by the
 * question, and none leaves the server. The same instructions as Claude's, in a stricter form.
 */
export class LocalModel implements QuestionModel {
  readonly name: string;
  private readonly options: LocalOptions;

  constructor(options: LocalOptions) {
    this.name = options.name;
    this.options = options;
  }

  most(): number {
    return 0;
  }

  async read(question: string, previous?: AskQuery, signal?: AbortSignal): Promise<Reading> {
    let reply: Reply;
    try {
      const response = await fetch(`${this.options.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.name,
          temperature: 0,
          max_tokens: this.options.maxTokens ?? 900,
          messages: [
            { role: "system", content: SMALL_SYSTEM },
            { role: "user", content: userMessage(question, previous) },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "query", strict: true, schema: SMALL_SCHEMA },
          },
          chat_template_kwargs: { enable_thinking: false },
          // (the instructions are read once, and kept)
          cache_prompt: true,
        }),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return { failed: `HTTP ${response.status}`, cost: 0 };
      reply = (await response.json()) as Reply;
    } catch (err) {
      return { failed: (err as Error).name, cost: 0 };
    }
    const spent = {
      cost: 0,
      tokens: {
        input: reply.usage?.prompt_tokens ?? 0,
        cached: reply.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        output: reply.usage?.completion_tokens ?? 0,
      },
    };
    const choice = reply.choices?.[0];
    if (choice?.finish_reason !== "stop")
      return { failed: choice?.finish_reason ?? "no reply", ...spent };
    let json: { stops?: unknown } | null;
    try {
      json = withoutNulls(JSON.parse(choice.message?.content ?? "")) as typeof json;
    } catch {
      return { failed: "no JSON", ...spent };
    }
    if (Array.isArray(json?.stops) && !json.stops.length) return { query: null, ...spent };
    const query = readQuery(json);
    return query ? { query, ...spent } : { failed: "not a query", ...spent };
  }
}

interface Reply {
  choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}
